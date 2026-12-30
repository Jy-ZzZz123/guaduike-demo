'use strict';

const crypto = require('node:crypto');
const { annotateMetric } = require('../agent/tools');
const medical = require('../core/security');
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const TYPES = new Set(['exam.ordered', 'exam.result_ready', 'visit.checked_in', 'visit.finished']);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code });
}

function object(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Object.getOwnPropertySymbols(value).length || Object.keys(value).some((key) => !allowed.includes(key))) {
    fail(400, 'VALIDATION_ERROR', '医院事件对象或字段不合法。');
  }
  return value;
}

function id(value) {
  if (typeof value !== 'string' || !ID.test(value) || CONTROL.test(value)) fail(400, 'VALIDATION_ERROR', '资源 ID 不合法。');
  return value;
}

function text(value, max, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || value.length > max || CONTROL.test(value)) {
    fail(400, 'VALIDATION_ERROR', '医院文本格式或长度不合法。');
  }
  return value.trim();
}

function dateTime(value, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || value.length > 40) fail(400, 'VALIDATION_ERROR', '时间必须为 ISO 8601。');
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!m) fail(400, 'VALIDATION_ERROR', '时间必须含有效时区。');
  const [, year, month, day, hour, minute, second, zone] = m;
  const leap = +year % 4 === 0 && (+year % 100 !== 0 || +year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (+month < 1 || +month > 12 || +day < 1 || +day > days[+month - 1] ||
      +hour > 23 || +minute > 59 || +second > 59 ||
      (zone !== 'Z' && (+zone.slice(1, 3) > 23 || +zone.slice(4) > 59)) || !Number.isFinite(Date.parse(value))) {
    fail(400, 'VALIDATION_ERROR', '时间值不合法。');
  }
  return new Date(value).toISOString();
}

function list(value, convert) {
  if (!Array.isArray(value) || value.length > 100) fail(400, 'VALIDATION_ERROR', '医院列表格式或长度不合法。');
  return Array.from(value, convert);
}

function metric(value) {
  object(value, ['name', 'value', 'unit', 'referenceRange', 'abnormal']);
  const result = { name: text(value.name, 120) };
  if (!result.name) fail(400, 'VALIDATION_ERROR', '指标名称不能为空。');
  if (typeof value.value === 'number' && Number.isFinite(value.value)) result.value = value.value;
  else result.value = text(value.value, 256);
  for (const key of ['unit', 'referenceRange']) {
    if (own(value, key)) result[key] = text(value[key], key === 'unit' ? 80 : 256);
  }
  if (own(value, 'abnormal')) {
    if (typeof value.abnormal !== 'boolean') fail(400, 'VALIDATION_ERROR', '指标异常标志必须为布尔值。');
    result.abnormal = value.abnormal;
  }
  return result;
}

function validate(payload) {
  object(payload, ['type', 'familyId', 'visitId', 'examId', 'occurredAt', 'data']);
  if (typeof payload.type !== 'string') fail(400, 'VALIDATION_ERROR', '缺少有效事件类型。');
  if (!TYPES.has(payload.type)) fail(400, 'UNKNOWN_EVENT_TYPE', '未识别的医院事件类型。');
  const result = { type: payload.type, familyId: id(payload.familyId), data: {} };
  const data = object(payload.data, [
    'examId', 'visitId', 'title', 'hospitalName', 'hospitalId', 'dept', 'examItems',
    'summary', 'abnormal', 'metrics', 'items', 'diagnosis', 'prescriptions', 'nextVisit',
    'nextVisitAt', 'appointmentAt', 'floor', 'note', 'demoOnly',
  ]);
  for (const key of ['examId', 'visitId']) {
    if (own(payload, key)) result[key] = id(payload[key]);
    if (own(data, key)) {
      const value = id(data[key]);
      if (own(result, key) && result[key] !== value) fail(400, 'VALIDATION_ERROR', '资源 ID 不一致。');
      result[key] = value;
    }
  }
  if (own(payload, 'occurredAt')) result.occurredAt = dateTime(payload.occurredAt);
  const fields = { title: 120, hospitalName: 200, dept: 120, floor: 40, note: 240, summary: 4000, diagnosis: 4000, nextVisit: 1000 };
  for (const [key, max] of Object.entries(fields)) {
    if (own(data, key)) result.data[key] = text(data[key], max, ['summary', 'diagnosis', 'nextVisit'].includes(key));
  }
  if (own(data, 'hospitalId')) result.data.hospitalId = id(data.hospitalId);
  for (const key of ['nextVisitAt', 'appointmentAt']) {
    if (own(data, key)) result.data[key] = dateTime(data[key], true);
  }
  for (const [key, max] of [['examItems', 120], ['abnormal', 1000], ['prescriptions', 1000]]) {
    if (own(data, key)) result.data[key] = list(data[key], (item) => text(item, max));
  }
  if (own(data, 'metrics')) result.data.metrics = list(data.metrics, metric);
  if (own(data, 'items') && !own(data, 'metrics')) result.data.metrics = list(data.items, metric);
  if (own(data, 'demoOnly')) {
    if (typeof data.demoOnly !== 'boolean') fail(400, 'VALIDATION_ERROR', '演示标志必须为布尔值。');
    result.data.demoOnly = data.demoOnly;
  }
  return result;
}

