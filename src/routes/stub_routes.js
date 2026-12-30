'use strict';

/**
 * src/routes/stub_routes.js
 * 严格按 docs/API_CONTRACT.md 实现的可运行假数据接口与 SSE 广播桩。
 *
 * 当 `src/routes/index.js` 不存在时，server.js 自动降级挂载本文件，
 * 让前端团队第一分钟即可联调，且与后端业务路由并行开发零冲突。
 *
 * 统一响应结构：
 *   成功  { ok:true, data:{...}, requestId }
 *   失败  { ok:false, error:{ code,message,retryable,details }, requestId }
 */

const crypto = require('crypto');

const AUDIO = {
  followup: 'followup_remind.wav',
  med: 'med_remind.wav',
  exam: 'exam_report.wav',
  ringtone: 'ringtone.wav',
};
const AUDIO_URL = (f) => `/public/shared/audio/${f}`;

function createRouter(deps) {
  const { store, auth, sse, security, geofence, scheduler, config = {} } = deps;
  const hospitalSecret = config.hospitalSecret || (store.state.hospital && store.state.hospital.secret) || 'demo-hospital-secret';

  /* ---------------- 响应工具 ---------------- */
  const reqId = () => `req_${crypto.randomBytes(5).toString('hex')}`;

  const CORS_HEADERS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type,authorization,x-gmk-signature,idempotency-key,last-event-id',
  };

  function send(res, code, headers, body) {
    res.writeHead(code, Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, CORS_HEADERS, headers));
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  }
  function ok(res, code, data) {
    send(res, code, {}, { ok: true, data, requestId: reqId() });
  }
  function err(res, code, ecode, message, extra = {}) {
    const body = { ok: false, error: { code: ecode, message, retryable: !!extra.retryable, details: extra.details || {} }, requestId: reqId() };
    if (extra.fallback) body.fallback = extra.fallback;
    send(res, code, {}, body);
  }

  /* ---------------- 认证与租户 ---------------- */
  function parseUrl(req) {
    return new URL(req.url, 'http://local');
  }

  function getCtx(req, u) {
    return auth.authenticate(req, u.searchParams);
  }

  /** 需要已授权成员；返回 { family, ctx } 或 null（已回写 401）。 */
  function requireMember(res, ctx) {
    if (!ctx) {
      err(res, 401, 'SESSION_REQUIRED', '缺少或无效的访问令牌。');
      return null;
    }
    if (ctx.status === 'removed') {
      err(res, 401, 'TOKEN_REVOKED', '该成员已退出家人协作，此链接已失效。');
      return null;
    }
    const family = auth.findFamily(ctx.familyId);
    if (!family) {
      err(res, 404, 'FAMILY_NOT_FOUND', '家庭不存在。');
      return null;
    }
    return { family, ctx };
  }

  function requireAdmin(res, ctx) {
    const r = requireMember(res, ctx);
    if (!r) return null;
    if (r.ctx.role !== 'admin') {
      err(res, 403, 'NOT_AUTHORIZED', '仅管理员可执行此操作。');
      return null;
    }
    return r;
  }

  function sanitizeFamily(family) {
    const clone = JSON.parse(JSON.stringify(family));
    if (clone.elder) clone.elder.token = '***';
    for (const m of clone.members || []) m.token = '***';
    return clone;
  }

  function computeProgress(family) {
    const req = (family.requests || [])[0] || null;
    const visit = (family.visits || [])[0] || null;
    const examReady = (family.exams || []).some((e) => e.result && e.result.status === 'ready');
    const finished = !!(visit && visit.status === 'finished');
    let step = 0;
    if (req && req.symptom) step = 1;
    if (req && req.triage) step = 2;
    if (visit && (visit.appointmentAt || ['planned', 'checked_in', 'in_exam'].includes(visit.status))) step = 3;
    if (finished || examReady) step = 4;
    return {
      requestId: req ? req.id : null,
      status: visit ? visit.status : (req ? req.status : 'idle'),
      step,
      department: (req && req.triage && req.triage.department) || (visit && visit.dept) || null,
      urgency: (req && req.triage && req.triage.urgency != null) ? req.triage.urgency : null,
      plannedVisitAt: visit ? (visit.appointmentAt || null) : null,
      finished,
    };
  }

  function snapshot(family) {
    return {
      familyId: family.id,
      name: family.name,
      elder: family.elder ? { id: family.elder.id, name: family.elder.name, ageBand: family.elder.ageBand, birthYear: family.elder.birthYear } : null,
      members: (family.members || []).map((m) => ({ id: m.id, name: m.name, role: m.role, status: m.status })),
      requests: sanitizeFamily(family).requests || [],
      todos: family.todos || [],
      exams: family.exams || [],
      visits: family.visits || [],
      locationShare: family.locationShare || { active: false, expiresAt: null, last: null },
      progress: computeProgress(family),
      hospital: store.state.hospital ? { id: store.state.hospital.id, name: store.state.hospital.name, floors: store.state.hospital.floors } : null,
      audio: { manifestUrl: '/public/shared/audio/manifest.json' },
    };
  }

  /* ---------------- Agent 工具实现 ---------------- */
  function runAgentTool(family, ctx, tool, input) {
    const traceId = `trc_${crypto.randomBytes(5).toString('hex')}`;
    const startedAt = new Date().toISOString();
    const events = [];
    let output = {};
    let error = null;
    let status = 'completed';

    const emit = (type, data) => {
      events.push(type);
      sse.publish(family.id, type, data);
    };

    try {
      switch (tool) {
        case 'push_banner': {
          const title = String((input && input.title) || '提醒');
          const body = String((input && input.body) || '');
          const tone = (input && input.tone) || 'gentle';
          const bannerId = store.makeId('bnr');
          const todo = {
            id: store.makeId('todo'),
            kind: 'banner',
            title,
            source: 'agent',
            pinned: false,
            pinnedAt: null,
            dueAt: null,
            remindAt: null,
            status: 'pending',
            createdAt: startedAt,
            doneAt: null,
            doneBy: null,
          };
          family.todos.unshift(todo);
          emit('reminder.banner', { bannerId, title, body, tone, memberId: ctx.memberId });
          emit('todo.updated', { todoId: todo.id, title, action: 'created' });
          output = { bannerId, todoId: todo.id, deliveredTo: 'sse' };
          break;
        }
        case 'initiate_ai_voice_call': {
          const callId = store.makeId('call');
          const templateId = (input && input.templateId) || 'followup';
          const script = String((input && input.script) || '王阿姨您好，提醒您按时复诊，出门记得带好医保卡。');
          emit('voice.incoming', { callId, elderId: family.elder ? family.elder.id : null, templateId, script, status: 'ringing', audioFile: AUDIO.ringtone, audioUrl: AUDIO_URL(AUDIO.ringtone) });
          const t = setTimeout(() => {
            sse.publish(family.id, 'voice.answered', { callId, answeredAt: new Date().toISOString(), by: 'elder' });
          }, 800);
          if (t.unref) t.unref();
          output = { callId, status: 'ringing', templateId };
          break;
        }
        case 'generate_dual_report': {
          const visit = (family.visits || []).find((v) => v.id === (input && input.visitId)) || (family.visits || [])[0] || null;
          const reportId = store.makeId('rpt');
          const todo = {
            id: store.makeId('todo'),
            kind: 'report',
            title: '本次就医报告已生成，待家属核对',
            source: 'agent',
            pinned: false,
            pinnedAt: null,
            dueAt: null,
            remindAt: null,
            status: 'pending',
            createdAt: startedAt,
            doneAt: null,
            doneBy: null,
          };
          family.todos.unshift(todo);
          emit('todo.updated', { todoId: todo.id, title: todo.title, action: 'created' });
          output = { reportId, visitId: visit ? visit.id : null, dual: { elder: '本次就医已结束，报告已同步给家人。', family: '就医报告已生成，请核对后向医生确认。' } };
          break;
        }
        case 'create_pinned_todo': {
          const title = String((input && input.title) || '新待办');
          const todo = {
            id: store.makeId('todo'),
            kind: (input && input.kind) || 'followup',
            title,
            source: (input && input.source) || 'agent',
            pinned: true,
            pinnedAt: startedAt,
            dueAt: (input && input.dueAt) || null,
            remindAt: (input && input.remindAt) || null,
            status: 'pending',
            createdAt: startedAt,
            doneAt: null,
            doneBy: null,
          };
          family.todos.unshift(todo);
          emit('todo.updated', { todoId: todo.id, title, action: 'created', pinned: true });
          output = { todoId: todo.id, title, pinned: true };
          break;
        }
        case 'generate_nav_script': {
          const from = String((input && input.from) || '一楼大厅');
          const to = String((input && input.to) || '门诊三楼');
          const hospitalName = store.state.hospital ? store.state.hospital.name : '医院';
          const script = [
            `您现在在${from}，往前走找到电梯或楼梯。`,
            `坐电梯到${to}，出电梯后看墙上的科室指示牌。`,
            `到${to}后，到导医台说明您的名字和挂号科室。`,
            `如果不确定，随时找穿工作服的导医或护士帮忙。`,
          ];
          output = { hospitalName, from, to, script };
          break;
        }
        case 'create_overdue_followup': {
          const visit = (family.visits || []).find((v) => v.id === (input && input.visitId)) || (family.visits || [])[0] || null;
          const reason = String((input && input.reason) || '就医结束超时未出结果');
          const todo = {
            id: store.makeId('todo'),
            kind: 'followup',
            title: `复诊跟进：${reason}`,
            source: 'agent',
            pinned: false,
            pinnedAt: null,
            dueAt: null,
            remindAt: null,
            status: 'pending',
            createdAt: startedAt,
            doneAt: null,
            doneBy: null,
          };
          family.todos.unshift(todo);
          emit('todo.updated', { todoId: todo.id, title: todo.title, action: 'created' });
          output = { todoId: todo.id, visitId: visit ? visit.id : null, reason };
          break;
        }
        default:
          status = 'failed';
          error = { code: 'UNKNOWN_TOOL', message: `未识别的 Agent 工具：${tool}` };
      }
    } catch (e) {
      status = 'failed';
      error = { code: 'TOOL_ERROR', message: String((e && e.message) || e) };
    }

    store.persist();
    const trace = {
      traceId,
      tool,
      status,
      startedAt,
      finishedAt: new Date().toISOString(),
      input: input || {},
      output,
      error,
      events,
      familyId: family.id,
    };
    sse.publish(family.id, 'agent.trace', trace);
    return trace;
  }

  /* ---------------- 医院事件处理 ---------------- */
  function handleHospitalEvent(payload, idempotencyKey, rawHash) {
    const familyId = payload.familyId;
    const family = auth.findFamily(familyId);
    if (!family) return { status: 404, code: 'FAMILY_NOT_FOUND', message: '家庭不存在。' };

    const ev = (familyId, type, data) => sse.publish(familyId, type, data);
    const type = payload.type;
    const data = payload.data || {};
    const now = new Date().toISOString();

    if (type === 'exam.ordered') {
      const exam = {
        id: store.makeId('exam'),
        visitId: payload.visitId || null,
        title: data.title || '检查项目',
        hospitalName: store.state.hospital.name,
        examItems: data.examItems || [],
        images: [],
        result: { status: 'waiting', summary: null, abnormal: [], reportedAt: null, source: null },
        createdAt: now,
      };
      family.exams.unshift(exam);
      store.persist();
      return { status: 201, data: { event: 'exam.ordered', examId: exam.id } };
    }

    if (type === 'exam.result_ready') {
      let exam = (family.exams || []).find((e) => e.id === data.examId) || (family.exams || [])[0];
      if (!exam) {
        exam = { id: store.makeId('exam'), visitId: payload.visitId || null, title: data.title || '检查项目', hospitalName: store.state.hospital.name, examItems: data.examItems || [], images: [], result: { status: 'waiting' }, createdAt: now };
        family.exams.unshift(exam);
      }
      exam.result = {
        status: 'ready',
        summary: data.summary || '检查结果已出，请结合症状由医生判断。',
        abnormal: data.abnormal || [],
        reportedAt: now,
        source: 'hospital',
      };
      ev(familyId, 'hospital.exam_reported', { examId: exam.id, title: exam.title, result: exam.result, audioFile: AUDIO.exam, audioUrl: AUDIO_URL(AUDIO.exam) });
      store.persist();
      return { status: 201, data: { event: 'exam.result_ready', examId: exam.id } };
    }

    if (type === 'visit.checked_in') {
      const visit = (family.visits || []).find((v) => v.id === payload.visitId) || (family.visits || [])[0];
      if (visit) {
        visit.status = 'checked_in';
        ev(familyId, 'todo.updated', { visitId: visit.id, status: 'checked_in', action: 'checked_in' });
      }
      store.persist();
      return { status: 200, data: { event: 'visit.checked_in', visitId: visit ? visit.id : null } };
    }

    if (type === 'visit.finished') {
      let visit = (family.visits || []).find((v) => v.id === payload.visitId) || (family.visits || [])[0];
      if (!visit) {
        visit = { id: store.makeId('vis'), hospitalId: store.state.hospital.id, dept: data.dept || '未指定科室', appointmentAt: null, status: 'finished', finishedAt: null, diagnosis: null, prescriptions: [] };
        family.visits.unshift(visit);
      }
      visit.status = 'finished';
      visit.finishedAt = now;
      visit.diagnosis = data.diagnosis || '本次就医已结束，请遵医嘱复诊。';
      visit.prescriptions = data.prescriptions || [];

      const followup = {
        id: store.makeId('todo'),
        kind: 'followup',
        title: data.nextVisit ? `下次复诊：${data.nextVisit}` : '按医嘱安排复诊',
        source: 'hospital',
        pinned: false,
        pinnedAt: null,
        dueAt: data.nextVisitAt || null,
        remindAt: null,
        status: 'pending',
        createdAt: now,
        doneAt: null,
        doneBy: null,
      };
      family.todos.unshift(followup);

      ev(familyId, 'hospital.visit_finished', { visitId: visit.id, diagnosis: visit.diagnosis, prescriptions: visit.prescriptions, nextVisit: data.nextVisit || null });
      ev(familyId, 'todo.updated', { todoId: followup.id, title: followup.title, action: 'created' });
      store.persist();
      return { status: 201, data: { event: 'visit.finished', visitId: visit.id, followupTodoId: followup.id } };
    }

    return { status: 400, code: 'UNKNOWN_EVENT_TYPE', message: `未识别的事件类型：${type}` };
  }

  /* ---------------- 主路由 ---------------- */
  async function handle(req, res) {
    const u = parseUrl(req);
    const method = req.method || 'GET';
    const p = u.pathname;

    // OPTIONS 预检
    if (method === 'OPTIONS') {
      res.writeHead(204, Object.assign({ 'content-length': '0' }, CORS_HEADERS));
      res.end();
      return true;
    }

    if (p === '/api/health') {
      if (method !== 'GET') { ok(res, 200, { ok: true }); return true; }
      ok(res, 200, { ok: true, service: 'elder-link', time: new Date().toISOString(), mode: store.state.schedulerMode });
      return true;
    }

    if (p === '/api/demo/reset') {
      if (method !== 'POST') { err(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST。'); return true; }
      store.resetDemoState();
      sse.closeAll();
      ok(res, 200, { reset: true, seededAt: store.state.seededAt });
      return true;
    }

    if (p === '/api/stream') {
      if (method !== 'GET') { err(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET。'); return true; }
      let ctx = getCtx(req, u);
      // 无 Token 的兼容模式：绑定演示家庭（供旧 family.html 直接 EventSource）
      if (!ctx) {
        ctx = { familyId: 'fam_demo_001', memberId: 'mem_demo_admin', role: 'admin', status: 'active', kind: 'member' };
      }
      if (ctx.status === 'removed') {
        err(res, 401, 'TOKEN_REVOKED', '该成员已退出家人协作。');
        return true;
      }
      sse.connect(res, {
        familyId: ctx.familyId,
        memberId: ctx.memberId,
        role: ctx.role,
        lastEventId: req.headers['last-event-id'] || u.searchParams.get('lastEventId') || 0,
      });
      return true;
    }

    if (p === '/api/elder/me') {
      if (method !== 'GET') { err(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET。'); return true; }
      const ctx = getCtx(req, u);
      if (!ctx || ctx.kind !== 'elder') { err(res, 401, 'TOKEN_INVALID', '这个链接已经失效，请让家人重新发一次。'); return true; }
      const family = auth.findFamily(ctx.familyId);
      ok(res, 200, { name: family.elder.name, ageBand: family.elder.ageBand, birthYear: family.elder.birthYear });
      return true;
    }

    if (p === '/api/requests' && method === 'POST') {
      // 老人发起求助（兼容旧 body.token / 新 Bearer / ?t=）
      const body = await readJsonBody(req, res);
      if (body === null) return true;
      let ctx = getCtx(req, u);
      if (!ctx && body.token) ctx = auth.resolveToken(body.token);
      if (!ctx) { err(res, 401, 'TOKEN_INVALID', '这个链接已经失效，请让家人重新发一次。'); return true; }
      if (ctx.kind !== 'elder') { err(res, 403, 'NOT_AUTHORIZED', '仅老人端可发起求助。'); return true; }
      const family = auth.findFamily(ctx.familyId);
      const kindMap = {
        unwell: { kind: 'unwell', label: '身体不舒服，想请家人帮我挂个科' },
        escort: { kind: 'escort', label: '去医院需要人陪' },
        report: { kind: 'report', label: '看完病了，想把结果告诉家人' },
      };
      const picked = kindMap[body.kind];
      if (!picked) { err(res, 400, 'VALIDATION_ERROR', 'kind 必须是 unwell / escort / report 之一。'); return true; }
      const rec = {
        id: store.makeId('req'),
        kind: picked.kind,
        source: 'elder',
        status: 'new',
        symptom: String(body.symptom || '').slice(0, 120) || picked.label,
        createdAt: new Date().toISOString(),
        viewedAt: null,
        triage: null,
        authorization: null,
      };
      family.requests.unshift(rec);
      const todo = {
        id: store.makeId('todo'),
        kind: 'request',
        title: rec.symptom,
        source: 'elder',
        pinned: true,
        pinnedAt: rec.createdAt,
        dueAt: null,
        remindAt: null,
        status: 'pending',
        createdAt: rec.createdAt,
        doneAt: null,
        doneBy: null,
      };
      family.todos.unshift(todo);
      sse.publish(family.id, 'todo.updated', { todoId: todo.id, title: todo.title, action: 'created', requestId: rec.id });
      store.persist();
      ok(res, 201, { requestId: rec.id, todoId: todo.id });
      return true;
    }

    if (p === '/api/requests' && method === 'GET') {
      const ctx = getCtx(req, u);
      let family;
      if (ctx) {
        if (ctx.status === 'removed') { err(res, 401, 'TOKEN_REVOKED', '该成员已退出家人协作，此链接已失效。'); return true; }
        family = auth.findFamily(ctx.familyId);
        if (!family) { err(res, 404, 'FAMILY_NOT_FOUND', '家庭不存在。'); return true; }
      } else {
        // 无 Token 兼容模式：旧 family.html 直接拉取演示家庭
        family = auth.findFamily('fam_demo_001');
      }
      if (!family) { err(res, 404, 'FAMILY_NOT_FOUND', '家庭不存在。'); return true; }
      ok(res, 200, { items: sanitizeFamily(family).requests || [], progress: computeProgress(family) });
      return true;
    }

    if (p === '/api/state/snapshot') {
      if (method !== 'GET') { err(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET。'); return true; }
      const r = requireMember(res, getCtx(req, u));
      if (!r) return true;
      ok(res, 200, snapshot(r.family));
      return true;
    }

    if (p === '/api/family/members' && method === 'GET') {
      const r = requireMember(res, getCtx(req, u));
      if (!r) return true;
      ok(res, 200, { members: (r.family.members || []).map((m) => ({ id: m.id, name: m.name, role: m.role, status: m.status, joinedAt: m.joinedAt })) });
      return true;
    }

    const memberMatch = p.match(/^\/api\/family\/members\/([^/]+)\/(remove|restore)$/);
    if (memberMatch && (method === 'POST')) {
      const memberId = memberMatch[1];
      const action = memberMatch[2];
      const ctx = getCtx(req, u);
      const r = requireAdmin(res, ctx);
      if (!r) return true;
      const result = action === 'remove'
        ? auth.revokeMember(r.family.id, memberId, { name: ctx.name, memberId: ctx.memberId })
        : auth.restoreMember(r.family.id, memberId, { name: ctx.name, memberId: ctx.memberId });
      if (!result.ok) {
        const codeMap = { FAMILY_NOT_FOUND: [404, '家庭不存在。'], MEMBER_NOT_FOUND: [404, '成员不存在。'], ALREADY_REMOVED: [409, '该成员已被移除。'], NOT_REMOVED: [409, '该成员当前未被移除。'] };
        const [code, msg] = codeMap[result.code] || [500, result.code];
        err(res, code, result.code, msg);
        return true;
      }
      ok(res, 200, { member: { id: result.member.id, name: result.member.name, role: result.member.role, status: result.member.status } });
      return true;
    }

    if (p === '/api/todos' && method === 'GET') {
      const r = requireMember(res, getCtx(req, u));
      if (!r) return true;
      const filter = u.searchParams.get('filter') || u.searchParams.get('status');
      let items = r.family.todos || [];
      if (filter === 'pinned') items = items.filter((t) => t.pinned);
      else if (filter) items = items.filter((t) => t.status === filter);
      ok(res, 200, { items });
      return true;
    }

    const todoMatch = p.match(/^\/api\/todos\/([^/]+)\/(pin|remind|ack)$/);
    if (todoMatch && method === 'POST') {
      const todoId = todoMatch[1];
      const action = todoMatch[2];
      const r = requireMember(res, getCtx(req, u));
      if (!r) return true;
      const todo = (r.family.todos || []).find((t) => t.id === todoId);
      if (!todo) { err(res, 404, 'NOT_FOUND', '待办不存在。'); return true; }
      if (action === 'pin') {
        todo.pinned = !todo.pinned;
        todo.pinnedAt = todo.pinned ? new Date().toISOString() : null;
      } else if (action === 'remind') {
        const body = await readJsonBody(req, res);
        if (body === null) return true;
        todo.remindAt = body.remindAt || new Date(Date.now() + 60 * 1000).toISOString();
      } else if (action === 'ack') {
        todo.status = 'done';
        todo.doneAt = new Date().toISOString();
        todo.doneBy = r.ctx.name || r.ctx.memberId;
      }
      sse.publish(r.family.id, 'todo.updated', { todoId: todo.id, title: todo.title, action, status: todo.status, pinned: todo.pinned });
      store.persist();
      ok(res, 200, { todo });
      return true;
    }

    if (p === '/api/exams' && method === 'GET') {
      const r = requireMember(res, getCtx(req, u));
      if (!r) return true;
      ok(res, 200, { items: r.family.exams || [] });
      return true;
    }

    if (p === '/api/exams' && method === 'POST') {
      const r = requireMember(res, getCtx(req, u));
      if (!r) return true;
      const raw = await readRawBody(req, res);
      if (raw === null) return true;
      const parsed = security.parseJson(raw);
      if (!parsed.ok) { err(res, 400, 'INVALID_JSON', '请求体不是合法 JSON。'); return true; }
      const body = parsed.value;
      const img = body.image || {};
      const mimeType = img.mimeType;
      const base64 = img.base64;
      if (mimeType !== 'image/jpeg' && mimeType !== 'image/png' && mimeType !== 'image/webp') {
        err(res, 415, 'UNSUPPORTED_MEDIA_TYPE', '仅支持 image/jpeg、image/png、image/webp。');
        return true;
      }
      let buf;
      try {
        buf = Buffer.from(String(base64 || ''), 'base64');
      } catch (_e) {
        err(res, 400, 'VALIDATION_ERROR', '图片 Base64 解码失败。');
        return true;
      }
      const magic = security.detectImageMagic(buf);
      if (!magic || magic.mime !== mimeType) {
        err(res, 415, 'INVALID_IMAGE', '图片文件头与声明类型不符，已拒绝。');
        return true;
      }
      const idempotencyKey = req.headers['idempotency-key'];
      const bodyHash = security.sha256Hex(raw);
      if (idempotencyKey) {
        const chk = security.checkIdempotency(store, idempotencyKey, r.family.id, bodyHash);
        if (chk.hit && chk.conflict) { err(res, 409, 'IDEMPOTENCY_CONFLICT', '相同幂等键但请求体不同。'); return true; }
        if (chk.hit) { ok(res, 200, { replayed: true, examId: chk.entry.eventId }); return true; }
      }
      const exam = {
        id: store.makeId('exam'),
        visitId: body.visitId || null,
        title: body.title || '检查单',
        hospitalName: store.state.hospital.name,
        examItems: [],
        images: [{ file: `${security.sha256Hex(buf).slice(0, 16)}.${magic.ext}`, sha256: security.sha256Hex(buf), bytes: buf.length, mime: magic.mime, uploadedBy: r.ctx.kind, uploadedAt: new Date().toISOString() }],
        result: { status: 'waiting', summary: null, abnormal: [], reportedAt: null, source: null },
        createdAt: new Date().toISOString(),
      };
      r.family.exams.unshift(exam);
      if (idempotencyKey) security.recordIdempotency(store, idempotencyKey, r.family.id, bodyHash, exam.id);
      sse.publish(r.family.id, 'todo.updated', { kind: 'exam', examId: exam.id, title: exam.title, action: 'created' });
      store.persist();
      ok(res, 201, { examId: exam.id, image: exam.images[0] });
      return true;
    }

    if (p === '/api/visits' && method === 'GET') {
      const r = requireMember(res, getCtx(req, u));
      if (!r) return true;
      ok(res, 200, { items: r.family.visits || [] });
      return true;
    }

    if (p === '/api/location' && method === 'GET') {
      const r = requireMember(res, getCtx(req, u));
      if (!r) return true;
      geofence.sweepExpiredLocations(store.state);
      const ls = r.family.locationShare || { active: false, expiresAt: null, last: null };
      ok(res, 200, { active: ls.active, expiresAt: ls.expiresAt, last: ls.last });
      return true;
    }

    if (p === '/api/location/share' && method === 'POST') {
      const r = requireMember(res, getCtx(req, u));
      if (!r) return true;
      const body = await readJsonBody(req, res);
      if (body === null) return true;
      const ls = r.family.locationShare || { active: false, expiresAt: null, last: null };
      if (body.active === false) {
        ls.active = false;
        ls.expiresAt = null;
        ls.last = null;
        sse.publish(r.family.id, 'location.updated', { active: false, expiresAt: null, last: null });
        store.persist();
        ok(res, 200, { active: false });
        return true;
      }
      geofence.openLocationShare(r.family);
      if (typeof body.lat === 'number' && typeof body.lng === 'number') {
        geofence.reportLocation(r.family, store.state.hospital, body.lat, body.lng, body.accuracy);
      }
      sse.publish(r.family.id, 'location.updated', { active: r.family.locationShare.active, expiresAt: r.family.locationShare.expiresAt, last: r.family.locationShare.last });
      store.persist();
      ok(res, 200, { active: true, expiresAt: r.family.locationShare.expiresAt, last: r.family.locationShare.last });
      return true;
    }

    if (p === '/api/hospital/events' && method === 'POST') {
      const raw = await readRawBody(req, res);
      if (raw === null) return true;
      const signature = req.headers['x-gmk-signature'];
      if (!security.hmacVerify(raw, signature, hospitalSecret)) {
        err(res, 401, 'SIGNATURE_INVALID', 'HMAC 签名校验失败。', { retryable: false });
        return true;
      }
      const parsed = security.parseJson(raw);
      if (!parsed.ok) { err(res, 400, 'INVALID_JSON', '请求体不是合法 JSON。'); return true; }
      const payload = parsed.value;
      if (!payload.type || !payload.familyId) { err(res, 400, 'VALIDATION_ERROR', '缺少 type 或 familyId。'); return true; }

      const idempotencyKey = req.headers['idempotency-key'];
      const bodyHash = security.sha256Hex(raw);
      if (idempotencyKey) {
        const chk = security.checkIdempotency(store, idempotencyKey, payload.familyId, bodyHash);
        if (chk.hit && chk.conflict) { err(res, 409, 'IDEMPOTENCY_CONFLICT', '相同幂等键但请求体不同。'); return true; }
        if (chk.hit) { ok(res, 200, { replayed: true, eventId: chk.entry.eventId, type: payload.type }); return true; }
      }

      const result = handleHospitalEvent(payload, idempotencyKey, bodyHash);
      if (result.status >= 400) {
        err(res, result.status, result.code || 'INTERNAL_ERROR', result.message || '处理失败。');
        return true;
      }
      const eventId = result.data && (result.data.examId || result.data.visitId || result.data.event);
      if (idempotencyKey) security.recordIdempotency(store, idempotencyKey, payload.familyId, bodyHash, eventId);
      ok(res, result.status, result.data);
      return true;
    }

    if (p === '/api/agent/run' && method === 'POST') {
      const r = requireMember(res, getCtx(req, u));
      if (!r) return true;
      const body = await readJsonBody(req, res);
      if (body === null) return true;
      const tool = body.tool;
      if (!tool) { err(res, 400, 'VALIDATION_ERROR', '缺少 tool 字段。'); return true; }
      const trace = runAgentTool(r.family, r.ctx, tool, body.input || {});
      const code = trace.status === 'failed' ? 400 : 200;
      if (trace.status === 'failed') {
        err(res, code, (trace.error && trace.error.code) || 'TOOL_ERROR', (trace.error && trace.error.message) || '工具执行失败。', { details: trace });
        return true;
      }
      ok(res, code, trace);
      return true;
    }

    return false;
  }

  /* ---------------- 请求体读取（回写错误） ---------------- */
  async function readRawBody(req, res) {
    try {
      return await security.readBody(req);
    } catch (e) {
      if (e.code === 'PAYLOAD_TOO_LARGE') err(res, 413, 'PAYLOAD_TOO_LARGE', '请求体超过 5MB 上限。');
      else err(res, 400, 'BAD_REQUEST', '读取请求体失败。');
      return null;
    }
  }

  async function readJsonBody(req, res) {
    const raw = await readRawBody(req, res);
    if (raw === null) return null;
    const parsed = security.parseJson(raw);
    if (!parsed.ok) {
      err(res, 400, 'INVALID_JSON', '请求体不是合法 JSON。');
      return null;
    }
    return parsed.value;
  }

  /* ---------------- 调度器回调节点 ---------------- */
  if (scheduler) {
    scheduler.on('onTick', () => geofence.sweepExpiredLocations(store.state));
    scheduler.on('onRemind', (now) => {
      for (const f of store.state.families) {
        for (const t of f.todos || []) {
          if (t.status === 'pending' && t.remindAt && now >= Date.parse(t.remindAt)) {
            t.remindAt = null; // 一次性触发
            const audio = t.kind === 'med' ? AUDIO.med : AUDIO.followup;
            sse.publish(f.id, 'reminder.banner', { todoId: t.id, title: t.title, at: new Date(now).toISOString(), channel: 'sse', audioFile: audio, audioUrl: AUDIO_URL(audio) });
          }
        }
      }
    });
    scheduler.on('onEscalate', (now) => {
      const overdueMs = 24 * 3600 * 1000;
      for (const f of store.state.families) {
        for (const t of f.todos || []) {
          if (t.status === 'pending' && t.dueAt && now - Date.parse(t.dueAt) > overdueMs) {
            sse.publish(f.id, 'todo.updated', { todoId: t.id, title: t.title, action: 'overdue' });
          }
        }
      }
    });
  }

  return { handle };
}

module.exports = { createRouter };
