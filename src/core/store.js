'use strict';

/**
 * src/core/store.js
 * 零第三方依赖的多租户 JSON 存储。
 *
 * 设计要点：
 *  - 原子落盘：先写临时文件，再 rename 覆盖，避免中途断电留下半截文件。
 *  - 多租户：families[] 每户独立，含老人 / 家属成员 / 待办 / 检查单 / 就医 / 位置共享窗口。
 *  - 演示种子：无锡新吴 · 6 天慢病复诊雷达；所有姓名、电话、地址均为合成演示数据。
 *  - resetDemoState()：一键复原到种子态，供 POST /api/demo/reset 调用。
 *
 * 所有路径使用 path.join，Windows / macOS 跨平台。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const nowIso = () => new Date().toISOString();
const BEIJING_OFFSET_MS = 8 * 3600000;
const DAY_MS = 86400000;

const PROPOSAL_KINDS = Object.freeze(['booking_sync', 'med_check', 'route_sync', 'care_checkin']);
const PROPOSAL_ORIGINS = Object.freeze(['proactive_care', 'elder_request', 'family_command']);
const PROPOSAL_STATUSES = Object.freeze(['pending_approval', 'approved', 'dismissed', 'expired']);
const PROPOSAL_ORIGIN_PRIORITY = Object.freeze({ elder_request: 3, family_command: 2, proactive_care: 1 });
const PROPOSAL_STATUS_RANK = Object.freeze({ pending_approval: 0, approved: 1, dismissed: 2, expired: 3 });
const PROPOSAL_PAYLOAD_KEYS = Object.freeze(['hospital', 'department', 'floor', 'visitType', 'distanceKm', 'drugName', 'note']);
const ELDER_NOTICE_KINDS = Object.freeze(['booking_sync', 'med_confirmed', 'med_remind']);
const ELDER_NOTICE_STATUSES = Object.freeze(['pending', 'acked', 'expired']);
const ELDER_NOTICE_STATES = Object.freeze(['sent', 'delivered', 'seen', 'taken']);
const ELDER_NOTICE_STATE_RANK = Object.freeze({ sent: 0, delivered: 1, seen: 2, taken: 3 });
const ELDER_NOTICE_ACK_ACTIONS = Object.freeze(['seen', 'taken']);
const MAX_ELDER_NOTICES = 50;
const REMINDER_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_REMINDER_TIMES = 4;

function sanitizeReminderTimes(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const t = raw.trim();
    if (REMINDER_TIME_RE.test(t)) seen.add(t);
  }
  return [...seen].sort().slice(0, MAX_REMINDER_TIMES);
}

function createElderNotice(family, input = {}) {
  family.elderNotices ||= [];
  const kind = ELDER_NOTICE_KINDS.includes(input.kind) ? input.kind : 'med_remind';
  const createdAt = input.createdAt || nowIso();
  const elderOnlineAtSend = Boolean(input.elderOnlineAtSend);
  const deliveredAt = input.deliveredAt || (elderOnlineAtSend ? createdAt : null);
  const notice = {
    id: input.id || makeId('ntc'),
    householdId: family.id,
    kind,
    targetId: input.targetId ?? null,
    drugName: input.drugName ?? null,
    title: String(input.title || ''),
    text: String(input.text || ''),
    ttsText: String(input.ttsText || input.text || ''),
    routeGuide: input.routeGuide ? structuredClone(input.routeGuide) : null,
    triggerSource: input.triggerSource === 'scheduled' ? 'scheduled' : 'manual',
    scheduledSlot: typeof input.scheduledSlot === 'string' && REMINDER_TIME_RE.test(input.scheduledSlot) ? input.scheduledSlot : null,
    status: 'pending',
    receiptState: deliveredAt ? 'delivered' : 'sent',
    elderOnlineAtSend,
    createdAt,
    deliveredAt,
    seenAt: null,
    takenAt: null,
    ackedAt: null,
    ackAction: null,
    ackLabel: null,
    updatedAt: createdAt,
  };
  family.elderNotices.unshift(notice);
  if (family.elderNotices.length > MAX_ELDER_NOTICES) {
    const pending = family.elderNotices.filter((item) => item.status === 'pending');
    const acked = family.elderNotices
      .filter((item) => item.status !== 'pending')
      .slice(0, Math.max(0, MAX_ELDER_NOTICES - pending.length));
    family.elderNotices = [...pending, ...acked];
  }
  return structuredClone(notice);
}

function markElderNoticesDelivered(family, at = nowIso()) {
  family.elderNotices ||= [];
  const updated = [];
  for (const notice of family.elderNotices) {
    if (!notice || notice.householdId !== family.id) continue;
    if (notice.status !== 'pending' || notice.deliveredAt) continue;
    notice.deliveredAt = at;
    notice.updatedAt = at;
    if ((ELDER_NOTICE_STATE_RANK[notice.receiptState] ?? 0) < ELDER_NOTICE_STATE_RANK.delivered) {
      notice.receiptState = 'delivered';
    }
    updated.push(structuredClone(notice));
  }
  return updated;
}

function ackElderNotice(family, noticeId, options = {}) {
  family.elderNotices ||= [];
  const notice = family.elderNotices.find((item) => item.id === noticeId && item.householdId === family.id);
  if (!notice) return null;
  if (notice.status === 'expired') {
    return { notice: structuredClone(notice), replayed: true, expired: true };
  }
  const effectiveAction = notice.kind !== 'med_remind'
    ? 'seen'
    : (options.action === 'seen' ? 'seen' : 'taken');
  const currentRank = ELDER_NOTICE_STATE_RANK[notice.receiptState]
    ?? (notice.status === 'acked' ? (notice.ackAction === 'seen' ? 2 : 3) : 0);
  const targetRank = ELDER_NOTICE_STATE_RANK[effectiveAction];
  if (targetRank <= currentRank) {
    return { notice: structuredClone(notice), replayed: true };
  }
  const at = options.ackedAt || nowIso();
  notice.status = 'acked';
  notice.deliveredAt ||= at;
  notice.seenAt ||= at;
  if (effectiveAction === 'taken') {
    notice.takenAt = at;
  }
  notice.receiptState = effectiveAction;
  notice.ackAction = effectiveAction;
  notice.ackedAt = at;
  notice.ackLabel = options.ackLabel || (
    effectiveAction === 'taken'
      ? '已吃药，告诉家人'
      : (notice.kind === 'med_remind' ? '先知道了' : '我知道了')
  );
  notice.updatedAt = at;
  return { notice: structuredClone(notice), replayed: false };
}

function normalizeProposalPayload(payload = {}) {
  const source = payload && typeof payload === 'object' ? payload : {};
  return {
    hospital: source.hospital ?? null,
    department: source.department ?? null,
    floor: source.floor ?? null,
    visitType: source.visitType ?? null,
    distanceKm: source.distanceKm ?? null,
    drugName: source.drugName ?? null,
    note: source.note ?? null,
  };
}

function proposalPriority(proposal) {
  if (!proposal) return 0;
  if (proposal.kind === 'care_checkin' && proposal.targetKey === 'care:urgent') return 4;
  if (proposal.origin === 'elder_request') return 3;
  if (proposal.origin === 'family_command') return 2;
  if (proposal.origin === 'proactive_care') return 1;
  return 0;
}

function sortProposals(proposals = []) {
  return [...proposals].sort((a, b) => {
    const rankDiff = (PROPOSAL_STATUS_RANK[a.status] ?? 9) - (PROPOSAL_STATUS_RANK[b.status] ?? 9);
    if (rankDiff !== 0) return rankDiff;
    const priorityDiff = proposalPriority(b) - proposalPriority(a);
    if (priorityDiff !== 0) return priorityDiff;
    return Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0);
  });
}

function upsertProposal(family, input) {
  family.proposals ||= [];
  const at = input.at || nowIso();
  const matterKey = input.matterKey || input.targetKey;
  const existing = family.proposals.find(
    (p) =>
      p.householdId === family.id &&
      p.kind === input.kind &&
      (p.targetKey === input.targetKey || (matterKey && p.matterKey === matterKey)) &&
      p.status === 'pending_approval',
  );
  if (existing) {
    if (!existing.matterKey) existing.matterKey = matterKey;
    if (input.origin === 'proactive_care') {
      if (!existing.evidenceText && typeof input.evidenceText === 'string' && input.evidenceText.trim()) {
        existing.evidenceText = input.evidenceText;
        existing.updatedAt = at;
        return { proposal: existing, action: 'unchanged', changed: true };
      }
      return { proposal: existing, action: 'unchanged', changed: false };
    }
    const existingPriority = PROPOSAL_ORIGIN_PRIORITY[existing.origin] ?? 0;
    const incomingPriority = PROPOSAL_ORIGIN_PRIORITY[input.origin] ?? 0;
    if (incomingPriority >= existingPriority) {
      existing.origin = input.origin;
    }
    if (matterKey) existing.matterKey = matterKey;
    if (typeof input.evidenceText === 'string' && input.evidenceText.trim()) {
      existing.evidenceText = input.evidenceText;
    }
    if (typeof input.elderTriggerText === 'string' && input.elderTriggerText.trim()) {
      existing.elderTriggerText = input.elderTriggerText;
    }
    const nextPayload = normalizeProposalPayload(existing.payload);
    const incomingPayload = input.payload && typeof input.payload === 'object' ? input.payload : {};
    for (const key of PROPOSAL_PAYLOAD_KEYS) {
      if (incomingPayload[key] !== null && incomingPayload[key] !== undefined) {
        nextPayload[key] = incomingPayload[key];
      }
    }
    existing.payload = nextPayload;
    if (input.title !== undefined) existing.title = input.title;
    if (input.summary !== undefined) existing.summary = input.summary;
    existing.decisionTrace = structuredClone(input.decisionTrace || []);
    existing.updatedAt = at;
    return { proposal: existing, action: 'merged', changed: true };
  }
  const proposal = {
    id: makeId('prop'),
    householdId: family.id,
    kind: input.kind,
    origin: input.origin,
    status: 'pending_approval',
    targetKey: input.targetKey,
    matterKey,
    evidenceText: input.evidenceText ?? null,
    title: input.title,
    summary: input.summary,
    elderTriggerText: input.elderTriggerText ?? null,
    payload: normalizeProposalPayload(input.payload),
    decisionTrace: structuredClone(input.decisionTrace || []),
    createdAt: at,
    updatedAt: at,
    resolvedAt: null,
    resolvedBy: null,
  };
  family.proposals.unshift(proposal);
  return { proposal, action: 'created', changed: true };
}

/** 生成一个可排序的短 ID：<prefix>_<base36 时间戳><随机> */
function makeId(prefix) {
  const t = Date.now().toString(36);
  const r = crypto.randomBytes(4).toString('hex');
  return `${prefix}_${t}${r}`;
}

