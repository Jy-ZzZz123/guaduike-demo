'use strict';

const { performance } = require('node:perf_hooks');

function createTraceRecorder({ store, sse, publicData = (_family, data) => data }) {
  function begin(family, tool, input, meta = {}) {
    const trace = {
      traceId: store.makeId('trc'), tool, status: 'completed',
      startedAt: new Date().toISOString(), finishedAt: null,
      input: structuredClone(input), output: {}, error: null, events: [], familyId: family.id,
      mode: meta.mode || 'deterministic_fallback',
      engine: meta.engine || (meta.mode === 'llm_live' ? 'doubao_llm' : 'local_fallback'),
      trigger: meta.trigger || 'manual',
      guardrailPassed: meta.guardrailPassed === true,
      summary: meta.summary || '',
      reason: meta.reason || '用户显式请求；执行受约束工具。',
      steps: [], durationMs: 0, reasoningDurationMs: meta.reasoningDurationMs || 0,
    };
    const start = performance.now();
    function step(phase, details) {
      trace.steps.push({ phase, at: new Date().toISOString(), elapsedMs: Number((performance.now() - start).toFixed(3)), ...details });
    }
    step('perceive', { trigger: trace.trigger, observation: meta.observation || {} });
    step('reason_plan', { mode: trace.mode, engine: trace.engine, reason: trace.reason, strategy: meta.strategy || tool });
    function finish(output, error = null) {
      trace.output = output || {};
      trace.error = error;
      trace.status = error ? 'failed' : 'completed';
      trace.finishedAt = new Date().toISOString();
      trace.at = trace.finishedAt;
      trace.durationMs = Number((performance.now() - start).toFixed(3));
      if (!trace.summary) {
        trace.summary = error ? '处理未完成，未写入医疗结论。' : `${tool} 已完成结构化核对。`;
      }
      if (store.state.families.includes(family)) {
        let retained = trace.tool === 'generate_nav_script' ? {
          ...trace, input: { hospitalId: trace.input.hospitalId },
          output: { locationRedacted: true, snapshotRequired: true },
        } : trace;
        retained = publicData(family, retained);
        const publishExtra = meta.audience === 'family' || meta.audience === 'elder' ? { audience: meta.audience } : {};
        const event = sse.publish(family.id, 'agent.trace', retained, publishExtra);
        event.data = retained;
        family.traces ||= [];
        family.traces.push(retained);
        if (family.traces.length > 200) family.traces.splice(0, family.traces.length - 200);
        store.persist();
      }
      return trace;
    }
    return { trace, step, finish };
  }
  function receipt(family, tool, input, receipt) {
    const record = begin(family, tool, input, {
      trigger: 'elder.receipt', guardrailPassed: true,
      summary: receipt.simulated ? '模拟接听仅作链路演示，未作为老人确认。' : '已收到老人主动回执并重新验证干预状态。',
      reason: receipt.simulated ? '模拟接听仅作链路演示，不作为老人确认。' : '已收到老人主动回执；重新验证干预状态。',
    });
    record.step('act', { action: 'record_receipt' });
    record.step('verify', { receipt, verified: !receipt.simulated });
    return record.finish({ receipt, verified: !receipt.simulated });
  }
  return { begin, receipt };
}
module.exports = { createTraceRecorder };
