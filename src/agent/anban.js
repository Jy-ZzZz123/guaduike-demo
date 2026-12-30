'use strict';

/**
 * src/agent/anban.js
 * V5.1 挂对科双端照护协同中枢（免 Key 适老中文 NLU + 确定性 4 节点单向流水线）。
 *
 * 设计要点：
 *  - 确定性业务状态机为主脑，零依赖适老中文 NLU 在无外部 Key 时精准理解大白话、同音错字与否定改口。
 *  - 可选受限 LLM 仅负责语义槽位抽取与温和口语润色。
 *  - 无自主死循环，严格按 Sense -> Intent -> Plan -> Guard 顺序执行一次。
 *  - 离线、无 Key、超时熔断或非法 JSON 时无感降级到本地中文 NLU 引擎。
 *  - 老人端物理上无权直接写挂号表或用药表，且严禁泄露天数/库存/倒计时。
 *  - 所有输出统一经过 GuardNode 终审，拦截 src/core/security.js 禁用词。
 */

const { performance } = require('node:perf_hooks');
const v = require('../services/validation');
const defaultSecurity = require('../core/security');
const { XINWU_HOSPITALS } = require('../services/location');
const {
  EMERGENCY_NLU_RE,
  analyzeUtterance,
  buildNaturalReply,
  shortHospitalDisplay,
} = require('./nlu');
const {
  PROPOSAL_KINDS,
  ELDER_NOTICE_STATE_RANK,
  REMINDER_TIME_RE,
  sanitizeReminderTimes,
  sortProposals,
  upsertProposal,
  normalizeProposalPayload,
  createElderNotice,
  markElderNoticesDelivered,
  ackElderNotice,
} = require('../core/store');

const DAY_MS = 86400000;
const BEIJING_OFFSET_MS = 8 * 3600000;

function formatLocalDate(ms) {
  const base = Number.isFinite(ms) ? ms : Date.now();
  const d = new Date(base + BEIJING_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function formatLocalHHMM(ms) {
  const base = Number.isFinite(ms) ? ms : Date.now();
  const d = new Date(base + BEIJING_OFFSET_MS);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

const ANBAN_DISCLAIMER = '仅作健康科普与就医参考，不替代医生面诊';
const ANBAN_INTENTS = Object.freeze([
  'booking_sync',
  'med_check',
  'route_sync',
  'care_checkin',
  'emergency',
  'product_guide',
  'general_care',
]);
const ANBAN_ACTION_TYPES = Object.freeze(['open_booking', 'open_meds_ocr', 'open_exams', 'open_route']);

const ELDER_ANXIETY_RE = /(?:剩余|还有|余|只剩|还剩|剩)\s*\d+\s*(?:天|日|片|粒|盒|瓶|袋|支)|断药|库存|余药\s*\d+|\d+\s*(?:天|日)内(?:用完|吃完|断药)|倒计时|\d+\s*(?:片|粒|盒)\s*(?:库存|剩余|余量)/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function rejectUnknownFields(input, allowed, scope = 'body') {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) v.fail(400, 'VALIDATION_ERROR', `${scope} 不支持字段 ${key}。`);
  }
}

function trimTts(text, max = 110) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const sliced = clean.slice(0, max);
  const lastPunct = Math.max(sliced.lastIndexOf('。'), sliced.lastIndexOf('；'), sliced.lastIndexOf('！'));
  return lastPunct >= 20 ? sliced.slice(0, lastPunct + 1) : `${sliced.slice(0, max - 1)}。`;
}

function inferFloor(dept) {
  if (typeof dept !== 'string') return '1楼';
  if (/心内科|内分泌科|神经内科/.test(dept)) return '3楼';
  if (/检验科|影像科/.test(dept)) return '2楼';
  return '1楼';
}

function sanitizeText(value, fallback, security = defaultSecurity, { elderMode = false } = {}) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  if (security.PROHIBITED_MEDICAL_RE.test(trimmed)) return fallback;
  if (elderMode && ELDER_ANXIETY_RE.test(trimmed)) return fallback;
  return trimmed;
}

