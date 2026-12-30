'use strict';

const crypto = require('node:crypto');
const v = require('../services/validation');
const medical = require('../core/security');

const METRIC_NOTES = Object.freeze({
  high: '↑ 偏高 · 请告知医生',
  low: '↓ 偏低 · 请告知医生',
  normal: '请核对原报告与参考范围',
});

function parseRange(referenceRange) {
  if (typeof referenceRange !== 'string') return null;
  const text = referenceRange.trim().replace(/,/g, '');
  let match = /(-?\d+(?:\.\d+)?)\s*(?:-|–|—|~|～|至)\s*(-?\d+(?:\.\d+)?)/.exec(text);
  if (match) return { low: Number(match[1]), high: Number(match[2]) };
  match = /(?:<|≤|<=|不高于|上限)\s*(-?\d+(?:\.\d+)?)/.exec(text);
  if (match) return { low: -Infinity, high: Number(match[1]) };
  match = /(?:>|≥|>=|不低于|下限)\s*(-?\d+(?:\.\d+)?)/.exec(text);
  if (match) return { low: Number(match[1]), high: Infinity };
  return null;
}

function annotateMetric(metric) {
  const range = parseRange(metric.referenceRange);
  let flag;
  if (range && Number.isFinite(Number(metric.value))) {
    const value = Number(metric.value);
    if (value > range.high) flag = 'high';
    else if (value < range.low) flag = 'low';
    else flag = 'normal';
  } else if (['high', 'low', 'normal'].includes(metric.flag)) {
    flag = metric.flag;
  } else if (metric.abnormal !== undefined) {
    flag = metric.abnormal === true ? 'high' : 'normal';
  } else {
    flag = 'normal';
  }
  const result = {
    name: metric.name,
    value: metric.value,
    ...(metric.unit !== undefined ? { unit: metric.unit } : {}),
    ...(metric.referenceRange !== undefined ? { referenceRange: metric.referenceRange } : {}),
    flag,
    abnormal: flag !== 'normal',
    analysisNote: METRIC_NOTES[flag],
  };
  medical.assertMedicalSafe(result.analysisNote);
  return result;
}

