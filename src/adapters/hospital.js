'use strict';

const crypto = require('crypto');
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const TYPES = new Set(['exam.ordered', 'exam.result_ready', 'visit.checked_in', 'visit.finished']);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const copy = (value) => JSON.parse(JSON.stringify(value));

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code });
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function id(value) {
  if (typeof value !== 'string' || !ID.test(value) || CONTROL.test(value)) fail(400, 'VALIDATION_ERROR', '资源 ID 不合法。');
  return value;
}

// Canonical JSON is independent of object key order, but never drops supplied event time.
function normalize(value, depth = 0) {
  if (depth > 4) fail(400, 'VALIDATION_ERROR', '医院事件结构过深。');
  if (typeof value === 'string') {
    if (value.length > 4000 || CONTROL.test(value)) fail(400, 'VALIDATION_ERROR', '医院文本格式或长度不合法。');
    return value.trim();
  }
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    if (value.length > 100) fail(400, 'VALIDATION_ERROR', '医院列表过长。');
    return Array.from(value, (item) => normalize(item, depth + 1));
  }
  if (!isObject(value) || Object.getOwnPropertySymbols(value).length || Object.keys(value).length > 32) {
    fail(400, 'VALIDATION_ERROR', '医院事件对象不合法。');
  }
  const result = Object.create(null);
  for (const key of Object.keys(value).sort()) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) fail(400, 'VALIDATION_ERROR', '医院事件字段不合法。');
    result[key] = normalize(value[key], depth + 1);
  }
  return result;
}

function dateTime(value, nullable = false) {
  if (value === null && nullable) return null;
  const m = typeof value === 'string' && value.length <= 40 &&
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!m) fail(400, 'VALIDATION_ERROR', '时间必须为带时区的 ISO 8601。');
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

function normalizedPayload(payload) {
  if (!TYPES.has(payload.type)) fail(400, typeof payload.type === 'string' ? 'UNKNOWN_EVENT_TYPE' : 'VALIDATION_ERROR', '医院事件类型不合法。');
  if (Object.keys(payload).some((key) => !['type', 'familyId', 'examId', 'visitId', 'occurredAt', 'data'].includes(key)) || !isObject(payload.data)) {
    fail(400, 'VALIDATION_ERROR', '医院事件字段不合法。');
  }
  for (const key of ['examId', 'visitId']) {
    if (own(payload, key)) id(payload[key]);
    if (own(payload.data, key)) id(payload.data[key]);
    if (own(payload, key) && own(payload.data, key) && payload[key] !== payload.data[key]) {
      fail(400, 'VALIDATION_ERROR', '资源 ID 不一致。');
    }
  }
  if (own(payload.data, 'hospitalId')) id(payload.data.hospitalId);
  const result = normalize(payload);
  for (const key of ['examId', 'visitId']) {
    if (own(result.data, key)) {
      result[key] = result.data[key];
      delete result.data[key];
    }
  }
  if (own(payload, 'occurredAt')) result.occurredAt = dateTime(payload.occurredAt);
  for (const key of ['nextVisitAt', 'appointmentAt']) {
    if (own(payload.data, key)) result.data[key] = dateTime(payload.data[key], true);
  }
  return result;
}

