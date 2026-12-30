'use strict';

function createStateService({ store, sse, geofence, location, routeService }) {
  let anbanRef = null;
  function setAnban(engine) { anbanRef = engine; }
  function audit(family, ctx, action, target) {
    store.state.audit.push({ at: new Date().toISOString(), actor: ctx.name || 'agent', actorId: ctx.memberId || ctx.elderId || 'agent', action, target, familyId: family.id });
  }
  function emitTodo(family, todo, action) {
    return sse.publish(family.id, 'todo.updated', { todoId: todo.id, title: todoTitle(family, todo), action, status: todo.status, pinned: todo.pinned });
  }
  function createTodo(family, input, ctx = { name: 'agent' }) {
    const now = new Date().toISOString();
    const todo = {
      id: store.makeId('todo'), kind: input.kind || 'followup', title: input.title,
      source: input.source || 'agent', pinned: !!input.pinned, pinnedAt: input.pinned ? now : null,
      dueAt: input.dueAt || null, remindAt: input.remindAt || null, status: 'pending',
      createdAt: now, doneAt: null, doneBy: null,
      createdBy: ctx.name || 'agent', createdById: ctx.memberId || ctx.elderId || 'agent',
    };
    for (const key of ['visitId', 'examId', 'purpose', 'reportId', 'requestId']) if (input[key]) todo[key] = input[key];
    family.todos.unshift(todo);
    audit(family, ctx, 'todo.create', todo.id);
    return todo;
  }
  function publishLocation(family) {
    // SSE 可实时传坐标，但重放日志不能成为历史轨迹。
    sse.publish(family.id, 'location.updated', structuredClone(family.locationShare));
    for (const event of store.state.eventLog) {
      if (event.type === 'location.updated') event.data = { active: event.data.active, expiresAt: event.data.expiresAt, last: null, snapshotRequired: true };
    }
  }
  function sweep(now = Date.now()) {
    const active = store.state.families.filter(f => f.locationShare?.active);
    const changed = geofence.sweepExpiredLocations(store.state, now);
    if (changed) {
      for (const family of active) if (!family.locationShare.active) {
        delete family.navigation;
        publishLocation(family);
      }
      store.persist();
    }
    const realtimeChanged = location?.sweepExpiredRealtimeLocations ? location.sweepExpiredRealtimeLocations(now) : false;
    return changed || realtimeChanged;
  }
  function hasConsent(request, field) {
    const consent = request?.authorization;
    if (!consent) return field === 'symptoms' && request?.source === 'elder';
    return consent.status === 'granted' && Date.parse(consent.expiresAt) > Date.now() && consent.fields?.includes(field);
  }
  function todoTitle(family, todo) {
    if (todo.kind !== 'request') return todo.title;
    const request = todo.requestId ? family.requests.find(request => request.id === todo.requestId) : null;
    return hasConsent(request, 'symptoms') ? todo.title : '老人有一条求助，健康详情未授权或已过期';
  }
  function todos(family) {
    return family.todos.map(todo => ({ ...todo, title: todoTitle(family, todo) }));
  }
  function progress(family) {
    const request = requests(family)[0];
    const visit = family.visits[0];
    const ready = family.exams.some(e => e.result?.status === 'ready' && (!visit || e.visitId === visit.id));
    const steps = [0, request?.symptom ? 1 : 0, request?.triage ? 2 : 0, visit ? 3 : 0, visit?.status === 'finished' || ready ? 4 : 0];
    return { requestId: request?.id || null, status: visit?.status || request?.status || 'idle', step: Math.max(...steps), department: request?.triage?.department || visit?.dept || null, urgency: request?.triage?.urgency ?? null, plannedVisitAt: visit?.appointmentAt || null, finished: visit?.status === 'finished', arrival: family.locationShare?.last?.geofence === 'in_hospital' ? 'in_hospital' : null };
  }
  function requests(family) {
    return family.requests.map(request => {
      const result = structuredClone(request);
      const consent = result.authorization;
      if (!hasConsent(request, 'symptoms')) result.symptom = null;
      if (!hasConsent(request, 'triage')) result.triage = null;
      if (consent?.sharedDetails) {
        for (const field of Object.keys(consent.sharedDetails)) if (!hasConsent(request, field)) delete consent.sharedDetails[field];
      }
      return result;
    });
  }
  function publicData(family, data) {
    const value = structuredClone(data);
    const hiddenTodos = new Set(family.todos.filter(todo => todoTitle(family, todo) !== todo.title).map(todo => todo.id));
    const hiddenCalls = new Set((family.voiceCalls || []).filter(call => hiddenTodos.has(call.todoId)).map(call => call.callId));
    const historyAllowed = family.requests.some(request => hasConsent(request, 'medicalHistory'));
    function redact(item) {
      if (!item || typeof item !== 'object') return;
      if (!historyAllowed) {
        if (Object.hasOwn(item, 'medicalHistory')) item.medicalHistory = [];
        if (Object.hasOwn(item, 'historyAvailable')) item.historyAvailable = false;
        if (Object.hasOwn(item, 'historyNote')) item.historyNote = '当前没有有效的病史共享授权。';
      }
      const hidden = hiddenTodos.has(item.id) || hiddenTodos.has(item.todoId) || hiddenCalls.has(item.callId);
      if (hidden) for (const field of ['title', 'body', 'script']) if (typeof item[field] === 'string') item[field] = '健康详情未授权或已过期，请联系老人确认';
      if (item.input && (hiddenTodos.has(item.output?.todoId) || hiddenCalls.has(item.output?.callId))) {
        for (const field of ['title', 'body', 'script']) if (typeof item.input[field] === 'string') item.input[field] = '健康详情未授权或已过期，请联系老人确认';
      }
      for (const child of Object.values(item)) if (child && typeof child === 'object') redact(child);
    }
    redact(value);
    return value;
  }
  function buildGlobalEmergency(family) {
    const calls = family.calls || [];
    const elderCalls = calls.filter(c => c && !c.templateId && c.source !== 'agent_voice');
    const active = [...elderCalls].reverse().find(c => c.status === 'ringing' || c.status === 'answered') || null;
    if (active) {
      return {
        callId: active.id,
        kind: 'call',
        status: active.status,
        title: active.status === 'ringing' ? '妈妈正在呼叫你' : '已接听妈妈的来电',
        at: active.createdAt,
        answeredAt: active.answeredAt || null,
        timeoutSec: active.timeoutSec,
        deadlineAt: active.deadlineAt,
        triggerLabel: active.triggerLabel || null,
      };
    }
    const missed = [...elderCalls].reverse().find(c => c.status === 'missed_escalated' && !c.ackAt) || null;
    if (missed) {
      return {
        callId: missed.id,
        kind: 'missed_call',
        status: 'missed_escalated',
        title: '妈妈正在呼叫你',
        at: missed.escalatedAt || missed.createdAt,
        timeoutSec: missed.timeoutSec,
        triggerLabel: missed.triggerLabel || null,
      };
    }
    const emergCheckin = [...(family.checkins || [])].reverse().find(c => c && c.type === 'emergency' && !c.ackAt) || null;
    if (emergCheckin) {
      return {
        callId: emergCheckin.id,
        kind: 'emergency_checkin',
        status: 'pending',
        title: '妈妈正在呼叫你',
        at: emergCheckin.at,
        triggerLabel: emergCheckin.triggerLabel || '老人端紧急求助',
      };
    }
    const urgentProp = (family.proposals || []).find(
      p => p && p.kind === 'care_checkin' && p.targetKey === 'care:urgent' && p.status === 'pending_approval',
    ) || null;
    if (urgentProp) {
      return {
        callId: urgentProp.id,
        kind: 'urgent_proposal',
        status: 'pending',
        title: '妈妈正在呼叫你',
        at: urgentProp.updatedAt || urgentProp.createdAt,
        text: urgentProp.elderTriggerText || urgentProp.summary || null,
      };
    }
    return null;
  }
  function snapshot(family, ctx) {
    sweep();
    const hospital = store.state.hospital;
    const latestLoc = location ? location.getLatest(family, { readOnly: true }) : null;
    const common = {
      familyId: family.id, name: family.name,
      elder: { id: family.elder.id, name: family.elder.name, ageBand: family.elder.ageBand, birthYear: family.elder.birthYear },
      todos: todos(family), locationShare: family.locationShare, progress: progress(family),
      hospital: { id: hospital.id, name: hospital.name, floors: hospital.floors.map(({ id, name, zone }) => ({ id, name, zone })) },
      audio: { manifestUrl: '/public/shared/audio/manifest.json' },
      navigation: family.navigation || null,
      routeGuide: routeService ? routeService.buildRouteGuide(family, { readOnly: true }) : null,
      voiceCalls: family.voiceCalls || [],
    };
    if (ctx.kind === 'elder') {
      return {
        ...common,
        pendingElderNotices: anbanRef ? anbanRef.getElderPendingNotices(family) : [],
        reports: (family.reports || []).map(r => ({ reportId: r.reportId, visitId: r.visitId, elder: r.elder, dual: { elder: r.dual.elder } })),
      };
    }
    const anbanBundle = anbanRef ? anbanRef.getFamilyBundle(family) : null;
    return {
      ...common,
      customHospitals: structuredClone(family.customHospitals || []),
      latestLocation: latestLoc ? latestLoc.location : null,
      recommendedHospitals: latestLoc ? latestLoc.recommendedHospitals : [],
      ...(anbanBundle ? { anbanProposals: anbanBundle.proposals, anbanMemorySummary: anbanBundle.memorySummary } : {}),
      globalEmergency: buildGlobalEmergency(family),
      recentElderNotices: anbanRef ? anbanRef.getRecentElderNotices(family) : [],
      latestMedNotices: anbanRef ? anbanRef.getLatestMedNotices(family) : {},
      elderOnline: anbanRef ? anbanRef.getElderOnline(family) : false,
      members: family.members.map(({ id, name, role, status, joinedAt }) => ({ id, name, role, status, joinedAt })),
      requests: requests(family), exams: family.exams, visits: family.visits, reports: family.reports || [], traces: family.traces || [],
    };
  }
  return { audit, emitTodo, createTodo, publishLocation, sweep, progress, requests, snapshot, todos, todoTitle, publicData, setAnban };
}
module.exports = { createStateService };