function formatBeijingDate(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

function makeStep(step, node, label, status, detail, startMs) {
  return {
    step,
    node,
    label,
    status,
    detail,
    durationMs: Number(Math.max(0, performance.now() - startMs).toFixed(3)),
  };
}

const DRUG_SUFFIX_RE = /(?:缓释|控释|肠溶|分散|咀嚼)?(?:软胶囊|胶囊|片|颗粒|口服液|散|丸|剂)$/;

function stripDrugSuffix(name) {
  return String(name || '').replace(DRUG_SUFFIX_RE, '').trim();
}

function createAnbanEngine({ store, sse, state, daily, calls, location, routeService, llm, audio, traces, security = defaultSecurity }) {
  const defaultHospitalName = () => store.state.hospital?.name || '演示医院（无锡新吴示范院区）';

  function sanitizeDrugName(raw) {
    return sanitizeText(raw, '常用慢病药', security, { elderMode: false });
  }

  function sanitizeDeptName(raw) {
    return sanitizeText(raw, '全科医学', security, { elderMode: false });
  }

  function sanitizeHospitalName(raw) {
    return sanitizeText(raw, defaultHospitalName(), security, { elderMode: false });
  }

  function currentTriggerStateKey(family, targetKey) {
    if (typeof targetKey !== 'string') return '';
    if (targetKey.startsWith('med:')) {
      const targetDrug = targetKey.slice(4);
      const med = (family.meds || []).find(
        (m) => m.status === 'active' && sanitizeDrugName(m.drugName) === targetDrug,
      );
      if (med) return `med:${med.id}:${med.updatedAt || med.startDate || ''}`;
    }
    if (targetKey.startsWith('visit:')) {
      const visit = daily.nextVisit(family);
      if (visit?.at) return `visit:${visit.at}:${sanitizeDeptName(visit.dept || '全科医学')}`;
    }
    return targetKey;
  }

  /* ---------------- Node 1: SenseNode（家庭记忆与状态感知） ---------------- */
  function runSenseNode(family, { role = 'family', now = Date.now(), overrideCoords = null } = {}) {
    const started = performance.now();
    const isElder = role === 'elder';
    const latestLoc = location ? location.getLatest(family, { now, readOnly: true }) : null;
    const coords = overrideCoords || latestLoc?.location || null;
    const recommendedHospitals = location && coords
      ? location.recommendHospitals(coords.lat, coords.lng).slice(0, 3)
      : (latestLoc?.recommendedHospitals || []).slice(0, 3);
    const nearestHospital = recommendedHospitals[0] || null;

    const rawMeds = (family.meds || []).filter((med) => med.status !== 'stopped');
    const projectedMeds = rawMeds.map((med) => daily.projectMed(med, now));
    const activeMeds = projectedMeds.filter((med) => med.status === 'active');
    const pendingMeds = projectedMeds.filter((med) => med.status === 'pending');
    const dueMeds = activeMeds
      .filter((med) => med.state === 'depleted' || (med.state === 'active' && med.daysLeft != null && med.daysLeft <= 7))
      .sort((a, b) => (a.daysLeft ?? 999) - (b.daysLeft ?? 999));
    const primaryDueMed = dueMeds[0] || null;

    const elderSafeMeds = rawMeds.map(({ id, drugName, form, perDose, freqPerDay, timing, status }) => ({
      id,
      drugName: sanitizeText(drugName, '待核对药品', security, { elderMode: true }),
      form: form ? sanitizeText(form, null, security, { elderMode: true }) : null,
      perDose: perDose ?? null,
      freqPerDay: freqPerDay ?? null,
      timing: timing ? sanitizeText(timing, null, security, { elderMode: true }) : null,
      status,
    }));

    const readyExams = (family.exams || [])
      .filter((exam) => exam.result?.status === 'ready')
      .sort((a, b) => Date.parse(b.result.reportedAt || b.createdAt || 0) - Date.parse(a.result.reportedAt || a.createdAt || 0));
    const latestExamRaw = readyExams[0] || null;
    const examItems = latestExamRaw
      ? (latestExamRaw.result.metrics || []).map((metric) => ({
          name: sanitizeText(metric.name, '检验项', security),
          flag: ['high', 'low', 'normal'].includes(metric.flag) ? metric.flag : 'normal',
          analysisNote: sanitizeText(metric.analysisNote, '请核对原报告与参考范围', security),
        }))
      : [];
    const flaggedCount = examItems.filter((item) => item.flag !== 'normal').length;

    const nextVisitRaw = daily.nextVisit(family);
    const nextVisit = nextVisitRaw
      ? {
          at: nextVisitRaw.at,
          dept: sanitizeDeptName(nextVisitRaw.dept || '全科医学'),
          floor: nextVisitRaw.floor ? sanitizeText(nextVisitRaw.floor, '1楼', security) : null,
          hospitalName: nextVisitRaw.hospitalName ? sanitizeHospitalName(nextVisitRaw.hospitalName) : null,
          note: nextVisitRaw.note ? sanitizeText(nextVisitRaw.note, '请携带医保卡与药盒', security) : null,
          daysUntil: nextVisitRaw.at ? Math.max(0, Math.ceil((Date.parse(nextVisitRaw.at) - now) / DAY_MS)) : null,
        }
      : null;
    const visitType = (family.visits || []).some((visit) => visit.status === 'finished') ? 'followup' : 'first';
    const routeGuide = routeService ? routeService.buildRouteGuide(family, { readOnly: true }) : null;

    // 仅从授权脱敏视图 state.requests(family) 读取历史求助，避免过期授权泄漏。
    const newestElderProposal = [...(family.proposals || [])]
      .filter((p) => p.origin === 'elder_request' && p.elderTriggerText)
      .sort((a, b) => Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0))[0] || null;
    const consentedRequests = state?.requests ? state.requests(family) : [];
    const latestConsentedReq = consentedRequests.find((req) => typeof req.symptom === 'string' && req.symptom.trim()) || null;
    const recentAction = daily.recentElderAction ? daily.recentElderAction(family) : null;

    let lastElderRequest = null;
    if (newestElderProposal) {
      lastElderRequest = {
        source: 'proposal',
        text: sanitizeText(newestElderProposal.elderTriggerText, '老人发起了照护托付', security, { elderMode: isElder }),
        at: newestElderProposal.updatedAt || newestElderProposal.createdAt,
        proposalId: newestElderProposal.id,
      };
    } else if (latestConsentedReq) {
      lastElderRequest = {
        source: 'request',
        text: sanitizeText(latestConsentedReq.symptom, '老人发起了照护求助', security, { elderMode: isElder }),
        at: latestConsentedReq.createdAt,
        requestId: latestConsentedReq.id,
      };
    } else if (recentAction) {
      lastElderRequest = {
        source: recentAction.source,
        text: sanitizeText(recentAction.triggerLabel || '老人近期有按键互动', '老人近期有按键互动', security, { elderMode: isElder }),
        at: recentAction.at,
        ref: recentAction.ref || null,
      };
    }

    const locationLabel = sanitizeText(latestLoc?.location?.label || '无锡新吴示范社区', '无锡新吴示范社区', security);
    const memorySummary = {
      location: {
        label: locationLabel,
        source: latestLoc?.location?.source || 'demo_fallback',
        nearestHospital: nearestHospital
          ? {
              id: nearestHospital.id,
              name: sanitizeHospitalName(nearestHospital.name),
              distanceKm: nearestHospital.distanceKm,
              tag: sanitizeText(nearestHospital.tag, '社区便民门诊', security),
              departmentHint: sanitizeText(nearestHospital.departmentHint, '全科医学（1楼）', security),
            }
          : null,
      },
      medications: {
        totalCount: rawMeds.length,
        activeCount: activeMeds.length,
        pendingCount: pendingMeds.length,
        dueCount: dueMeds.length,
        dueMeds: dueMeds.map((med) => ({
          id: med.id,
          drugName: sanitizeDrugName(med.drugName),
          daysLeft: med.daysLeft,
          state: med.state,
        })),
      },
      exams: latestExamRaw
        ? {
            examId: latestExamRaw.id,
            title: sanitizeText(latestExamRaw.title, '最近检查单', security),
            reportedAt: latestExamRaw.result.reportedAt || null,
            itemCount: examItems.length,
            flaggedCount,
            items: examItems,
          }
        : null,
      nextVisit: nextVisit
        ? {
            at: nextVisit.at,
            dept: nextVisit.dept,
            floor: nextVisit.floor,
            hospitalName: nextVisit.hospitalName,
            daysUntil: nextVisit.daysUntil,
            visitType,
          }
        : null,
      lastElderRequest,
      updatedAt: new Date(now).toISOString(),
    };

    const rawDetail = isElder
      ? `已感知当前定位「${locationLabel}」、${nearestHospital ? `就近社区医院「${nearestHospital.name}」` : '示范社区院区'}及用药核对卡 ${elderSafeMeds.length} 项。`
      : `已聚合 5 维快照：定位「${locationLabel}」（最近 ${nearestHospital ? `${nearestHospital.name} ${nearestHospital.distanceKm}km` : '待定位'}）；临期用药 ${dueMeds.length} 项 / 待核对 ${pendingMeds.length} 项；检查单 ${latestExamRaw ? `${examItems.length} 项（标注 ${flaggedCount} 项）` : '暂无'}；复诊 ${nextVisit ? `${nextVisit.dept}（${nextVisit.daysUntil}天后）` : '未安排'}；最近托付 ${lastElderRequest ? '已感知' : '无'}。`;
    const safeDetail = sanitizeText(
      rawDetail,
      isElder ? '已感知当前家庭定位与基础照护信息。' : '已聚合 5 维家庭照护快照。',
      security,
      { elderMode: isElder },
    );
    const step = makeStep(1, 'sense', '家庭记忆与状态感知', 'ok', safeDetail, started);

    return {
      role,
      now,
      locationLabel,
      nearestHospital,
      recommendedHospitals,
      rawMeds,
      activeMeds,
      pendingMeds,
      dueMeds,
      primaryDueMed,
      elderSafeMeds,
      latestExamRaw,
      examItems,
      flaggedCount,
      nextVisit,
      visitType,
      routeGuide,
      lastElderRequest,
      memorySummary,
      step,
    };
  }

  /* ---------------- Node 2: IntentNode（免 Key 中文 NLU + 可选受限语义槽位抽取） ---------------- */
  async function runIntentNode({ text, family, role, intentHint, context, sense, proactive = false }) {
    const started = performance.now();
    if (proactive) {
      const proactiveSlots = {
        intent: 'booking_sync',
        targetDrug: sense.primaryDueMed ? sanitizeDrugName(sense.primaryDueMed.drugName) : null,
        hospitalHint: sense.nearestHospital?.name || null,
        departmentHint: sense.nextVisit?.dept || null,
        urgency: sense.primaryDueMed?.state === 'depleted' ? 'urgent' : 'soon',
        needRoute: true,
        warmSummary: '',
        timeHint: null,
        excludedDepartments: [],
        excludedHospitals: [],
        secondaryIntents: [],
        taskHint: null,
        contactMatch: null,
        preferNearest: true,
        nluMeta: null,
      };
      const step = makeStep(
        2,
        'intent',
        '受限语义槽位抽取',
        'ok',
        `确定性主动感知触发：intent=${proactiveSlots.intent}${proactiveSlots.targetDrug ? `，药物=${proactiveSlots.targetDrug}` : ''}，未调用外部模型。`,
        started,
      );
      return {
        slots: proactiveSlots,
        engineMode: 'local_fallback',
        nluMode: 'domain_nlu',
        engine: 'local_fallback',
        mode: 'deterministic_fallback',
        reason: 'proactive_deterministic',
        guardrailBlocked: false,
        step,
      };
    }

    const nlu = analyzeUtterance({
      text,
      family,
      role,
      intentHint,
      sense,
      context,
      hospitals: XINWU_HOSPITALS,
    });
    const localSlots = {
      intent: nlu.intent,
      targetDrug: nlu.targetDrug ? sanitizeDrugName(nlu.targetDrug) : null,
      hospitalHint: nlu.hospitalHint ? sanitizeHospitalName(nlu.hospitalHint) : null,
      departmentHint: nlu.departmentHint ? sanitizeDeptName(nlu.departmentHint) : null,
      urgency: nlu.urgency,
      needRoute: nlu.needRoute,
      warmSummary: role === 'elder'
        ? (nlu.intent === 'emergency' ? '遇到急症请立即拨打 120 或前往急诊。' : '收到啦，我马上帮您同步给家人一起核对。')
        : '已结合家庭快照完成意图与槽位整理，请确认后续协同动作。',
    };

    const llmPayload = role === 'elder'
      ? {
          role: 'elder',
          text,
          intentHint: intentHint || null,
          knownDrugs: sense.elderSafeMeds.map((m) => m.drugName).slice(0, 8),
          nearbyHospitals: sense.recommendedHospitals.map((h) => h.name).slice(0, 3),
        }
      : {
          role: 'family',
          text,
          intentHint: intentHint || null,
          knownDrugs: sense.rawMeds.map((m) => sanitizeDrugName(m.drugName)).slice(0, 8),
          nearbyHospitals: sense.recommendedHospitals.map((h) => h.name).slice(0, 3),
          nextVisitDept: sense.nextVisit?.dept || null,
        };

    const generation = await llm.completeJson({
      capability: 'anban_intent_slots',
      system: `你是「挂对科」的受限语义槽位抽取器。只允许将用户自然语言抽取为固定 JSON 槽位，绝不决定数据库写操作、绝不给出医疗结论或剂量调整。严禁出现「\u98ce\u9669\u3001\u9884\u8b66\u3001\u8bca\u65ad\u3001\u786e\u8bca\u3001\u5efa\u8bae\u670d\u7528\u3001\u53ef\u80fd\u60a3\u6709\u3001\u505c\u836f\u3001\u6362\u836f\u3001\u81ea\u884c\u8c03\u6574\u5242\u91cf」等禁用字眼。${role === 'elder' ? '当前对象为老人：warmSummary 必须是温和短句，严禁出现剩余天数、还有几天、片数、盒数、\u65ad\u836f、\u5e93\u5b58或倒计时。' : '当前对象为家属：warmSummary 简明客观。'}返回严格 JSON：{ "intent": "booking_sync"|"med_check"|"route_sync"|"care_checkin"|"emergency"|"product_guide"|"general_care", "targetDrug": string|null, "hospitalHint": string|null, "departmentHint": string|null, "urgency": "normal"|"soon"|"urgent", "needRoute": boolean, "warmSummary": string }。`,
      payload: llmPayload,
      fallback: localSlots,
      validate(parsed) {
        if (!isPlainObject(parsed)) throw new Error('invalid_model_json');
        if (!ANBAN_INTENTS.includes(parsed.intent)) throw new Error('invalid_model_json');
        if (!['normal', 'soon', 'urgent'].includes(parsed.urgency)) throw new Error('invalid_model_json');
        if (typeof parsed.needRoute !== 'boolean') throw new Error('invalid_model_json');
        for (const field of ['targetDrug', 'hospitalHint', 'departmentHint']) {
          if (parsed[field] !== null && parsed[field] !== undefined && (typeof parsed[field] !== 'string' || parsed[field].length > 120)) {
            throw new Error('invalid_model_json');
          }
        }
        if (typeof parsed.warmSummary !== 'string' || !parsed.warmSummary.trim() || parsed.warmSummary.length > 240) {
          throw new Error('invalid_model_json');
        }
        return {
          intent: parsed.intent,
          targetDrug: parsed.targetDrug ? parsed.targetDrug.trim() : null,
          hospitalHint: parsed.hospitalHint ? parsed.hospitalHint.trim() : null,
          departmentHint: parsed.departmentHint ? parsed.departmentHint.trim() : null,
          urgency: parsed.urgency,
          needRoute: parsed.needRoute,
          warmSummary: parsed.warmSummary.trim(),
        };
      },
    });

    const isLive = generation.engine === 'doubao_llm';
    const slots = {
      ...generation.output,
      timeHint: nlu.timeHint,
      excludedDepartments: nlu.excludedDepartments,
      excludedHospitals: nlu.excludedHospitals,
      secondaryIntents: nlu.secondaryIntents,
      taskHint: nlu.taskHint,
      contactMatch: nlu.contactMatch,
      preferNearest: nlu.preferNearest,
      nluMeta: nlu,
      useNaturalReply: !isLive,
    };

    // 确定性后置校验：急症口语最高优先级，其次显式 intentHint 与否定改口约束。
    if (EMERGENCY_NLU_RE.test(text)) {
      slots.intent = 'emergency';
      slots.urgency = 'urgent';
    } else if (intentHint && ANBAN_INTENTS.includes(intentHint)) {
      slots.intent = intentHint;
    }

    if (nlu.excludedDepartments.length) {
      if (!slots.departmentHint || nlu.excludedDepartments.includes(sanitizeDeptName(slots.departmentHint))) {
        slots.departmentHint = localSlots.departmentHint;
      }
    } else if (!slots.departmentHint && localSlots.departmentHint) {
      slots.departmentHint = localSlots.departmentHint;
    }

    if (nlu.excludedHospitals.length) {
      if (!slots.hospitalHint || nlu.excludedHospitals.includes(sanitizeHospitalName(slots.hospitalHint))) {
        slots.hospitalHint = localSlots.hospitalHint;
      }
    } else if (!slots.hospitalHint && localSlots.hospitalHint) {
      slots.hospitalHint = localSlots.hospitalHint;
    }

    if (!slots.targetDrug && localSlots.targetDrug) slots.targetDrug = localSlots.targetDrug;
    if (nlu.needRoute) slots.needRoute = true;

    const status = isLive ? 'ok' : 'fallback';
    const rawDetail = isLive
      ? `语义增强槽位抽取完成：intent=${slots.intent}，urgency=${slots.urgency}${slots.timeHint ? `，timeHint=${slots.timeHint}` : ''}。`
      : `${nlu.traceSummary}；intent=${slots.intent}，urgency=${slots.urgency}（${generation.reason || 'local_fallback'}）。`;
    const detail = sanitizeText(
      rawDetail,
      role === 'elder' ? `挂对科本地中文语义整理完成：intent=${slots.intent}。` : `挂对科本地中文 NLU 完成：intent=${slots.intent}。`,
      security,
      { elderMode: role === 'elder' },
    );

    return {
      slots,
      engineMode: isLive ? 'llm' : 'local_fallback',
      nluMode: isLive ? 'llm_enhanced' : 'domain_nlu',
      engine: generation.engine,
      mode: generation.mode,
      reason: generation.reason || 'validated_llm_slots',
      guardrailBlocked: false,
      step: makeStep(2, 'intent', '受限语义槽位抽取', status, detail, started),
    };
  }

  /* ---------------- Node 3: PlanNode（确定性规划与提案装配） ---------------- */
  function resolveHospitalTarget(family, sense, hospitalHint, excludedHospitals = []) {
    if (hospitalHint) {
      const fromRecommended = sense.recommendedHospitals.find((h) => h.name === hospitalHint || h.name.includes(hospitalHint) || hospitalHint.includes(h.name));
      if (fromRecommended) return { hospital: sanitizeHospitalName(fromRecommended.name), distanceKm: fromRecommended.distanceKm };
      const fromCatalog = XINWU_HOSPITALS.find((h) => h.name === hospitalHint || h.name.includes(hospitalHint) || hospitalHint.includes(h.name));
      if (fromCatalog) {
        return { hospital: sanitizeHospitalName(fromCatalog.name), distanceKm: sense.nearestHospital?.id === fromCatalog.id ? sense.nearestHospital.distanceKm : null };
      }
      const fromCustom = (family.customHospitals || []).find((h) => h.name === hospitalHint || h.name.includes(hospitalHint));
      if (fromCustom) return { hospital: sanitizeHospitalName(fromCustom.name), distanceKm: null };
      return { hospital: sanitizeHospitalName(hospitalHint), distanceKm: null };
    }
    if (excludedHospitals.length) {
      const candidateRec = sense.recommendedHospitals.find((h) => !excludedHospitals.includes(sanitizeHospitalName(h.name)));
      if (candidateRec) return { hospital: sanitizeHospitalName(candidateRec.name), distanceKm: candidateRec.distanceKm };
      const candidateCat = XINWU_HOSPITALS.find((h) => !excludedHospitals.includes(sanitizeHospitalName(h.name)));
      if (candidateCat) return { hospital: sanitizeHospitalName(candidateCat.name), distanceKm: null };
    }
    if (sense.nearestHospital) {
      return { hospital: sanitizeHospitalName(sense.nearestHospital.name), distanceKm: sense.nearestHospital.distanceKm };
    }
    if (sense.nextVisit?.hospitalName) {
      return { hospital: sanitizeHospitalName(sense.nextVisit.hospitalName), distanceKm: null };
    }
    return { hospital: defaultHospitalName(), distanceKm: null };
  }

  function runPlanNode({ family, role, text, sense, slots, proactive = false }) {
    const started = performance.now();
    const excludedDepts = Array.isArray(slots.excludedDepartments) ? slots.excludedDepartments : [];
    const excludedHosps = Array.isArray(slots.excludedHospitals) ? slots.excludedHospitals : [];
    const { hospital, distanceKm } = resolveHospitalTarget(family, sense, slots.hospitalHint, excludedHosps);
    const catalogMatch = XINWU_HOSPITALS.find((h) => h.name === hospital || hospital.includes(h.name));

    let chosenDeptRaw = slots.departmentHint;
    if (!chosenDeptRaw) {
      if (sense.nextVisit?.dept && !excludedDepts.includes(sanitizeDeptName(sense.nextVisit.dept))) {
        chosenDeptRaw = sense.nextVisit.dept;
      } else if (catalogMatch?.department && !excludedDepts.includes(sanitizeDeptName(catalogMatch.department))) {
        chosenDeptRaw = catalogMatch.department;
      } else {
        chosenDeptRaw = excludedDepts.includes('全科医学') ? '心内科' : '全科医学';
      }
    }
    const department = sanitizeDeptName(chosenDeptRaw);
    const explicitDeptChanged = Boolean(
      slots.departmentHint && sense.nextVisit?.dept && sanitizeDeptName(slots.departmentHint) !== sanitizeDeptName(sense.nextVisit.dept),
    );
    const floorSource = explicitDeptChanged
      ? (catalogMatch?.department === department ? catalogMatch.floor : inferFloor(department))
      : (sense.nextVisit?.floor || catalogMatch?.floor || inferFloor(department));
    const floor = sanitizeText(floorSource, inferFloor(department), security);

    const visitType = sense.visitType;
    const visitTypeLabel = visitType === 'followup' ? '复诊' : '首诊';
    const resolvedDrug = slots.targetDrug ? sanitizeDrugName(slots.targetDrug) : null;
    const hasExplicitUnrelatedDept = Boolean(
      explicitDeptChanged || excludedDepts.length,
    );

    const isElder = role === 'elder';
    const origin = proactive ? 'proactive_care' : (isElder ? 'elder_request' : 'family_command');

    let draftKind = null;
    if (slots.intent === 'booking_sync') draftKind = 'booking_sync';
    else if (slots.intent === 'med_check') draftKind = 'med_check';
    else if (slots.intent === 'route_sync' && !isElder) draftKind = 'route_sync';
    else if (slots.intent === 'care_checkin' || slots.intent === 'emergency') draftKind = 'care_checkin';

    if (draftKind && !PROPOSAL_KINDS.includes(draftKind)) draftKind = null;

    const primaryDueDrug = sense.primaryDueMed ? sanitizeDrugName(sense.primaryDueMed.drugName) : null;
    const isPrimaryFollowup = draftKind === 'booking_sync' && (
      proactive || (!hasExplicitUnrelatedDept && (!resolvedDrug || !primaryDueDrug || resolvedDrug === primaryDueDrug))
    );

    let targetKey = null;
    if (draftKind === 'booking_sync') {
      if (resolvedDrug && !hasExplicitUnrelatedDept) targetKey = `med:${resolvedDrug}`;
      else if (slots.departmentHint || excludedDepts.length) targetKey = `dept:${department}`;
      else if (sense.nextVisit && !hasExplicitUnrelatedDept) targetKey = `visit:${department}`;
      else targetKey = `dept:${department}`;
    } else if (draftKind === 'med_check') {
      targetKey = resolvedDrug ? `med:${resolvedDrug}` : 'med:general';
    } else if (draftKind === 'route_sync') {
      targetKey = `route:${hospital}`;
    } else if (draftKind === 'care_checkin') {
      targetKey = slots.intent === 'emergency' ? 'care:urgent' : 'care:checkin';
    }

    let matterKey = targetKey;
    if (draftKind === 'booking_sync') {
      matterKey = isPrimaryFollowup
        ? 'followup:primary'
        : (resolvedDrug && !hasExplicitUnrelatedDept ? `booking:med:${resolvedDrug}` : `booking:dept:${department}`);
    }

    let evidenceText = null;
    if (draftKind === 'booking_sync') {
      const targetMedObj = resolvedDrug
        ? (sense.activeMeds || []).find((m) => sanitizeDrugName(m.drugName) === resolvedDrug)
        : (isPrimaryFollowup ? sense.primaryDueMed : null);
      const medForEvidence = targetMedObj || (isPrimaryFollowup ? sense.primaryDueMed : null);
      if (medForEvidence && medForEvidence.state === 'depleted') {
        evidenceText = `${sanitizeDrugName(medForEvidence.drugName)}预计已用完，需尽快复诊配药`;
      } else if (medForEvidence && typeof medForEvidence.daysLeft === 'number') {
        evidenceText = `${sanitizeDrugName(medForEvidence.drugName)}预计还够 ${medForEvidence.daysLeft} 天`;
      } else if (sense.nextVisit?.daysUntil != null) {
        evidenceText = `预计 ${sense.nextVisit.daysUntil} 天后复诊（${sense.nextVisit.dept}）`;
      }
    } else if (draftKind === 'med_check') {
      const matchedMed = resolvedDrug
        ? (sense.activeMeds || []).find((m) => sanitizeDrugName(m.drugName) === resolvedDrug)
        : null;
      if (matchedMed && typeof matchedMed.daysLeft === 'number') {
        evidenceText = `${resolvedDrug}预计还够 ${matchedMed.daysLeft} 天`;
      } else {
        evidenceText = '用药清单待核对';
      }
    } else if (draftKind === 'care_checkin' && slots.intent === 'emergency') {
      evidenceText = '老人提及紧急不适，请立即联系';
    }

    const note = draftKind === 'booking_sync'
      ? (slots.timeHint ? `期望时段：${slots.timeHint}；请携带医保卡、药盒与检查单，实际号源以医院窗口为准。` : '请携带医保卡、当前药盒与最近检查单，实际号源以医院窗口为准。')
      : draftKind === 'med_check'
        ? '请家属对照药盒与原件逐项核对，不自行改动用法。'
        : draftKind === 'route_sync'
          ? '到院后请结合现场楼层标识与导医确认。'
          : '请家属及时联系确认老人近况。';

    const payload = normalizeProposalPayload({
      hospital,
      department,
      floor,
      visitType,
      distanceKm,
      drugName: resolvedDrug,
      note,
    });

    const hShort = shortHospitalDisplay(hospital);
    let safeTitle = '';
    let safeSummary = '';
    if (draftKind === 'booking_sync') {
      safeTitle = resolvedDrug && !hasExplicitUnrelatedDept
        ? `${resolvedDrug} · ${visitTypeLabel}协同`
        : `${department} · ${visitTypeLabel}协同`;
      safeSummary = proactive
        ? (sense.primaryDueMed
            ? `主动感知：${resolvedDrug || sanitizeDrugName(sense.primaryDueMed.drugName)}近期需核对续方${distanceKm != null ? `，最近「${hShort}」约 ${distanceKm}km` : ''}，建议按${visitTypeLabel}同步确认。`
            : `主动感知：近期复诊时间为 ${formatBeijingDate(sense.nextVisit?.at) || '待核对'}（${department}），请家属一键确认双端同步。`)
        : (isElder
            ? `老人发起托付：希望家人协助安排${resolvedDrug ? `${resolvedDrug}` : ''}${visitTypeLabel}，已匹配「${hShort}」${department}（${floor}）。`
            : `家属指令：准备登记「${hShort}」${department}（${visitTypeLabel}）${slots.timeHint ? `，${slots.timeHint}` : ''}${excludedDepts.length ? `，已避开${excludedDepts.join('、')}` : ''}。`);
    } else if (draftKind === 'med_check') {
      safeTitle = resolvedDrug ? `核对用药：${resolvedDrug}` : '核对当前用药清单';
      safeSummary = isElder
        ? `老人希望家人帮忙核对${resolvedDrug || '当前用药'}，请对照药盒确认。`
        : `待家属对照药盒核对${resolvedDrug || '当前用药清单'}，确认后回执老人端。`;
    } else if (draftKind === 'route_sync') {
      safeTitle = `同步路线 · ${hShort}`;
      safeSummary = `准备向老人端同步前往「${hShort}」${department}（${floor}）的分步指引。`;
    } else if (draftKind === 'care_checkin') {
      safeTitle = slots.intent === 'emergency' ? '紧急联系：请立即确认' : '老人照护托付：请尽快回电';
      safeSummary = slots.intent === 'emergency'
        ? '收到急症口语，已提示老人立即拨打 120 或呼叫家人前往急诊，请家属立刻跟进。'
        : '老人发起日常照护联系，请家属方便时回电并确认情况。';
    }

    const proposalDraft = draftKind
      ? {
          kind: draftKind,
          origin,
          targetKey,
          matterKey,
          evidenceText,
          title: safeTitle,
          summary: safeSummary,
          elderTriggerText: isElder ? text : null,
          payload,
        }
      : null;

    // 动作卡片（仅家属端返回）
    const actions = [];
    if (!isElder) {
      const pushBooking = () => actions.push({
        type: 'open_booking',
        label: '去模拟挂号',
        payload: { hospitalName: hospital, dept: department, floor, visitType },
      });
      const pushRoute = () => actions.push({
        type: 'open_route',
        label: '查看院内路线',
        payload: { hospital, department, floor },
      });
      const pushMedsOcr = () => actions.push({
        type: 'open_meds_ocr',
        label: '拍照/相册识药',
        payload: { captureMode: 'camera' },
      });
      const pushExams = () => actions.push({
        type: 'open_exams',
        label: '查看检查单标注',
        payload: { examId: sense.latestExamRaw?.id || null },
      });

      if (slots.taskHint === 'exam_review') {
        pushExams();
        if (sense.dueMeds.length) pushBooking();
      } else if (slots.taskHint === 'med_ocr') {
        pushMedsOcr();
        if (sense.dueMeds.length) pushBooking();
      } else if (slots.intent === 'emergency' || slots.intent === 'booking_sync' || slots.intent === 'care_checkin') {
        pushBooking();
        pushRoute();
      } else if (slots.intent === 'med_check') {
        pushMedsOcr();
        if (sense.dueMeds.length) pushBooking();
      } else if (slots.intent === 'route_sync') {
        pushRoute();
        pushBooking();
      } else if (slots.intent === 'product_guide') {
        pushBooking();
        pushMedsOcr();
        pushExams();
        pushRoute();
      } else if (sense.dueMeds.length) {
        pushBooking();
      }
    }

    // 老人端 directAction
    let directAction = 'none';
    if (isElder) {
      if (slots.intent === 'emergency' || slots.taskHint === 'call_family') directAction = 'open_call';
      else if (slots.intent === 'route_sync') directAction = 'open_route';
    }

    // 安全确定性 / 语境化自然口语回执
    let safeReceiptText = '';
    let safeTtsText = '';
    if (proactive) {
      safeReceiptText = `已装配「${hShort}」${department}（${floor}，${visitTypeLabel}）协同提案${distanceKm != null ? `（距当前定位约 ${distanceKm}km）` : ''}。请点击一键批复同步老人端。`;
      safeTtsText = trimTts(`已为您准备好${hShort}${department}${visitTypeLabel}提案，请确认后同步老人端。`, 110);
    } else {
      const natural = buildNaturalReply({
        role,
        slots,
        nlu: slots.nluMeta || {},
        sense,
        resolved: { hospital, department, floor, visitType, distanceKm },
      });
      safeReceiptText = natural.receiptText;
      safeTtsText = natural.ttsText;
    }

    const useLlmSummary = !proactive && !slots.useNaturalReply && Boolean(slots.warmSummary);
    const candidateReceiptText = useLlmSummary
      ? (isElder ? slots.warmSummary : `${slots.warmSummary} ${safeReceiptText}`.trim())
      : safeReceiptText;
    const candidateTtsText = useLlmSummary
      ? trimTts(slots.warmSummary, isElder ? 110 : 120)
      : safeTtsText;

    const detail = draftKind
      ? `确定性规划完成：动作=${draftKind}，医院=${hShort}，科室=${department}（${floor} · ${visitTypeLabel}），targetKey=${targetKey}${slots.timeHint ? `，时段=${slots.timeHint}` : ''}${excludedDepts.length ? `，排除=${excludedDepts.join('/')}` : ''}，未允许模型直写数据库。`
      : `确定性规划完成：仅回复指引（directAction=${directAction}${slots.taskHint ? `，taskHint=${slots.taskHint}` : ''}），不写入挂号或用药表。`;

    return {
      proposalDraft,
      actions,
      directAction,
      recommendedHospitals: sense.recommendedHospitals,
      candidateReceiptText,
      candidateTtsText,
      safeReceiptText,
      safeTtsText,
      safeTitle,
      safeSummary,
      step: makeStep(3, 'plan', '确定性规划与提案装配', 'ok', detail, started),
    };
  }

  /* ---------------- Node 4: GuardNode（终审合规与防焦虑护栏） ---------------- */
  function runGuardNode({ role, engineMode, plan, priorSteps, slots }) {
    const started = performance.now();
    const isElder = role === 'elder';
    const reasons = [];

    const violatesMedical = (val) => typeof val === 'string' && security.PROHIBITED_MEDICAL_RE.test(val);
    const violatesAnxiety = (val) => isElder && typeof val === 'string' && ELDER_ANXIETY_RE.test(val);

    let receiptText = plan.candidateReceiptText;
    let ttsText = plan.candidateTtsText;
    let guardrailBlocked = false;
    let effectiveEngineMode = engineMode;

    if (violatesMedical(receiptText) || violatesMedical(ttsText)) {
      reasons.push('已拦截医疗禁用词并重写为中性模板');
      receiptText = plan.safeReceiptText;
      ttsText = plan.safeTtsText;
      guardrailBlocked = true;
    }
    if (violatesAnxiety(receiptText) || violatesAnxiety(ttsText)) {
      reasons.push('已拦截老人端敏感数量词并重写为温和模板');
      receiptText = plan.safeReceiptText;
      ttsText = plan.safeTtsText;
      guardrailBlocked = true;
    }

    let proposalDraft = plan.proposalDraft ? structuredClone(plan.proposalDraft) : null;
    if (proposalDraft) {
      if (violatesMedical(proposalDraft.title) || violatesMedical(proposalDraft.summary)) {
        reasons.push('已清洗提案文案中的禁用词');
        proposalDraft.title = sanitizeText(proposalDraft.title, '协同照护待确认提案', security);
        proposalDraft.summary = sanitizeText(proposalDraft.summary, '请家属核对详情并确认下一步安排。', security);
      }
      if (proposalDraft.evidenceText && violatesMedical(proposalDraft.evidenceText)) {
        reasons.push('已清洗提案依据中的禁用词');
        proposalDraft.evidenceText = null;
      }
      if (proposalDraft.elderTriggerText && (violatesMedical(proposalDraft.elderTriggerText) || (isElder && violatesAnxiety(proposalDraft.elderTriggerText)))) {
        reasons.push('已脱敏老人原话摘录');
        proposalDraft.elderTriggerText = '老人发起了一次照护托付（原文已安全脱敏）';
      }
      const p = proposalDraft.payload;
      p.hospital = sanitizeHospitalName(p.hospital);
      p.department = sanitizeDeptName(p.department);
      p.floor = p.floor ? sanitizeText(p.floor, '1楼', security) : null;
      p.drugName = p.drugName ? sanitizeDrugName(p.drugName) : null;
      p.note = p.note ? sanitizeText(p.note, '请携带医保卡与药盒前往核对。', security) : null;
    }

    const actions = plan.actions.map((action) => {
      if (violatesMedical(JSON.stringify(action))) {
        reasons.push('已清洗动作卡片中的禁用词');
        return { ...action, label: sanitizeText(action.label, '查看详情', security), payload: {} };
      }
      return action;
    });

    const sanitizedSteps = priorSteps.map((step) => {
      let detail = step.detail;
      if (violatesMedical(detail)) {
        reasons.push(`已脱敏节点 ${step.node} 轨迹文本`);
        detail = '已完成本节点确定性处理（敏感用语已安全脱敏）。';
      }
      if (violatesAnxiety(detail)) {
        reasons.push(`已剥离节点 ${step.node} 敏感数量表述`);
        detail = '已完成本节点安全感知与核对处理。';
      }
      return { ...step, detail };
    });

    if (guardrailBlocked && effectiveEngineMode === 'llm') {
      effectiveEngineMode = 'local_fallback';
    }

    // 二次兜底确认，绝不向调用方泄漏任何违禁词或老人端敏感数量词。
    if (violatesMedical(receiptText)) receiptText = isElder ? '收到啦，请安心休息，有需要请随时联系家人。' : '已为您完成安全整理，请以医生面诊与药盒为准。';
    if (violatesMedical(ttsText)) ttsText = isElder ? '收到啦，有需要随时联系家人。' : '已安全整理，请以医生面诊为准。';
    if (violatesAnxiety(receiptText)) receiptText = '收到啦，已通知家人帮您核对，请安心休息。';
    if (violatesAnxiety(ttsText)) ttsText = '收到啦，已通知家人帮您核对。';
    if (violatesMedical(JSON.stringify(slots))) reasons.push('槽位字段含受限词，未直接透传');

    security.assertMedicalSafe(receiptText);
    security.assertMedicalSafe(ttsText);
    security.assertMedicalSafe(ANBAN_DISCLAIMER);

    const sanitized = reasons.length > 0;
    const guardStep = makeStep(
      4,
      'guard',
      '终审合规与防焦虑护栏',
      sanitized ? 'sanitized' : 'ok',
      sanitized ? `护栏触发并完成重写：${reasons.join('；')}。` : (isElder ? '合规与温和表达终审通过。' : '合规检查通过：0 禁用词、老人端无敏感数量透出。'),
      started,
    );

    return {
      receiptText,
      ttsText,
      proposalDraft,
      actions,
      engineMode: effectiveEngineMode,
      guardrailBlocked,
      decisionTrace: [...sanitizedSteps, guardStep],
    };
  }

  function sanitizeElderReceipt(rawText) {
    let text = String(rawText || '').trim();
    if (!text || security.PROHIBITED_MEDICAL_RE.test(text) || ELDER_ANXIETY_RE.test(text)) {
      text = '家人已帮您确认就医与路线安排，请按现场标识和医生交代前往，有需要随时联系家人。';
    }
    security.assertMedicalSafe(text);
    return text;
  }

  function isElderOnline(family) {
    return typeof sse?.isRoleOnline === 'function' ? Boolean(sse.isRoleOnline(family.id, 'elder')) : false;
  }

  function guardElderNoticeCopy({ kind, title, text, ttsText, drugName, note, scheduledSlot } = {}) {
    const safeDrug = sanitizeText(
      drugName,
      kind === 'med_remind' ? '当前用药' : '常用药',
      security,
      { elderMode: true },
    );
    const trimmedNote = typeof note === 'string' ? note.trim() : '';
    const safeNote = trimmedNote &&
      !security.PROHIBITED_MEDICAL_RE.test(trimmedNote) &&
      !ELDER_ANXIETY_RE.test(trimmedNote)
      ? trimmedNote
      : null;
    const validSlot = typeof scheduledSlot === 'string' && REMINDER_TIME_RE.test(scheduledSlot) ? scheduledSlot : null;

    let defaultTitle;
    let defaultText;
    let defaultTts;
    if (kind === 'booking_sync') {
      defaultTitle = '家人已确认安排';
      defaultText = '家人已帮您确认就医与路线安排，请按现场标识和医生交代前往，有需要随时联系家人。';
      defaultTts = '家人已帮您安排好就医路线，到医院按路线走就好，有需要随时联系家人。';
    } else if (kind === 'med_confirmed') {
      defaultTitle = '家人已帮您核对用药';
      defaultText = `家人已帮您核对好${safeDrug}用法，按药盒说明服用就行${safeNote ? `（${safeNote}）` : ''}。`;
      defaultTts = trimTts(defaultText, 110);
    } else if (validSlot) {
      defaultTitle = `${validSlot} 到点吃药啦`;
      defaultText = `请按药盒说明服用${safeDrug}${safeNote ? `（${safeNote}）` : ''}。吃好后，告诉家人一声。`;
      defaultTts = trimTts(`现在是${validSlot}，${defaultText}`, 110);
    } else {
      defaultTitle = '该吃药啦';
      defaultText = `请按药盒说明服用${safeDrug}${safeNote ? `（${safeNote}）` : ''}。吃好后，告诉家人一声。`;
      defaultTts = trimTts(defaultText, 110);
    }

    let safeTitle = sanitizeText(title, defaultTitle, security, { elderMode: true });
    let safeText = sanitizeText(text, defaultText, security, { elderMode: true });
    let safeTts = sanitizeText(ttsText || safeText, defaultTts, security, { elderMode: true });
    safeTts = trimTts(safeTts, 110);

    if (ELDER_ANXIETY_RE.test(safeTitle)) safeTitle = defaultTitle;
    if (ELDER_ANXIETY_RE.test(safeText)) safeText = defaultText;
    if (ELDER_ANXIETY_RE.test(safeTts)) safeTts = defaultTts;

    security.assertMedicalSafe(safeTitle);
    security.assertMedicalSafe(safeText);
    security.assertMedicalSafe(safeTts);

    return { title: safeTitle, text: safeText, ttsText: safeTts };
  }

  function toElderNoticeView(notice) {
    const guarded = guardElderNoticeCopy({
      kind: notice.kind,
      title: notice.title,
      text: notice.text,
      ttsText: notice.ttsText,
      drugName: notice.drugName,
      scheduledSlot: notice.scheduledSlot,
    });
    return {
      id: notice.id,
      kind: notice.kind,
      targetId: notice.targetId ?? null,
      drugName: notice.drugName ? sanitizeText(notice.drugName, null, security, { elderMode: true }) : null,
      title: guarded.title,
      text: guarded.text,
      ttsText: guarded.ttsText,
      routeGuide: notice.routeGuide ? structuredClone(notice.routeGuide) : null,
      triggerSource: notice.triggerSource || 'manual',
      scheduledSlot: notice.scheduledSlot || null,
      status: notice.status,
      receiptState: notice.receiptState || (notice.status === 'acked' ? (notice.ackAction === 'seen' ? 'seen' : 'taken') : (notice.deliveredAt ? 'delivered' : 'sent')),
      createdAt: notice.createdAt,
      deliveredAt: notice.deliveredAt ?? null,
      seenAt: notice.seenAt ?? null,
      takenAt: notice.takenAt ?? null,
      ackedAt: notice.ackedAt ?? null,
      ackAction: notice.ackAction ?? null,
      ackLabel: notice.ackLabel ?? null,
      updatedAt: notice.updatedAt ?? notice.createdAt,
    };
  }

  function toFamilyNoticeView(notice) {
    const receiptState = notice.receiptState || (
      notice.status === 'acked'
        ? (notice.ackAction === 'seen' ? 'seen' : 'taken')
        : (notice.deliveredAt ? 'delivered' : 'sent')
    );
    return {
      id: notice.id,
      householdId: notice.householdId,
      kind: notice.kind,
      targetId: notice.targetId ?? null,
      drugName: notice.drugName ?? null,
      title: notice.title,
      text: notice.text,
      ttsText: notice.ttsText,
      routeGuide: notice.routeGuide ? structuredClone(notice.routeGuide) : null,
      triggerSource: notice.triggerSource || 'manual',
      scheduledSlot: notice.scheduledSlot || null,
      status: notice.status,
      receiptState,
      elderOnlineAtSend: Boolean(notice.elderOnlineAtSend),
      createdAt: notice.createdAt,
      deliveredAt: notice.deliveredAt ?? null,
      seenAt: notice.seenAt ?? null,
      takenAt: notice.takenAt ?? null,
      ackedAt: notice.ackedAt ?? null,
      ackAction: notice.ackAction ?? null,
      ackLabel: notice.ackLabel ?? null,
      updatedAt: notice.updatedAt ?? notice.createdAt,
    };
  }

  function expireStaleScheduledNotices(family, now = Date.now()) {
    const todayStr = formatLocalDate(now);
    const atIso = new Date(now).toISOString();
    let changed = false;
    for (const item of family.elderNotices || []) {
      if (!item || item.status !== 'pending' || item.triggerSource !== 'scheduled') continue;
      const noticeDate = (typeof item.scheduledDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.scheduledDate))
        ? item.scheduledDate
        : formatBeijingDate(item.createdAt);
      if (noticeDate && noticeDate < todayStr) {
        item.status = 'expired';
        item.updatedAt = atIso;
        changed = true;
      }
    }
    if (changed) store.persist();
    return changed;
  }

  function getElderPendingNotices(family, now = Date.now()) {
    expireStaleScheduledNotices(family, now);
    return [...(family.elderNotices || [])]
      .filter((item) => item && item.status === 'pending')
      .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0))
      .map(toElderNoticeView);
  }

  function getRecentElderNotices(family, limit = 20) {
    return [...(family.elderNotices || [])]
      .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0))
      .slice(0, limit)
      .map(toFamilyNoticeView);
  }

  function getLatestMedNotices(family) {
    const latestByKey = {};
    for (const notice of family.elderNotices || []) {
      if (!notice || notice.householdId !== family.id || notice.kind !== 'med_remind') continue;
      const key = notice.targetId || (notice.drugName ? `drug:${notice.drugName}` : notice.id);
      const prev = latestByKey[key];
      if (!prev) {
        latestByKey[key] = notice;
        continue;
      }
      const prevCreated = Date.parse(prev.createdAt || 0);
      const currCreated = Date.parse(notice.createdAt || 0);
      if (currCreated > prevCreated) {
        latestByKey[key] = notice;
      } else if (currCreated === prevCreated) {
        const prevRank = ELDER_NOTICE_STATE_RANK[prev.receiptState] ?? 0;
        const currRank = ELDER_NOTICE_STATE_RANK[notice.receiptState] ?? 0;
        if (currRank > prevRank) latestByKey[key] = notice;
      }
    }
    const result = {};
    for (const [k, notice] of Object.entries(latestByKey)) {
      result[k] = toFamilyNoticeView(notice);
    }
    return result;
  }

  /* ---------------- 主动照护提案自动合成 ---------------- */
  function syncProactiveProposals(householdIdOrFamily, { now = Date.now(), persist = true } = {}) {
    const family = typeof householdIdOrFamily === 'string'
      ? store.state.families.find((item) => item.id === householdIdOrFamily)
      : householdIdOrFamily;
    if (!family) return [];
    family.proposals ||= [];
    family.proactiveResolvedKeys ||= {};

    const sense = runSenseNode(family, { role: 'family', now });
    let candidate = null;
    if (sense.primaryDueMed) {
      const drugName = sanitizeDrugName(sense.primaryDueMed.drugName);
      candidate = {
        kind: 'booking_sync',
        targetKey: `med:${drugName}`,
        matterKey: 'followup:primary',
        triggerStateKey: `med:${sense.primaryDueMed.id}:${sense.primaryDueMed.updatedAt || sense.primaryDueMed.startDate || ''}`,
        text: `主动感知到${drugName}近期需核对续方`,
      };
    } else if (sense.nextVisit && sense.nextVisit.daysUntil != null && sense.nextVisit.daysUntil <= 7) {
      const dept = sanitizeDeptName(sense.nextVisit.dept || '全科医学');
      candidate = {
        kind: 'booking_sync',
        targetKey: `visit:${dept}`,
        matterKey: 'followup:primary',
        triggerStateKey: `visit:${sense.nextVisit.at}:${dept}`,
        text: `主动感知到近期复诊安排（${dept}）`,
      };
    }

    if (candidate) {
      const hasPending = family.proposals.some(
        (p) =>
          p.householdId === family.id &&
          p.kind === candidate.kind &&
          (p.targetKey === candidate.targetKey || p.matterKey === candidate.matterKey) &&
          p.status === 'pending_approval',
      );
      const alreadyResolved = family.proactiveResolvedKeys[candidate.targetKey] === candidate.triggerStateKey
        || family.proactiveResolvedKeys[candidate.matterKey] === candidate.triggerStateKey;

      if (!hasPending && !alreadyResolved) {
        const intentResult = {
          slots: {
            intent: 'booking_sync',
            targetDrug: sense.primaryDueMed ? sanitizeDrugName(sense.primaryDueMed.drugName) : null,
            hospitalHint: sense.nearestHospital?.name || null,
            departmentHint: sense.nextVisit?.dept || null,
            urgency: sense.primaryDueMed?.state === 'depleted' ? 'urgent' : 'soon',
            needRoute: true,
            warmSummary: '',
          },
          engineMode: 'local_fallback',
          step: makeStep(
            2,
            'intent',
            '受限语义槽位抽取',
            'ok',
            `确定性主动感知触发：intent=booking_sync，targetKey=${candidate.targetKey}，零模型调用。`,
            performance.now(),
          ),
        };
        const plan = runPlanNode({
          family,
          role: 'family',
          text: candidate.text,
          sense,
          slots: intentResult.slots,
          proactive: true,
        });
        const guarded = runGuardNode({
          role: 'family',
          engineMode: 'local_fallback',
          plan,
          priorSteps: [sense.step, intentResult.step, plan.step],
          slots: intentResult.slots,
        });
        if (guarded.proposalDraft) {
          const upsert = upsertProposal(family, {
            ...guarded.proposalDraft,
            origin: 'proactive_care',
            targetKey: candidate.targetKey,
            matterKey: candidate.matterKey,
            decisionTrace: guarded.decisionTrace,
            at: new Date(now).toISOString(),
          });
          if (upsert.changed && persist) store.persist();
        }
      }
    }

    return sortProposals(family.proposals).map((item) => structuredClone(item));
  }

  function getFamilyBundle(family, { now = Date.now() } = {}) {
    const proposals = syncProactiveProposals(family, { now });
    const sense = runSenseNode(family, { role: 'family', now });
    return {
      proposals,
      memorySummary: sense.memorySummary,
    };
  }

  function getProposals(family) {
    const bundle = getFamilyBundle(family);
    return {
      householdId: family.id,
      proposals: bundle.proposals,
      memorySummary: bundle.memorySummary,
      routeGuide: routeService ? routeService.buildRouteGuide(family, { readOnly: true }) : null,
      engineStatus: llm.getEngineStatus(),
    };
  }

  /* ---------------- 统一指令入口 POST /api/anban/command ---------------- */
  async function handleCommand(family, ctx, rawInput = {}) {
    const input = v.object(rawInput, 'body');
    rejectUnknownFields(input, ['text', 'role', 'intentHint', 'context'], 'body');
    const text = v.text(input.text, 'text', 500);
    const actualRole = ctx.kind === 'elder' ? 'elder' : 'family';
    if (input.role !== undefined) {
      const requestedRole = v.choice(input.role, ['elder', 'family'], 'role');
      if (requestedRole !== actualRole) v.fail(403, 'NOT_AUTHORIZED', '请求角色与当前登录身份不一致。');
    }
    const intentHint = input.intentHint === undefined || input.intentHint === null
      ? null
      : v.choice(input.intentHint, ANBAN_INTENTS, 'intentHint');

    let context = {};
    let overrideCoords = null;
    if (input.context !== undefined) {
      const ctxObj = v.object(input.context, 'context');
      rejectUnknownFields(ctxObj, ['lat', 'lng', 'hospitalHint', 'departmentHint', 'drugName'], 'context');
      if (ctxObj.lat !== undefined || ctxObj.lng !== undefined) {
        if (!Number.isFinite(ctxObj.lat) || !Number.isFinite(ctxObj.lng) ||
            Math.abs(ctxObj.lat) > 90 || Math.abs(ctxObj.lng) > 180) {
          v.fail(400, 'VALIDATION_ERROR', 'context 经纬度非法。');
        }
        overrideCoords = { lat: ctxObj.lat, lng: ctxObj.lng };
      }
      if (ctxObj.hospitalHint !== undefined && ctxObj.hospitalHint !== null) context.hospitalHint = v.text(ctxObj.hospitalHint, 'hospitalHint', 120);
      if (ctxObj.departmentHint !== undefined && ctxObj.departmentHint !== null) context.departmentHint = v.text(ctxObj.departmentHint, 'departmentHint', 120);
      if (ctxObj.drugName !== undefined && ctxObj.drugName !== null) context.drugName = v.text(ctxObj.drugName, 'drugName', 120);
    }

    const now = Date.now();
    // 1. SenseNode
    const sense = runSenseNode(family, { role: actualRole, now, overrideCoords });
    // 2. IntentNode
    const intentRes = await runIntentNode({ text, family, role: actualRole, intentHint, context, sense });
    // 3. PlanNode
    const plan = runPlanNode({ family, role: actualRole, text, sense, slots: intentRes.slots });
    // 4. GuardNode
    const guarded = runGuardNode({
      role: actualRole,
      engineMode: intentRes.engineMode,
      plan,
      priorSteps: [sense.step, intentRes.step, plan.step],
      slots: intentRes.slots,
    });

    let persistedProposal = null;
    let proposalAction = null;
    if (guarded.proposalDraft) {
      const upsert = upsertProposal(family, {
        ...guarded.proposalDraft,
        decisionTrace: guarded.decisionTrace,
        at: new Date(now).toISOString(),
      });
      persistedProposal = structuredClone(upsert.proposal);
      proposalAction = upsert.action;
      store.persist();
      const isUrgentProposal = persistedProposal.kind === 'care_checkin' && persistedProposal.targetKey === 'care:urgent';
      sse.publish(family.id, 'todo.updated', {
        resource: 'proposal',
        action: proposalAction === 'unchanged' ? 'updated' : proposalAction,
        ref: persistedProposal.id,
        proposalId: persistedProposal.id,
        kind: persistedProposal.kind,
        origin: persistedProposal.origin,
        status: persistedProposal.status,
        ...(isUrgentProposal ? { callId: persistedProposal.id, emergencyAt: persistedProposal.updatedAt } : {}),
        snapshotRequired: true,
      }, { audience: 'family' });
    }

    if (traces) {
      const recorder = traces.begin(family, 'anban_command', {
        role: actualRole,
        intent: intentRes.slots.intent,
        proposalId: persistedProposal?.id || null,
      }, {
        trigger: 'anban.command',
        audience: 'family',
        mode: guarded.guardrailBlocked ? 'deterministic_fallback' : intentRes.mode,
        engine: guarded.engineMode === 'llm' ? 'doubao_llm' : 'local_fallback',
        guardrailPassed: true,
        summary: `挂对科 4 节点流水线完成（${actualRole === 'elder' ? '老人端' : '家属端'} · ${guarded.engineMode} · ${intentRes.nluMode}）${persistedProposal ? `，提案 ${proposalAction}` : ''}。`,
      });
      recorder.trace.engineMode = guarded.engineMode;
      recorder.trace.role = actualRole;
      recorder.trace.guardrailBlocked = guarded.guardrailBlocked;
      recorder.trace.decisionTrace = guarded.decisionTrace;
      recorder.step('act', {
        engineMode: guarded.engineMode,
        intent: intentRes.slots.intent,
        proposalId: persistedProposal?.id || null,
        proposalAction,
      });
      recorder.step('verify', { verified: true, guardrailPassed: true, guardrailBlocked: guarded.guardrailBlocked });
      recorder.finish({
        engineMode: guarded.engineMode,
        intent: intentRes.slots.intent,
        proposalId: persistedProposal?.id || null,
        proposalAction,
        guardrailPassed: true,
        guardrailBlocked: guarded.guardrailBlocked,
      });
    }

    if (actualRole === 'elder') {
      return {
        receiptText: guarded.receiptText,
        ttsText: guarded.ttsText,
        directAction: plan.directAction,
        recommendedHospitals: plan.recommendedHospitals,
        engineMode: guarded.engineMode,
        nluMode: guarded.engineMode === 'llm' ? 'llm_enhanced' : 'domain_nlu',
        timeHint: intentRes.slots.timeHint || null,
        disclaimer: ANBAN_DISCLAIMER,
        proposalId: persistedProposal?.id || null,
        decisionTrace: guarded.decisionTrace,
      };
    }

    return {
      receiptText: guarded.receiptText,
      ttsText: guarded.ttsText,
      engineMode: guarded.engineMode,
      nluMode: guarded.engineMode === 'llm' ? 'llm_enhanced' : 'domain_nlu',
      timeHint: intentRes.slots.timeHint || null,
      disclaimer: ANBAN_DISCLAIMER,
      proposal: persistedProposal,
      actions: guarded.actions,
      recommendedHospitals: plan.recommendedHospitals,
      decisionTrace: guarded.decisionTrace,
    };
  }

  /* ---------------- 批复恢复执行 POST /api/anban/proposals/:id/approve ---------------- */
  function approveProposal(family, ctx, proposalId, rawInput = {}) {
    const id = v.id(proposalId, 'proposalId');
    family.proposals ||= [];
    family.proposalExecutions ||= {};
    family.proactiveResolvedKeys ||= {};

    const proposal = family.proposals.find((item) => item.id === id && item.householdId === family.id);
    if (!proposal) v.fail(404, 'NOT_FOUND', '提案不存在。');

    const input = v.object(rawInput, 'body');
    rejectUnknownFields(input, ['hospital', 'department', 'floor', 'visitType', 'appointmentAt', 'note', 'drugName'], 'body');

    // 校验覆盖参数合法性与禁诊护栏
    const overrides = {};
    if (input.hospital !== undefined) {
      overrides.hospital = v.text(input.hospital, 'hospital', 120);
      security.assertMedicalSafe(overrides.hospital);
    }
    if (input.department !== undefined) {
      overrides.department = v.text(input.department, 'department', 120);
      security.assertMedicalSafe(overrides.department);
    }
    if (input.floor !== undefined) {
      overrides.floor = input.floor === null ? null : v.text(input.floor, 'floor', 40);
      if (overrides.floor) security.assertMedicalSafe(overrides.floor);
    }
    if (input.visitType !== undefined) {
      const vt = v.choice(input.visitType, ['first', 'followup', 'follow_up'], 'visitType');
      overrides.visitType = vt === 'follow_up' ? 'followup' : vt;
    }
    if (input.appointmentAt !== undefined) {
      overrides.appointmentAt = v.date(input.appointmentAt, 'appointmentAt');
      if (!overrides.appointmentAt) v.fail(400, 'VALIDATION_ERROR', 'appointmentAt 非法。');
    }
    if (input.note !== undefined) {
      overrides.note = input.note === null ? null : v.text(input.note, 'note', 240);
      if (overrides.note) security.assertMedicalSafe(overrides.note);
    }
    if (input.drugName !== undefined) {
      overrides.drugName = input.drugName === null ? null : v.text(input.drugName, 'drugName', 120);
      if (overrides.drugName) security.assertMedicalSafe(overrides.drugName);
    }

    // 幂等保护：重复批准直接返回首次执行结果，不重复写库或推事件。
    if (proposal.status === 'approved') {
      const cached = family.proposalExecutions[proposal.id] || {};
      const routeGuide = cached.routeGuide || (routeService ? routeService.buildRouteGuide(family, { readOnly: true }) : null);
      const elderReceiptText = sanitizeElderReceipt(cached.elderReceiptText || '家人已帮您确认就医与路线安排，请安心等待。');
      const existingNotice = cached.elderNoticeId
        ? (family.elderNotices || []).find((item) => item.id === cached.elderNoticeId) || null
        : null;
      const elderOnline = isElderOnline(family);
      const status = existingNotice?.status || 'pending';
      return {
        proposal: structuredClone(proposal),
        booking: cached.booking ? structuredClone(cached.booking) : null,
        visit: cached.visit ? structuredClone(cached.visit) : null,
        nextVisit: cached.nextVisit ? structuredClone(cached.nextVisit) : daily.nextVisit(family),
        routeGuide,
        elderReceiptText,
        elderDelivery: {
          noticeId: existingNotice?.id || null,
          elderOnline,
          status,
          receiptState: existingNotice?.receiptState || (elderOnline ? 'delivered' : 'sent'),
          deliveredAt: existingNotice?.deliveredAt || null,
          seenAt: existingNotice?.seenAt || null,
          takenAt: existingNotice?.takenAt || null,
          ackAction: existingNotice?.ackAction || null,
          suggestCall: status === 'pending' && !elderOnline,
        },
        replayed: true,
      };
    }

    if (proposal.status === 'dismissed' || proposal.status === 'expired') {
      v.fail(409, 'PROPOSAL_STATE_CONFLICT', '该提案已结束，无法再次批复。');
    }

    // 合并覆盖参数
    proposal.payload = normalizeProposalPayload({
      ...proposal.payload,
      ...(overrides.hospital !== undefined ? { hospital: overrides.hospital } : {}),
      ...(overrides.department !== undefined ? { department: overrides.department } : {}),
      ...(overrides.floor !== undefined ? { floor: overrides.floor } : {}),
      ...(overrides.visitType !== undefined ? { visitType: overrides.visitType } : {}),
      ...(overrides.note !== undefined ? { note: overrides.note } : {}),
      ...(overrides.drugName !== undefined ? { drugName: overrides.drugName } : {}),
    });

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    let booking = null;
    let visit = null;
    let nextVisit = daily.nextVisit(family);
    let routeGuide = null;

    if (proposal.kind === 'booking_sync') {
      const existingAt = family.nextVisit?.at && Date.parse(family.nextVisit.at) > nowMs ? family.nextVisit.at : null;
      const appointmentAt = overrides.appointmentAt || existingAt || new Date(nowMs + 2 * DAY_MS).toISOString();
      const hospitalName = sanitizeHospitalName(proposal.payload.hospital || defaultHospitalName());
      const dept = sanitizeDeptName(proposal.payload.department || '全科医学');
      const floor = proposal.payload.floor ? sanitizeText(proposal.payload.floor, inferFloor(dept), security) : inferFloor(dept);
      const note = proposal.payload.note ? sanitizeText(proposal.payload.note, '请携带医保卡与药盒前往。', security) : null;
      const visitType = proposal.payload.visitType === 'first' ? 'first' : 'followup';

      const created = calls.createBooking(family, ctx, {
        hospitalName,
        dept,
        floor,
        note,
        appointmentAt,
        visitType,
      }, { emitElderBanner: false });

      booking = created.data.booking;
      visit = created.data.visit;
      nextVisit = created.data.nextVisit;
      routeGuide = created.data.routeGuide;
    } else {
      daily.fact(family, 'fill', '家属确认了挂对科协同提案。', now, proposal.id);
      routeGuide = routeService ? routeService.buildRouteGuide(family, { readOnly: true }) : null;
    }

    const safeHospital = sanitizeHospitalName(routeGuide?.hospital || proposal.payload.hospital || defaultHospitalName());
    const safeDept = sanitizeDeptName(routeGuide?.department || proposal.payload.department || '全科医学');
    const safeFloor = sanitizeText(routeGuide?.floor || proposal.payload.floor || '1楼', '1楼', security);
    const rawElderReceiptText = sanitizeElderReceipt(
      proposal.kind === 'booking_sync'
        ? `家人已帮您安排好「${safeHospital}」${safeDept}（${safeFloor}）。到医院按路线走就好，有需要随时联系家人。`
        : proposal.kind === 'med_check'
          ? '家人已帮您核对完用药卡，请按药盒和医生交代来，不清楚随时联系家人。'
          : proposal.kind === 'route_sync'
            ? `家人已帮您更新去「${safeHospital}」${safeDept}（${safeFloor}）的路线，点问路就能听。`
            : '家人已经收到您的消息，马上联系您，请安心休息。',
    );
    const guardedNotice = guardElderNoticeCopy({
      kind: 'booking_sync',
      title: '家人已确认安排',
      text: rawElderReceiptText,
      ttsText: trimTts(rawElderReceiptText, 110),
    });
    const elderReceiptText = guardedNotice.text;
    const elderOnline = isElderOnline(family);
    const notice = createElderNotice(family, {
      kind: 'booking_sync',
      targetId: proposal.id,
      drugName: proposal.payload.drugName || null,
      title: guardedNotice.title,
      text: guardedNotice.text,
      ttsText: guardedNotice.ttsText,
      routeGuide: routeGuide ? structuredClone(routeGuide) : null,
      elderOnlineAtSend: elderOnline,
      createdAt: now,
    });

    // 防止同状态反复弹出主动提案
    family.proactiveResolvedKeys[proposal.targetKey] = currentTriggerStateKey(family, proposal.targetKey);
    if (proposal.matterKey === 'followup:primary') {
      const senseForResolve = runSenseNode(family, { role: 'family', now: nowMs });
      if (senseForResolve.primaryDueMed) {
        const dueDrug = sanitizeDrugName(senseForResolve.primaryDueMed.drugName);
        const dueStateKey = `med:${senseForResolve.primaryDueMed.id}:${senseForResolve.primaryDueMed.updatedAt || senseForResolve.primaryDueMed.startDate || ''}`;
        family.proactiveResolvedKeys[`med:${dueDrug}`] = dueStateKey;
        family.proactiveResolvedKeys['followup:primary'] = dueStateKey;
      } else if (nextVisit?.at) {
        const vDept = sanitizeDeptName(nextVisit.dept || safeDept);
        family.proactiveResolvedKeys['followup:primary'] = `visit:${nextVisit.at}:${vDept}`;
      }
    }
    if (proposal.kind === 'booking_sync' && nextVisit?.at) {
      const visitDeptKey = `visit:${sanitizeDeptName(nextVisit.dept || safeDept)}`;
      family.proactiveResolvedKeys[visitDeptKey] = `visit:${nextVisit.at}:${sanitizeDeptName(nextVisit.dept || safeDept)}`;
    }

    proposal.status = 'approved';
    proposal.updatedAt = now;
    proposal.resolvedAt = now;
    proposal.resolvedBy = ctx.memberId;

    family.proposalExecutions[proposal.id] = {
      booking: booking ? structuredClone(booking) : null,
      visit: visit ? structuredClone(visit) : null,
      nextVisit: nextVisit ? structuredClone(nextVisit) : null,
      routeGuide: routeGuide ? structuredClone(routeGuide) : null,
      elderReceiptText,
      elderNoticeId: notice.id,
    };

    store.persist();

    const followupAudio = audio?.get?.('followup') || {
      audioFile: 'followup_remind.wav',
      audioUrl: '/public/shared/audio/followup_remind.wav',
    };
    sse.publish(family.id, 'reminder.banner', {
      bannerId: store.makeId('bnr'),
      noticeId: notice.id,
      kind: notice.kind,
      targetId: notice.targetId,
      proposalId: proposal.id,
      bookingId: booking?.id || null,
      title: guardedNotice.title,
      text: elderReceiptText,
      ttsText: guardedNotice.ttsText,
      elderReceiptText,
      hospitalName: safeHospital,
      dept: safeDept,
      floor: safeFloor,
      appointmentAt: nextVisit?.at || null,
      routeGuide: routeGuide ? structuredClone(routeGuide) : null,
      isDemo: true,
      source: 'anban_proposal_approved',
      at: now,
      channel: 'elder_banner',
      ...followupAudio,
    }, { audience: 'elder' });

    sse.publish(family.id, 'todo.updated', {
      resource: 'proposal',
      action: 'approved',
      ref: proposal.id,
      proposalId: proposal.id,
      noticeId: notice.id,
      kind: proposal.kind,
      origin: proposal.origin,
      status: 'approved',
      bookingId: booking?.id || null,
      snapshotRequired: true,
    }, { audience: 'family' });

    return {
      proposal: structuredClone(proposal),
      booking: booking ? structuredClone(booking) : null,
      visit: visit ? structuredClone(visit) : null,
      nextVisit: nextVisit ? structuredClone(nextVisit) : null,
      routeGuide: routeGuide ? structuredClone(routeGuide) : null,
      elderReceiptText,
      elderDelivery: {
        noticeId: notice.id,
        elderOnline,
        status: notice.status,
        receiptState: notice.receiptState,
        deliveredAt: notice.deliveredAt,
        seenAt: notice.seenAt,
        takenAt: notice.takenAt,
        ackAction: notice.ackAction,
        suggestCall: !elderOnline,
      },
      replayed: false,
    };
  }

  /* ---------------- 忽略提案 POST /api/anban/proposals/:id/dismiss ---------------- */
  function dismissProposal(family, ctx, proposalId, rawInput = {}) {
    const id = v.id(proposalId, 'proposalId');
    family.proposals ||= [];
    family.proactiveResolvedKeys ||= {};

    const proposal = family.proposals.find((item) => item.id === id && item.householdId === family.id);
    if (!proposal) v.fail(404, 'NOT_FOUND', '提案不存在。');

    const input = v.object(rawInput, 'body');
    rejectUnknownFields(input, ['reason'], 'body');
    if (input.reason !== undefined && input.reason !== null) {
      const reason = v.text(input.reason, 'reason', 200);
      security.assertMedicalSafe(reason);
    }

    if (proposal.status === 'dismissed') {
      return { proposal: structuredClone(proposal), replayed: true };
    }
    if (proposal.status === 'approved') {
      v.fail(409, 'PROPOSAL_STATE_CONFLICT', '该提案已批复执行，无法忽略。');
    }

    const now = new Date().toISOString();
    proposal.status = 'dismissed';
    proposal.updatedAt = now;
    proposal.resolvedAt = now;
    proposal.resolvedBy = ctx.memberId;
    family.proactiveResolvedKeys[proposal.targetKey] = currentTriggerStateKey(family, proposal.targetKey);
    if (proposal.matterKey === 'followup:primary') {
      const senseForDismiss = runSenseNode(family, { role: 'family', now: Date.now() });
      if (senseForDismiss.primaryDueMed) {
        const dueDrug = sanitizeDrugName(senseForDismiss.primaryDueMed.drugName);
        const dueStateKey = `med:${senseForDismiss.primaryDueMed.id}:${senseForDismiss.primaryDueMed.updatedAt || senseForDismiss.primaryDueMed.startDate || ''}`;
        family.proactiveResolvedKeys[`med:${dueDrug}`] = dueStateKey;
        family.proactiveResolvedKeys['followup:primary'] = dueStateKey;
      } else if (senseForDismiss.nextVisit?.at) {
        const vDept = sanitizeDeptName(senseForDismiss.nextVisit.dept || '全科医学');
        family.proactiveResolvedKeys[`visit:${vDept}`] = `visit:${senseForDismiss.nextVisit.at}:${vDept}`;
        family.proactiveResolvedKeys['followup:primary'] = `visit:${senseForDismiss.nextVisit.at}:${vDept}`;
      }
    }

    store.persist();

    sse.publish(family.id, 'todo.updated', {
      resource: 'proposal',
      action: 'dismissed',
      ref: proposal.id,
      proposalId: proposal.id,
      kind: proposal.kind,
      origin: proposal.origin,
      status: 'dismissed',
      snapshotRequired: true,
    }, { audience: 'family' });

    return { proposal: structuredClone(proposal), replayed: false };
  }

  /* ---------------- 双端提醒防漏队列与确认回执（V5.3） ---------------- */
  function remindElderNotice(family, _ctx, rawInput = {}) {
    const input = v.object(rawInput, 'body');
    rejectUnknownFields(input, ['kind', 'drugName', 'targetId', 'note'], 'body');
    const kind = v.choice(input.kind, ['med_remind', 'med_confirmed'], 'kind');
    const drugNameRaw = input.drugName === undefined || input.drugName === null
      ? null
      : v.text(input.drugName, 'drugName', 120);
    const targetId = input.targetId === undefined || input.targetId === null
      ? null
      : v.id(input.targetId, 'targetId');
    const noteRaw = input.note === undefined || input.note === null
      ? null
      : v.text(input.note, 'note', 200);

    let inferredDrugName = drugNameRaw;
    if (!inferredDrugName && targetId) {
      const med = (family.meds || []).find((item) => item.id === targetId);
      if (med?.drugName) inferredDrugName = med.drugName;
    }

    const guarded = guardElderNoticeCopy({
      kind,
      drugName: inferredDrugName,
      note: noteRaw,
    });
    const elderOnline = isElderOnline(family);
    const suggestCall = !elderOnline;
    const safeDrugName = inferredDrugName ? sanitizeDrugName(inferredDrugName) : null;
    const notice = createElderNotice(family, {
      kind,
      targetId,
      drugName: safeDrugName,
      title: guarded.title,
      text: guarded.text,
      ttsText: guarded.ttsText,
      routeGuide: null,
      elderOnlineAtSend: elderOnline,
    });

    daily.fact(
      family,
      'fill',
      kind === 'med_remind' ? '家属发送了吃药提醒。' : '家属同步了用药核对确认。',
      notice.createdAt,
      notice.id,
    );
    store.persist();

    const medAudio = audio?.get?.('med') || {
      audioFile: 'med_remind.wav',
      audioUrl: '/public/shared/audio/med_remind.wav',
    };
    sse.publish(family.id, 'reminder.banner', {
      bannerId: store.makeId('bnr'),
      noticeId: notice.id,
      kind: notice.kind,
      targetId: notice.targetId,
      title: notice.title,
      text: notice.text,
      ttsText: notice.ttsText,
      source: 'anban_elder_notice',
      at: notice.createdAt,
      channel: 'elder_banner',
      ...medAudio,
    }, { audience: 'elder' });

    sse.publish(family.id, 'todo.updated', {
      resource: 'elder_notice',
      action: 'created',
      ref: notice.id,
      noticeId: notice.id,
      kind: notice.kind,
      targetId: notice.targetId,
      drugName: notice.drugName,
      receiptState: notice.receiptState,
      deliveredAt: notice.deliveredAt,
      createdAt: notice.createdAt,
      elderOnline,
      suggestCall,
      snapshotRequired: true,
    }, { audience: 'family' });

    return {
      notice: toFamilyNoticeView(notice),
      elderOnline,
      suggestCall,
    };
  }

  function getPendingNotices(family, ctx) {
    expireStaleScheduledNotices(family);
    if (ctx.kind === 'elder') {
      const delivered = markElderNoticesDelivered(family);
      if (delivered.length > 0) {
        store.persist();
        sse.publish(family.id, 'todo.updated', {
          resource: 'elder_notice',
          action: 'delivered',
          ref: delivered[0].id,
          noticeId: delivered[0].id,
          noticeIds: delivered.map((item) => item.id),
          deliveredAt: delivered[0].deliveredAt,
          elderOnline: true,
          snapshotRequired: true,
        }, { audience: 'family' });
      }
      return { items: getElderPendingNotices(family) };
    }
    const items = [...(family.elderNotices || [])]
      .filter((item) => item && item.status === 'pending')
      .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0))
      .map(toFamilyNoticeView);
    return {
      items,
      recent: getRecentElderNotices(family),
      latestMedNotices: getLatestMedNotices(family),
      elderOnline: isElderOnline(family),
    };
  }

  function ackNotice(family, _ctx, noticeId, rawInput = {}) {
    const id = v.id(noticeId, 'noticeId');
    const input = v.object(rawInput, 'body');
    rejectUnknownFields(input, ['ackLabel', 'action'], 'body');
    let ackLabel = null;
    if (input.ackLabel !== undefined && input.ackLabel !== null) {
      const rawLabel = v.text(input.ackLabel, 'ackLabel', 40);
      ackLabel = sanitizeText(rawLabel, null, security, { elderMode: true });
    }
    const action = input.action === undefined || input.action === null
      ? undefined
      : v.choice(input.action, ['seen', 'taken'], 'action');

    expireStaleScheduledNotices(family);
    const res = ackElderNotice(family, id, { ackLabel, action });
    if (!res) v.fail(404, 'NOT_FOUND', '提醒记录不存在。');
    if (res.expired) v.fail(409, 'NOTICE_EXPIRED', '这条提醒已过期，不用再点了。');
    if (res.replayed) {
      return {
        notice: toElderNoticeView(res.notice),
        replayed: true,
      };
    }

    daily.fact(
      family,
      'press',
      res.notice.ackAction === 'taken' ? '她反馈已按提醒服药。' : '她确认看到了家人提醒。',
      res.notice.ackedAt,
      res.notice.id,
    );
    store.persist();

    sse.publish(family.id, 'todo.updated', {
      resource: 'elder_notice',
      action: 'acked',
      ref: res.notice.id,
      noticeId: res.notice.id,
      kind: res.notice.kind,
      targetId: res.notice.targetId,
      drugName: res.notice.drugName ?? null,
      receiptState: res.notice.receiptState,
      ackAction: res.notice.ackAction,
      deliveredAt: res.notice.deliveredAt,
      seenAt: res.notice.seenAt,
      takenAt: res.notice.takenAt,
      ackedAt: res.notice.ackedAt,
      ackLabel: res.notice.ackLabel,
      createdAt: res.notice.createdAt,
      updatedAt: res.notice.updatedAt,
      snapshotRequired: true,
    }, { audience: 'family' });

    return {
      notice: toElderNoticeView(res.notice),
      replayed: false,
    };
  }

  function pruneScheduledDispatches(family, nowMs) {
    if (!family.scheduledMedDispatches || typeof family.scheduledMedDispatches !== 'object') {
      family.scheduledMedDispatches = {};
      return;
    }
    const cutoff = formatLocalDate(nowMs - 7 * DAY_MS);
    for (const [k, rec] of Object.entries(family.scheduledMedDispatches)) {
      if (!rec || (rec.dateStr && rec.dateStr < cutoff)) {
        delete family.scheduledMedDispatches[k];
      }
    }
  }

  function hasTakenForSlot(family, medId, dateStr, slotTime) {
    return (family.elderNotices || []).some((n) => {
      if (!n || n.householdId !== family.id || n.kind !== 'med_remind' || n.targetId !== medId) return false;
      const isTaken = n.receiptState === 'taken' || n.ackAction === 'taken';
      if (!isTaken) return false;
      const ts = Date.parse(n.takenAt || n.ackedAt || n.createdAt || 0);
      if (!Number.isFinite(ts) || formatLocalDate(ts) !== dateStr) return false;
      if (n.scheduledSlot) return n.scheduledSlot === slotTime;
      return formatLocalHHMM(Date.parse(n.createdAt || 0)) === slotTime;
    });
  }

  function dispatchScheduledMedReminder(family, med, slotTime, options = {}) {
    if (typeof slotTime !== 'string' || !REMINDER_TIME_RE.test(slotTime.trim())) {
      v.fail(400, 'VALIDATION_ERROR', 'slotTime 必须是合法的 HH:MM 时间格式。');
    }
    const slot = slotTime.trim();
    const nowMs = options.now ?? Date.now();
    const atIso = new Date(nowMs).toISOString();
    const dateStr = options.dateStr || formatLocalDate(nowMs);
    const dedupKey = `${family.id}|${med.id}|${dateStr}|${slot}`;

    family.scheduledMedDispatches ||= {};
    pruneScheduledDispatches(family, nowMs);

    const existingDispatch = family.scheduledMedDispatches[dedupKey];
    if (existingDispatch) {
      const existingNotice = (family.elderNotices || []).find((item) => item && item.id === existingDispatch.noticeId) || null;
      const elderOnline = isElderOnline(family);
      return {
        skipped: true,
        replayed: true,
        reason: 'already_dispatched',
        dedupKey,
        scheduledSlot: slot,
        triggerSource: 'scheduled',
        notice: existingNotice ? toFamilyNoticeView(existingNotice) : null,
        elderOnline,
        suggestCall: !elderOnline,
      };
    }

    const takenNotice = (family.elderNotices || []).find((n) => {
      if (!n || n.householdId !== family.id || n.kind !== 'med_remind' || n.targetId !== med.id) return false;
      if (!(n.receiptState === 'taken' || n.ackAction === 'taken')) return false;
      const ts = Date.parse(n.takenAt || n.ackedAt || n.createdAt || 0);
      if (!Number.isFinite(ts) || formatLocalDate(ts) !== dateStr) return false;
      if (n.scheduledSlot) return n.scheduledSlot === slot;
      return formatLocalHHMM(Date.parse(n.createdAt || 0)) === slot;
    });
    if (takenNotice) {
      const elderOnline = isElderOnline(family);
      return {
        skipped: true,
        replayed: true,
        reason: 'already_taken',
        dedupKey,
        scheduledSlot: slot,
        triggerSource: 'scheduled',
        notice: toFamilyNoticeView(takenNotice),
        elderOnline,
        suggestCall: !elderOnline,
      };
    }

    const safeDrugName = med.drugName ? sanitizeDrugName(med.drugName) : '当前用药';
    const guarded = guardElderNoticeCopy({
      kind: 'med_remind',
      drugName: safeDrugName,
      scheduledSlot: slot,
    });
    const elderOnline = isElderOnline(family);
    const suggestCall = !elderOnline;
    const notice = createElderNotice(family, {
      kind: 'med_remind',
      targetId: med.id,
      drugName: safeDrugName,
      title: guarded.title,
      text: guarded.text,
      ttsText: guarded.ttsText,
      routeGuide: null,
      triggerSource: 'scheduled',
      scheduledSlot: slot,
      elderOnlineAtSend: elderOnline,
      createdAt: atIso,
    });

    family.scheduledMedDispatches[dedupKey] = {
      noticeId: notice.id,
      dispatchedAt: atIso,
      dateStr,
      slotTime: slot,
    };
    daily.fact(family, 'clock', '到点自动发送了吃药提醒。', notice.createdAt, notice.id);
    store.persist();

    const medAudio = audio?.get?.('med') || {
      audioFile: 'med_remind.wav',
      audioUrl: '/public/shared/audio/med_remind.wav',
    };
    sse.publish(family.id, 'reminder.banner', {
      bannerId: store.makeId('bnr'),
      noticeId: notice.id,
      kind: notice.kind,
      targetId: notice.targetId,
      drugName: notice.drugName,
      title: notice.title,
      text: notice.text,
      ttsText: notice.ttsText,
      triggerSource: 'scheduled',
      scheduledSlot: slot,
      source: 'scheduled_med_reminder',
      at: notice.createdAt,
      channel: 'elder_banner',
      ...medAudio,
    }, { audience: 'elder' });

    sse.publish(family.id, 'todo.updated', {
      resource: 'elder_notice',
      action: 'created',
      ref: notice.id,
      noticeId: notice.id,
      kind: notice.kind,
      targetId: notice.targetId,
      drugName: notice.drugName,
      triggerSource: 'scheduled',
      scheduledSlot: slot,
      receiptState: notice.receiptState,
      deliveredAt: notice.deliveredAt,
      createdAt: notice.createdAt,
      elderOnline,
      suggestCall,
      snapshotRequired: true,
    }, { audience: 'family' });

    return {
      skipped: false,
      replayed: false,
      reason: null,
      dedupKey,
      scheduledSlot: slot,
      triggerSource: 'scheduled',
      notice: toFamilyNoticeView(notice),
      elderOnline,
      suggestCall,
    };
  }

  function triggerScheduledMedReminder(family, _ctx, medId, rawInput = {}) {
    const input = v.object(rawInput, 'body');
    rejectUnknownFields(input, ['slotTime'], 'body');
    const med = v.find(family.meds || [], medId, '用药清单');
    if (med.status !== 'active') {
      if (med.status === 'stopped') v.fail(409, 'MED_STOPPED', '已停用药品无法触发提醒。');
      v.fail(409, 'MED_NOT_ACTIVE', '请先核对药盒生效后再触发到点提醒');
    }
    const nowMs = Date.now();
    const dateStr = formatLocalDate(nowMs);
    let slotTime;
    if (input.slotTime !== undefined && input.slotTime !== null) {
      if (typeof input.slotTime !== 'string' || !REMINDER_TIME_RE.test(input.slotTime.trim())) {
        v.fail(400, 'VALIDATION_ERROR', 'slotTime 必须是合法的 HH:MM 时间格式。');
      }
      slotTime = input.slotTime.trim();
    } else {
      const configured = sanitizeReminderTimes(med.reminderTimes);
      family.scheduledMedDispatches ||= {};
      const unused = configured.find((slot) => (
        !family.scheduledMedDispatches[`${family.id}|${med.id}|${dateStr}|${slot}`] &&
        !hasTakenForSlot(family, med.id, dateStr, slot)
      ));
      slotTime = unused || formatLocalHHMM(nowMs);
    }
    const res = dispatchScheduledMedReminder(family, med, slotTime, { now: nowMs, dateStr });
    return { status: res.skipped ? 200 : 201, data: res };
  }

  function checkScheduledMedReminders(now = Date.now()) {
    const dateStr = formatLocalDate(now);
    const nowHHMM = formatLocalHHMM(now);
    const dispatched = [];
    for (const family of store.state.families || []) {
      if (!family || !Array.isArray(family.meds)) continue;
      for (const med of family.meds) {
        if (!med || med.status !== 'active') continue;
        const times = sanitizeReminderTimes(med.reminderTimes);
        if (!times.length || med.autoRemindEnabled === false) continue;
        if (!times.includes(nowHHMM)) continue;
        dispatched.push(dispatchScheduledMedReminder(family, med, nowHHMM, { now, dateStr }));
      }
    }
    return dispatched;
  }

  return {
    syncProactiveProposals,
    getFamilyBundle,
    getProposals,
    handleCommand,
    approveProposal,
    dismissProposal,
    remindElderNotice,
    dispatchScheduledMedReminder,
    triggerScheduledMedReminder,
    checkScheduledMedReminders,
    getPendingNotices,
    ackNotice,
    getElderPendingNotices,
    getRecentElderNotices,
    getLatestMedNotices,
    getElderOnline: isElderOnline,
  };
}

module.exports = {
  createAnbanEngine,
  ANBAN_DISCLAIMER,
  ELDER_ANXIETY_RE,
  ANBAN_INTENTS,
  ANBAN_ACTION_TYPES,
};