function beijingDate(offsetDays = 0, now = Date.now()) {
  return new Date(now + BEIJING_OFFSET_MS + offsetDays * DAY_MS).toISOString().slice(0, 10);
}

function medicationSeed(seed) {
  const history = Object.entries(seed)
    .filter(([field]) => !['id', 'updatedAt', 'history'].includes(field))
    .map(([field, to]) => ({ at: seed.filledAt, field, from: null, to, by: seed.filledBy }));
  return { ...seed, history };
}

/**
 * 演示种子数据。所有字段均为合成演示数据，不构成真实医疗结论、预约或急救承诺。
 * Token 为本地演示长链，仅用于联调与验收；生产部署必须替换。
 */
function seedState() {
  const t0 = nowIso();
  const now = Date.parse(t0);
  const inSixDays = new Date(`${beijingDate(6, now)}T09:30:00+08:00`).toISOString();
  const thirtyDaysAgo = new Date(now - 30 * DAY_MS).toISOString();
  const xinwuAddress = '无锡市新吴区演示社区88号3栋2单元502室';
  const hospitalName = '演示医院（无锡新吴示范院区）';

  const fam1 = {
    id: 'fam_demo_001',
    name: '王秀兰家庭',
    createdAt: t0,
    elder: {
      id: 'eld_demo_001',
      name: '王秀兰',
      ageBand: 'elder',
      birthYear: 1958,
      phone: '138****0001',
      token: 'demo-elder-001',
    },
    members: [
      {
        id: 'mem_demo_admin',
        name: '小李',
        role: 'admin',
        phone: '139****0001',
        token: 'demo-member-admin',
        status: 'active',
        joinedAt: t0,
        createdAt: t0,
      },
      {
        id: 'mem_demo_member',
        name: '小王',
        role: 'member',
        phone: '139****0002',
        token: 'demo-member-002',
        status: 'active',
        joinedAt: t0,
        createdAt: t0,
      },
    ],
    requests: [
      {
        id: 'req_demo_001',
        kind: 'unwell',
        source: 'elder',
        status: 'new',
        symptom: '最近降压药快吃完了，想去社区医院顺便复查下血压',
        createdAt: t0,
        viewedAt: null,
        triage: {
          urgency: 1,
          department: '全科医学',
          summary: '建议按近期复诊安排前往社区全科门诊续方，并请医生复核近期血压记录。',
        },
        authorization: {
          status: 'granted',
          grantedAt: t0,
          expiresAt: new Date(now + 12 * 3600 * 1000).toISOString(),
          fields: ['symptoms', 'triage', 'basicProfile'],
          sharedDetails: {
            symptoms: ['最近降压药快吃完了，想去社区医院顺便复查下血压'],
            triage: {
              urgency: 1,
              department: '全科医学',
              summary: '建议按近期复诊安排前往社区全科门诊续方，并请医生复核近期血压记录。',
            },
            basicProfile: { nickname: '王秀兰', ageBand: 'elder' },
          },
        },
      },
    ],
    todos: [
      {
        id: 'todo_demo_001',
        kind: 'request',
        title: '降压药快吃完了，请家人帮忙核对复诊',
        source: 'elder',
        pinned: true,
        pinnedAt: t0,
        dueAt: null,
        remindAt: null,
        status: 'pending',
        createdAt: t0,
        doneAt: null,
        doneBy: null,
      },
      {
        id: 'todo_demo_002',
        kind: 'followup',
        title: '六天后复诊，请核对门诊安排',
        source: 'hospital',
        pinned: false,
        pinnedAt: null,
        dueAt: inSixDays,
        remindAt: null,
        status: 'pending',
        createdAt: t0,
        doneAt: null,
        doneBy: null,
      },
    ],
    exams: [
      {
        id: 'exam_demo_001',
        visitId: 'vis_demo_001',
        title: '血常规',
        hospitalName,
        examItems: ['血常规'],
        images: [],
        result: {
          status: 'waiting',
          summary: null,
          abnormal: [],
          metrics: [],
          reportedAt: null,
          source: null,
        },
        createdAt: t0,
      },
    ],
    visits: [
      {
        id: 'vis_demo_001',
        hospitalId: 'hosp_demo_001',
        hospitalName,
        dept: '心内科',
        appointmentAt: null,
        status: 'in_exam',
        finishedAt: null,
        diagnosis: null,
        prescriptions: [],
        isDemo: true,
      },
      {
        id: 'vis_demo_first',
        hospitalId: 'hosp_demo_001',
        hospitalName,
        dept: '全科医学',
        floor: '1楼',
        note: '首诊记录为合成演示数据',
        appointmentAt: thirtyDaysAgo,
        status: 'finished',
        finishedAt: thirtyDaysAgo,
        diagnosis: null,
        prescriptions: ['氨氯地平片'],
        prescriptionMeds: [
          { drugName: '氨氯地平片', form: '片剂', perDose: 1, freqPerDay: 1, timing: '饭后' },
        ],
        followUpAt: inSixDays,
        followUpNote: '请带上用药清单和最近检查单复诊。',
        visitType: 'first',
        isDemo: true,
        source: 'demo_first_visit',
      },
    ],
    nextVisit: {
      at: inSixDays,
      dept: '全科医学',
      floor: '1楼',
      note: '请带用药清单和检查单；演示安排，不是真实预约。',
      hospitalName,
      isDemo: true,
      source: 'demo_followup_seed',
    },
    locationShare: {
      active: false,
      expiresAt: null,
      last: null,
    },
    notifyPrefs: [
      { memberId: 'mem_demo_admin', channels: ['outbox', 'sse'], quietHours: null },
      { memberId: 'mem_demo_member', channels: ['outbox', 'sse'], quietHours: null },
    ],
  };

  const fam2 = {
    id: 'fam_demo_002',
    name: '李大爷家庭',
    createdAt: t0,
    elder: {
      id: 'eld_demo_002',
      name: '李大爷',
      ageBand: 'elder',
      birthYear: 1950,
      phone: '137****0002',
      token: 'demo-elder-002',
    },
    members: [
      {
        id: 'mem_demo_admin2',
        name: '李女士',
        role: 'admin',
        phone: '136****0002',
        token: 'demo-member-003',
        status: 'active',
        joinedAt: t0,
        createdAt: t0,
      },
    ],
    requests: [],
    todos: [
      {
        id: 'todo_demo_010',
        kind: 'med',
        title: '家人提醒核对用药清单',
        source: 'system',
        pinned: false,
        pinnedAt: null,
        dueAt: null,
        remindAt: null,
        status: 'pending',
        createdAt: t0,
        doneAt: null,
        doneBy: null,
      },
    ],
    exams: [],
    visits: [],
    nextVisit: null,
    locationShare: { active: false, expiresAt: null, last: null },
    notifyPrefs: [{ memberId: 'mem_demo_admin2', channels: ['outbox', 'sse'], quietHours: null }],
  };

  for (const family of [fam1, fam2]) {
    family.meds = [];
    family.calls = [];
    family.checkins = [{ id: `chk_${family.id}`, type: 'ok', at: t0, ackAt: null, ackBy: null }];
    family.emergencyContacts = [];
    family.homeAddress = null;
    family.customHospitals = [];
    family.proposals = [];
    family.elderNotices = [];
    family.proactiveResolvedKeys = {};
    family.proposalExecutions = {};
    family.bookingExecutions = {};
    family.scheduledMedDispatches = {};
    family.factLogs = [{ id: makeId('log'), kind: 'press', text: '她按了「报平安」。', at: t0, ref: family.checkins[0].id }];
  }
  fam1.latestLocation = {
    lat: 31.5486,
    lng: 120.3698,
    accuracy: 25,
    source: 'demo_fallback',
    label: '无锡市新吴区旺庄示范社区',
    updatedAt: t0,
    updatedBy: 'seed',
    expiresAt: null,
  };
  fam2.latestLocation = {
    lat: 31.5632,
    lng: 120.3915,
    accuracy: 30,
    source: 'demo_fallback',
    label: '无锡市新吴区江溪示范社区',
    updatedAt: t0,
    updatedBy: 'seed',
    expiresAt: null,
  };

  // 30 片、每天 1 片、已用 24 天：开始日按北京时间反推，任何一天 reset 都恰好剩 6 天。
  const mainStartDate = beijingDate(-24, now);
  const futureStartDate = beijingDate(0, now);
  fam1.meds = [
    medicationSeed({
      id: 'med_demo_001', drugName: '氨氯地平片', form: '片剂', perDose: 1, freqPerDay: 1,
      timing: '饭后', boxCount: 1, perBox: 30, startDate: mainStartDate,
      reminderTimes: ['08:00'], autoRemindEnabled: true,
      source: 'elder_confirmed', filledBy: 'mem_demo_admin', filledAt: t0,
      confirmedAt: t0, status: 'active', updatedAt: t0,
    }),
    medicationSeed({
      id: 'med_demo_002', drugName: '二甲双胍片', form: '片剂', perDose: 1, freqPerDay: 1,
      timing: '饭后', boxCount: 2, perBox: 30, startDate: futureStartDate,
      reminderTimes: ['08:00'], autoRemindEnabled: true,
      source: 'family', filledBy: 'mem_demo_admin', filledAt: t0,
      confirmedAt: t0, status: 'active', updatedAt: t0,
    }),
    medicationSeed({
      id: 'med_demo_003', drugName: '阿托伐他汀钙片', form: '片剂', perDose: 1, freqPerDay: 1,
      timing: '晚饭后', boxCount: 1, perBox: 14, startDate: futureStartDate,
      reminderTimes: ['21:00'], autoRemindEnabled: true,
      source: 'family', filledBy: 'mem_demo_member', filledAt: t0,
      confirmedAt: null, status: 'pending', updatedAt: t0,
    }),
  ];
  for (const med of fam1.meds) {
    fam1.factLogs.push({ id: makeId('log'), kind: 'fill', text: '家属填写了用药清单。', at: t0, ref: med.id });
  }
  fam1.emergencyContacts = [
    { name: '小李', phone: '13900000001', relation: '儿子' },
    { name: '小王', phone: '13900000002', relation: '女儿' },
  ];
  fam1.homeAddress = xinwuAddress;

  return {
    version: 1,
    seededAt: t0,
    demoMode: process.env.DEMO_MODE !== '0',
    schedulerMode: process.env.DEMO_MODE === '0' ? 'production' : 'demo',
    families: [fam1, fam2],
    hospital: {
      id: 'hosp_demo_001',
      name: hospitalName,
      secret: 'demo-hospital-secret',
      // Geofence coordinates remain the existing synthetic test coordinates; only the demo display campus is Wuxi Xinwu.
      boundary: { lat: 31.2304, lng: 121.4737, radiusM: 300 },
      floors: [
        { id: 'floor_1', name: '一楼大厅', zone: 'lobby', lat: 31.2304, lng: 121.4737, radiusM: 80 },
        { id: 'floor_3', name: '门诊三楼', zone: 'outpatient', lat: 31.2306, lng: 121.4739, radiusM: 60 },
      ],
    },
    idempotency: {},
    eventLog: [],
    audit: [],
  };
}

