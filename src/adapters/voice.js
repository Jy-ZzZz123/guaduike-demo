'use strict';

const { createAudioCatalog } = require('./audio');

const SCRIPTS = Object.freeze({
  followup: '您好，这是一条复诊提醒。请核对您的复诊安排；如有疑问，请联系家人或医护人员。',
  med: '您好，这是一条用药提醒。请按已有医嘱核对用药安排，不要自行调整药物或剂量；如有疑问，请咨询医生或药师。',
  exam_ready: '您好，这是一条检查报告提醒。请和家人核对报告状态与内容，具体结果请由医生解读。',
});

function fail(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function createVoiceAdapter({ store, sse, audio = createAudioCatalog(), onReceipt, autoAnswerMs = 800 } = {}) {
  if (!store || typeof store.makeId !== 'function' || typeof store.persist !== 'function' ||
      !sse || typeof sse.publish !== 'function' || !audio || typeof audio.get !== 'function') {
    throw new TypeError('Voice adapter requires store, sse and an audio catalog.');
  }
  if (!Number.isFinite(autoAnswerMs) || autoAnswerMs < 0 || autoAnswerMs > 2147483647) {
    throw new TypeError('autoAnswerMs must be a nonnegative timer duration.');
  }
  if (onReceipt !== undefined && typeof onReceipt !== 'function') throw new TypeError('onReceipt must be a function.');
  const timers = new Map();

  function requireFamily(family) {
    if (!family || !Array.isArray(store.state.families) || !store.state.families.includes(family)) {
      throw fail(404, 'FAMILY_NOT_FOUND', '家庭不存在或已重置。');
    }
    if (!family.elder || !family.elder.id) throw fail(404, 'NOT_FOUND', '家庭中没有可接听的老人。');
  }

  function stopTimer(callId) {
    const timer = timers.get(callId);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(callId);
  }

  // JSON persistence cannot preserve shared object identities. Rejoin both views after reload.
  function syncOutbox(record) {
    if (!Array.isArray(store.state.outbox)) store.state.outbox = [];
    const index = store.state.outbox.findIndex((item) => item && item.familyId === record.familyId &&
      (item.callId === record.callId || item.id === record.callId));
    if (index < 0) store.state.outbox.push(record);
    else store.state.outbox[index] = record;
  }

  function answer(family, callId, ctx, { simulated = false } = {}) {
    requireFamily(family);
    if (typeof simulated !== 'boolean') throw fail(400, 'VALIDATION_ERROR', 'simulated 必须为布尔值。');
    if (simulated) {
      if (store.state.demoMode !== true) throw fail(403, 'NOT_AUTHORIZED', '仅演示模式允许模拟接听。');
    } else if (!ctx || ctx.kind !== 'elder' || ctx.familyId !== family.id || ctx.elderId !== family.elder.id ||
               (ctx.status !== undefined && ctx.status !== 'active')) {
      throw fail(403, 'NOT_AUTHORIZED', '仅本家庭老人可确认真实接听。');
    }
    const record = (Array.isArray(family.voiceCalls) ? family.voiceCalls : []).find((item) => item &&
      (item.callId === callId || item.id === callId) && item.familyId === family.id && item.elderId === family.elder.id);
    if (!record) throw fail(404, 'NOT_FOUND', '本家庭中不存在此来电。');

    stopTimer(record.callId);
    if (record.receipt && record.receipt.simulated === false) return record.receipt;
    if (simulated && record.demoReceipt) return record.demoReceipt;

    const receipt = {
      callId: record.callId,
      answeredAt: new Date().toISOString(),
      by: simulated ? 'demo_simulator' : 'elder',
      actorId: simulated ? 'demo_simulator' : ctx.elderId,
      source: 'agent_voice',
      templateId: record.templateId,
      ...(record.todoId !== undefined ? { todoId: record.todoId } : {}),
      simulated,
    };
    if (simulated) {
      record.status = 'demo_answered';
      record.demoAnsweredAt = receipt.answeredAt;
      record.demoReceipt = receipt;
      // Do not populate the real receipt/answeredAt fields or acknowledge any todo.
    } else {
      record.status = 'answered';
      record.answeredAt = receipt.answeredAt;
      record.receipt = receipt;
    }
    syncOutbox(record);
    try {
      sse.publish(family.id, 'voice.answered', receipt);
      if (onReceipt) onReceipt({ family, call: record, receipt, simulated });
    } finally {
      store.persist();
    }
    return receipt;
  }

  function call(family, input = {}, meta = {}) {
    requireFamily(family);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail(400, 'VALIDATION_ERROR', '来电参数必须为对象。');
    const templateId = input.templateId === undefined ? 'followup' : input.templateId;
    if (typeof templateId !== 'string' || !Object.prototype.hasOwnProperty.call(SCRIPTS, templateId)) {
      throw fail(400, 'VALIDATION_ERROR', '不支持的语音模板。');
    }
    const urgency = input.urgency === undefined ? 'normal' : input.urgency;
    if (!['normal', 'urgent'].includes(urgency)) throw fail(400, 'VALIDATION_ERROR', '不支持的提醒紧急程度。');
    if (input.script !== undefined && typeof input.script !== 'string') throw fail(400, 'VALIDATION_ERROR', 'script 必须为文本。');
    const script = input.script === undefined ? SCRIPTS[templateId] : input.script.trim();
    if (!script || script.length > 500 || /[\x00-\x1f\x7f-\x9f]/.test(script)) throw fail(400, 'VALIDATION_ERROR', 'script 须为 1–500 字符且不含控制字符。');
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) ||
        (meta.todoId !== undefined && (typeof meta.todoId !== 'string' || !meta.todoId.trim()))) {
      throw fail(400, 'VALIDATION_ERROR', '无效的关联待办。');
    }

    const callId = store.makeId('call');
    const record = {
      id: callId,
      callId,
      familyId: family.id,
      elderId: family.elder.id,
      templateId,
      script,
      urgency,
      source: 'agent_voice',
      ...(meta.todoId !== undefined ? { todoId: meta.todoId } : {}),
      status: 'ringing',
      createdAt: new Date().toISOString(),
    };
    if (!Array.isArray(family.voiceCalls)) family.voiceCalls = [];
    family.voiceCalls.push(record);
    syncOutbox(record);
    const ringtone = audio.get('ringtone');
    const speechAudio = audio.get(templateId);
    try {
      sse.publish(family.id, 'voice.incoming', {
        callId,
        familyId: family.id,
        elderId: record.elderId,
        templateId,
        script,
        urgency,
        source: 'agent_voice',
        ...(meta.todoId !== undefined ? { todoId: meta.todoId } : {}),
        ...(ringtone || { audioFile: null, audioUrl: null }),
        speechAudio,
        // Fixed recordings contain demo names/claims. Always prefer this call's safe dynamic script.
        playbackPolicy: 'dynamic_text_preferred',
        demoOnly: true,
      });
    } finally {
      store.persist();
    }

    if (autoAnswerMs > 0 && store.state.demoMode === true) {
      const timer = setTimeout(() => {
        timers.delete(callId);
        try {
          if (store.state.demoMode !== true || !store.state.families.includes(family) ||
              !family.voiceCalls.includes(record) || record.status !== 'ringing') return;
          answer(family, callId, null, { simulated: true });
        } catch (_) {
          // Reset, shutdown or a failing receipt hook must not crash the process from a timer.
        }
      }, autoAnswerMs);
      if (typeof timer.unref === 'function') timer.unref();
      timers.set(callId, timer);
    }
    return { callId, status: 'ringing', templateId };
  }

  function cancelAll() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  return { call, answer, cancelAll };
}

module.exports = { createVoiceAdapter };