function createHospitalService({ store, sse, audio, agent, llm }) {
  const queues = new Map();
  async function applyEvent(payload) {
    const event = validate(payload);
    const state = store.state;
    const family = state.families.find((item) => item.id === event.familyId);
    if (!family) fail(404, 'FAMILY_NOT_FOUND', '家庭不存在。');
    const assertCurrent = () => {
      if (store.state !== state || !state.families.includes(family)) {
        fail(409, 'STATE_CHANGED', '状态已复位，请重新请求。');
      }
    };
    const exams = family.exams || [];
    const visits = family.visits || [];
    const data = event.data;
    const at = event.occurredAt || new Date().toISOString();
    const demoOnly = state.demoMode === true || data.demoOnly === true;

    // An explicit ID is never resolved against another household or an arbitrary first item.
    function lookup(collection, resourceId) {
      if (!resourceId) return null;
      if (state.families.some((item) => item !== family &&
          (item[collection] || []).some((resource) => resource.id === resourceId))) {
        fail(404, 'NOT_FOUND', '资源不存在。');
      }
      const resource = (family[collection] || []).find((item) => item.id === resourceId) || null;
      if (resource && resource.familyId != null && resource.familyId !== family.id) fail(404, 'NOT_FOUND', '资源不存在。');
      return resource;
    }

    let exam = lookup('exams', event.examId);
    if (event.examId && !exam && event.type !== 'exam.ordered') fail(404, 'NOT_FOUND', '检查单不存在。');
    if (event.type === 'exam.ordered' && exam) fail(409, 'RESOURCE_CONFLICT', '检查单 ID 已存在。');
    const visitId = event.visitId || (exam && exam.visitId) || null;
    let visit = lookup('visits', visitId);
    if (exam && event.visitId && exam.visitId && exam.visitId !== event.visitId) {
      fail(400, 'VALIDATION_ERROR', '检查单与就医记录不匹配。');
    }
    if (visitId && !visit && event.type !== 'visit.finished') fail(404, 'NOT_FOUND', '就医记录不存在。');
    if (event.type === 'visit.checked_in' && !visit) fail(400, 'VALIDATION_ERROR', '签到事件需要就医 ID。');

    function newExam() {
      return {
        id: event.examId || store.makeId('exam'), visitId,
        title: data.title || '', hospitalName: data.hospitalName ?? (state.hospital && state.hospital.name) ?? '',
        examItems: data.examItems || [], images: [], createdAt: at, demoOnly,
        result: { status: 'waiting', summary: null, abnormal: [], reportedAt: null, source: null },
      };
    }

    if (event.type === 'exam.ordered') {
      exam = newExam();
      family.exams = exams;
      exams.unshift(exam);
      await store.persist();
      assertCurrent();
      return { status: 201, data: { event: event.type, examId: exam.id } };
    }

    if (event.type === 'visit.checked_in') {
      visit.status = 'checked_in';
      visit.checkedInAt = at;
      await store.persist();
      assertCurrent();
      sse.publish(family.id, 'todo.updated', { visitId: visit.id, status: 'checked_in', action: 'checked_in' }, { occurredAt: at });
      return { status: 200, data: { event: event.type, visitId: visit.id } };
    }

    let eventType;
    let eventData;
    if (event.type === 'exam.result_ready') {
      const audioFields = audio.get('exam');
      if (!exam) {
        exam = newExam();
        family.exams = exams;
        exams.unshift(exam);
      }
      for (const key of ['title', 'hospitalName', 'examItems']) {
        if (own(data, key)) exam[key] = data[key];
      }
      if (visitId) exam.visitId = visitId;
      exam.demoOnly = demoOnly;
      const metrics = (data.metrics || []).map(metric => annotateMetric(metric));
      for (const metric of metrics) medical.assertMedicalSafe(JSON.stringify(metric));
      const abnormal = metrics.length ? metrics.filter(metric => metric.flag !== 'normal').map(metric => metric.name) : (data.abnormal || []);
      exam.result = {
        status: 'ready', summary: data.summary ?? null, abnormal,
        metrics, reportedAt: at, source: 'hospital', demoOnly,
      };
      if (metrics.length) exam.result.annotatedAt = at;
      eventType = 'hospital.exam_reported';
      eventData = { ...audioFields, examId: exam.id, visitId: exam.visitId || null, title: exam.title, result: exam.result, demoOnly };
    } else {
      if (!visit) {
        visit = {
          id: visitId || store.makeId('vis'), hospitalId: data.hospitalId ?? (state.hospital && state.hospital.id) ?? null,
          dept: data.dept || '', appointmentAt: data.appointmentAt ?? null,
        };
        family.visits = visits;
        visits.unshift(visit);
      }
      for (const key of ['hospitalId', 'dept', 'appointmentAt']) {
        if (own(data, key)) visit[key] = data[key];
      }
      Object.assign(visit, {
        status: 'finished', finishedAt: at, diagnosis: data.diagnosis ?? null,
        prescriptions: data.prescriptions || [], nextVisit: data.nextVisit ?? null,
        nextVisitAt: data.nextVisitAt ?? data.appointmentAt ?? null, demoOnly,
        hospitalName: data.hospitalName || visit.hospitalName || state.hospital?.name || null,
        dept: data.dept || visit.dept || null,
        floor: data.floor || visit.floor || null,
        note: data.note || visit.note || null,
      });
      if (data.appointmentAt || data.nextVisitAt) {
        const appointmentAt = data.appointmentAt || data.nextVisitAt;
        visit.followUpAt = appointmentAt;
        visit.followUpNote = data.note || null;
        family.nextVisit = {
          at: appointmentAt,
          dept: data.dept || visit.dept || null,
          floor: data.floor || visit.floor || null,
          note: data.note || null,
          hospitalName: data.hospitalName || visit.hospitalName || state.hospital?.name || null,
          isDemo: true,
          source: 'hospital_doctor_demo',
        };
      }
      eventType = 'hospital.visit_finished';
      eventData = {
        visitId: visit.id, diagnosis: visit.diagnosis, prescriptions: visit.prescriptions,
        nextVisit: family.nextVisit ? family.nextVisit.at : visit.nextVisit,
        nextVisitAt: family.nextVisit?.at || visit.nextVisitAt,
        nextVisitCard: family.nextVisit || null, demoOnly,
      };
    }

    // Persist hospital facts before Agent processing; Agent alone creates reports and follow-up todos.
    await store.persist();
    assertCurrent();
    sse.publish(family.id, eventType, eventData, { occurredAt: at });
    if (event.type === 'exam.result_ready' && exam.result.metrics.length) {
      const annotation = await agent.tools.run(family, { kind: 'agent', name: 'hospital' }, 'annotate_exam_metrics', { examId: exam.id, metrics: exam.result.metrics }, {
        trigger: 'hospital.exam_reported', idempotencyKey: `exam-annotation:${exam.id}:${at}`,
      });
      if (annotation.status === 'failed') fail(500, 'TOOL_ERROR', '检验项整理未完成。');
      assertCurrent();
    }
    await agent.handle(family, {
      type: eventType, examId: exam ? exam.id : undefined,
      visitId: visit ? visit.id : (exam && exam.visitId) || undefined, at: Date.now(),
      version: crypto.createHash('sha256').update(JSON.stringify(event)).digest('hex'),
    });
    assertCurrent();
    await store.persist();
    assertCurrent();
    const result = { event: event.type };
    if (event.type === 'exam.result_ready') result.examId = exam.id;
    else {
      result.visitId = visit.id;
      const followup = (family.todos || []).find((todo) => todo.visitId === visit.id && todo.kind === 'followup');
      result.followupTodoId = followup ? followup.id : null;
    }
    return { status: 201, data: result };
  }

  async function apply(payload) {
    const expectedState = store.state;
    const familyId = payload.familyId;
    const previous = queues.get(familyId) || Promise.resolve();
    const operation = previous.catch(() => {}).then(() => {
      if (store.state !== expectedState) fail(409, 'STATE_CHANGED', '状态已复位，请重新请求。');
      return applyEvent(payload);
    });
    queues.set(familyId, operation);
    try {
      return await operation;
    } catch (error) {
      if (error && Number.isInteger(error.status) && typeof error.code === 'string') throw error;
      fail(500, 'INTERNAL_ERROR', '医院事件处理失败。');
    } finally {
      if (queues.get(familyId) === operation) queues.delete(familyId);
    }
  }

  return { apply };
}

module.exports = { createHospitalService };
