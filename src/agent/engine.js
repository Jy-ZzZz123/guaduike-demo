'use strict';

const { createLlmAdapter } = require('../adapters/llm');
const { createVoiceAdapter } = require('../adapters/voice');
const { createTraceRecorder } = require('./trace');
const { createTools } = require('./tools');
const defaultSecurity = require('../core/security');
const v = require('../services/validation');

const CHAT_DISCLAIMER = '仅作健康科普与就医参考，不替代医生面诊';
const CHAT_ACTION_TYPES = ['open_booking', 'open_meds_ocr', 'open_exams', 'open_route'];
const ELDER_COUNTDOWN_RE = /(?:剩余|还有)\s*\d+\s*天|断药|库存/;

function trimTts(text, max = 120) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const sliced = clean.slice(0, max);
  const lastPunct = Math.max(sliced.lastIndexOf('。'), sliced.lastIndexOf('；'), sliced.lastIndexOf('！'));
  return lastPunct >= 24 ? sliced.slice(0, lastPunct + 1) : `${sliced.slice(0, max - 1)}。`;
}

function classifyChatIntent(message) {
  const isEmergency = /胸痛|剧烈胸闷|呼吸困难|喘不上气|意识不清|晕倒|大出血|口齿不清|抽搐|昏迷|偏瘫/.test(message);
  const isProductGuide = /怎么用|怎么操作|如何使用|不会用|在哪里|点哪里|功能介绍|使用指南|怎么挂号|怎么识药|怎么拍药|怎么问路|怎么看检查|怎么打电话/.test(message);
  const isRoute = /问路|怎么走|路线|几楼|科室在哪|导航|迷路|到院/.test(message);
  const isBooking = /挂号|预约|复诊|看病|去医院|社区医院|附近医院|哪个医院|门诊|首诊|复查/.test(message);
  const isMeds = /吃药|用药|药盒|处方|识药|拍照|相册|氨氯地平|二甲双胍|他汀|续方|剩几天|药/.test(message);
  const isExam = /检查|化验|血常规|指标|偏高|偏低|报告|检验单/.test(message);
  const intent = isEmergency ? 'emergency_guide'
    : isRoute ? 'route_guide'
    : isProductGuide ? 'product_guide'
    : isExam ? 'exam_explain'
    : isBooking ? 'booking_assist'
    : isMeds ? 'meds_assist'
    : 'health_education';
  return { intent, isEmergency, isProductGuide, isRoute, isBooking, isMeds, isExam };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function createAgent({ store, sse, state, audio, daily, security = defaultSecurity, location, routeService, config = {}, llm = createLlmAdapter() }) {
  const traces = createTraceRecorder({ store, sse, publicData: state.publicData });
  const positive = (value, fallback) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
  const ackTimeoutMs = store.state.schedulerMode === 'production' ? 900000 : positive(config.ackTimeoutMs || process.env.AGENT_ACK_TIMEOUT_MS, 10000);
  const reportTimeoutMs = store.state.schedulerMode === 'production' ? 86400000 : positive(config.reportTimeoutMs || process.env.AGENT_REPORT_TIMEOUT_MS, 86400000);
  const inflight = new Map();
  let generation = 0;
  const voice = createVoiceAdapter({ store, sse, audio, onReceipt({ family, call, receipt, simulated }) {
    if (!simulated && call.todoId) {
      const todo = family.todos.find(t => t.id === call.todoId);
      if (todo?.reminder) todo.reminder = { ...todo.reminder, state: 'voice_answered', answeredAt: receipt.answeredAt };
    }
    traces.receipt(family, 'initiate_ai_voice_call', { callId: call.callId || call.id }, receipt);
  } });
  const tools = createTools({ store, sse, state, voice, audio, traces, llm, daily, security });
  const systemCtx = { name: 'agent', kind: 'agent' };
  const rules = [
    {
      id: 'gentle_first', trigger: 'reminder.due',
      eligible: ({ todo, now }) => todo?.status === 'pending' && !!todo.remindAt && Date.parse(todo.remindAt) <= now,
      plans: ({ todo }) => [{ id: 'banner', tool: 'push_banner', input: { title: todo.title, body: '请查看提醒，点“知道了”让家人放心。', tone: 'gentle' }, reason: '提醒时间已到，先用低打扰横幅并等待老人主动回执。' }],
    },
    {
      id: 'unacknowledged_escalation', trigger: 'reminder.overdue',
      eligible: ({ todo, now }) => todo?.status === 'pending' && todo.pinned && todo.reminder?.state === 'banner_sent' && !todo.reminder.acknowledgedAt && Date.parse(todo.reminder.escalateAt) <= now,
      plans: ({ todo }) => [{ id: 'voice', tool: 'initiate_ai_voice_call', input: { templateId: todo.kind === 'med' ? 'med' : 'followup', script: `您好，家人提醒您：${todo.title}。看到了请点“知道了”；有疑问请联系家人。`, urgency: 'normal' }, reason: `横幅等待窗口内未收到“知道了”回执；待办仍置顶且未完成，自主升级为 AI 来电（演示为模拟外呼）。` }],
    },
    {
      id: 'hospital_translation', trigger: 'hospital.exam_reported', eligible: () => true,
      plans: ({ event, visit }) => [
        { id: 'dual_report', tool: 'generate_dual_report', input: { ...(event.visitId ? { visitId: event.visitId } : {}), examId: event.examId, source: 'hospital' }, reason: '医院报告已入库，分别生成家属核对卡和老人低焦虑说明；不从图片识别医疗内容。' },
        { id: 'review_report', tool: 'create_pinned_todo', input: { title: '带医院报告向医生确认复诊及用药安排', kind: 'followup', source: 'agent' }, purpose: 'review_report', reason: '将结果核对拆解为可执行待办；未获得医嘱时不自行安排药物。' },
        ...(visit?.prescriptions || []).map((prescription, i) => ({ id: `med_${i}`, tool: 'create_pinned_todo', input: { title: `核对医院用药交代：${prescription}`.slice(0, 120), kind: 'med', source: 'hospital' }, purpose: `med_${i}`, reason: '仅转录医院已经提供的用药交代，由家属核对，不生成新处方。' })),
      ],
    },
    {
      id: 'visit_translation', trigger: 'hospital.visit_finished', eligible: ({ visit }) => visit?.status === 'finished',
      plans: ({ visit }) => [
        { id: 'dual_report', tool: 'generate_dual_report', input: { visitId: visit.id, source: 'hospital' }, reason: '医院确认就医完成；结合已授权基础病史，形成双视角核对材料。' },
        { id: 'followup', tool: 'create_pinned_todo', input: { title: visit.nextVisit ? `按医院交代复诊：${visit.nextVisit}`.slice(0, 120) : '向医生确认是否需要复诊及具体时间', kind: 'followup', source: 'hospital', dueAt: visit.nextVisitAt || null }, purpose: 'followup', reason: '将医院后续安排拆为置顶待办；没有时间则留待家属核对，不编造预约。' },
        ...(visit.prescriptions || []).map((prescription, i) => ({ id: `med_${i}`, tool: 'create_pinned_todo', input: { title: `核对医院用药交代：${prescription}`.slice(0, 120), kind: 'med', source: 'hospital' }, purpose: `med_${i}`, reason: '提取医院已有用药交代，仅提醒核对，不改变剂量。' })),
      ],
    },
    {
      id: 'missing_result_followup', trigger: 'report.overdue',
      eligible: ({ family, visit, now }) => visit?.status === 'finished' && visit.source !== 'demo_first_visit' && !visit.overdueFollowupId && now - Date.parse(visit.finishedAt) >= reportTimeoutMs && (!family.exams.some(e => e.visitId === visit.id) || family.exams.some(e => e.visitId === visit.id && e.result.status !== 'ready')),
      plans: ({ visit }) => [{ id: 'overdue', tool: 'create_overdue_followup', input: { visitId: visit.id, reason: '就医结束后仍缺检查结果，请联系医院核对' }, reason: '持续监测发现结果等待窗口已过；仍有缺失报告，主动生成家属催办任务。' }],
    },
    {
      id: 'indoor_navigation', trigger: 'location.updated',
      eligible: ({ family, now }) => family.locationShare?.active && Date.parse(family.locationShare.expiresAt) > now && family.locationShare.last?.geofence === 'in_hospital',
      plans: ({ family, visit }) => {
        const hospital = store.state.hospital;
        const targetFloor = hospital.floors.find(f => f.zone === (visit?.status === 'finished' ? 'lobby' : 'outpatient'));
        return [{ id: 'navigation', tool: 'generate_nav_script', input: { from: family.locationShare.last.floor || '院内导医台', to: `${targetFloor?.name || '导医台'}${visit?.status !== 'finished' ? ` ${visit?.dept || '导医台'}` : ''}`, hospitalId: hospital.id }, reason: '围栏提示已到院，结合当前就医目标生成分步话术；GPS不能证明准确楼层，要求现场标识确认。' }];
      },
    },
  ];

  function handle(family, event) {
    const identity = `${family.id}:${event.type}:${event.todoId || event.examId || event.visitId || 'location'}:${event.version || ''}`;
    const existing = inflight.get(identity);
    if (existing && existing.family === family) return existing.promise;
    const promise = execute(family, event).finally(() => { if (inflight.get(identity)?.promise === promise) inflight.delete(identity); });
    inflight.set(identity, { family, promise });
    return promise;
  }
  async function execute(family, event) {
    const epoch = generation;
    const now = event.at || Date.now();
    const todo = family.todos.find(t => t.id === event.todoId);
    const visit = event.visitId ? family.visits.find(v => v.id === event.visitId) : event.type === 'location.updated' ? family.visits[0] : null;
    const perceived = { family, event, todo, visit, now };
    const applicable = rules.filter(rule => rule.trigger === event.type && rule.eligible(perceived));
    const results = [];
    for (const rule of applicable) {
      const remaining = rule.plans({ ...perceived, todo: todo ? { ...todo, title: state.todoTitle(family, todo) } : todo });
      const observation = { trigger: event.type.replace(/\./g, '_'), pinned: !!todo?.pinned, acknowledgement: todo?.reminder?.state || 'none', hasHospitalResult: family.exams.some(e => e.result.status === 'ready'), pendingActions: remaining.length };
      while (remaining.length && epoch === generation && store.state.families.includes(family)) {
        const decision = await llm.reason({ observation, candidates: remaining, fallback: remaining[0] });
        if (epoch !== generation || !store.state.families.includes(family)) break;
        // 外部推理期间到达的回执或撤回的位置授权优先于旧策略。
        if (!rule.eligible({ ...perceived, now: Math.max(now, Date.now()) })) break;
        const index = remaining.findIndex(p => p.id === decision.plan.id);
        const plan = remaining.splice(index < 0 ? 0 : index, 1)[0];
        const resourceVersion = event.version || event.examId && family.exams.find(e => e.id === event.examId)?.result.reportedAt || visit?.finishedAt || todo?.remindAt || todo?.reminder?.sentAt || now;
        const idempotencyKey = `${event.type}:${event.todoId || event.examId || event.visitId || 'location'}:${resourceVersion}:${plan.id}`;
        const result = await tools.run(family, systemCtx, plan.tool, plan.input, {
          mode: decision.mode, reasoningDurationMs: decision.durationMs, reason: `${plan.reason} 推理来源：${decision.reason || 'validated_llm_selection'}。`, observation,
          trigger: event.type, strategy: rule.id, now, ackTimeoutMs, todoId: event.todoId, visitId: visit?.id, examId: event.examId, purpose: plan.purpose, idempotencyKey, guardrailPassed: true, summary: plan.reason,
        });
        results.push(result);
        if (result.status !== 'completed') break;
        if (plan.tool === 'generate_nav_script') family.navigation = result.output;
        if (plan.tool === 'create_overdue_followup') {
          results.push(await tools.run(family, systemCtx, 'push_banner', { title: '检查结果还未齐，请家属联系医院核对', tone: 'gentle' }, { todoId: result.output.todoId, now, ackTimeoutMs, idempotencyKey: `${idempotencyKey}:banner`, trigger: event.type, guardrailPassed: true, reason: '催办任务已落盘，发送家属提醒并等待回执。' }));
        }
      }
    }
    if (epoch === generation && store.state.families.includes(family)) store.persist();
    return results;
  }
  function acknowledge(family, todoId, ctx) {
    if (ctx.kind !== 'elder') v.fail(403, 'NOT_AUTHORIZED', '仅老人端可提交“知道了”回执。');
    const todo = v.find(family.todos, todoId, '待办');
    if (!todo.reminder) v.fail(409, 'VALIDATION_ERROR', '该待办尚未发出提醒。');
    if (todo.reminder.acknowledgedAt) return { todo, replayed: true };
    const receipt = { todoId: todo.id, acknowledgedAt: new Date().toISOString(), by: 'elder', actorId: ctx.elderId, simulated: false };
    todo.reminder = { ...todo.reminder, state: 'acknowledged', acknowledgedAt: receipt.acknowledgedAt };
    state.emitTodo(family, todo, 'acknowledged');
    state.audit(family, ctx, 'reminder.acknowledge', todo.id);
    traces.receipt(family, 'push_banner', { todoId: todo.id }, receipt);
    store.persist();
    return { todo, receipt };
  }
  function buildChatFallback({ role, flags, recommendedHospitals, routeGuide, nextVisit, elderMeds, familyMeds, dueMeds, latestExam, visitType }) {
    const topHospital = recommendedHospitals[0] || null;
    const visitDateLabel = nextVisit?.at ? new Date(Date.parse(nextVisit.at) + 8 * 3600000).toISOString().slice(0, 10) : null;
    const actions = [];
    let replyText = '';
    let ttsText = '';
    let hospitals = [];

    if (role === 'elder') {
      if (flags.isEmergency) {
        hospitals = recommendedHospitals.slice(0, 2);
        replyText = '出现胸痛或呼吸困难等急症，请立即拨打 120 或请家人送急诊。不要等待智能助手回复。';
        ttsText = '请注意，遇到急症请立即拨打120，或马上去急诊。不要等回复。';
      } else if (flags.isRoute) {
        hospitals = recommendedHospitals.slice(0, 2);
        replyText = routeGuide ? routeGuide.routeText : '请先在医院一楼导医台说明想去的科室，按现场指示牌前行。';
        ttsText = trimTts(replyText, 120);
        if (routeGuide) {
          actions.push({
            type: 'open_route',
            label: '查看路线指引',
            payload: { hospital: routeGuide.hospital, department: routeGuide.department, floor: routeGuide.floor },
          });
        }
      } else if (flags.isProductGuide) {
        replyText = '找家人请连点三次打电话按钮。看路线请点问路按钮。核对用药请点听一遍。平时平安可以点报平安。';
        ttsText = '找家人连点三次打电话。看路线点问路。核对用药点听一遍。';
      } else if (flags.isBooking) {
        hospitals = recommendedHospitals.slice(0, 2);
        const hText = topHospital ? `离您最近的社区医院是${topHospital.name}，大约${topHospital.distanceKm}公里。` : '';
        const vText = nextVisit ? `下次复诊在${nextVisit.dept || '全科门诊'}${nextVisit.floor ? `，${nextVisit.floor}` : ''}。` : '';
        replyText = `${hText}${vText}去医院请让家人帮忙预约，带上医保卡和药盒。`;
        ttsText = trimTts(replyText, 110);
      } else if (flags.isMeds) {
        const names = elderMeds.slice(0, 2).map(m => m.drugName).join('、');
        replyText = names
          ? `您现在的用药卡里有${names}。请按药盒和医生交代核对，不清楚就问家人。`
          : '用药请按药盒和医生交代核对，不清楚就点打电话找家人。';
        ttsText = trimTts(replyText, 100);
      } else if (flags.isExam) {
        replyText = '检查单结果已经同步给家人看啦。您不用自己记数字，请家人陪您问医生就好。';
        ttsText = '检查单已经发给家人看啦，您不用操心，让家人陪您问医生就好。';
      } else {
        replyText = '您好，我是挂对科暖心助手。身体不舒服请及时告诉家人或去社区医院看看。平时多喝温水，按时作息。';
        ttsText = '您好，我是挂对科暖心助手。不舒服请告诉家人，平时多喝温水注意休息。';
      }
      return { replyText, ttsText, recommendedHospitals: hospitals, actions };
    }

    // Family role fallback with executable actions and context-rich objective guidance.
    const pushBooking = () => actions.push({
      type: 'open_booking',
      label: '去模拟挂号',
      payload: {
        hospitalName: topHospital?.name || routeGuide?.hospital || store.state.hospital?.name || '演示医院（无锡新吴示范院区）',
        dept: nextVisit?.dept || '全科医学',
        visitType,
      },
    });
    const pushRoute = () => actions.push({
      type: 'open_route',
      label: '查看院内路线',
      payload: {
        hospital: routeGuide?.hospital || topHospital?.name || store.state.hospital?.name || '演示医院（无锡新吴示范院区）',
        department: routeGuide?.department || '全科医学',
        floor: routeGuide?.floor || '1楼',
      },
    });
    const pushMedsOcr = () => actions.push({
      type: 'open_meds_ocr',
      label: '拍照/相册识药',
      payload: { captureMode: 'camera' },
    });
    const pushExams = () => actions.push({
      type: 'open_exams',
      label: '查看检查单标注',
      payload: { examId: latestExam?.id || null },
    });

    if (flags.isEmergency) {
      hospitals = recommendedHospitals.slice(0, 3);
      replyText = `出现胸痛、呼吸困难或意识变化等急症情况，请立即拨打 120 或前往就近急诊，不要等待线上助手。${topHospital ? `当前附近示范社区院区为「${topHospital.name}」（约 ${topHospital.distanceKm} km）。` : ''}`;
      ttsText = trimTts('出现急症请立即拨打120或前往急诊，不要等待线上回复。', 120);
      pushBooking();
      pushRoute();
    } else if (flags.isProductGuide) {
      hospitals = recommendedHospitals.slice(0, 3);
      replyText = '本产品家属端核心流程：1）点「模拟挂号」可独立预约并手动切换首/复诊；2）点「拍照/相册识药」生成待核对用药草稿；3）在「检查单」查看 ↑ 偏高 / ↓ 偏低 / 正常 客观标注；4）在「路线」查看与老人端同源的院内指引。';
      ttsText = trimTts('您可以点击模拟挂号、拍照识药、检查单标注和院内路线按钮，快捷办理照护事项。', 140);
      pushBooking();
      pushMedsOcr();
      pushExams();
      pushRoute();
    } else if (flags.isRoute) {
      hospitals = recommendedHospitals.slice(0, 3);
      replyText = routeGuide
        ? `当前双端统一路线：前往${routeGuide.hospital}${routeGuide.department}（${routeGuide.floor}）。${routeGuide.routeText}`
        : '暂未匹配到具体就诊科室，可先前往就近示范医院一楼导医台核对。';
      ttsText = trimTts(replyText, 150);
      pushRoute();
      pushBooking();
    } else if (flags.isBooking) {
      hospitals = recommendedHospitals.slice(0, 3);
      const hospLine = topHospital ? `按当前定位距离与慢病适配推荐首选「${topHospital.name}」（约 ${topHospital.distanceKm} km，${topHospital.tag}）。` : '';
      const dueLine = dueMeds.length ? `当前有 ${dueMeds.length} 种在用药物 7 天内待续方（以药盒为准）。` : '';
      const visitLine = visitDateLabel ? `已登记复诊时间：${visitDateLabel}（${nextVisit.dept || '全科医学'}）。` : '暂未登记下次复诊时间。';
      replyText = `${hospLine}${visitLine}${dueLine}您可以直接点击下方「去模拟挂号」独立登记，并手动选择首诊或复诊。`;
      ttsText = trimTts(`${topHospital ? `首选${topHospital.name}，约${topHospital.distanceKm}公里。` : ''}${dueLine}可点击下方去模拟挂号。`, 140);
      pushBooking();
      pushRoute();
    } else if (flags.isMeds) {
      const medSummary = dueMeds.length
        ? `临期提醒：${dueMeds.map(m => `${m.drugName}（推算余 ${m.daysLeft} 天）`).join('、')}，均以药盒为准。`
        : familyMeds.length
          ? `当前记录 ${familyMeds.length} 种用药，请以药盒和医生交代为准。`
          : '当前暂无已登记用药，可先通过拍照或相册录入待核对草稿。';
      replyText = `${medSummary}如需补录新药盒或处方单，请点「拍照/相册识药」；临期续方可点「去模拟挂号」并由医生确认。`;
      ttsText = trimTts(medSummary, 140);
      pushMedsOcr();
      if (dueMeds.length) {
        hospitals = recommendedHospitals.slice(0, 3);
        pushBooking();
      }
    } else if (flags.isExam) {
      const abnormalItems = (latestExam?.items || []).filter(item => item.flag && item.flag !== 'normal');
      const examText = latestExam
        ? `最近一份检查单「${latestExam.title}」已同步，共 ${(latestExam.items || []).length} 项指标，其中客观标记偏高/偏低 ${abnormalItems.length} 项。具体意义请以原报告和医生面诊解读为准。`
        : '当前暂无已出结果的检查单，可前往检查单面板查看或等待医院推送。';
      replyText = examText;
      ttsText = trimTts(examText, 140);
      pushExams();
    } else {
      hospitals = recommendedHospitals.slice(0, 3);
      const hospBrief = topHospital ? `最近社区医院为「${topHospital.name}」（约 ${topHospital.distanceKm} km）。` : '';
      const dueBrief = dueMeds.length ? `当前有 ${dueMeds.length} 种药推算 7 天内待核对续方（以药盒为准）。` : '';
      replyText = `您好，我是挂对科智能照护助手，提供客观健康科普、就诊辅助与本产品使用指引。${hospBrief}${dueBrief}有需要可点击下方快捷操作，涉及具体病情请务必咨询医生。`;
      ttsText = trimTts(`您好，我是挂对科智能照护助手。${hospBrief}${dueBrief}如需办理挂号或识药，可点击下方按钮。`, 140);
      if (dueMeds.length) pushBooking();
    }
    return { replyText, ttsText, recommendedHospitals: hospitals, actions };
  }

  async function chat(family, ctx, rawInput = {}) {
    const input = v.object(rawInput, 'body');
    for (const key of Object.keys(input)) {
      if (!['message', 'role', 'context'].includes(key)) v.fail(400, 'VALIDATION_ERROR', `不支持字段 ${key}。`);
    }
    const actualRole = ctx.kind === 'elder' ? 'elder' : 'family';
    if (input.role !== undefined) {
      const requestedRole = v.choice(input.role, ['elder', 'family'], 'role');
      if (requestedRole !== actualRole) v.fail(403, 'NOT_AUTHORIZED', '请求角色与当前登录身份不一致。');
    }
    const message = v.text(input.message, 'message', 500);
    let overrideCoords = null;
    if (input.context !== undefined) {
      const ctxObj = v.object(input.context, 'context');
      for (const key of Object.keys(ctxObj)) {
        if (!['lat', 'lng'].includes(key)) v.fail(400, 'VALIDATION_ERROR', `context 不支持字段 ${key}。`);
      }
      if (ctxObj.lat !== undefined || ctxObj.lng !== undefined) {
        if (!Number.isFinite(ctxObj.lat) || !Number.isFinite(ctxObj.lng) ||
            Math.abs(ctxObj.lat) > 90 || Math.abs(ctxObj.lng) > 180) {
          v.fail(400, 'VALIDATION_ERROR', 'context 经纬度非法。');
        }
        overrideCoords = { lat: ctxObj.lat, lng: ctxObj.lng };
      }
    }

    const toolChain = ['load_family_context'];
    const latestLoc = location ? location.getLatest(family, { readOnly: true }) : null;
    const coords = overrideCoords || latestLoc?.location || null;
    const recommendedHospitals = location && coords
      ? location.recommendHospitals(coords.lat, coords.lng).slice(0, 3)
      : (latestLoc?.recommendedHospitals || []).slice(0, 3);
    toolChain.push('recommend_nearby_hospitals');

    const routeGuide = routeService ? routeService.buildRouteGuide(family, { readOnly: true }) : null;
    if (routeGuide) toolChain.push('build_route_guide');

    const nextVisit = daily.nextVisit(family);
    const now = Date.now();
    const activeMedsRaw = (family.meds || []).filter(med => med.status !== 'stopped');
    const elderMeds = activeMedsRaw.map(({ drugName, form, perDose, freqPerDay, timing, status }) => ({
      drugName, form: form ?? null, perDose: perDose ?? null, freqPerDay: freqPerDay ?? null, timing: timing ?? null, status,
    }));
    const familyMeds = actualRole === 'family'
      ? activeMedsRaw.map(med => {
          const p = daily.projectMed(med, now);
          return { drugName: p.drugName, state: p.state, daysLeft: p.daysLeft, status: p.status };
        })
      : [];
    const dueMeds = familyMeds.filter(med => med.state === 'active' && med.daysLeft != null && med.daysLeft <= 7);
    const readyExams = (family.exams || []).filter(exam => exam.result?.status === 'ready')
      .sort((a, b) => Date.parse(b.result.reportedAt || b.createdAt) - Date.parse(a.result.reportedAt || a.createdAt));
    const latestExam = actualRole === 'family' && readyExams[0] ? {
      id: readyExams[0].id,
      title: readyExams[0].title,
      items: (readyExams[0].result.metrics || []).map(metric => ({ name: metric.name, flag: metric.flag, analysisNote: metric.analysisNote })),
    } : null;
    const visitType = (family.visits || []).some(visit => visit.status === 'finished') ? 'followup' : 'first';

    const flags = classifyChatIntent(message);
    const fallback = buildChatFallback({
      role: actualRole, flags, recommendedHospitals, routeGuide, nextVisit,
      elderMeds, familyMeds, dueMeds, latestExam, visitType,
    });

    const contextPayload = actualRole === 'elder'
      ? {
          role: 'elder',
          message,
          locationLabel: overrideCoords ? '当前传入定位' : (latestLoc?.location?.label || '无锡新吴示范社区'),
          nearbyHospitals: recommendedHospitals.map(({ name, distanceKm, tag }) => ({ name, distanceKm, tag })),
          meds: elderMeds,
          nextVisit: nextVisit ? { dept: nextVisit.dept, floor: nextVisit.floor, at: nextVisit.at } : null,
          routeText: routeGuide?.routeText || null,
        }
      : {
          role: 'family',
          message,
          locationLabel: overrideCoords ? '当前传入定位' : (latestLoc?.location?.label || '无锡新吴示范社区'),
          nearbyHospitals: recommendedHospitals.map(({ name, distanceKm, tag, departmentHint }) => ({ name, distanceKm, tag, departmentHint })),
          meds: familyMeds,
          dueMeds,
          nextVisit,
          latestExam,
          routeGuide: routeGuide ? { hospital: routeGuide.hospital, department: routeGuide.department, floor: routeGuide.floor } : null,
        };

    const generation = await llm.completeJson({
      capability: 'nurse_doubao_chat',
      system: `你是「挂对科」智能照护助手，面向家庭慢病照护场景的客观健康科普与就诊辅助助手，同时负责本产品使用向导。严格禁止下临床结论、禁止开处方或建议调整用药剂量，严禁出现「\u98ce\u9669\u3001\u9884\u8b66\u3001\u8bca\u65ad\u3001\u786e\u8bca\u3001\u5efa\u8bae\u670d\u7528\u3001\u53ef\u80fd\u60a3\u6709\u3001\u505c\u836f\u3001\u6362\u836f\u3001\u81ea\u884c\u8c03\u6574\u5242\u91cf」等字眼（即便在免责声明中也不要出现上述字词，统一提示以医生面诊与药盒说明为准）。${actualRole === 'elder'
        ? '当前对话对象是老人：回复必须为简短温暖的口语短句，适合 0.85x 自动播报，严禁提及药物剩余天数、还有几天、\u65ad\u836f、\u5e93\u5b58或倒计时。'
        : '当前对话对象是家属：结合上下文客观回答，涉及看病/挂号/识药/检查单/路线时，在 actions 中返回对应按钮。'}返回 JSON：{ "replyText": string, "ttsText": string, "actions"?: [{ "type": "open_booking"|"open_meds_ocr"|"open_exams"|"open_route", "label": string, "payload": object }] }。`,
      payload: contextPayload,
      fallback: { replyText: fallback.replyText, ttsText: fallback.ttsText, actions: fallback.actions },
      validate(parsed) {
        if (!isPlainObject(parsed) || typeof parsed.replyText !== 'string' || !parsed.replyText.trim() || parsed.replyText.length > 1200) {
          throw new Error('invalid_model_json');
        }
        const maxTts = actualRole === 'elder' ? 120 : 240;
        const rawTts = typeof parsed.ttsText === 'string' && parsed.ttsText.trim()
          ? parsed.ttsText.trim()
          : trimTts(parsed.replyText, actualRole === 'elder' ? 120 : 160);
        const ttsText = rawTts.length > 300 ? trimTts(rawTts, maxTts) : rawTts;
        let actions = fallback.actions;
        if (parsed.actions !== undefined && parsed.actions !== null) {
          if (!Array.isArray(parsed.actions) || parsed.actions.length > 4) throw new Error('invalid_model_json');
          actions = parsed.actions.map(action => {
            if (!isPlainObject(action) || !CHAT_ACTION_TYPES.includes(action.type) ||
                typeof action.label !== 'string' || !action.label.trim() || action.label.length > 40) {
              throw new Error('invalid_model_json');
            }
            const payload = action.payload === undefined || action.payload === null ? {} : action.payload;
            if (!isPlainObject(payload)) throw new Error('invalid_model_json');
            return { type: action.type, label: action.label.trim(), payload };
          });
        }
        return { replyText: parsed.replyText.trim(), ttsText: ttsText.trim(), actions };
      },
    });

    toolChain.push('medical_guardrail_check');
    let finalReplyText = generation.output.replyText;
    let finalTtsText = generation.output.ttsText;
    let finalActions = Array.isArray(generation.output.actions) ? generation.output.actions : fallback.actions;
    let guardrailBlocked = false;
    let mode = generation.mode;
    let engine = generation.engine;
    let reason = generation.reason || 'validated_llm_chat';

    const unsafeMedical = security.PROHIBITED_MEDICAL_RE.test(finalReplyText)
      || security.PROHIBITED_MEDICAL_RE.test(finalTtsText)
      || security.PROHIBITED_MEDICAL_RE.test(JSON.stringify(finalActions));
    const unsafeElderCountdown = actualRole === 'elder'
      && (ELDER_COUNTDOWN_RE.test(finalReplyText) || ELDER_COUNTDOWN_RE.test(finalTtsText));

    if (unsafeMedical || unsafeElderCountdown) {
      guardrailBlocked = true;
      finalReplyText = fallback.replyText;
      finalTtsText = fallback.ttsText;
      finalActions = fallback.actions;
      mode = 'deterministic_fallback';
      engine = 'local_fallback';
      reason = unsafeElderCountdown ? 'elder_countdown_guardrail_blocked' : 'guardrail_blocked';
    }

    const finalHospitals = fallback.recommendedHospitals;
    const engineMode = engine === 'doubao_llm' && !guardrailBlocked ? 'llm' : 'local_fallback';

    // 最终硬护栏断言，确保任何路径都不输出违禁用语。
    security.assertMedicalSafe(finalReplyText);
    security.assertMedicalSafe(finalTtsText);
    security.assertMedicalSafe(CHAT_DISCLAIMER);
    security.assertMedicalSafe(JSON.stringify(finalActions));
    security.assertMedicalSafe(JSON.stringify(finalHospitals));

    const response = {
      replyText: finalReplyText,
      ttsText: finalTtsText,
      engineMode,
      disclaimer: CHAT_DISCLAIMER,
      recommendedHospitals: finalHospitals,
      actions: finalActions,
    };

    const recorder = traces.begin(family, 'nurse_doubao_chat', {
      role: actualRole,
      messagePreview: message.slice(0, 40),
    }, {
      trigger: 'agent.chat',
      mode,
      engine,
      guardrailPassed: true,
      reasoningDurationMs: generation.durationMs || 0,
      reason: `挂对科对话完成（${engineMode}），来源：${reason}。`,
      summary: `挂对科已响应（${actualRole === 'elder' ? '老人端' : '家属端'} · ${engineMode}）${guardrailBlocked ? '，已拦截越界输出并回落' : ''}。`,
    });
    recorder.trace.engineMode = engineMode;
    recorder.trace.role = actualRole;
    recorder.trace.intent = flags.intent;
    recorder.trace.toolChain = toolChain;
    recorder.trace.guardrailBlocked = guardrailBlocked;
    recorder.step('act', { engineMode, intent: flags.intent, toolChain, actionCount: finalActions.length });
    recorder.step('verify', { verified: true, guardrailPassed: true, guardrailBlocked });
    recorder.finish({
      engineMode,
      intent: flags.intent,
      toolChain,
      guardrailPassed: true,
      guardrailBlocked,
      actionTypes: finalActions.map(a => a.type),
      hospitalCount: finalHospitals.length,
    });

    return response;
  }

  function cancelAll() { generation += 1; voice.cancelAll(); inflight.clear(); }
  return { handle, chat, tools, voice, traces, acknowledge, cancelAll, ackTimeoutMs, reportTimeoutMs };
}
module.exports = { createAgent };