function createHospitalAdapter({ store, security, service }) {
  const pending = new Map();
  const scheduled = new Map();
  let generation = 0;
  let observedState = store.state;
  let observedFamilies = observedState.families;

  function cancelAll() {
    generation += 1;
    for (const entry of scheduled.values()) if (entry.timer) clearTimeout(entry.timer);
    scheduled.clear();
    pending.clear();
  }

  function synchronize() {
    if (store.state !== observedState || store.state.families !== observedFamilies) {
      cancelAll();
      observedState = store.state;
      observedFamilies = observedState.families;
    }
    return observedState;
  }

  function current(state, family, version) {
    return version === generation && store.state === state &&
      state.families.find((item) => item.id === family.id) === family;
  }

  function assertCurrent(state, family, version) {
    if (!current(state, family, version)) fail(409, 'STATE_CHANGED', '状态已复位，请重新请求。');
  }

  function replay(entry, payload) {
    // Older persisted records have no response; do not execute their hospital event again.
    const data = entry.response && entry.response.data ? copy(entry.response.data) : {
      event: payload.type,
      [payload.type.startsWith('exam.') ? 'examId' : 'visitId']: entry.eventId,
    };
    return { status: 200, data: { ...data, replayed: true } };
  }

  async function ingestHospitalEvent(payload, options = {}) {
    const state = synchronize();
    if (!isObject(payload)) fail(400, 'VALIDATION_ERROR', '医院事件必须为对象。');
    id(payload.familyId);
    const family = state.families.find((item) => item.id === payload.familyId);
    if (!family) fail(404, 'FAMILY_NOT_FOUND', '家庭不存在。');
    if (!isObject(options)) fail(400, 'VALIDATION_ERROR', '幂等选项不合法。');
    const { idempotencyKey, rawHash } = options;
    if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' ||
        idempotencyKey.length < 1 || idempotencyKey.length > 200 || CONTROL.test(idempotencyKey))) {
      fail(400, 'VALIDATION_ERROR', '幂等键必须为 1 至 200 位无控制字符的字符串。');
    }
    if (rawHash !== undefined && (typeof rawHash !== 'string' || rawHash.length !== 64 || !/^[a-f0-9]{64}$/.test(rawHash))) {
      fail(400, 'VALIDATION_ERROR', '请求摘要格式不合法。');
    }
    const normalized = normalizedPayload(payload);
    const canonicalHash = hash(JSON.stringify(normalize(normalized)));
    const key = idempotencyKey === undefined ? `hospital:${canonicalHash}` : idempotencyKey;
    const bodyHash = idempotencyKey === undefined ? canonicalHash : rawHash || canonicalHash;
    const version = generation;

    // Keep the core's global map and literal keys, while disabling inherited lookups/setters.
    if (!state.idempotency) state.idempotency = Object.create(null);
    if (Object.getPrototypeOf(state.idempotency) !== null) Object.setPrototypeOf(state.idempotency, null);
    const check = security.checkIdempotency(store, key, family.id, bodyHash);
    if (check.conflict) fail(409, 'IDEMPOTENCY_CONFLICT', '相同幂等键对应不同请求。');
    if (check.hit) return replay(check.entry, normalized);
    const existing = pending.get(key);
    if (existing && existing.family === family && existing.state === state) {
      if (existing.bodyHash !== bodyHash) fail(409, 'IDEMPOTENCY_CONFLICT', '相同幂等键对应不同请求。');
      const result = await existing.promise;
      assertCurrent(state, family, version);
      return { status: 200, data: { ...copy(result.data), replayed: true } };
    }
    if (existing && current(existing.state, existing.family, existing.version)) {
      fail(409, 'IDEMPOTENCY_CONFLICT', '相同幂等键对应不同家庭。');
    }

    const entry = { state, family, version, bodyHash, promise: null };
    entry.promise = Promise.resolve().then(async () => {
      let recorded;
      try {
        assertCurrent(state, family, version);
        const result = await service.apply(normalized);
        assertCurrent(state, family, version);
        if (!result || ![200, 201].includes(result.status) || !isObject(result.data)) {
          fail(500, 'INTERNAL_ERROR', '医院事件处理失败。');
        }
        const response = copy(result);
        const eventId = response.data.examId || response.data.visitId || response.data.event;
        security.recordIdempotency(store, key, family.id, bodyHash, eventId);
        recorded = state.idempotency[key];
        recorded.response = copy(response);
        await store.persist();
        assertCurrent(state, family, version);
        return response;
      } catch (error) {
        if (recorded && state.idempotency[key] === recorded) delete state.idempotency[key];
        if (error && Number.isInteger(error.status) && typeof error.code === 'string') throw error;
        fail(500, 'INTERNAL_ERROR', '医院事件处理失败。');
      } finally {
        if (pending.get(key) === entry) pending.delete(key);
      }
    });
    pending.set(key, entry);
    return entry.promise;
  }

  function scheduleNatural(family, request, ctx) {
    const state = synchronize();
    if (state.demoMode !== true || !ctx || ctx.kind !== 'elder') fail(403, 'NOT_AUTHORIZED', '仅老人端演示模式可触发模拟医院事件。');
    if (!family || state.families.find((item) => item.id === family.id) !== family ||
        (ctx.familyId !== undefined && ctx.familyId !== family.id) ||
        (ctx.elderId !== undefined && (!family.elder || family.elder.id !== ctx.elderId))) {
      fail(403, 'NOT_AUTHORIZED', '不能操作该家庭的资源。');
    }
    id(family.id);
    if (!isObject(request) || Object.getOwnPropertySymbols(request).length ||
        Object.keys(request).some((key) => !['kind', 'visitId', 'examId'].includes(key)) ||
        !['exam', 'visit'].includes(request.kind)) {
      fail(400, 'VALIDATION_ERROR', '自然触发仅接受资源 ID 和动作。');
    }
    for (const key of ['examId', 'visitId']) if (own(request, key)) id(request[key]);
    const kind = request.kind;
    const resourceId = id(kind === 'exam' ? request.examId : request.visitId);
    const collection = kind === 'exam' ? 'exams' : 'visits';
    function ownedResource(items, resourceId) {
      id(resourceId);
      const resource = (family[items] || []).find((item) => item.id === resourceId);
      if (!resource || (resource.familyId != null && resource.familyId !== family.id) ||
          state.families.some((item) => item !== family && (item[items] || []).some((r) => r.id === resourceId))) {
        fail(404, 'NOT_FOUND', '资源不存在。');
      }
      return resource;
    }
    const resource = ownedResource(collection, resourceId);
    const exam = kind === 'exam' ? resource : request.examId ? ownedResource('exams', request.examId) : null;
    const visitId = request.visitId || (exam && exam.visitId);
    const visit = visitId ? ownedResource('visits', visitId) : null;
    if (exam && exam.visitId && visitId && exam.visitId !== visitId) {
      fail(404, 'NOT_FOUND', '关联资源不存在或不匹配。');
    }
    const actionKey = `natural:${family.id}:${kind}:${resourceId}`;
    const previous = scheduled.get(actionKey);
    if (previous && current(state, family, previous.version) && previous.resource === resource) return { ...previous.result };
    if (previous && previous.timer) clearTimeout(previous.timer);
    const version = generation;
    const result = { scheduled: true, eventId: `evt_${hash(actionKey).slice(0, 32)}`, delayMs: 2000 };
    const entry = { result, resource, version, timer: null };
    entry.timer = setTimeout(() => {
      entry.timer = null;
      synchronize();
      if (!current(state, family, version) || state.demoMode !== true ||
          !(family[collection] || []).includes(resource) || (visit && !(family.visits || []).includes(visit))) return;
      const payload = {
        type: kind === 'exam' ? 'exam.result_ready' : 'visit.finished', familyId: family.id,
        data: kind === 'exam' ? {
          title: resource.title, summary: '（演示）检查结果已到达，请向医生核对具体结果，不代表结果正常。',
          abnormal: [], metrics: [], demoOnly: true,
        } : {
          diagnosis: '（演示）本次就医结束，请向医生确认后续安排', prescriptions: [],
          nextVisit: null, nextVisitAt: null, demoOnly: true,
        },
      };
      if (kind === 'exam') payload.examId = resource.id;
      if (visitId) payload.visitId = visitId;
      // No body, tokens, medical content, or error stacks are logged from the timer.
      ingestHospitalEvent(payload, { idempotencyKey: actionKey }).catch(() => {
        if (scheduled.get(actionKey) === entry) scheduled.delete(actionKey);
      });
    }, result.delayMs);
    if (entry.timer.unref) entry.timer.unref();
    scheduled.set(actionKey, entry);
    return { ...result };
  }

  return { ingestHospitalEvent, scheduleNatural, cancelAll };
}

module.exports = { createHospitalAdapter };
