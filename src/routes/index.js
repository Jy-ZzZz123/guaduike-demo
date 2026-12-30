'use strict';

const { createAudioCatalog } = require('../adapters/audio');
const { createHospitalAdapter } = require('../adapters/hospital');
const { createHospitalService } = require('../services/hospital');
const { createStateService } = require('../services/state');
const { createLocationService } = require('../services/location');
const { createRouteService } = require('../services/route');
const { createDailyService } = require('../services/daily');
const { createCallsService } = require('../services/calls');
const { createExamService } = require('../services/exams');
const { createAgent } = require('../agent/engine');
const { createAnbanEngine } = require('../agent/anban');
const { createLlmAdapter } = require('../adapters/llm');
const v = require('../services/validation');

function createRouter(deps) {
  const { store, auth, sse, security, geofence, scheduler, config = {} } = deps;
  const audio = createAudioCatalog();
  const llm = deps.llm || createLlmAdapter();
  const location = createLocationService({ store, sse, geofence });
  const routeService = createRouteService({ store, location });
  const state = createStateService({ ...deps, location, routeService });
  const daily = createDailyService({ ...deps, state, llm, location, routeService });
  const agent = createAgent({ ...deps, state, audio, llm, daily, location, routeService });
  const calls = createCallsService({ store, sse, audio, daily, traces: agent.traces, routeService });
  const anban = createAnbanEngine({ store, sse, state, daily, calls, location, routeService, llm, audio, traces: agent.traces, security });
  state.setAnban(anban);
  daily.setAnban(anban);
  const hospital = createHospitalAdapter({ store, security, service: createHospitalService({ store, sse, audio, agent, llm }) });
  const exams = createExamService({ store, security, state, sse });
  const hospitalSecret = config.hospitalSecret || store.state.hospital.secret;
  const requestStates = new WeakMap();
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS', 'access-control-allow-headers': 'content-type,authorization,x-gmk-signature,idempotency-key,last-event-id' };

  function send(res, status, data, requestId, error = false) {
    res.writeHead(status, { ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(JSON.stringify(error ? { ok: false, error: data, requestId } : { ok: true, data, requestId }));
  }
  async function body(req, res, rawOnly = false) {
    const max = security.MAX_BODY_BYTES;
    const raw = await new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let oversized = Number(req.headers['content-length']) > max;
      req.on('data', chunk => {
        if (oversized) return;
        size += chunk.length;
        if (size > max) { oversized = true; chunks.length = 0; }
        else chunks.push(chunk);
      });
      // 先无缓冲排空剩余上传，避免 Windows 对未读请求发 RST 吞掉 413 JSON。
      req.on('end', () => {
        if (oversized) reject(Object.assign(new Error('请求体超过 5MB 上限。'), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
        else resolve(Buffer.concat(chunks));
      });
      req.on('error', () => reject(Object.assign(new Error('读取请求体失败。'), { status: 400, code: 'INVALID_JSON' })));
    });
    const pending = requestStates.get(req);
    if (pending && pending.state !== store.state) v.fail(409, 'STATE_CHANGED', '状态已复位，请重新请求。');
    if (pending?.ctx) {
      const current = auth.authenticate(req, new URL(req.url, 'http://local').searchParams);
      if (!current || current.status === 'removed') v.fail(401, 'TOKEN_REVOKED', '请求处理期间访问权限已失效。');
    }
    if (rawOnly) return { raw };
    const parsed = security.parseJson(raw);
    if (!parsed.ok) v.fail(400, 'INVALID_JSON', '请求体不是合法 JSON。');
    return { raw, value: v.object(parsed.value, 'body') };
  }
  function context(req, url, roles = ['member'], legacy = false) {
    const supplied = req.headers.authorization !== undefined || url.searchParams.has('t') || url.searchParams.has('token');
    let ctx = auth.authenticate(req, url.searchParams);
    if (!ctx && !supplied && legacy && store.state.demoMode) ctx = auth.resolveToken('demo-member-admin');
    if (!ctx) v.fail(401, 'SESSION_REQUIRED', '缺少或无效的访问令牌。');
    if (ctx.status === 'removed') v.fail(401, 'TOKEN_REVOKED', '该成员已退出家人协作，此链接已失效。');
    if (!roles.includes(ctx.kind)) v.fail(403, 'NOT_AUTHORIZED', '当前身份无权执行此操作。');
    const family = auth.findFamily(ctx.familyId);
    if (!family) v.fail(404, 'FAMILY_NOT_FOUND', '家庭不存在。');
    const pending = requestStates.get(req);
    if (pending) pending.ctx = ctx;
    return { ctx, family };
  }
  function key(req) {
    const value = req.headers['idempotency-key'];
    return value === undefined ? undefined : v.text(value, 'Idempotency-Key', 200);
  }
  const routes = [];
  const boundServers = new WeakSet();
  function route(method, pattern, run) { routes.push({ method, pattern, run }); }
  const result = (data, status = 200) => ({ data, status });

  route('GET', /^\/api\/health$/, () => result({ ok: true, service: 'elder-link', time: new Date().toISOString(), mode: store.state.schedulerMode }));
  route('POST', /^\/api\/demo\/reset$/, () => {
    if (!store.state.demoMode) v.fail(403, 'NOT_AUTHORIZED', '生产环境不开放演示复位。');
    agent.cancelAll();
    hospital.cancelAll();
    calls.cancelAll();
    sse.closeAll();
    store.resetDemoState();
    return result({ reset: true, seededAt: store.state.seededAt });
  });
  route('GET', /^(?:\/api\/stream|\/event-stream)$/, ({ req, res, url }) => {
    const { ctx, family } = context(req, url, ['member', 'elder'], true);
    const last = req.headers['last-event-id'] || url.searchParams.get('lastEventId') || '0';
    if (!/^\d+$/.test(last)) v.fail(400, 'VALIDATION_ERROR', 'Last-Event-ID 非法。');
    state.sweep();
    for (const event of store.state.eventLog) if (event.familyId === family.id) event.data = state.publicData(family, event.data);
    sse.connect(res, { familyId: ctx.familyId, memberId: ctx.memberId || ctx.elderId, role: ctx.role, lastEventId: last });
    return null;
  });
  route('GET', /^\/api\/elder\/me$/, ({ req, url }) => {
    const ctx = auth.authenticate(req, url.searchParams);
    if (ctx?.status === 'removed') v.fail(401, 'TOKEN_REVOKED', '链接已吊销。');
    if (!ctx || ctx.kind !== 'elder') v.fail(401, 'TOKEN_INVALID', '这个链接已经失效，请让家人重新发一次。');
    return result(daily.elderMe(auth.findFamily(ctx.familyId)));
  });
  route('POST', /^\/api\/requests$/, async ({ req, res, url }) => {
    const { value } = await body(req, res);
    let ctx = auth.authenticate(req, url.searchParams);
    const supplied = req.headers.authorization !== undefined || url.searchParams.has('t') || url.searchParams.has('token');
    if (!ctx && !supplied && value.token) ctx = auth.resolveToken(value.token);
    if (ctx?.status === 'removed') v.fail(401, 'TOKEN_REVOKED', '链接已吊销。');
    if (!ctx) v.fail(401, 'TOKEN_INVALID', '这个链接已经失效，请让家人重新发一次。');
    if (ctx.kind !== 'elder') v.fail(403, 'NOT_AUTHORIZED', '仅老人端可发起求助。');
    const family = auth.findFamily(ctx.familyId);
    const kind = v.choice(value.kind, ['unwell', 'escort', 'report'], 'kind');
    const labels = { unwell: '身体不舒服，请家人帮忙', escort: '去医院需要人陪', report: '想把就医结果告诉家人' };
    const symptom = v.text(value.symptom, 'symptom', 120, labels[kind]);
    const careRequest = { id: store.makeId('req'), kind, symptom, source: 'elder', status: 'new', createdAt: new Date().toISOString(), viewedAt: null, triage: null, authorization: null };
    family.requests.unshift(careRequest);
    const todo = state.createTodo(family, { title: symptom, kind: 'request', source: 'elder', pinned: true, requestId: careRequest.id }, ctx);
    state.emitTodo(family, todo, 'created');
    store.persist();
    return result({ requestId: careRequest.id, todoId: todo.id, safetyNotice: '出现胸痛、呼吸困难等急症，请立即拨打 120 或前往急诊，不要等待 AI。', emergencyAction: 'tel:120' }, 201);
  });
  route('GET', /^\/api\/requests$/, ({ req, url }) => {
    const { family } = context(req, url, ['member'], true);
    return result({ items: state.requests(family), progress: state.progress(family) });
  });
  route('GET', /^\/api\/state\/snapshot$/, ({ req, url }) => {
    const { family, ctx } = context(req, url, ['member', 'elder']);
    return result(state.snapshot(family, ctx));
  });
  route('POST', /^\/api\/meds$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['member', 'elder']);
    const { value } = await body(req, res);
    return daily.saveMed(family, ctx, value);
  });
  route('POST', /^\/api\/meds\/([^/]+)\/receipt$/, async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, ['elder']);
    const { value } = await body(req, res);
    return result(daily.medReceipt(family, ctx, match[1], value));
  });
  route('PATCH', /^\/api\/meds\/([^/]+)\/schedule$/, async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    return result(daily.updateMedSchedule(family, ctx, match[1], value));
  });
  route('POST', /^\/api\/meds\/([^/]+)\/trigger-scheduled$/, async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    return anban.triggerScheduledMedReminder(family, ctx, match[1], value);
  });
  route('POST', /^\/api\/checkin$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['member', 'elder']);
    const { value } = await body(req, res);
    return daily.checkin(family, ctx, value);
  });
  route('GET', /^\/api\/today$/, ({ req, url }) => result(daily.today(context(req, url).family)));
  route('GET', /^\/api\/logs$/, ({ req, url }) => result(daily.logs(context(req, url).family)));
  route('POST', /^\/api\/family\/profile$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url);
    const { value } = await body(req, res);
    return result(daily.profile(family, ctx, value));
  });
  route('POST', /^\/api\/calls$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['elder']);
    const { value } = await body(req, res);
    return calls.createCall(family, ctx, value);
  });
  route('GET', /^\/api\/calls\/booking-context$/, ({ req, url }) => {
    const { family } = context(req, url, ['member']);
    return result(calls.bookingContext(family));
  });
  route('POST', /^\/api\/bookings$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value, raw } = await body(req, res);
    return calls.createBooking(family, ctx, value, { idempotencyKey: key(req), rawHash: security.sha256Hex(raw) });
  });
  route('POST', /^\/api\/meds\/edits$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    return calls.editMeds(family, ctx, value);
  });
  route('POST', /^\/api\/meds\/recognize$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    const trace = await agent.tools.run(family, ctx, 'recognize_med_sheet', value, {
      trigger: 'med.recognize', idempotencyKey: key(req), ackTimeoutMs: agent.ackTimeoutMs, detailedErrors: true,
    });
    if (trace.status === 'failed') throw Object.assign(new Error(trace.error.message), { status: 400, code: trace.error.code, details: trace });
    return result({ ...trace.output, traceId: trace.traceId, engine: trace.engine }, 201);
  });
  route('GET', /^\/api\/profile\/hospitals$/, ({ req, url }) => {
    const { family } = context(req, url, ['member']);
    return result(daily.getCustomHospitals(family));
  });
  route('POST', /^\/api\/profile\/hospitals$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    return daily.manageCustomHospitals(family, ctx, value);
  });
  route('POST', /^\/api\/agent\/chat$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['member', 'elder']);
    const { value } = await body(req, res);
    return result(await agent.chat(family, ctx, value));
  });
  route('GET', /^\/api\/anban\/proposals$/, ({ req, url }) => {
    const { family } = context(req, url, ['member']);
    return result(anban.getProposals(family));
  });
  route('POST', /^\/api\/anban\/command$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['member', 'elder']);
    const { value } = await body(req, res);
    return result(await anban.handleCommand(family, ctx, value));
  });
  route('POST', /^\/api\/anban\/proposals\/([^/]+)\/approve$/, async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    return result(anban.approveProposal(family, ctx, match[1], value));
  });
  route('POST', /^\/api\/anban\/proposals\/([^/]+)\/dismiss$/, async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    return result(anban.dismissProposal(family, ctx, match[1], value));
  });
  route('POST', /^\/api\/anban\/notices\/remind$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    return result(anban.remindElderNotice(family, ctx, value), 201);
  });
  route('GET', /^\/api\/anban\/notices\/pending$/, ({ req, url }) => {
    const { family, ctx } = context(req, url, ['member', 'elder']);
    return result(anban.getPendingNotices(family, ctx));
  });
  route('POST', /^\/api\/anban\/notices\/([^/]+)\/ack$/, async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, ['elder']);
    const { value } = await body(req, res);
    return result(anban.ackNotice(family, ctx, match[1], value));
  });
  route('POST', /^\/api\/calls\/([^/]+)\/answer$/, async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    return calls.answerCall(family, ctx, match[1], value);
  });
  route('POST', /^\/api\/calls\/([^/]+)\/decline$/, async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    return calls.declineCall(family, ctx, match[1], value);
  });
  route('POST', /^\/api\/calls\/([^/]+)\/cancel$/, async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, ['elder', 'member']);
    const { value } = await body(req, res);
    return calls.cancelCall(family, ctx, match[1], value);
  });
  route('POST', /^\/api\/calls\/([^/]+)\/ack$/, async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    return calls.ackCall(family, ctx, match[1], value);
  });
  route('POST', /^\/api\/calls\/([^/]+)\/register$/, async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, ['member']);
    const { value } = await body(req, res);
    return calls.registerBooking(family, ctx, match[1], value);
  });
  route('GET', /^\/api\/family\/members$/, ({ req, url }) => {
    const { family } = context(req, url);
    return result({ members: family.members.map(({ id, name, role, status, joinedAt }) => ({ id, name, role, status, joinedAt })) });
  });
  for (const action of ['remove', 'restore']) route('POST', new RegExp(`^/api/family/members/([^/]+)/${action}$`), ({ req, url, match }) => {
    const { family, ctx } = context(req, url);
    if (ctx.role !== 'admin') v.fail(403, 'NOT_AUTHORIZED', '仅管理员可执行此操作。');
    const memberId = v.id(match[1], 'memberId');
    const member = family.members.find(m => m.id === memberId);
    if (!member) v.fail(404, 'MEMBER_NOT_FOUND', '成员不存在。');
    if (action === 'remove' && (member.id === family.members.find(m => m.role === 'admin')?.id || member.role === 'admin' && member.id !== ctx.memberId)) v.fail(403, 'NOT_AUTHORIZED', '创建者需先转让管理员，其他管理员仅可自行退出。');
    if (action === 'restore' && member.removedAt && Date.now() - Date.parse(member.removedAt) > 7 * 86400000) v.fail(403, 'NOT_AUTHORIZED', '已超过七天撤销移除窗口。');
    const changed = action === 'remove' ? auth.revokeMember(family.id, memberId, ctx) : auth.restoreMember(family.id, memberId, ctx);
    if (!changed.ok) v.fail(409, changed.code, action === 'remove' ? '该成员已被移除。' : '该成员当前未被移除。');
    return result({ member: { id: member.id, name: member.name, role: member.role, status: member.status } });
  });
  route('GET', /^\/api\/todos$/, ({ req, url }) => {
    const { family } = context(req, url, ['member', 'elder']);
    const filter = url.searchParams.get('filter') || url.searchParams.get('status');
    if (filter) v.choice(filter, ['pinned', 'pending', 'done', 'cancelled'], 'filter');
    return result({ items: state.todos(family).filter(t => !filter || (filter === 'pinned' ? t.pinned : t.status === filter)) });
  });
  for (const action of ['pin', 'remind', 'ack']) route('POST', new RegExp(`^/api/todos/([^/]+)/${action}$`), async ({ req, res, url, match }) => {
    const { family, ctx } = context(req, url, action === 'ack' ? ['member', 'elder'] : ['member']);
    const todo = v.find(family.todos, match[1], '待办');
    const now = new Date().toISOString();
    const operations = {
      pin: async () => { todo.pinned = !todo.pinned; todo.pinnedAt = todo.pinned ? now : null; },
      remind: async () => {
        const { value } = await body(req, res);
        if (todo.status !== 'pending') v.fail(409, 'VALIDATION_ERROR', '只能提醒未完成待办。');
        todo.remindAt = value.remindAt === undefined ? new Date(Date.now() + 60000).toISOString() : v.date(value.remindAt, 'remindAt');
        if (todo.reminder) todo.reminder.state = 'rescheduled';
      },
      ack: async () => {
        if (todo.status === 'done') return;
        todo.status = 'done'; todo.doneAt = now; todo.doneBy = ctx.name; todo.doneById = ctx.memberId || ctx.elderId;
        if (todo.reminder && ctx.kind === 'elder') agent.acknowledge(family, todo.id, ctx);
        if (todo.reminder) todo.reminder.state = 'completed';
      },
    };
    await operations[action]();
    state.audit(family, ctx, `todo.${action}`, todo.id);
    state.emitTodo(family, todo, action);
    store.persist();
    return result({ todo });
  });
  route('GET', /^\/api\/exams$/, ({ req, url }) => result({ items: context(req, url, ['member', 'elder']).family.exams }));
  route('POST', /^\/api\/exams$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['member', 'elder']);
    const { value, raw } = await body(req, res);
    return exams.upload(family, ctx, value, raw, key(req));
  });
  route('GET', /^\/api\/visits$/, ({ req, url }) => result({ items: context(req, url, ['member', 'elder']).family.visits }));
  route('GET', /^\/api\/location\/latest$/, ({ req, url }) => {
    const { family } = context(req, url, ['member', 'elder']);
    return result(location.getLatest(family));
  });
  route('POST', /^\/api\/location\/report$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['elder', 'member']);
    const { value } = await body(req, res);
    return result(location.report(family, ctx, value));
  });
  route('GET', /^\/api\/location$/, ({ req, url }) => {
    const { family } = context(req, url, ['member', 'elder']);
    state.sweep();
    return result(family.locationShare);
  });
  route('POST', /^\/api\/location\/share$/, async ({ req, res, url }) => {
    const { family } = context(req, url, ['member', 'elder']);
    const { value } = await body(req, res);
    if (value.active !== undefined && typeof value.active !== 'boolean') v.fail(400, 'VALIDATION_ERROR', 'active 必须是布尔值。');
    if (value.lat !== undefined || value.lng !== undefined) {
      if (!Number.isFinite(value.lat) || !Number.isFinite(value.lng) || Math.abs(value.lat) > 90 || Math.abs(value.lng) > 180) v.fail(400, 'VALIDATION_ERROR', '经纬度非法。');
      if (value.accuracy != null && (!Number.isFinite(value.accuracy) || value.accuracy < 0)) v.fail(400, 'VALIDATION_ERROR', '定位精度非法。');
    }
    state.sweep();
    if (value.active === false) {
      family.locationShare = { active: false, expiresAt: null, last: null };
      delete family.navigation;
    } else {
      if (!family.locationShare.active) geofence.openLocationShare(family);
      const last = family.locationShare.last;
      if (value.lat !== undefined && (!last || Date.now() - Date.parse(last.at) >= 30000)) geofence.reportLocation(family, store.state.hospital, value.lat, value.lng, value.accuracy);
    }
    state.publishLocation(family);
    store.persist();
    await agent.handle(family, { type: 'location.updated', at: Date.now() });
    return result(family.locationShare);
  });
  route('POST', /^\/api\/hospital\/events$/, async ({ req, res }) => {
    const { raw } = await body(req, res, true);
    if (!security.hmacVerify(raw, req.headers['x-gmk-signature'], hospitalSecret)) v.fail(401, 'SIGNATURE_INVALID', 'HMAC 签名校验失败。');
    const parsed = security.parseJson(raw);
    if (!parsed.ok) v.fail(400, 'INVALID_JSON', '请求体不是合法 JSON。');
    return hospital.ingestHospitalEvent(v.object(parsed.value, 'body'), { idempotencyKey: key(req), rawHash: security.sha256Hex(raw) });
  });
  async function demoHospitalEvent(req, res, url, kind) {
    if (!store.state.demoMode) v.fail(403, 'NOT_AUTHORIZED', '生产模式不开放医院模拟推送。');
    // Demo control panel is local/demo-only; an supplied valid member or elder token is also accepted.
    const supplied = req.headers.authorization !== undefined || url.searchParams.has('t') || url.searchParams.has('token');
    if (supplied) context(req, url, ['member', 'elder'], false);
    const { value } = await body(req, res);
    const familyId = value.familyId === undefined ? 'fam_demo_001' : v.id(value.familyId, 'familyId');
    const family = store.state.families.find(item => item.id === familyId);
    if (!family) v.fail(404, 'FAMILY_NOT_FOUND', '家庭不存在。');
    let payload;
    if (kind === 'exam') {
      const examId = value.examId === undefined ? 'exam_demo_001' : v.id(value.examId, 'examId');
      const visitId = value.visitId === undefined
        ? (family.exams.find(exam => exam.id === examId)?.visitId || 'vis_demo_001')
        : v.id(value.visitId, 'visitId');
      const ownedExam = (family.exams || []).find(exam => exam.id === examId);
      const otherOwned = store.state.families.some(item => item !== family && (item.exams || []).some(exam => exam.id === examId));
      if (!ownedExam && !otherOwned) {
        const orderPayload = {
          type: 'exam.ordered', familyId, examId, visitId,
          data: { title: value.title || '血常规（演示）', hospitalName: value.hospitalName || store.state.hospital.name, demoOnly: true },
        };
        const orderRaw = JSON.stringify(orderPayload);
        await hospital.ingestHospitalEvent(orderPayload, {
          idempotencyKey: `demo:order:${familyId}:${examId}`,
          rawHash: security.sha256Hex(orderRaw),
        });
      }
      const items = value.items || value.metrics || [
        { name: '白细胞计数', value: 11.2, unit: '10^9/L', referenceRange: '3.5-9.5' },
        { name: '血红蛋白', value: 108, unit: 'g/L', referenceRange: '115-150' },
        { name: '血小板计数', value: 218, unit: '10^9/L', referenceRange: '125-350' },
      ];
      payload = {
        type: 'exam.result_ready', familyId, examId, visitId,
        data: { title: value.title || '血常规（演示）', hospitalName: value.hospitalName || store.state.hospital.name, summary: value.summary || '演示检查结果已同步，请家属核对原报告并向医生确认。', items, demoOnly: true },
      };
    } else {
      const visitId = value.visitId || 'vis_demo_001';
      const appointmentAt = value.appointmentAt || new Date(Date.now() + 6 * 86400000).toISOString();
      payload = {
        type: 'visit.finished', familyId, visitId,
        data: {
          hospitalName: value.hospitalName || store.state.hospital.name,
          dept: value.dept || '全科医学', floor: value.floor || '1楼',
          note: value.note || '请携带用药清单和检查单到复诊门诊。',
          appointmentAt, nextVisitAt: appointmentAt,
          diagnosis: null, prescriptions: value.prescriptions || [], demoOnly: true,
        },
      };
    }
    const raw = JSON.stringify(payload);
    const signature = security.hmacSign(raw, hospitalSecret);
    req.headers['x-gmk-signature'] = signature;
    // Call the adapter directly with the canonical payload; no second HTTP listener or external network.
    return hospital.ingestHospitalEvent(payload, { idempotencyKey: key(req) || `demo:${kind}:${familyId}:${Date.now()}`, rawHash: security.sha256Hex(raw) });
  }
  route('POST', /^\/api\/hospital\/demo-exam$/, ({ req, res, url }) => demoHospitalEvent(req, res, url, 'exam'));
  route('POST', /^\/api\/hospital\/demo-followup$/, ({ req, res, url }) => demoHospitalEvent(req, res, url, 'followup'));
  route('POST', /^\/api\/agent\/run$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url);
    const { value } = await body(req, res);
    const tool = v.text(value.tool, 'tool', 64);
    const input = value.input === undefined ? {} : v.object(value.input);
    const trace = await agent.tools.run(family, ctx, tool, input, { idempotencyKey: key(req), ackTimeoutMs: agent.ackTimeoutMs });
    if (trace.status === 'failed') throw Object.assign(new Error(trace.error.message), { status: 400, code: trace.error.code, details: trace });
    return result(trace);
  });

  route('POST', /^\/api\/todos\/([^/]+)\/receipt$/, ({ req, url, match }) => {
    const { family, ctx } = context(req, url, ['elder']);
    return result(agent.acknowledge(family, match[1], ctx));
  });
  route('POST', /^\/api\/voice\/([^/]+)\/answer$/, ({ req, url, match }) => {
    const { family, ctx } = context(req, url, ['elder']);
    return result(agent.voice.answer(family, v.id(match[1], 'callId'), ctx));
  });
  route('POST', /^\/api\/hospital\/natural$/, async ({ req, res, url }) => {
    const { family, ctx } = context(req, url, ['elder']);
    const { value } = await body(req, res);
    return result(hospital.scheduleNatural(family, value, ctx), 202);
  });
  route('GET', /^\/api\/exams\/([^/]+)\/images\/(\d+)$/, ({ req, res, url, match }) => {
    const { family } = context(req, url, ['member', 'elder']);
    const image = exams.readImage(family, match[1], match[2]);
    res.writeHead(200, { 'content-type': image.mime, 'content-length': image.bytes.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(image.bytes);
    return null;
  });

  async function handle(req, res) {
    const server = req.socket?.server;
    if (server && !boundServers.has(server)) {
      boundServers.add(server);
      server.once('close', () => { agent.cancelAll(); hospital.cancelAll(); calls.cancelAll(); scheduler?.stop(); });
    }
    const requestId = store.makeId('req');
    requestStates.set(req, { state: store.state, ctx: null });
    try {
      const url = new URL(req.url, 'http://local');
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return true; }
      const matched = routes.map(route => ({ route, match: url.pathname.match(route.pattern) })).filter(entry => entry.match);
      if (!matched.length) v.fail(404, 'NOT_FOUND', '接口不存在。');
      const selected = matched.find(entry => entry.route.method === req.method);
      if (!selected) v.fail(405, 'METHOD_NOT_ALLOWED', '该接口不支持此方法。');
      const response = await selected.route.run({ req, res, url, match: selected.match });
      if (response && !res.writableEnded) {
        if (url.pathname !== '/api/demo/reset' && requestStates.get(req).state !== store.state) v.fail(409, 'STATE_CHANGED', '状态已复位，请重新请求。');
        const granted = requestStates.get(req).ctx;
        const family = granted && auth.findFamily(granted.familyId);
        if (granted?.kind === 'member' && family.members.find(member => member.id === granted.memberId)?.status === 'removed') v.fail(401, 'TOKEN_REVOKED', '访问权限已失效。');
        send(res, response.status, family ? state.publicData(family, response.data) : response.data, requestId);
      }
    } catch (error) {
      if (!res.headersSent && !res.destroyed) send(res, error.status || 500, { code: error.code && error.status ? error.code : 'INTERNAL_ERROR', message: error.status ? error.message : '服务内部错误。', retryable: !error.status, details: error.details || {} }, requestId, true);
    }
    return true;
  }
  function background(promise) { promise.catch(() => {}); }
  if (scheduler) {
    scheduler.setMode(store.state.schedulerMode === 'production' ? 'production' : 'demo');
    scheduler.on('onTick', now => {
      state.sweep(now);
      for (const family of store.state.families) daily.refresh(family, now);
    });
    scheduler.on('onRemind', now => {
      for (const family of store.state.families) for (const todo of family.todos) {
        if (todo.status === 'pending' && todo.remindAt && Date.parse(todo.remindAt) <= now) background(agent.handle(family, { type: 'reminder.due', todoId: todo.id, at: now }));
      }
    });
    scheduler.on('onEscalate', now => {
      for (const family of store.state.families) {
        for (const todo of family.todos) if (todo.reminder?.state === 'banner_sent' && todo.pinned && todo.status === 'pending' && Date.parse(todo.reminder.escalateAt) <= now) background(agent.handle(family, { type: 'reminder.overdue', todoId: todo.id, at: now }));
        for (const visit of family.visits) if (visit.status === 'finished' && !visit.overdueFollowupId && now - Date.parse(visit.finishedAt) >= agent.reportTimeoutMs) background(agent.handle(family, { type: 'report.overdue', visitId: visit.id, at: now }));
      }
    });
    scheduler.on('onMedSchedule', now => {
      anban.checkScheduledMedReminders(now);
    });
  }
  return { handle };
}
module.exports = { createRouter };