function createTools({ store, sse, state, voice, audio, traces, llm, daily, security }) {
  const kinds = ['request', 'exam', 'followup', 'med', 'report', 'banner'];
  const sources = ['elder', 'hospital', 'system', 'family', 'agent'];
  const visitFor = (family, input) => input.visitId ? v.find(family.visits, input.visitId, '就医记录') : null;
  const definitions = {
    push_banner: {
      validate(input, family) {
        const memberId = input.memberId === undefined ? undefined : v.id(input.memberId, 'memberId');
        if (memberId && !family.members.some(m => m.id === memberId && m.status === 'active')) v.fail(400, 'VALIDATION_ERROR', '目标成员不在当前家庭或已移除。');
        return { title: v.text(input.title, 'title'), body: v.text(input.body, 'body', 500, '', true), tone: v.choice(input.tone, ['gentle', 'urgent'], 'tone', 'gentle'), ...(memberId ? { memberId } : {}) };
      },
      execute(family, input, meta, emit) {
        const todo = meta.todoId ? v.find(family.todos, meta.todoId, '待办') : state.createTodo(family, { title: input.title, kind: 'banner' }, meta.ctx);
        const bannerId = store.makeId('bnr');
        const now = meta.now || Date.now();
        const media = audio.get(todo.kind === 'med' ? 'med' : 'followup');
        todo.reminder = { state: 'banner_sent', bannerId, sentAt: new Date(now).toISOString(), acknowledgedAt: null, callId: null, escalateAt: new Date(now + (meta.ackTimeoutMs || 900000)).toISOString() };
        todo.remindAt = null;
        emit('reminder.banner', { bannerId, todoId: todo.id, ...input, at: new Date(now).toISOString(), channel: 'sse', ...media });
        emit('todo.updated', { todoId: todo.id, title: input.title, action: 'reminded', status: todo.status, pinned: todo.pinned });
        return { bannerId, todoId: todo.id, deliveredTo: 'sse', receipt: 'pending' };
      },
      verify: (family, output) => family.todos.some(t => t.id === output.todoId && t.reminder?.bannerId === output.bannerId),
    },
    initiate_ai_voice_call: {
      validate(input) {
        return { templateId: v.choice(input.templateId, ['followup', 'med', 'exam_ready'], 'templateId', 'followup'), script: v.text(input.script, 'script', 500, '您好，家人有一条提醒，请查看手机；如有疑问，请联系家人或医生。'), urgency: v.choice(input.urgency, ['normal', 'urgent'], 'urgency', 'normal') };
      },
      execute(family, input, meta, emit) {
        const output = voice.call(family, input, { todoId: meta.todoId });
        emit.record('voice.incoming');
        const todo = meta.todoId && v.find(family.todos, meta.todoId);
        if (todo) todo.reminder = { ...todo.reminder, state: 'voice_ringing', callId: output.callId, escalatedAt: new Date(meta.now || Date.now()).toISOString() };
        return { ...output, receipt: 'pending' };
      },
      verify: (family, output) => family.voiceCalls?.some(c => (c.id || c.callId) === output.callId),
    },
    generate_dual_report: {
      validate(input, family) {
        if (!input.visitId && !input.examId) v.fail(400, 'VALIDATION_ERROR', '缺少 visitId 或 examId。');
        if (input.visitId) visitFor(family, input);
        if (input.examId) v.find(family.exams, input.examId, '检查单');
        return { ...(input.visitId ? { visitId: input.visitId } : {}), ...(input.examId ? { examId: input.examId } : {}), source: v.choice(input.source, ['hospital'], 'source', 'hospital') };
      },
      execute(family, input, meta, emit) {
        const visit = visitFor(family, input);
        const exams = family.exams.filter(e => (input.examId ? e.id === input.examId : e.visitId === visit?.id) && e.result.status === 'ready' && e.result.source === 'hospital');
        if (!exams.length && visit?.status !== 'finished') v.fail(400, 'VALIDATION_ERROR', '尚无医院结果，不生成医疗结论。');
        const authorized = family.requests.find(r => r.authorization?.status === 'granted' && Date.parse(r.authorization.expiresAt) > Date.now());
        const consent = authorized?.authorization;
        const history = consent?.fields?.includes('medicalHistory') ? consent.sharedDetails?.medicalHistory || [] : [];
        const abnormalities = exams.flatMap(e => (e.result.abnormal || []).map(name => ({ name, severity: 'review', color: 'red', source: 'hospital', examId: e.id })));
        const metrics = exams.flatMap(e => (e.result.metrics || []).map(metric => ({ ...metric, color: metric.abnormal ? 'red' : 'default', source: 'hospital', examId: e.id })));
        const summary = exams.map(e => e.result.summary).filter(Boolean).join('；');
        const riskSummary = abnormalities.length || metrics.some(m => m.abnormal)
          ? '医院标记了需核对的指标，请家属核对原报告并向医生确认；用药与后续安排以医生交代为准。'
          : '请家属核对医院原报告；是否需要进一步检查请向医生确认。';
        const elderText = exams.length ? '您的检查报告已经发给家人了，不用自己记住数字。请让家人陪您向医生问清下一步安排；不舒服时及时找医护人员。' : '这次看诊结束了，家人会帮您核对医生交代的事情。用药和复诊时间，请按医生确认的安排来。';
        const reportId = store.makeId('rpt');
        const report = {
          reportId, visitId: visit?.id || exams[0]?.visitId || null,
          createdAt: new Date().toISOString(), demoOnly: store.state.demoMode,
          dual: { elder: elderText, family: `${summary || '医院已确认就医结束。'} ${riskSummary}` },
          elder: { script: elderText, ...audio.get(exams.length ? 'exam' : 'followup') },
          family: { abnormalities, metrics, riskSummary, medicalHistory: structuredClone(history), historyAvailable: !!history.length, historyNote: history.length ? '结合已授权病史，请向医生核对相关指标。' : '未提供已授权基础病史，不推测基础疾病。', diagnosis: visit?.diagnosis || null, prescriptions: visit?.prescriptions || [], disclaimer: '\u6f14\u793a\u6570\u636e\uff1b\u4ec5\u4f9b\u6838\u5bf9\u53c2\u8003\uff0c\u4e0d\u6784\u6210\u533b\u7597\u7ed3\u8bba\u6216\u5904\u65b9\u3002' },
        };
        family.reports ||= [];
        family.reports.unshift(report);
        const todo = state.createTodo(family, { title: '医院报告已同步，请家属核对并向医生确认', kind: 'report', reportId, visitId: report.visitId, pinned: true }, meta.ctx);
        emit('todo.updated', { todoId: todo.id, title: todo.title, status: todo.status, pinned: true, action: 'report_generated', reportId });
        return report;
      },
      verify: (family, output) => family.reports?.some(r => r.reportId === output.reportId),
    },
    create_pinned_todo: {
      validate(input) {
        return { title: v.text(input.title, 'title'), kind: v.choice(input.kind, kinds, 'kind', 'followup'), source: v.choice(input.source, sources, 'source', 'agent'), dueAt: v.date(input.dueAt, 'dueAt'), remindAt: v.date(input.remindAt, 'remindAt') };
      },
      execute(family, input, meta, emit) {
        const todo = state.createTodo(family, { ...input, pinned: true, visitId: meta.visitId, examId: meta.examId, purpose: meta.purpose }, meta.ctx);
        emit('todo.updated', { todoId: todo.id, title: todo.title, action: 'created', status: todo.status, pinned: true });
        return { todoId: todo.id, title: todo.title, pinned: true };
      },
      verify: (family, output) => family.todos.some(t => t.id === output.todoId && t.pinned),
    },
    generate_nav_script: {
      validate(input) {
        const hospitalId = input.hospitalId === undefined ? store.state.hospital.id : v.id(input.hospitalId, 'hospitalId');
        if (hospitalId !== store.state.hospital.id) v.fail(404, 'NOT_FOUND', '院区不存在。');
        return { from: v.text(input.from, 'from', 120, '一楼大厅'), to: v.text(input.to, 'to', 120, '导医台'), hospitalId };
      },
      execute(family, input) {
        const hospital = store.state.hospital;
        const floor = hospital.floors.find(f => input.to.includes(f.name));
        const origin = hospital.floors.find(f => input.from.includes(f.name));
        const script = [
          `您现在的位置提示为${input.from}，室内定位可能有误差，请先看看身边的楼层标识。`,
          floor && floor.id !== origin?.id ? `请按院内标识找到电梯，前往${floor.name}；走不稳时请让家人或导医陪同。` : `请先找到身边的导医台，说明您要去${input.to}。`,
          `到达后看科室指示牌，向导医确认${input.to}的位置，不确定时不要独自找路。`,
        ];
        return { hospitalName: hospital.name, from: input.from, to: input.to, script, requiresSignageConfirmation: true };
      },
      verify: (_family, output) => Array.isArray(output.script) && output.script.length > 0,
    },
    create_overdue_followup: {
      validate(input, family) {
        visitFor(family, { visitId: v.id(input.visitId, 'visitId') });
        return { visitId: input.visitId, reason: v.text(input.reason, 'reason', 100, '就医结束超时未出结果') };
      },
      execute(family, input, meta, emit) {
        const visit = visitFor(family, input);
        const pending = family.exams.filter(e => e.visitId === visit.id && e.result.status !== 'ready');
        if (visit.status !== 'finished' || (!pending.length && family.exams.some(e => e.visitId === visit.id))) v.fail(400, 'VALIDATION_ERROR', '当前就医没有需催办的缺失结果。');
        const todo = state.createTodo(family, { title: `报告催办：${input.reason}`, kind: 'followup', pinned: true, visitId: visit.id, purpose: 'overdue_report' }, meta.ctx);
        visit.overdueFollowupId = todo.id;
        emit('todo.updated', { todoId: todo.id, title: todo.title, action: 'overdue', status: todo.status, pinned: true });
        return { todoId: todo.id, visitId: visit.id, reason: input.reason };
      },
      verify: (family, output) => family.todos.some(t => t.id === output.todoId && t.visitId === output.visitId),
    },

    recognize_med_sheet: {
      async validate(input) {
        const captureMode = v.choice(input.captureMode, ['camera', 'album'], 'captureMode');
        const sampleId = input.sampleId === undefined ? null : v.choice(input.sampleId, ['sample_amlodipine', 'sample_metformin'], 'sampleId');
        const imageBase64 = input.imageBase64 === undefined ? null : input.imageBase64;
        if (!sampleId && !imageBase64) v.fail(400, 'VALIDATION_ERROR', '请提供 imageBase64 或 sampleId。');
        if (sampleId && imageBase64) v.fail(400, 'VALIDATION_ERROR', 'sampleId 与 imageBase64 只能二选一。');
        if (imageBase64 !== null) {
          if (typeof imageBase64 !== 'string' || imageBase64.length > 7 * 1024 * 1024 ||
              !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(imageBase64)) {
            v.fail(400, 'VALIDATION_ERROR', '图片 Base64 格式或大小不合法。');
          }
          const bytes = Buffer.from(imageBase64, 'base64');
          const magic = medical.detectImageMagic(bytes);
          if (!magic || !['image/png', 'image/jpeg'].includes(magic.mime)) {
            v.fail(415, 'INVALID_IMAGE', '仅接受真实 PNG/JPEG 药盒或处方照片。');
          }
        }
        return { captureMode, sampleId, imageBase64 };
      },
      async execute(family, input, meta, emit) {
        const samples = {
          sample_amlodipine: { drugName: '氨氯地平片', form: '片剂' },
          sample_metformin: { drugName: '二甲双胍片', form: '片剂' },
        };
        const fallback = {
          medicines: [input.sampleId ? samples[input.sampleId] : { drugName: null, form: null }],
          note: '请家属对照原件逐项核对；用法、数量和开始日期未填写，不计算天数。',
        };
        let generation;
        if (input.sampleId) {
          generation = { output: fallback, mode: 'deterministic_fallback', engine: 'local_fallback', reason: 'demo_sample' };
        } else {
          generation = await llm.completeJson({
            capability: 'recognize_med_sheet',
            system: '你是用药清单录入助手。只转录图片中可辨认的药品名称和剂型，不推测剂量、天数或疾病。无法辨认时返回 null。',
            payload: { captureMode: input.captureMode },
            image: `data:image/${input.imageBase64.startsWith('/9j/') ? 'jpeg' : 'png'};base64,${input.imageBase64}`,
            fallback,
            vision: true,
            validate(parsed) {
              if (!parsed || !Array.isArray(parsed.medicines) || parsed.medicines.length > 20) throw new Error('invalid_model_json');
              return {
                medicines: parsed.medicines.slice(0, 20).map(item => ({
                  drugName: item && typeof item.drugName === 'string' ? item.drugName.slice(0, 120) : null,
                  form: item && typeof item.form === 'string' ? item.form.slice(0, 40) : null,
                })).filter(item => item.drugName),
                note: fallback.note,
              };
            },
          });
        }
        const output = { captureMode: input.captureMode, sampleId: input.sampleId, engine: generation.engine, drafts: [] };
        const medicines = generation.output.medicines.length ? generation.output.medicines : fallback.medicines;
        const drafts = medicines.slice(0, 20).map(recognized => {
          const drugName = recognized.drugName ? v.text(recognized.drugName, 'drugName', 120) : '待核对药品';
          const form = recognized.form ? v.text(recognized.form, 'form', 40) : null;
          medical.assertMedicalSafe(`${drugName} ${form || ''}`);
          const at = new Date().toISOString();
          const med = {
            id: store.makeId('med'), drugName, form, perDose: null, freqPerDay: null,
            timing: null, boxCount: null, perBox: null, startDate: null,
            source: 'family', filledBy: meta.ctx.memberId || 'family', filledAt: at,
            confirmedAt: null, status: 'pending', history: [], updatedAt: at,
            recognition: { captureMode: input.captureMode, sampleId: input.sampleId, engine: generation.engine, verified: false },
          };
          med.history.push({ at, field: 'recognition', from: null, to: `pending:${input.captureMode}`, by: med.filledBy });
          return med;
        });
        family.meds ||= [];
        for (const med of drafts) {
          family.meds.push(med);
          daily.fact(family, 'fill', '家属拍照或相册识别了用药清单，生成待核对草稿。', med.filledAt, med.id);
          emit('todo.updated', { resource: 'meds', action: 'created', ref: med.id, snapshotRequired: true, status: med.status });
          const bannerText = '收到一张用药清单照片。请家属先核对药名和用法；未填清楚的内容不会计算还能吃几天。';
          sse.publish(family.id, 'reminder.banner', {
            bannerId: store.makeId('bnr'), medId: med.id, title: '用药清单待家人核对', text: bannerText,
            at: med.filledAt, channel: 'elder_banner', ...audio.get('med'),
          }, { audience: 'elder' });
          output.drafts.push(daily.projectMed ? daily.projectMed(med, Date.now()) : med);
        }
        output.summary = `已生成 ${output.drafts.length} 张待核对用药卡，未猜测用量或天数。`;
        output.guardrailPassed = true;
        meta.mode = generation.mode;
        meta.engine = generation.engine;
        meta.reason = generation.reason || 'structured_vision_validated';
        meta.summary = output.summary;
        meta.guardrailPassed = true;
        return output;
      },
      verify: (family, output) => output.drafts.length > 0 && output.drafts.every(draft => family.meds.some(med => med.id === draft.id && med.status === 'pending' && med.startDate === null && med.confirmedAt === null)),
    },

    annotate_exam_metrics: {
      async validate(input, family) {
        const examId = v.id(input.examId, 'examId');
        const exam = v.find(family.exams, examId, '检查单');
        const metrics = input.metrics === undefined ? exam.result?.metrics : input.metrics;
        if (!Array.isArray(metrics) || metrics.length > 100) v.fail(400, 'VALIDATION_ERROR', '检验项必须为不超过 100 项的数组。');
        return {
          examId,
          metrics: metrics.map(metric => {
            const item = v.object(metric, 'metric');
            const name = v.text(item.name, 'name', 120);
            if (!['number', 'string'].includes(typeof item.value) || (typeof item.value === 'string' && !item.value.trim())) {
              v.fail(400, 'VALIDATION_ERROR', '检验值不能为空。');
            }
            return {
              name,
              value: typeof item.value === 'number' ? item.value : item.value.trim().slice(0, 256),
              ...(item.unit === undefined ? {} : { unit: v.text(item.unit, 'unit', 80) }),
              ...(item.referenceRange === undefined ? {} : { referenceRange: v.text(item.referenceRange, 'referenceRange', 256) }),
              ...(item.flag === undefined ? {} : { flag: v.choice(item.flag, ['high', 'low', 'normal'], 'flag') }),
              ...(item.abnormal === undefined ? {} : { abnormal: item.abnormal }),
            };
          }),
        };
      },
      async execute(family, input, meta) {
        const exam = v.find(family.exams, input.examId, '检查单');
        const deterministic = input.metrics.map(annotateMetric);
        const generation = await llm.completeJson({
          capability: 'annotate_exam_metrics',
          system: '你是检验单客观整理器。只能按数值和参考范围标注 high/low/normal，不得推断疾病或给出用药建议。无法判断时使用 normal 并保留“请核对原报告”。',
          payload: { metrics: input.metrics },
          fallback: { metrics: deterministic },
          validate(parsed) {
            if (!parsed || !Array.isArray(parsed.metrics) || parsed.metrics.length !== input.metrics.length) throw new Error('invalid_model_json');
            const byName = new Map();
            for (const item of parsed.metrics) {
              if (!item || typeof item.name !== 'string' || !['high', 'low', 'normal'].includes(item.flag)) throw new Error('invalid_model_json');
              byName.set(item.name, item.flag);
            }
            // Reference-range arithmetic is authoritative over model classifications.
            return { metrics: deterministic.map(metric => ({ ...metric, flag: metric.flag, modelFlag: byName.get(metric.name) || undefined })) };
          },
        });
        const metrics = generation.output.metrics.map(metric => {
          const safe = annotateMetric(metric);
          medical.assertMedicalSafe(JSON.stringify(safe));
          return safe;
        });
        exam.result ||= { status: 'ready', abnormal: [] };
        exam.result.metrics = metrics;
        exam.result.abnormal = metrics.filter(metric => metric.flag !== 'normal').map(metric => metric.name);
        exam.result.annotatedAt = new Date().toISOString();
        meta.mode = generation.mode;
        meta.engine = generation.engine;
        meta.reason = generation.reason || 'reference_range_checked';
        meta.summary = `已客观标注 ${metrics.length} 项检验指标。`;
        meta.guardrailPassed = true;
        return { examId: exam.id, metrics, engine: generation.engine, guardrailPassed: true };
      },
      verify: (family, output) => {
        const exam = family.exams.find(item => item.id === output.examId);
        return !!exam && exam.result.metrics.length === output.metrics.length && exam.result.metrics.every((metric, i) => metric.flag === output.metrics[i].flag);
      },
    },
  };

  const inflight = new Map();
  async function run(family, ctx, tool, rawInput = {}, meta = {}) {
    const definition = Object.hasOwn(definitions, tool) && definitions[tool];
    if (definition && meta.idempotencyKey) {
      const rawHash = crypto.createHash('sha256').update(v.stable({ tool, rawInput })).digest('hex');
      const inflightKey = `${family.id}:${meta.idempotencyKey}`;
      const pending = inflight.get(inflightKey);
      if (pending) {
        if (pending.rawHash !== rawHash) v.fail(409, 'IDEMPOTENCY_CONFLICT', '相同幂等键但工具入参不同。');
        return pending.promise;
      }
      const promise = execute(family, ctx, tool, rawInput, meta);
      inflight.set(inflightKey, { rawHash, promise });
      try { return await promise; } finally { if (inflight.get(inflightKey)?.promise === promise) inflight.delete(inflightKey); }
    }
    return execute(family, ctx, tool, rawInput, meta);
  }

  async function execute(family, ctx, tool, rawInput, meta) {
    const recorder = traces.begin(family, tool, {}, meta);
    const { trace } = recorder;
    try {
      const definition = Object.hasOwn(definitions, tool) && definitions[tool];
      if (!definition) v.fail(400, 'UNKNOWN_TOOL', '未识别的 Agent 工具。');
      const input = await definition.validate(v.object(rawInput), family);
      trace.input = structuredClone(input);
      if (trace.input.imageBase64) trace.input.imageBase64 = '[image omitted]';
      const hash = crypto.createHash('sha256').update(v.stable({ tool, input })).digest('hex');
      const reportVersion = tool === 'generate_dual_report' ? v.stable({
        visit: family.visits.find(visit => visit.id === input.visitId),
        exams: family.exams.filter(exam => input.examId ? exam.id === input.examId : exam.visitId === input.visitId).map(exam => ({ id: exam.id, result: exam.result })),
        authorization: family.requests.map(request => ({ value: request.authorization, active: request.authorization?.status === 'granted' && Date.parse(request.authorization.expiresAt) > Date.now() })),
      }) : '';
      const key = crypto.createHash('sha256').update(`${tool}:${meta.idempotencyKey || hash + reportVersion}`).digest('hex');
      family.toolExecutions ||= {};
      const prior = family.toolExecutions[key];
      if (prior && Date.now() - prior.at < 86400000) {
        if (prior.hash !== hash) v.fail(409, 'IDEMPOTENCY_CONFLICT', '相同幂等键但工具入参不同。');
        recorder.step('act', { validated: true, idempotent: true });
        recorder.step('verify', { verified: true, replayed: true, originalTraceId: prior.traceId });
        return recorder.finish({ ...state.publicData(family, prior.output), replayed: true });
      }
      const emit = (type, data) => { trace.events.push(type); return sse.publish(family.id, type, data); };
      emit.record = type => trace.events.push(type);
      recorder.step('act', { tool, validated: true, idempotent: false });
      const executionMeta = { ...meta, ctx, trace };
      const output = await definition.execute(family, input, executionMeta, emit);
      trace.mode = executionMeta.mode || trace.mode;
      trace.engine = executionMeta.engine || (trace.mode === 'llm_live' ? 'doubao_llm' : 'local_fallback');
      trace.trigger = executionMeta.trigger || trace.trigger;
      trace.guardrailPassed = executionMeta.guardrailPassed === true || trace.guardrailPassed;
      trace.reason = executionMeta.reason || trace.reason;
      if (executionMeta.summary) trace.summary = executionMeta.summary;
      const verified = definition.verify(family, output);
      recorder.step('verify', { verified, receipt: output.receipt || 'not_required', evidence: verified ? 'persisted_resource' : 'missing_resource' });
      if (!verified) v.fail(400, 'TOOL_ERROR', '执行回执校验失败。');
      if (tool !== 'generate_nav_script') family.toolExecutions[key] = { at: Date.now(), hash, output: structuredClone(output), traceId: trace.traceId };
      for (const [entryKey, entry] of Object.entries(family.toolExecutions)) if (Date.now() - entry.at >= 86400000) delete family.toolExecutions[entryKey];
      return recorder.finish(output);
    } catch (error) {
      recorder.step('verify', { verified: false, category: error.code || 'TOOL_ERROR' });
      const trace = recorder.finish({}, { code: error.code === 'UNKNOWN_TOOL' ? 'UNKNOWN_TOOL' : 'TOOL_ERROR', category: error.code || 'TOOL_ERROR', message: error.status ? error.message : '工具执行失败，请重试。' });
      if (meta.detailedErrors && error.status && error.code && error.code !== 'TOOL_ERROR') {
        const routed = Object.assign(new Error(error.message), { status: error.status, code: error.code, details: trace });
        throw routed;
      }
      return trace;
    }
  }
  return { run, names: Object.keys(definitions), annotateMetric };
}
module.exports = { createTools, annotateMetric, parseRange, METRIC_NOTES };
