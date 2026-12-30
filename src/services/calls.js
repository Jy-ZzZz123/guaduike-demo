'use strict';

const v = require('./validation');
const security = require('../core/security');

const PROHIBITED_MEDICAL_RE = security.PROHIBITED_MEDICAL_RE;

function getTimeoutSec() {
  const raw = process.env.CALL_TIMEOUT_SEC;
  if (raw === undefined || String(raw).trim() === '') return 5;
  const num = Number(raw);
  return Number.isInteger(num) && num >= 1 && num <= 86400 ? num : 5;
}

function rejectUnknownFields(input, allowed) {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) v.fail(400, 'VALIDATION_ERROR', `不支持字段 ${key}。`);
  }
}

function checkMedicalText(value) {
  if (value && PROHIBITED_MEDICAL_RE.test(value)) {
    v.fail(400, 'VALIDATION_ERROR', '内容包含禁止使用的医疗用语。');
  }
}

/**
 * 双向模拟呼叫与模拟代挂号服务。
 * @param {{ store: object, sse: object, audio?: object }} deps
 */
function createCallsService({ store, sse, audio, daily, traces, routeService }) {
  const timers = new Map();

  function clearTimer(callId) {
    const timer = timers.get(callId);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(callId);
  }

  function cancelAll() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  function fact(family, kind, text, at, ref, extra = {}) {
    family.factLogs ||= [];
    family.factLogs.push({ id: store.makeId('log'), kind, text, at, ref, refType: 'call', ...extra });
  }

  function emitTodo(family, resource, action, ref, extra = {}) {
    sse.publish(family.id, 'todo.updated', { resource, action, ref, snapshotRequired: true, ...extra }, { audience: 'family' });
  }

  function callSource(call) {
    const source = call?.triggerButton ? call : security.trigger('call_3tap');
    return {
      source: call?.source || 'elder_emergency_call', refType: 'call',
      triggerButton: source.triggerButton, triggerLabel: source.triggerLabel,
    };
  }

  function bookingContext(family) {
    const finished = (family.visits || []).filter(visit => visit.status === 'finished')
      .sort((a, b) => Date.parse(a.finishedAt || a.appointmentAt || 0) - Date.parse(b.finishedAt || b.appointmentAt || 0));
    const first = finished[0] || null;
    const currentMeds = (family.meds || []).filter(med => med.status === 'active' && !med.stoppedAt)
      .map(med => ({
        id: med.id, drugName: med.drugName, form: med.form ?? null,
        perDose: med.perDose ?? null, freqPerDay: med.freqPerDay ?? null,
        timing: med.timing ?? null, boxCount: med.boxCount ?? null,
        perBox: med.perBox ?? null, startDate: med.startDate ?? null,
        status: med.status,
      }));
    return {
      visitType: finished.length ? 'followup' : 'first',
      visitCount: finished.length,
      firstVisitMeds: first?.prescriptionMeds || first?.prescriptions || [],
      doctorFollowUpAt: first?.followUpAt || first?.nextVisitAt || family.nextVisit?.at || null,
      currentMeds,
    };
  }

  function scheduleTimeout(family, call) {
    clearTimer(call.id);
    const capturedState = store.state;
    const timer = setTimeout(() => {
      timers.delete(call.id);
      try {
        if (store.state !== capturedState || !store.state.families.includes(family)) return;
        if (!Array.isArray(family.calls) || !family.calls.includes(call)) return;
        if (call.status !== 'ringing') return;
        const escalatedAt = new Date().toISOString();
        call.status = 'missed_escalated';
        call.escalatedAt = escalatedAt;
        fact(family, 'clock', `来电 ${call.timeoutSec} 秒未接，已提示拨打 120`, escalatedAt, call.id);
        store.persist();
        sse.publish(family.id, 'voice.answered', {
          callId: call.id,
          status: 'missed_escalated',
          escalatedAt,
          answeredAt: null,
          by: null,
          ...callSource(call),
        });
        emitTodo(family, 'checkin', 'updated', call.id);
      } catch (_err) {
        // 定时回调异常不得导致进程崩溃
      }
    }, call.timeoutSec * 1000);
    if (typeof timer.unref === 'function') timer.unref();
    timers.set(call.id, timer);
  }

  function createCall(family, _ctx, input = {}) {
    rejectUnknownFields(v.object(input, 'body'), ['triggerButton', 'triggerLabel']);
    if (input.triggerButton !== undefined && input.triggerButton !== 'call_3tap') {
      v.fail(400, 'VALIDATION_ERROR', 'triggerButton 仅支持 call_3tap。');
    }
    if (input.triggerLabel !== undefined) v.fail(400, 'VALIDATION_ERROR', 'triggerLabel 由服务端固定生成。');
    const source = security.trigger('call_3tap');
    family.calls ||= [];
    const existing = family.calls.find(c => c.status === 'ringing');
    if (existing) {
      return { status: 200, data: { call: structuredClone(existing) } };
    }

    const timeoutSec = getTimeoutSec();
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const deadlineAt = new Date(now + timeoutSec * 1000).toISOString();
    const call = {
      id: store.makeId('call'),
      familyId: family.id,
      elderId: family.elder.id,
      status: 'ringing',
      createdAt,
      timeoutSec,
      deadlineAt,
      answeredAt: null,
      answeredBy: null,
      endedAt: null,
      escalatedAt: null,
      ackAt: null,
      ackBy: null,
      booking: null,
      source: 'elder_emergency_call',
      refType: 'call',
      ...source,
    };
    family.calls.push(call);
    fact(family, 'press', '连点 3 次发起通话', createdAt, call.id, source);
    store.persist();

    const ringtone = audio?.get?.('ringtone') || {
      audioFile: 'ringtone.wav',
      audioUrl: '/public/shared/audio/ringtone.wav',
    };
    sse.publish(family.id, 'voice.incoming', {
      callId: call.id,
      familyId: family.id,
      elderId: call.elderId,
      status: 'ringing',
      createdAt: call.createdAt,
      timeoutSec: call.timeoutSec,
      deadlineAt: call.deadlineAt,
      source: call.source,
      refType: 'call',
      triggerButton: call.triggerButton,
      triggerLabel: call.triggerLabel,
      ...ringtone,
    }, { audience: 'family' });

    scheduleTimeout(family, call);
    return { status: 201, data: { call: structuredClone(call) } };
  }

  function answerCall(family, ctx, callId, input = {}) {
    rejectUnknownFields(v.object(input, 'body'), []);
    const call = v.find(family.calls || [], callId, '呼叫记录');
    if (call.status === 'answered') {
      return { status: 200, data: { call: structuredClone(call) } };
    }
    if (call.status !== 'ringing') {
      v.fail(409, 'CALL_STATE_CONFLICT', '当前呼叫状态无法接听。');
    }
    clearTimer(call.id);
    const at = new Date().toISOString();
    call.status = 'answered';
    call.answeredAt = at;
    call.answeredBy = ctx.memberId;
    fact(family, 'fill', '接听了老人来电', at, call.id);
    store.persist();

    sse.publish(family.id, 'voice.answered', {
      callId: call.id,
      status: 'answered',
      answeredAt: at,
      by: ctx.memberId,
      ...callSource(call),
    });
    emitTodo(family, 'checkin', 'updated', call.id);
    return { status: 200, data: { call: structuredClone(call) } };
  }

  function declineCall(family, ctx, callId, input = {}) {
    rejectUnknownFields(v.object(input, 'body'), []);
    const call = v.find(family.calls || [], callId, '呼叫记录');
    if (call.status === 'missed_escalated') {
      return { status: 200, data: { call: structuredClone(call) } };
    }
    if (call.status !== 'ringing') {
      v.fail(409, 'CALL_STATE_CONFLICT', '当前呼叫状态无法拒接。');
    }
    clearTimer(call.id);
    const at = new Date().toISOString();
    call.status = 'missed_escalated';
    call.escalatedAt = at;
    fact(family, 'fill', '未接听老人来电', at, call.id);
    store.persist();

    sse.publish(family.id, 'voice.answered', {
      callId: call.id,
      status: 'missed_escalated',
      escalatedAt: at,
      answeredAt: null,
      by: ctx.memberId,
      ...callSource(call),
    });
    emitTodo(family, 'checkin', 'updated', call.id);
    return { status: 200, data: { call: structuredClone(call) } };
  }

  function cancelCall(family, ctx, callId, input = {}) {
    rejectUnknownFields(v.object(input, 'body'), []);
    const call = v.find(family.calls || [], callId, '呼叫记录');
    if (call.status === 'cancelled' || call.status === 'ended') {
      return { status: 200, data: { call: structuredClone(call) } };
    }
    if (call.status === 'ringing') {
      if (ctx.kind !== 'elder') {
        v.fail(403, 'NOT_AUTHORIZED', '响铃中仅老人端可取消呼叫。');
      }
      clearTimer(call.id);
      const at = new Date().toISOString();
      call.status = 'cancelled';
      call.endedAt = at;
      fact(family, 'press', '取消了当前通话', at, call.id);
      store.persist();

      sse.publish(family.id, 'voice.answered', {
        callId: call.id,
        status: 'cancelled',
        endedAt: at,
        answeredAt: null,
        by: ctx.elderId,
        ...callSource(call),
      });
      emitTodo(family, 'checkin', 'updated', call.id);
      return { status: 200, data: { call: structuredClone(call) } };
    }
    if (call.status === 'answered') {
      clearTimer(call.id);
      const at = new Date().toISOString();
      const by = ctx.memberId || ctx.elderId;
      call.status = 'ended';
      call.endedAt = at;
      fact(family, ctx.kind === 'elder' ? 'press' : 'fill', '结束了当前通话', at, call.id);
      store.persist();

      sse.publish(family.id, 'voice.answered', {
        callId: call.id,
        status: 'ended',
        endedAt: at,
        answeredAt: call.answeredAt,
        by,
        ...callSource(call),
      });
      emitTodo(family, 'checkin', 'updated', call.id);
      return { status: 200, data: { call: structuredClone(call) } };
    }
    v.fail(409, 'CALL_STATE_CONFLICT', '当前呼叫已超时升级，无法取消。');
  }

  function ackCall(family, ctx, callId, input = {}) {
    rejectUnknownFields(v.object(input, 'body'), []);
    const call = v.find(family.calls || [], callId, '呼叫记录');
    if (call.status !== 'missed_escalated') {
      v.fail(409, 'CALL_STATE_CONFLICT', '仅未接升级的来电需要确认处理。');
    }
    if (call.ackAt) {
      return { status: 200, data: { call: structuredClone(call) } };
    }
    const at = new Date().toISOString();
    call.ackAt = at;
    call.ackBy = ctx.memberId;
    fact(family, 'fill', '确认处理了未接来电', at, call.id);
    store.persist();

    emitTodo(family, 'checkin', 'confirmed', call.id);
    return { status: 200, data: { call: structuredClone(call) } };
  }

  function applyMedEdits(family, ctx, medEdits, at) {
    if (medEdits === undefined) return [];
    if (!Array.isArray(medEdits) || medEdits.length > 30) v.fail(400, 'VALIDATION_ERROR', 'medEdits 必须为不超过 30 项的数组。');
    const meds = family.meds || [];
    const beforeMedEntries = meds.map(med => ({ med, snapshot: structuredClone(med) }));
    const beforeLogs = structuredClone(family.factLogs || []);
    const beforeCalculations = structuredClone(family.medCalculations || {});
    try {
      return performMedEdits(family, ctx, medEdits, at);
    } catch (error) {
      const originals = new Set(beforeMedEntries.map(entry => entry.med));
      for (const med of meds) if (!originals.has(med)) meds.splice(meds.indexOf(med), 1);
      for (const { med, snapshot } of beforeMedEntries) {
        if (!meds.includes(med)) meds.push(med);
        for (const key of Object.keys(med)) if (!Object.hasOwn(snapshot, key)) delete med[key];
        Object.assign(med, snapshot);
      }
      meds.length = 0;
      for (const { med } of beforeMedEntries) meds.push(med);
      family.factLogs = beforeLogs;
      family.medCalculations = beforeCalculations;
      throw error;
    }
  }

  function performMedEdits(family, ctx, medEdits, at) {
    const results = [];
    for (const rawEdit of medEdits) {
      const edit = v.object(rawEdit, 'medEdit');
      const action = v.choice(edit.action, ['upsert', 'remove'], 'action', 'upsert');
      if (action === 'remove') {
        rejectUnknownFields(edit, ['action', 'id']);
        const med = v.find(family.meds || [], edit.id, '用药清单');
        if (med.status === 'stopped') { results.push(med); continue; }
        med.status = 'stopped';
        med.stoppedAt = at;
        med.updatedAt = at;
        med.history ||= [];
        med.history.push({ at, field: 'status', from: 'active', to: 'stopped', by: ctx.memberId });
        daily.fact(family, 'fill', '家属在挂号时删除了正在吃的药。', at, med.id, { refType: 'meds', bookingEdit: true });
        results.push(med);
        continue;
      }
      rejectUnknownFields(edit, ['action', 'id', 'drugName', 'form', 'perDose', 'freqPerDay', 'timing', 'boxCount', 'perBox', 'startDate', 'status', 'confirmedAt']);
      const payload = { ...edit };
      delete payload.action;
      if (!payload.id && payload.status === undefined) payload.status = 'active';
      if (payload.id && payload.status === undefined && payload.confirmedAt === undefined) {
        const existing = v.find(family.meds || [], payload.id, '用药清单');
        if (existing.status === 'pending') payload.status = 'active';
      }
      const saved = daily.saveMed(family, ctx, payload, { broadcast: false, persist: false, emit: false });
      const med = saved.data.med;
      daily.fact(family, 'fill', '家属在挂号时核对或修改了正在吃的药。', at, med.id, { refType: 'meds', bookingEdit: true });
      results.push(med);
    }
    return results;
  }

  function editMeds(family, ctx, input = {}) {
    rejectUnknownFields(v.object(input, 'body'), ['medEdits']);
    if (!Array.isArray(input.medEdits) || !input.medEdits.length) v.fail(400, 'VALIDATION_ERROR', 'medEdits 必须为非空数组。');
    const edited = applyMedEdits(family, ctx, input.medEdits, new Date().toISOString());
    emitTodo(family, 'meds', 'updated', edited[0]?.id || 'booking_med_edits', { medEditCount: edited.length });
    store.persist();
    return { status: 200, data: { meds: edited, count: edited.length } };
  }

  function registerBooking(family, ctx, callId, input = {}) {
    rejectUnknownFields(v.object(input, 'body'), ['hospitalName', 'dept', 'floor', 'note', 'appointmentAt', 'medEdits', 'visitType']);
    const call = v.find(family.calls || [], callId, '呼叫记录');
    if (call.booking) {
      const visit = (family.visits || []).find(item => item.id === call.booking.visitId) || null;
      return { status: 200, data: { call: structuredClone(call), booking: structuredClone(call.booking), visit: visit ? structuredClone(visit) : null, nextVisit: structuredClone(family.nextVisit || null), routeGuide: routeService ? routeService.buildRouteGuide(family, { readOnly: true }) : null, replayed: true } };
    }
    return saveBooking(family, ctx, input, { call });
  }

  function createBooking(family, ctx, input = {}, options = {}) {
    rejectUnknownFields(v.object(input, 'body'), ['hospitalName', 'dept', 'floor', 'note', 'appointmentAt', 'medEdits', 'visitType']);
    const idempotencyKey = options.idempotencyKey;
    const rawHash = options.rawHash || null;
    if (idempotencyKey) {
      family.bookingExecutions ||= {};
      const existing = family.bookingExecutions[idempotencyKey];
      if (existing) {
        if (rawHash && existing.bodyHash && existing.bodyHash !== rawHash) {
          v.fail(409, 'IDEMPOTENCY_CONFLICT', '幂等键冲突。');
        }
        return { status: 200, data: { ...structuredClone(existing.data), replayed: true } };
      }
    }
    const created = saveBooking(family, ctx, input, { call: null, emitElderBanner: options.emitElderBanner !== false });
    if (idempotencyKey) {
      family.bookingExecutions ||= {};
      family.bookingExecutions[idempotencyKey] = {
        bodyHash: rawHash,
        data: structuredClone(created.data),
        createdAt: new Date().toISOString(),
      };
      store.persist();
    }
    return created;
  }

  function saveBooking(family, ctx, input, { call, emitElderBanner = true }) {
    const expectedContext = bookingContext(family);
    const hasManualVisitType = input.visitType !== undefined;
    const requestedRaw = hasManualVisitType ? v.choice(input.visitType, ['first', 'followup', 'follow_up'], 'visitType') : expectedContext.visitType;
    const requestedVisitType = requestedRaw === 'follow_up' ? 'followup' : requestedRaw;
    const visitTypeSource = hasManualVisitType ? 'manual' : 'auto';
    const hospitalName = v.text(input.hospitalName, 'hospitalName', 120);
    const dept = v.text(input.dept, 'dept', 120);
    const floor = input.floor === undefined || input.floor === null ? null : v.text(input.floor, 'floor', 40);
    const note = input.note === undefined || input.note === null ? null : v.text(input.note, 'note', 240);
    if (input.appointmentAt === undefined || input.appointmentAt === null) {
      v.fail(400, 'VALIDATION_ERROR', 'appointmentAt 必填。');
    }
    const appointmentAt = v.date(input.appointmentAt, 'appointmentAt');

    for (const val of [hospitalName, dept, floor, note]) {
      checkMedicalText(val);
    }

    const at = new Date().toISOString();
    const editedMeds = applyMedEdits(family, ctx, input.medEdits, at);
    const booking = {
      id: store.makeId('bkg'),
      callId: call?.id || null,
      hospitalName,
      dept,
      floor,
      note,
      appointmentAt,
      visitType: requestedVisitType,
      visitTypeSource,
      isDemo: true,
      source: 'family_demo_booking',
      createdAt: at,
      createdBy: ctx.memberId,
      medEditCount: editedMeds.length,
    };

    const nextVisit = {
      at: appointmentAt,
      dept,
      floor,
      note,
      hospitalName,
      isDemo: true,
      source: 'family_demo_booking',
    };
    family.nextVisit = nextVisit;

    const visit = {
      id: store.makeId('vis'),
      hospitalId: store.state.hospital?.id || 'hosp_demo_001',
      hospitalName,
      dept,
      floor,
      note,
      appointmentAt,
      status: 'planned',
      finishedAt: null,
      diagnosis: null,
      prescriptions: [],
      isDemo: true,
      source: 'family_demo_booking',
      callId: call?.id || null,
      visitType: requestedVisitType,
      visitTypeSource,
      medSnapshot: bookingContext(family).currentMeds,
    };
    family.visits ||= [];
    family.visits.unshift(visit);
    booking.visitId = visit.id;
    if (call) call.booking = booking;

    fact(family, 'fill', '登记了模拟代挂号', at, call?.id || booking.id);
    if (traces) {
      const recorder = traces.begin(family, 'register_followup_booking', {
        visitType: requestedVisitType, visitTypeSource, medEditCount: editedMeds.length,
      }, {
        trigger: call ? 'call.register' : 'booking.create', engine: 'local_fallback',
        guardrailPassed: true, summary: `已登记${requestedVisitType === 'followup' ? '复诊' : '首诊'}安排（${visitTypeSource === 'manual' ? '手动选择' : '自动识别'}），并核对 ${editedMeds.length} 项用药编辑。`,
      });
      recorder.step('act', { bookingId: booking.id, visitId: visit.id, visitTypeSource, medEditCount: editedMeds.length });
      recorder.step('verify', { verified: true, receipt: 'persisted_booking' });
      recorder.finish({ bookingId: booking.id, visitId: visit.id, visitType: requestedVisitType, visitTypeSource, medEditCount: editedMeds.length });
    }
    store.persist();

    if (emitElderBanner) {
      const bannerText = floor ? `家属正在帮你挂 ${dept}，${floor}` : `家属正在帮你挂 ${dept}`;
      const followupAudio = audio?.get?.('followup') || {
        audioFile: 'followup_remind.wav',
        audioUrl: '/public/shared/audio/followup_remind.wav',
      };
      sse.publish(family.id, 'reminder.banner', {
        bannerId: store.makeId('bnr'),
        callId: call?.id || null,
        bookingId: booking.id,
        title: bannerText,
        text: bannerText,
        hospitalName,
        dept,
        floor,
        note,
        appointmentAt,
        isDemo: true,
        source: 'family_demo_booking',
        at,
        channel: 'elder_banner',
        ...followupAudio,
      }, { audience: 'elder' });
    }

    emitTodo(family, 'profile', 'updated', call?.id || booking.id, { bookingId: booking.id, visitType: requestedVisitType, visitTypeSource });
    if (editedMeds.length) emitTodo(family, 'meds', 'updated', booking.id, { bookingId: booking.id, medEditCount: editedMeds.length });
    return {
      status: 201,
      data: {
        call: call ? structuredClone(call) : null,
        booking: structuredClone(booking),
        visit: structuredClone(visit),
        nextVisit: structuredClone(nextVisit),
        routeGuide: routeService ? routeService.buildRouteGuide(family, { readOnly: true }) : null,
      },
    };
  }

  return {
    createCall,
    answerCall,
    declineCall,
    cancelCall,
    ackCall,
    registerBooking,
    createBooking,
    editMeds,
    bookingContext,
    cancelAll,
  };
}

module.exports = { createCallsService };