/**
 * 创建存储实例。
 * @param {{dataDir?: string}} options
 */
function createStore(options = {}) {
  const dataDir = options.dataDir || path.join(__dirname, '..', '..', 'data');
  const file = path.join(dataDir, 'store.json');
  let _state = seedState();

  function persist() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = path.join(dataDir, `store.json.tmp-${crypto.randomBytes(6).toString('hex')}`);
    fs.writeFileSync(tmp, JSON.stringify(_state, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }

  function load() {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.version === 1 && Array.isArray(parsed.families)) {
        _state = parsed;
        for (const family of _state.families) {
          if (!Array.isArray(family.proposals)) family.proposals = [];
          for (const p of family.proposals) {
            if (!p || typeof p !== 'object') continue;
            if (!p.matterKey) p.matterKey = p.targetKey || null;
            if (p.evidenceText === undefined) p.evidenceText = null;
          }
          if (!Array.isArray(family.elderNotices)) family.elderNotices = [];
          for (const n of family.elderNotices) {
            if (!n || typeof n !== 'object') continue;
            if (n.drugName === undefined) n.drugName = null;
            if (n.deliveredAt === undefined) n.deliveredAt = n.elderOnlineAtSend ? (n.createdAt || null) : (n.ackedAt || null);
            if (n.seenAt === undefined) n.seenAt = n.ackedAt || null;
            if (n.ackAction === undefined) n.ackAction = n.status === 'acked' ? (n.kind === 'med_remind' ? 'taken' : 'seen') : null;
            if (n.takenAt === undefined) n.takenAt = n.ackAction === 'taken' ? (n.ackedAt || null) : null;
            if (!n.receiptState) {
              n.receiptState = n.status === 'acked'
                ? (n.ackAction === 'seen' ? 'seen' : 'taken')
                : (n.deliveredAt ? 'delivered' : 'sent');
            }
            if (!n.updatedAt) n.updatedAt = n.ackedAt || n.deliveredAt || n.createdAt || nowIso();
            if (n.triggerSource === undefined) n.triggerSource = 'manual';
            if (n.scheduledSlot === undefined) n.scheduledSlot = null;
          }
          if (Array.isArray(family.meds)) {
            for (const med of family.meds) {
              if (!med || typeof med !== 'object') continue;
              med.reminderTimes = sanitizeReminderTimes(med.reminderTimes);
              if (typeof med.autoRemindEnabled !== 'boolean') {
                med.autoRemindEnabled = med.reminderTimes.length > 0;
              }
            }
          }
          if (!family.scheduledMedDispatches || typeof family.scheduledMedDispatches !== 'object' || Array.isArray(family.scheduledMedDispatches)) {
            family.scheduledMedDispatches = {};
          }
          if (!family.proactiveResolvedKeys || typeof family.proactiveResolvedKeys !== 'object' || Array.isArray(family.proactiveResolvedKeys)) {
            family.proactiveResolvedKeys = {};
          }
          if (!family.proposalExecutions || typeof family.proposalExecutions !== 'object' || Array.isArray(family.proposalExecutions)) {
            family.proposalExecutions = {};
          }
          if (!family.bookingExecutions || typeof family.bookingExecutions !== 'object' || Array.isArray(family.bookingExecutions)) {
            family.bookingExecutions = {};
          }
        }
        if (process.env.DEMO_MODE === '1' || process.env.DEMO_MODE === '0') {
          _state.demoMode = process.env.DEMO_MODE === '1';
          _state.schedulerMode = _state.demoMode ? 'demo' : 'production';
        }
        return true;
      }
    } catch (_err) {
      // 首次运行或文件损坏：回落种子
    }
    _state = seedState();
    persist();
    return false;
  }

  function resetDemoState() {
    _state = seedState();
    persist();
    return _state;
  }

  // 初次加载
  load();

  return {
    get state() {
      return _state;
    },
    file,
    dataDir,
    persist,
    load,
    resetDemoState,
    seedState,
    makeId,
    upsertProposal,
    sortProposals,
    normalizeProposalPayload,
    createElderNotice,
    markElderNoticesDelivered,
    ackElderNotice,
  };
}

module.exports = {
  createStore,
  seedState,
  makeId,
  nowIso,
  beijingDate,
  PROPOSAL_KINDS,
  PROPOSAL_ORIGINS,
  PROPOSAL_STATUSES,
  PROPOSAL_ORIGIN_PRIORITY,
  PROPOSAL_STATUS_RANK,
  ELDER_NOTICE_KINDS,
  ELDER_NOTICE_STATUSES,
  ELDER_NOTICE_STATES,
  ELDER_NOTICE_STATE_RANK,
  ELDER_NOTICE_ACK_ACTIONS,
  REMINDER_TIME_RE,
  MAX_REMINDER_TIMES,
  sanitizeReminderTimes,
  normalizeProposalPayload,
  proposalPriority,
  sortProposals,
  upsertProposal,
  createElderNotice,
  markElderNoticesDelivered,
  ackElderNotice,
};
