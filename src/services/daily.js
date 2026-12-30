'use strict';

const v = require('./validation');
const medical = require('../core/security');
const { REMINDER_TIME_RE, MAX_REMINDER_TIMES, sanitizeReminderTimes } = require('../core/store');
const DAY = 86400000;
const HOUR = 3600000;
const OFFSET = 8 * HOUR;
const MED_FIELDS = ['drugName', 'form', 'perDose', 'freqPerDay', 'timing', 'boxCount', 'perBox', 'startDate', 'reminderTimes', 'autoRemindEnabled', 'source', 'filledBy', 'filledAt', 'confirmedAt', 'status'];
const PRESS_LABELS = { ok: '报平安', help: '帮帮我', emergency: '紧急联系', arrived: '到了', lost: '问路', listen: '听一遍' };
const dayIndex = at => Math.floor((Number(at) + OFFSET) / DAY);
const localDate = at => new Date(Number(at) + OFFSET).toISOString().slice(0, 10);
const DRUG_SUFFIX_RE = /(?:缓释|控释|肠溶|分散|咀嚼)?(?:软胶囊|胶囊|片|颗粒|口服液|散|丸|剂)$/;
function stripDrugSuffix(name) {
  return String(name || '').replace(DRUG_SUFFIX_RE, '').trim();
}
function normalizeDrugName(name) {
  const compact = String(name || '')
    .toLowerCase()
    .replace(/[\s\u3000\-_.,，。；;、()（）\[\]'"“”‘’]+/g, '')
    .trim();
  if (!compact) return '';
  return stripDrugSuffix(compact) || compact;
}

function validateReminderTimes(value) {
  if (!Array.isArray(value)) v.fail(400, 'VALIDATION_ERROR', 'reminderTimes 必须是时间字符串数组。');
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') v.fail(400, 'VALIDATION_ERROR', '提醒时间必须是 HH:MM 字符串。');
    const trimmed = item.trim();
    if (!REMINDER_TIME_RE.test(trimmed)) v.fail(400, 'VALIDATION_ERROR', `提醒时间格式非法：${trimmed}，请使用 HH:MM。`);
    seen.add(trimmed);
  }
  const sorted = [...seen].sort();
  if (sorted.length > MAX_REMINDER_TIMES) {
    v.fail(400, 'VALIDATION_ERROR', `每种药最多设置 ${MAX_REMINDER_TIMES} 个提醒时段。`);
  }
  return sorted;
}

function fields(input, allowed) {
  for (const field of Object.keys(input)) if (!allowed.includes(field)) v.fail(400, 'VALIDATION_ERROR', `不支持字段 ${field}。`);
}
function pastDate(value, field, now) {
  const at = v.date(value, field);
  if (!at || Date.parse(at) > now) v.fail(400, 'VALIDATION_ERROR', `${field} 不得为空或晚于当前时刻。`);
  return at;
}
function number(value, field, min, max, integer = true) {
  if (value === null) return null;
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) v.fail(400, 'VALIDATION_ERROR', `${field} 数值非法。`);
  return value;
}
function startDate(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) v.fail(400, 'VALIDATION_ERROR', 'startDate 必须是 YYYY-MM-DD。');
  v.date(`${value}T00:00:00+08:00`, 'startDate');
  return value;
}
function elderMed({ id, drugName, form, perDose, freqPerDay, timing, status }) {
  return { id, drugName, form: form ?? null, perDose: perDose ?? null, freqPerDay: freqPerDay ?? null, timing: timing ?? null, status };
}
function projectMed(med, now) {
  const reminderTimes = sanitizeReminderTimes(med.reminderTimes);
  const autoRemindEnabled = med.status === 'stopped'
    ? false
    : (reminderTimes.length > 0 ? med.autoRemindEnabled !== false : false);
  if (med.status === 'stopped') {
    return { ...med, reminderTimes, autoRemindEnabled, broadcast: med.broadcast || null, state: 'stopped', daysLeft: null, sourceLabel: null, note: '已停止展示，历史记录保留' };
  }
  const perDay = med.perDose * med.freqPerDay;
  const total = med.boxCount * med.perBox;
  const complete = med.perDose > 0 && med.freqPerDay > 0 && med.boxCount != null && med.boxCount >= 0 && med.perBox > 0 && med.startDate;
  let state = 'unknown';
  let daysLeft = null;
  if (complete) {
    state = 'pending';
    if (med.status === 'active' && med.confirmedAt) {
      const usedDays = Math.max(0, dayIndex(now) - dayIndex(Date.parse(`${med.startDate}T00:00:00+08:00`)));
      daysLeft = Math.floor((med.boxCount * med.perBox - Math.min(total, usedDays * perDay)) / perDay);
      state = daysLeft <= 0 ? 'depleted' : 'active';
    }
  }
  const date = localDate(Date.parse(med.filledAt));
  const labels = {
    family: `按「家属填写 · ${date.slice(5, 7)}月${date.slice(8, 10)}日」推算`,
    elder_confirmed: '按「老人已确认」推算',
    hospital: '按「医院推送」推算',
  };
  return { ...med, reminderTimes, autoRemindEnabled, broadcast: med.broadcast || null, state, daysLeft, sourceLabel: labels[med.source], note: '以药盒为准' };
}

function createDailyService({ store, sse, state, llm, location, routeService }) {
  let anbanRef = null;
  function setAnban(engine) { anbanRef = engine; }
  function fact(family, kind, text, at, ref, extra = {}) {
    family.factLogs ||= [];
    family.factLogs.push({ id: store.makeId('log'), kind, text, at, ref, ...extra });
  }
  function emit(family, resource, action, ref, checkin) {
    sse.publish(family.id, 'todo.updated', { resource, action, ref, snapshotRequired: true, ...(checkin ? { checkin: { ...checkin } } : {}) }, { audience: 'family' });
  }
  function nextVisit(family) {
    const visit = Object.hasOwn(family, 'nextVisit') ? family.nextVisit : family.visits.filter(visit => visit.status !== 'finished' && visit.appointmentAt).sort((a, b) => Date.parse(a.appointmentAt) - Date.parse(b.appointmentAt))[0];
    if (!visit) return null;
    const result = { at: visit.at || visit.appointmentAt, dept: visit.dept || null, floor: visit.floor || null, note: visit.note || null };
    if (visit.isDemo) {
      result.isDemo = true;
      result.source = visit.source || 'family_demo_booking';
      if (visit.hospitalName) result.hospitalName = visit.hospitalName;
    }
    return result;
  }
  function elderMe(family) {
    const { name = null, ageBand = null, birthYear = null } = family.elder;
    const contacts = (family.emergencyContacts || []).map(({ name, phone, relation }) => ({ name, phone, relation }));
    const calls = family.calls || [];
    const activeRaw = [...calls].reverse().find(c => c.status === 'ringing' || c.status === 'answered') || null;
    const activeCall = activeRaw ? {
      id: activeRaw.id,
      status: activeRaw.status,
      deadlineAt: activeRaw.deadlineAt,
      timeoutSec: activeRaw.timeoutSec,
      triggerButton: activeRaw.triggerButton || 'call_3tap',
      triggerLabel: activeRaw.triggerLabel || medical.TRIGGERS.call_3tap.triggerLabel,
      source: activeRaw.source || 'elder_emergency_call',
      booking: activeRaw.booking ? {
        hospitalName: activeRaw.booking.hospitalName,
        dept: activeRaw.booking.dept,
        floor: activeRaw.booking.floor,
        note: activeRaw.booking.note,
        appointmentAt: activeRaw.booking.appointmentAt,
        isDemo: true,
        source: activeRaw.booking.source || 'family_demo_booking',
      } : null,
    } : null;
    return {
      name, ageBand, birthYear, todayMeds: (family.meds || []).filter(med => med.status !== 'stopped').map(elderMed), nextVisit: nextVisit(family),
      emergencyContacts: contacts,
      secondContact: contacts.length > 1 ? contacts[1] : null,
      homeAddress: family.homeAddress || null,
      medBroadcasts: (family.meds || []).filter(med => med.broadcast).map(med => ({ medId: med.id, ...med.broadcast })),
      activeCall,
      routeGuide: routeService ? routeService.buildRouteGuide(family, { readOnly: true }) : null,
    };
  }
  function broadcastMed(family, med, at) {
    med.broadcast = { id: store.makeId('brd'), status: 'sent', sentAt: at, playedAt: null, confirmedAt: null, confirmedBy: null };
    const { drugName, form, perDose, freqPerDay, timing } = elderMed(med);
    const dose = perDose == null ? '每次用量还没填' : `每次用量 ${perDose}`;
    const frequency = freqPerDay == null ? '每天几次还没填' : `每天 ${freqPerDay} 次`;
    const text = `家人为你填写了用药卡：${drugName}。${form ? `剂型是${form}。` : ''}${dose}，${frequency}。${timing ? `${timing}。` : ''}请核对药盒和医嘱，不清楚就联系家人。`;
    sse.publish(family.id, 'reminder.banner', { medId: med.id, drugName, form, perDose, freqPerDay, timing, text }, { audience: 'elder', broadcastId: med.broadcast.id });
    fact(family, 'fill', '家属发送了用药播报。', at, med.id);
  }
  function elder(family, now) {
    return { name: family.elder.name || null, age: Object.hasOwn(family.elder, 'age') ? family.elder.age : (family.elder.birthYear == null ? null : new Date(now + OFFSET).getUTCFullYear() - family.elder.birthYear) };
  }
  function refresh(family, now = Date.now(), options = {}) {
    const at = new Date(now).toISOString();
    const checkins = family.checkins || [];
    const meds = (family.meds || []).map(med => projectMed(med, now));
    const visit = nextVisit(family);
    const latest = [...checkins].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    const noCheckinDays = Math.max(0, dayIndex(now) - dayIndex(Date.parse(latest?.at || family.createdAt)));
    const previousClock = Date.parse(family.factClockAt || family.createdAt);
    let changed = false;
    function log(kind, text, time, ref) { fact(family, kind, text, time, ref); changed = true; }
    if (dayIndex(previousClock) < dayIndex(now)) log('clock', '新的一天开始了。', new Date(dayIndex(now) * DAY - OFFSET).toISOString(), family.id);
    family.factMilestones ||= [];
    function milestone(key, time, text, ref) {
      if (time > now || family.factMilestones.includes(key)) return;
      family.factMilestones.push(key);
      log('clock', text, new Date(time).toISOString(), ref);
    }
    for (const checkin of checkins) {
      if (checkin.type !== 'help' || !checkin.ackAt) continue;
      const end = Date.parse(checkin.ackAt) + 2 * HOUR;
      milestone(`help:${checkin.id}:${checkin.ackAt}`, end, '家属确认已满两小时。', checkin.id);
    }
    if (visit) {
      const threshold = Date.parse(visit.at) - 2 * DAY;
      milestone(`visit:${visit.at}`, threshold, '下次就医已进入两天内。', 'next_visit');
    }
    family.factClockAt = at;
    const calculations = {};
    for (const med of meds) {
      calculations[med.id] = { state: med.state, daysLeft: med.daysLeft };
      const previous = family.medCalculations?.[med.id];
      if (!previous || previous.state !== med.state || previous.daysLeft !== med.daysLeft) {
        const text = med.daysLeft === null ? (med.state === 'unknown' ? '清单信息尚未填齐，不计算天数。' : '清单尚待确认，不计算天数。') : `按已填清单算出剩余 ${med.daysLeft} 天，以药盒为准。`;
        log('calc', text, at, med.id);
      }
    }
    family.medCalculations = calculations;
    if (family.calculatedNoCheckinDays !== noCheckinDays) {
      log('calc', `按按键日期算出连续 ${noCheckinDays} 天未打卡。`, at, latest?.id || family.id);
      family.calculatedNoCheckinDays = noCheckinDays;
    }
    if (changed && options.persist !== false) store.persist();
    return { meds, checkins, latest, noCheckinDays, visit };
  }
  function calcLastInteractionAt(family) {
    const stamps = [];
    for (const c of family.checkins || []) if (c.at) stamps.push(c.at);
    for (const call of family.calls || []) {
      for (const field of ['createdAt', 'answeredAt', 'endedAt']) if (call[field]) stamps.push(call[field]);
    }
    for (const med of family.meds || []) {
      if (med.broadcast?.confirmedAt) stamps.push(med.broadcast.confirmedAt);
    }
    let latestAt = null;
    let latestMs = -Infinity;
    for (const ts of stamps) {
      const ms = Date.parse(ts);
      if (Number.isFinite(ms) && ms > latestMs) {
        latestMs = ms;
        latestAt = new Date(ms).toISOString();
      }
    }
    return latestAt;
  }
  function recentElderAction(family) {
    const actions = [];
    for (const call of family.calls || []) {
      if (!call.createdAt) continue;
      actions.push({
        source: 'call', action: 'call_3tap', at: call.createdAt, ref: call.id,
        triggerButton: call.triggerButton || 'call_3tap',
        triggerLabel: call.triggerLabel || medical.TRIGGERS.call_3tap.triggerLabel,
      });
    }
    for (const checkin of family.checkins || []) {
      if (!checkin.at) continue;
      const triggerButton = checkin.triggerButton || (checkin.type === 'lost' ? 'lost' : null);
      if (!triggerButton) continue;
      actions.push({
        source: 'checkin', action: checkin.type, at: checkin.at, ref: checkin.id,
        triggerButton, triggerLabel: checkin.triggerLabel || medical.trigger(triggerButton).triggerLabel,
      });
    }
    for (const log of family.factLogs || []) {
      if (log.triggerButton && ['listen', 'lost'].includes(log.triggerButton)) {
        actions.push({ source: log.refType || 'elder_action', action: log.triggerButton, at: log.at, ref: log.ref, triggerButton: log.triggerButton, triggerLabel: log.triggerLabel });
      }
    }
    let latest = null;
    for (const action of actions) {
      if (!latest || Date.parse(action.at) >= Date.parse(latest.at)) latest = action;
    }
    return latest;
  }
  function radar(family, meds, visit, now) {
    const dueMeds = meds.filter(med => med.state === 'active' && med.daysLeft <= 7)
      .map(med => ({ id: med.id, drugName: med.drugName, daysLeft: med.daysLeft, state: med.state }));
    const doctorFollowUp = visit ? {
      at: visit.at || null, dept: visit.dept || null, floor: visit.floor || null,
      hospitalName: visit.hospitalName || null, note: visit.note || null,
      daysUntil: visit.at ? Math.max(0, Math.ceil((Date.parse(visit.at) - now) / DAY)) : null,
    } : null;
    const parts = [];
    if (dueMeds.length) parts.push(`${dueMeds.length} 种药将在 7 天内用完，请核对药盒并安排复诊`);
    if (doctorFollowUp?.at) parts.push(`下次复诊：${doctorFollowUp.dept || '请确认科室'}`);
    if (!parts.length) parts.push('暂无 7 天内需要核对的用药安排');
    return { dueMeds, doctorFollowUp, bannerText: `${parts.join('；')}。演示推算，以药盒和医生安排为准。` };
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
  function buildActionItems(proposals = [], globalEmergency = null) {
    const items = [];
    if (globalEmergency) {
      const pScore = globalEmergency.kind === 'call'
        ? (globalEmergency.status === 'ringing' ? 100 : 95)
        : 90;
      items.push({
        id: globalEmergency.callId,
        itemType: 'emergency',
        matterKey: `emergency:${globalEmergency.callId}`,
        priority: pScore,
        origin: 'elder_request',
        kind: globalEmergency.kind,
        title: globalEmergency.title,
        evidenceText: globalEmergency.text || globalEmergency.triggerLabel || '请立即联系确认',
        createdAt: globalEmergency.at,
        updatedAt: globalEmergency.at,
      });
    }
    const pending = proposals.filter(p => p && p.status === 'pending_approval');
    for (const p of pending) {
      const priority = (p.kind === 'care_checkin' && p.targetKey === 'care:urgent')
        ? 85
        : (p.origin === 'elder_request' ? 70 : (p.origin === 'family_command' ? 60 : 50));
      items.push({
        id: p.id,
        itemType: 'proposal',
        matterKey: p.matterKey || p.targetKey,
        priority,
        origin: p.origin,
        kind: p.kind,
        title: p.title,
        evidenceText: p.evidenceText || null,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      });
    }
    return items.sort((a, b) => (b.priority - a.priority) || (Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0)));
  }
  function today(family, now = Date.now()) {
    const { meds, checkins, latest, noCheckinDays, visit } = refresh(family, now);
    const calls = family.calls || [];
    const activeCall = [...calls].reverse().find(c => c.status === 'ringing' || c.status === 'answered') || null;
    const missedCalls = [...calls].reverse().filter(c => c.status === 'missed_escalated' && !c.ackAt);
    const lastInteractionAt = calcLastInteractionAt(family);
    const red = checkins.some(c => c.type === 'emergency' && !c.ackAt)
      || missedCalls.length > 0
      || meds.some(m => m.state === 'depleted');
    const yellow = calls.some(c => c.status === 'ringing')
      || checkins.some(c => ['help', 'lost'].includes(c.type) && !c.ackAt)
      || checkins.some(c => c.type === 'help' && c.ackAt && now - Date.parse(c.ackAt) < 2 * HOUR)
      || meds.some(m => m.state === 'pending' || (m.state === 'active' && m.daysLeft <= 7))
      || (visit && Date.parse(visit.at) - now <= 2 * DAY);
    const level = red ? 'red' : yellow ? 'yellow' : 'green';
    const hasTodayInteraction = lastInteractionAt && dayIndex(Date.parse(lastInteractionAt)) === dayIndex(now);
    const interactionHHMM = hasTodayInteraction ? new Date(Date.parse(lastInteractionAt) + OFFSET).toISOString().slice(11, 16) : null;
    const headline = {
      red: '妈那边有事，需要你现在看',
      yellow: '妈今天有点情况，不着急但要留意',
      green: interactionHHMM ? `妈今天挺好 · 最近互动 ${interactionHHMM}` : '妈今天挺好',
    }[level];
    const evidence = [];
    for (const checkin of checkins) {
      if (checkin === latest || (['emergency', 'help', 'lost'].includes(checkin.type) && !checkin.ackAt) || (checkin.type === 'help' && checkin.ackAt && now - Date.parse(checkin.ackAt) < 2 * HOUR)) {
        evidence.push({ kind: 'press', text: `她按了「${PRESS_LABELS[checkin.type]}」。`, at: checkin.at, ref: checkin.id });
        if (checkin.ackAt) evidence.push({ kind: 'fill', text: '家属已确认这次按键。', at: checkin.ackAt, ref: checkin.id });
      }
    }
    for (const call of calls) {
      const isTodayCall = dayIndex(Date.parse(call.createdAt)) === dayIndex(now);
      if (call === activeCall || (call.status === 'missed_escalated' && !call.ackAt) || isTodayCall) {
        evidence.push({
          kind: 'press', text: '连点 3 次发起通话', at: call.createdAt, ref: call.id,
          refType: 'call', source: call.source || 'elder_emergency_call',
          triggerButton: call.triggerButton || 'call_3tap',
          triggerLabel: call.triggerLabel || medical.TRIGGERS.call_3tap.triggerLabel,
        });
        if (call.answeredAt) evidence.push({ kind: 'fill', text: '接听了老人来电', at: call.answeredAt, ref: call.id });
        if (call.status === 'missed_escalated' && call.escalatedAt) {
          evidence.push({ kind: 'clock', text: `来电 ${call.timeoutSec} 秒未接，已提示拨打 120`, at: call.escalatedAt, ref: call.id });
        }
        if (call.ackAt) evidence.push({ kind: 'fill', text: '确认处理了未接来电', at: call.ackAt, ref: call.id });
        if (call.booking) evidence.push({ kind: 'fill', text: '登记了模拟代挂号', at: call.booking.createdAt, ref: call.id });
      }
    }
    for (const med of meds) evidence.push({ kind: 'calc', text: med.daysLeft === null ? (med.state === 'unknown' ? '用量未确认，不计算天数。' : '清单待确认，不计算天数。') : `按清单算出剩余 ${med.daysLeft} 天，以药盒为准。`, at: new Date(now).toISOString(), ref: med.id });
    if (noCheckinDays) evidence.push({ kind: 'calc', text: `连续 ${noCheckinDays} 天未打卡。`, at: new Date(now).toISOString(), ref: latest?.id || family.id });
    if (visit) evidence.push({ kind: 'clock', text: '已填写下次就医时间。', at: visit.at, ref: 'next_visit' });
    const readyExams = family.exams.filter(exam => exam.result?.status === 'ready')
      .sort((a, b) => Date.parse(b.result.reportedAt || b.createdAt) - Date.parse(a.result.reportedAt || a.createdAt));
    const latestExam = readyExams[0] ? {
      id: readyExams[0].id, examId: readyExams[0].id, title: readyExams[0].title,
      reportedAt: readyExams[0].result.reportedAt,
      items: (readyExams[0].result.metrics || []).map(metric => ({ ...metric })),
      metrics: (readyExams[0].result.metrics || []).map(metric => ({ ...metric })),
      abnormal: [...(readyExams[0].result.abnormal || [])],
    } : null;
    const latestLoc = location ? location.getLatest(family, { now }) : null;
    const anbanBundle = anbanRef ? anbanRef.getFamilyBundle(family, { now }) : null;
    const globalEmergency = buildGlobalEmergency(family);
    const proposals = anbanBundle ? anbanBundle.proposals : [];
    const pendingTodoCount = proposals.filter(p => p && p.status === 'pending_approval').length;
    const actionItems = buildActionItems(proposals, globalEmergency);
    return {
      elder: elder(family, now), level, headline, evidence, meds, checkins,
      lastCheckinAt: latest?.at || null, lastInteractionAt, noCheckinDays,
      activeCall: activeCall ? structuredClone(activeCall) : null,
      missedCalls: missedCalls.map(c => structuredClone(c)),
      globalEmergency,
      actionItems,
      pendingTodoCount,
      todos: state.todos(family).filter(todo => todo.status === 'pending').map(({ id, title, dueAt, source }) => ({ id, title, dueAt, source })),
      nextVisit: visit,
      routeGuide: routeService ? routeService.buildRouteGuide(family, { readOnly: true }) : null,
      customHospitals: structuredClone(family.customHospitals || []),
      latestLocation: latestLoc ? latestLoc.location : null,
      recommendedHospitals: latestLoc ? latestLoc.recommendedHospitals : [],
      ...(anbanBundle ? { anbanProposals: anbanBundle.proposals, anbanMemorySummary: anbanBundle.memorySummary } : {}),
      recentElderNotices: anbanRef ? anbanRef.getRecentElderNotices(family) : [],
      latestMedNotices: anbanRef ? anbanRef.getLatestMedNotices(family) : {},
      elderOnline: anbanRef ? anbanRef.getElderOnline(family) : false,
      radar: radar(family, meds, visit, now),
      recentElderAction: recentElderAction(family),
      latestExam,
      aiEngine: llm.getEngineStatus(),
      agentTraces: (family.traces || []).slice(-20).reverse(),
      members: family.members.map(({ id, name, role, status, joinedAt }) => ({ id, name, role, status, joinedAt })),
      emergencyContacts: family.emergencyContacts || [], homeAddress: family.homeAddress || null,
    };
  }
  function saveMed(family, ctx, input, options = {}) {
    fields(input, [...MED_FIELDS, 'id', 'copyFromId', 'broadcast']);
    if (input.broadcast !== undefined && typeof input.broadcast !== 'boolean') v.fail(400, 'VALIDATION_ERROR', 'broadcast 必须是布尔值。');
    const now = Date.now();
    const at = new Date(now).toISOString();
    const by = ctx.memberId || ctx.elderId;
    if (input.id !== undefined && input.copyFromId !== undefined) v.fail(400, 'VALIDATION_ERROR', 'id 与 copyFromId 不能同时使用。');
    if (ctx.kind === 'elder') {
      if (!input.id || input.status !== 'active' || Object.keys(input).some(key => !['id', 'status', 'confirmedAt', 'source'].includes(key)) || (input.source !== undefined && input.source !== 'elder_confirmed')) v.fail(403, 'NOT_AUTHORIZED', '老人端只能确认已有清单。');
    }
    const existing = input.id === undefined ? null : v.find(family.meds || [], input.id, '用药清单');
    const copied = input.copyFromId === undefined ? null : v.find(family.meds || [], input.copyFromId, '用药清单');
    const med = existing ? structuredClone(existing) : {
      id: store.makeId('med'), drugName: null, form: null, perDose: null, freqPerDay: null, timing: null,
      boxCount: null, perBox: null, startDate: localDate(now), reminderTimes: [], autoRemindEnabled: false,
      source: 'family', filledBy: by, filledAt: at,
      confirmedAt: null, status: 'pending', history: [], updatedAt: at,
    };
    if (copied) {
      for (const field of ['drugName', 'form', 'perDose', 'freqPerDay', 'timing', 'boxCount', 'perBox']) med[field] = copied[field];
      med.reminderTimes = sanitizeReminderTimes(copied.reminderTimes);
      med.autoRemindEnabled = med.reminderTimes.length > 0 ? copied.autoRemindEnabled !== false : false;
      med.copiedFromId = copied.id;
    }
    for (const [field, max] of [['drugName', 120], ['form', 40], ['timing', 80]]) {
      if (input[field] !== undefined) med[field] = input[field] === null && field !== 'drugName' ? null : v.text(input[field], field, max);
    }
    if (!med.drugName) v.fail(400, 'VALIDATION_ERROR', 'drugName 必填。');
    if (input.perDose !== undefined) {
      med.perDose = number(input.perDose, 'perDose', 0, 10000, false);
      if (med.perDose === 0) v.fail(400, 'VALIDATION_ERROR', 'perDose 必须大于零。');
    }
    for (const [field, min, max] of [['freqPerDay', 1, 100], ['boxCount', 0, 100000], ['perBox', 1, 100000]]) {
      if (input[field] !== undefined) med[field] = number(input[field], field, min, max);
    }
    if (med.perDose != null && med.freqPerDay != null && med.boxCount != null && med.perBox != null && !Number.isSafeInteger(Math.floor(med.boxCount * med.perBox / (med.perDose * med.freqPerDay)))) v.fail(400, 'VALIDATION_ERROR', '用量与数量组合超出可计算范围。');
    if (input.startDate !== undefined) med.startDate = startDate(input.startDate);
    if (input.reminderTimes !== undefined) {
      med.reminderTimes = validateReminderTimes(input.reminderTimes);
    }
    if (input.autoRemindEnabled !== undefined) {
      if (typeof input.autoRemindEnabled !== 'boolean') v.fail(400, 'VALIDATION_ERROR', 'autoRemindEnabled 必须是布尔值。');
      const curTimes = sanitizeReminderTimes(med.reminderTimes);
      med.autoRemindEnabled = curTimes.length > 0 ? input.autoRemindEnabled : false;
    } else if (input.reminderTimes !== undefined) {
      med.autoRemindEnabled = med.reminderTimes.length > 0;
    }
    if (input.source !== undefined) med.source = v.choice(input.source, ['family', 'elder_confirmed', 'hospital'], 'source');
    if (input.status !== undefined) med.status = v.choice(input.status, ['pending', 'active'], 'status');
    if (input.filledBy !== undefined && input.filledBy !== by) v.fail(400, 'VALIDATION_ERROR', 'filledBy 必须为当前身份。');
    const edited = existing && ['drugName', 'form', 'perDose', 'freqPerDay', 'timing', 'boxCount', 'perBox', 'startDate'].some(field => med[field] !== existing[field]);
    if (edited || input.filledBy !== undefined) med.filledBy = by;
    if (edited) med.filledAt = at;
    if (input.filledAt !== undefined) med.filledAt = pastDate(input.filledAt, 'filledAt', now);
    if (input.confirmedAt !== undefined) med.confirmedAt = input.confirmedAt === null ? null : pastDate(input.confirmedAt, 'confirmedAt', now);
    if (med.status === 'pending') {
      if (input.confirmedAt != null) v.fail(400, 'VALIDATION_ERROR', 'pending 不接受确认时间。');
      med.confirmedAt = null;
    } else {
      if (input.confirmedAt === null) v.fail(400, 'VALIDATION_ERROR', 'active 必须有确认时间。');
      med.confirmedAt ||= at;
    }
    if (ctx.kind === 'elder') med.source = 'elder_confirmed';
    const drugKey = normalizeDrugName(med.drugName);
    const sameAsExisting = Boolean(existing && normalizeDrugName(existing.drugName) === drugKey);
    if (drugKey && !sameAsExisting) {
      const duplicate = (family.meds || []).find((item) => (
        item &&
        item.status !== 'stopped' &&
        (!existing || item.id !== existing.id) &&
        normalizeDrugName(item.drugName) === drugKey
      ));
      if (duplicate) {
        v.fail(409, 'DUPLICATE_MED', '该药品已在用药卡中，请直接编辑现有卡片');
      }
    }
    const changes = [...MED_FIELDS, 'copiedFromId'].filter(field => v.stable(existing?.[field] ?? null) !== v.stable(med[field] ?? null));
    const changed = !existing || changes.length > 0;
    const broadcast = options.broadcast !== false && ctx.kind === 'member' && (changed || input.broadcast === true || (!med.broadcast && input.status === 'active'));
    if (changed || broadcast) {
      if (changed) {
        med.updatedAt = at;
        med.history.push(...changes.map(field => ({ at, field, from: existing?.[field] ?? null, to: med[field] ?? null, by })));
        fact(family, ctx.kind === 'elder' ? 'press' : 'fill', ctx.kind === 'elder' ? '她确认了用药清单。' : '家属填写或确认了用药清单。', at, med.id);
      }
      family.meds ||= [];
      if (existing) family.meds[family.meds.indexOf(existing)] = med;
      else family.meds.push(med);
      if (broadcast) broadcastMed(family, med, at);
      const action = copied ? 'copied' : !existing ? 'created' : input.status === 'active' && !edited ? 'confirmed' : changed ? 'updated' : 'sent';
      if (options.emit !== false) emit(family, 'meds', action, med.id);
      refresh(family, now, { persist: options.persist !== false });
      if (options.persist !== false) store.persist();
    }
    return { data: { med: ctx.kind === 'elder' ? elderMed(med) : projectMed(med, now) }, status: existing ? 200 : 201 };
  }
  function medReceipt(family, ctx, id, input) {
    fields(input, ['broadcastId', 'status']);
    const broadcastId = v.id(input.broadcastId, 'broadcastId');
    const status = v.choice(input.status, ['played', 'confirmed'], 'status');
    const med = v.find(family.meds || [], id, '用药清单');
    const broadcast = med.broadcast;
    if (!broadcast || broadcast.id !== broadcastId) v.fail(409, 'BROADCAST_STALE', '播报已更新，请读取当前用药卡。');
    const now = Date.now();
    const at = new Date(now).toISOString();
    let changed = false;
    if (status === 'played' && !broadcast.playedAt) {
      broadcast.playedAt = at;
      if (!broadcast.confirmedAt) broadcast.status = 'played';
      fact(family, 'clock', '老人端回传了播报完成。', at, med.id);
      changed = true;
    }
    if (status === 'confirmed' && !broadcast.confirmedAt) {
      broadcast.status = 'confirmed';
      broadcast.confirmedAt = at;
      broadcast.confirmedBy = ctx.elderId;
      const patch = { status: 'active', source: 'elder_confirmed', confirmedAt: med.confirmedAt || at };
      for (const [field, to] of Object.entries(patch)) {
        if (med[field] === to) continue;
        med.history.push({ at, field, from: med[field] ?? null, to, by: ctx.elderId });
        med[field] = to;
        med.updatedAt = at;
      }
      fact(family, 'press', '她确认了用药播报和清单。', at, med.id);
      changed = true;
    }
    if (changed) {
      emit(family, 'meds', status, med.id);
      refresh(family, now);
      store.persist();
    }
    return { medId: med.id, broadcast: { ...broadcast } };
  }
  function checkin(family, ctx, input) {
    const now = Date.now();
    const at = new Date(now).toISOString();
    if (input.id !== undefined) {
      if (ctx.kind !== 'member') v.fail(403, 'NOT_AUTHORIZED', '仅家属可确认按键。');
      fields(input, ['id', 'ackAt', 'ackBy']);
      const item = v.find(family.checkins || [], input.id, '按键记录');
      if (input.ackBy !== undefined && input.ackBy !== ctx.memberId) v.fail(400, 'VALIDATION_ERROR', 'ackBy 必须为当前成员。');
      const ackAt = input.ackAt === undefined ? at : pastDate(input.ackAt, 'ackAt', now);
      if (Date.parse(ackAt) < Date.parse(item.at)) v.fail(400, 'VALIDATION_ERROR', '确认时间不能早于按键。');
      if (!item.ackAt) {
        item.ackAt = ackAt;
        item.ackBy = ctx.memberId;
        fact(family, 'fill', '家属确认了按键记录。', at, item.id);
        emit(family, 'checkin', 'confirmed', item.id, item);
        store.persist();
      }
      return { data: { checkin: item }, status: 200 };
    }
    if (ctx.kind !== 'elder') v.fail(403, 'NOT_AUTHORIZED', '仅老人端可记录主动按键。');
    fields(input, ['type', 'at', 'triggerButton', 'triggerLabel']);
    const type = v.choice(input.type, Object.keys(PRESS_LABELS), 'type');
    const inferredButton = type === 'lost' ? 'lost' : type === 'listen' ? 'listen' : null;
    const triggerButton = input.triggerButton === undefined ? inferredButton : v.choice(input.triggerButton, ['call_3tap', 'lost', 'listen'], 'triggerButton');
    if (triggerButton && triggerButton !== inferredButton) v.fail(400, 'VALIDATION_ERROR', '触发按钮与按键类型不匹配。');
    if (input.triggerLabel !== undefined) v.fail(400, 'VALIDATION_ERROR', 'triggerLabel 由服务端固定生成，不接受客户端填写。');
    const sourceFields = triggerButton ? medical.trigger(triggerButton) : {};
    const item = {
      id: store.makeId('chk'), type, at: input.at === undefined ? at : pastDate(input.at, 'at', now),
      ackAt: null, ackBy: null, ...sourceFields,
    };
    family.checkins ||= [];
    family.checkins.push(item);
    fact(family, 'press', `她按了「${PRESS_LABELS[item.type]}」。`, item.at, item.id, { refType: 'checkin', ...sourceFields });
    emit(family, 'checkin', 'created', item.id, item);
    store.persist();
    return { data: { checkin: item }, status: 201 };
  }
  function profile(family, ctx, input) {
    fields(input, ['elder', 'emergencyContacts', 'nextVisit', 'homeAddress']);
    if (!Object.keys(input).length) v.fail(400, 'VALIDATION_ERROR', '请至少填写一个字段。');
    const patch = {};
    if (input.elder !== undefined) {
      fields(v.object(input.elder, 'elder'), ['name', 'age']);
      if (!Object.keys(input.elder).length) v.fail(400, 'VALIDATION_ERROR', 'elder 至少填写一个字段。');
      patch.elder = { ...family.elder };
      if (input.elder.name !== undefined) patch.elder.name = v.text(input.elder.name, 'name', 40);
      if (input.elder.age !== undefined) patch.elder.age = number(input.elder.age, 'age', 0, 130);
    }
    if (input.emergencyContacts !== undefined) {
      if (!Array.isArray(input.emergencyContacts) || input.emergencyContacts.length > 10) v.fail(400, 'VALIDATION_ERROR', '联系人必须为不超过十人的数组。');
      patch.emergencyContacts = input.emergencyContacts.map(contact => {
        fields(v.object(contact, 'contact'), ['name', 'phone', 'relation']);
        const name = v.text(contact.name, 'name', 40);
        const phone = v.text(contact.phone, 'phone', 32);
        if (!/^[+\d][\d ()+\-]{2,31}$/.test(phone)) v.fail(400, 'VALIDATION_ERROR', 'phone 格式非法。');
        return { name, phone, relation: v.text(contact.relation, 'relation', 40, '家属') };
      });
    }
    if (input.homeAddress !== undefined) patch.homeAddress = input.homeAddress === null ? null : v.text(input.homeAddress, 'homeAddress', 240);
    if (input.nextVisit !== undefined) {
      patch.nextVisit = null;
      if (input.nextVisit !== null) {
        fields(v.object(input.nextVisit, 'nextVisit'), ['at', 'dept', 'floor', 'note']);
        if (!Object.keys(input.nextVisit).length) v.fail(400, 'VALIDATION_ERROR', 'nextVisit 至少填写一个字段。');
        const current = nextVisit(family);
        const at = input.nextVisit.at === undefined ? current?.at : v.date(input.nextVisit.at, 'at');
        if (!at) v.fail(400, 'VALIDATION_ERROR', 'nextVisit.at 必填。');
        patch.nextVisit = { at, dept: current?.dept ?? null, floor: current?.floor ?? null, note: current?.note ?? null };
        for (const [field, max] of [['dept', 120], ['floor', 40], ['note', 240]]) {
          if (input.nextVisit[field] !== undefined) patch.nextVisit[field] = input.nextVisit[field] === null ? null : v.text(input.nextVisit[field], field, max);
        }
      }
    }
    const changed = Object.keys(patch).some(key => v.stable(patch[key]) !== v.stable(family[key]));
    if (changed) {
      Object.assign(family, patch);
      fact(family, 'fill', '家属补充了家庭资料。', new Date().toISOString(), family.id);
      emit(family, 'profile', 'updated', family.id);
      store.persist();
    }
    return { elder: elder(family, Date.now()), emergencyContacts: family.emergencyContacts || [], homeAddress: family.homeAddress || null, nextVisit: nextVisit(family) };
  }
  function getCustomHospitals(family) {
    return { customHospitals: structuredClone(family.customHospitals || []) };
  }
  function manageCustomHospitals(family, ctx, input = {}) {
    fields(input, ['action', 'id', 'name', 'note', 'address', 'departmentHint']);
    const action = v.choice(input.action, ['add', 'remove', 'clear'], 'action', 'add');
    family.customHospitals ||= [];
    const at = new Date().toISOString();
    if (action === 'clear') {
      fields(input, ['action']);
      family.customHospitals = [];
      fact(family, 'fill', '家属清理了自定义医院列表。', at, family.id);
      emit(family, 'profile', 'updated', family.id);
      store.persist();
      return { status: 200, data: { cleared: true, customHospitals: [] } };
    }
    if (action === 'remove') {
      fields(input, ['action', 'id']);
      const targetId = v.id(input.id, 'id');
      const idx = family.customHospitals.findIndex(item => item.id === targetId);
      if (idx < 0) v.fail(404, 'NOT_FOUND', '自定义医院不存在。');
      family.customHospitals.splice(idx, 1);
      fact(family, 'fill', '家属移除了自定义医院。', at, targetId);
      emit(family, 'profile', 'updated', targetId);
      store.persist();
      return { status: 200, data: { removedId: targetId, customHospitals: structuredClone(family.customHospitals) } };
    }
    if (input.id !== undefined) v.fail(400, 'VALIDATION_ERROR', '新增自定义医院不支持指定 id。');
    if (family.customHospitals.length >= 20) v.fail(400, 'VALIDATION_ERROR', '自定义医院最多保存 20 个。');
    const name = v.text(input.name, 'name', 120);
    medical.assertMedicalSafe(name);
    const note = input.note === undefined || input.note === null ? null : v.text(input.note, 'note', 240);
    const address = input.address === undefined || input.address === null ? null : v.text(input.address, 'address', 200);
    const departmentHint = input.departmentHint === undefined || input.departmentHint === null ? null : v.text(input.departmentHint, 'departmentHint', 120);
    for (const val of [note, address, departmentHint]) if (val) medical.assertMedicalSafe(val);
    if (family.customHospitals.some(item => item.name.trim().toLowerCase() === name.trim().toLowerCase())) {
      v.fail(409, 'DUPLICATE_HOSPITAL', '该自定义医院已存在，请勿重复添加。');
    }
    const hospital = {
      id: store.makeId('chosp'),
      name,
      note,
      address,
      departmentHint,
      createdAt: at,
      createdBy: ctx.memberId,
    };
    family.customHospitals.push(hospital);
    fact(family, 'fill', '家属保存了自定义医院。', at, hospital.id);
    emit(family, 'profile', 'updated', hospital.id);
    store.persist();
    return { status: 201, data: { hospital: structuredClone(hospital), customHospitals: structuredClone(family.customHospitals) } };
  }
  function updateMedSchedule(family, ctx, medId, rawInput = {}) {
    const input = v.object(rawInput, 'body');
    fields(input, ['reminderTimes', 'autoRemindEnabled']);
    if (!Object.keys(input).length) v.fail(400, 'VALIDATION_ERROR', '请提供 reminderTimes 或 autoRemindEnabled。');
    const med = v.find(family.meds || [], medId, '用药清单');
    if (med.status === 'stopped') v.fail(409, 'MED_STOPPED', '已停用药品无法设置提醒时间。');

    const now = Date.now();
    const at = new Date(now).toISOString();
    const by = ctx.memberId || ctx.elderId;
    const prevTimes = sanitizeReminderTimes(med.reminderTimes);
    const prevEnabled = prevTimes.length > 0 ? med.autoRemindEnabled !== false : false;

    const nextTimes = input.reminderTimes !== undefined ? validateReminderTimes(input.reminderTimes) : prevTimes;
    let nextEnabled;
    if (input.autoRemindEnabled !== undefined) {
      if (typeof input.autoRemindEnabled !== 'boolean') v.fail(400, 'VALIDATION_ERROR', 'autoRemindEnabled 必须是布尔值。');
      nextEnabled = nextTimes.length > 0 ? input.autoRemindEnabled : false;
    } else {
      nextEnabled = nextTimes.length > 0 ? (prevTimes.length > 0 ? prevEnabled : true) : false;
    }

    const timesChanged = v.stable(prevTimes) !== v.stable(nextTimes);
    const enabledChanged = prevEnabled !== nextEnabled;
    if (timesChanged || enabledChanged) {
      med.history ||= [];
      if (timesChanged) {
        med.history.push({ at, field: 'reminderTimes', from: prevTimes, to: nextTimes, by });
        med.reminderTimes = nextTimes;
      }
      if (enabledChanged) {
        med.history.push({ at, field: 'autoRemindEnabled', from: prevEnabled, to: nextEnabled, by });
        med.autoRemindEnabled = nextEnabled;
      }
      med.updatedAt = at;
      fact(family, 'fill', '家属更新了用药提醒时间。', at, med.id);
      emit(family, 'meds', 'updated', med.id);
      store.persist();
    }
    return { med: projectMed(med, now) };
  }
  function logs(family) {
    refresh(family);
    return { items: [...(family.factLogs || [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) };
  }
  return { today, elderMe, saveMed, updateMedSchedule, validateReminderTimes, medReceipt, checkin, profile, getCustomHospitals, manageCustomHospitals, logs, refresh, fact, projectMed, nextVisit, recentElderAction, radar, setAnban };
}

module.exports = { createDailyService };
