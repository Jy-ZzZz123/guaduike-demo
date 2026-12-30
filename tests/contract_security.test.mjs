import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createServer } = require('../server.js');
const { createSseHub } = require('../src/core/sse.js');
const { hmacSign } = require('../src/core/security.js');
const security = require('../src/core/security.js');

/* 演示 Token（与 store.js 种子一致） */
const ELDER_TOKEN = 'demo-elder-001';
const ADMIN_TOKEN = 'demo-member-admin';
const MEMBER_TOKEN = 'demo-member-002'; // 将被解绑
const HOSPITAL_SECRET = 'demo-hospital-secret';

let server;
let baseUrl;
let deps;
let dataDir;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elder-link-test-'));
  const app = createServer({ dataDir, port: 0, https: false });
  server = app.server;
  deps = app.deps;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  deps.sse.closeAll();
  deps.scheduler.stop();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  // 每个用例从干净种子态开始，互不污染
  deps.store.resetDemoState();
});

function fakeRes() {
  const frames = [];
  let ended = false;
  return {
    frames,
    get ended() { return ended; },
    writeHead() {},
    write(chunk) { frames.push(chunk.toString()); },
    end() { ended = true; },
    on() {},
  };
}

test('冒烟：服务可启动，快照接口返回演示家庭', async () => {
  const r = await fetch(`${baseUrl}/api/state/snapshot`, {
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.ok, true);
  assert.equal(body.data.familyId, 'fam_demo_001');
  assert.equal(body.data.audio.manifestUrl, '/public/shared/audio/manifest.json');
});

test('双租户 SSE 隔离：事件只推给同租户连接', () => {
  const store = { state: { eventLog: [] } };
  const hub = createSseHub({ store, heartbeatMs: 60000 });
  const ra = fakeRes();
  const rb = fakeRes();
  hub.connect(ra, { familyId: 'fam_demo_001', memberId: 'mem_a', role: 'member' });
  hub.connect(rb, { familyId: 'fam_demo_002', memberId: 'mem_b', role: 'admin' });

  hub.publish('fam_demo_001', 'todo.updated', { todoId: 'todo_x', action: 'created' });

  const aText = ra.frames.join('');
  const bText = rb.frames.join('');
  assert.match(aText, /todo\.updated/);
  assert.doesNotMatch(bText, /todo\.updated/);
  assert.match(bText, /hello/); // B 只收到握手
  assert.equal(hub.count('fam_demo_001'), 1);
  assert.equal(hub.count('fam_demo_002'), 1);
  hub.closeAll();
});

test('解绑成员后：旧 Token 返回 401 且 SSE 立刻断开', async () => {
  // 先给该成员挂一条 SSE
  const res = fakeRes();
  deps.sse.connect(res, { familyId: 'fam_demo_001', memberId: 'mem_demo_member', role: 'member' });

  // 管理员移除该成员
  const rm = await fetch(`${baseUrl}/api/family/members/mem_demo_member/remove`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  assert.equal(rm.status, 200);

  // 旧 Token 调用 API -> 401 TOKEN_REVOKED
  const snap = await fetch(`${baseUrl}/api/state/snapshot`, {
    headers: { authorization: `Bearer ${MEMBER_TOKEN}` },
  });
  assert.equal(snap.status, 401);
  const snapBody = await snap.json();
  assert.equal(snapBody.error.code, 'TOKEN_REVOKED');

  // SSE 立刻断开
  assert.equal(res.ended, true);
});

test('错签 HMAC 返回 401', async () => {
  const payload = { type: 'visit.finished', familyId: 'fam_demo_001', visitId: 'vis_demo_001', data: { diagnosis: '测试医疗文本' } };
  const body = JSON.stringify(payload);
  const badSig = '0'.repeat(64);
  const r = await fetch(`${baseUrl}/api/hospital/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-gmk-signature': badSig },
    body,
  });
  assert.equal(r.status, 401);
  const b = await r.json();
  assert.equal(b.error.code, 'SIGNATURE_INVALID');
});

test('重复幂等键防重入（同键同体命中 / 同键异体 409）', async () => {
  const payload = {
    type: 'exam.result_ready',
    familyId: 'fam_demo_001',
    examId: 'exam_demo_001',
    data: { summary: '血常规结果已出，指标基本正常。', abnormal: [] },
  };
  const body = JSON.stringify(payload);
  const sig = hmacSign(body, HOSPITAL_SECRET);
  const headers = { 'content-type': 'application/json', 'x-gmk-signature': sig, 'idempotency-key': 'idem-test-001' };

  const r1 = await fetch(`${baseUrl}/api/hospital/events`, { method: 'POST', headers, body });
  assert.equal(r1.status, 201);

  const r2 = await fetch(`${baseUrl}/api/hospital/events`, { method: 'POST', headers, body });
  assert.equal(r2.status, 200);
  const b2 = await r2.json();
  assert.equal(b2.data.replayed, true);

  // 幂等键已登记
  assert.ok(deps.store.state.idempotency['idem-test-001']);

  // 同键不同体 -> 409
  const payload3 = Object.assign({}, payload, { data: { summary: '被篡改的不同内容' } });
  const body3 = JSON.stringify(payload3);
  const r3 = await fetch(`${baseUrl}/api/hospital/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-gmk-signature': hmacSign(body3, HOSPITAL_SECRET), 'idempotency-key': 'idem-test-001' },
    body: body3,
  });
  assert.equal(r3.status, 409);
  const b3 = await r3.json();
  assert.equal(b3.error.code, 'IDEMPOTENCY_CONFLICT');
});

test('定位 TTL 自动清空', async () => {
  const r = await fetch(`${baseUrl}/api/location/share`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ active: true, lat: 31.2304, lng: 121.4737, accuracy: 20 }),
  });
  assert.equal(r.status, 200);

  // 把过期时间改到过去，模拟 15 分钟窗口到期
  const fam = deps.auth.findFamily('fam_demo_001');
  fam.locationShare.expiresAt = new Date(Date.now() - 1000).toISOString();

  const g = await fetch(`${baseUrl}/api/location`, {
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  assert.equal(g.status, 200);
  const gb = await g.json();
  assert.equal(gb.data.active, false);
  assert.equal(gb.data.last, null);
});

test('伪造图片文件头被拒，合法 PNG 通过', async () => {
  const garbage = Buffer.from('this is definitely not a real png file at all');
  const r = await fetch(`${baseUrl}/api/exams`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ image: { mimeType: 'image/png', base64: garbage.toString('base64') } }),
  });
  assert.equal(r.status, 415);
  const b = await r.json();
  assert.equal(b.error.code, 'INVALID_IMAGE');

  // 合法 PNG 魔数（8 字节签名 + 空余字节）
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
  const r2 = await fetch(`${baseUrl}/api/exams`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ image: { mimeType: 'image/png', base64: png.toString('base64') } }),
  });
  assert.equal(r2.status, 201);
  const b2 = await r2.json();
  assert.equal(b2.data.image.mime, 'image/png');
});

test('无令牌访问受保护接口返回 401', async () => {
  const r = await fetch(`${baseUrl}/api/todos`);
  assert.equal(r.status, 401);
  const b = await r.json();
  assert.equal(b.error.code, 'SESSION_REQUIRED');
});

/* ---------------- Step 4 红队修复：静态路由路径穿越回归 ---------------- */

test('静态路由：/public/ 前缀逃逸全部拒绝（源码/数据不可直读）', async () => {
  const payloads = [
    '/public/..%2fserver.js',            // 前斜杠 ../
    '/public/%2e%2e%2fdata%2fstore.json',
    '/public/..%5cdata%5cstore.json',    // 反斜杠 ..\
    '/public/..%5cserver.js',
    '/public/%2e%2e%2fsrc%2fcore%2fauth.js',
    '/public/..%2fpackage.json',
  ];
  for (const p of payloads) {
    const r = await fetch(baseUrl + p);
    assert.ok(r.status === 403 || r.status === 404, `${p} 应被拒绝，实际 ${r.status}`);
  }
});

test('静态路由：根白名单拒绝反斜杠绕过与源码直读', async () => {
  for (const p of ['/data%5cstore.json', '/server.js', '/src%5ccore%5cauth.js', '/package.json', '/.gitignore']) {
    const r = await fetch(baseUrl + p);
    assert.notEqual(r.status, 200, `${p} 不应返回 200，实际 ${r.status}`);
  }
  // 白名单内文件仍正常直出
  const ok = await fetch(`${baseUrl}/elder.html`);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /<!doctype html>/i);
});

test('静态路由：v5-assets 前缀逃逸拒绝、目录无列表、/api 不被误拦截', async () => {
  for (const p of ['/v5-assets/../package.json', '/v5-assets/..%5cpackage.json']) {
    const r = await fetch(baseUrl + p);
    assert.ok(r.status === 403 || r.status === 404, `${p} 应被拒绝，实际 ${r.status}`);
  }
  // 目录无 index.html 时 404，禁止目录列表
  const dir = await fetch(`${baseUrl}/public/shared/`);
  assert.equal(dir.status, 404);
  const dirBody = await dir.text();
  assert.doesNotMatch(dirBody, /api\.js/);
  // 目录有 index.html 时正常
  const elder = await fetch(`${baseUrl}/public/elder/`);
  assert.equal(elder.status, 200);
  // /api/* 走业务路由，不被静态服务吞掉
  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  const missing = await fetch(`${baseUrl}/api/no-such-endpoint`);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /NOT_FOUND/);
});

/* ---------------- D1：今日事实与渐进建档 ---------------- */

const D1_DAY = 86400000;
const D1_HOUR = 3600000;
const D1_NOW = Date.parse('2032-03-01T04:00:00.000Z');
const D1_OTHER_TOKEN = 'demo-member-003';
const D1_KINDS = ['press', 'fill', 'clock', 'calc'];
const D1_EVENT_TYPES = new Set([
  'todo.updated', 'reminder.banner', 'voice.incoming', 'voice.answered',
  'hospital.exam_reported', 'hospital.visit_finished', 'location.updated',
  'member.revoked', 'agent.trace',
]);

function d1Freeze(t, now = D1_NOW) {
  t.mock.timers.enable({ apis: ['Date'], now });
}

function d1Day(offset = 0) {
  return new Date(Date.now() + 8 * D1_HOUR + offset * D1_DAY).toISOString().slice(0, 10);
}

function d1At(offset = 0) {
  return new Date(Date.now() + offset).toISOString();
}

function d1Baseline(familyId = 'fam_demo_001') {
  const family = deps.auth.findFamily(familyId);
  assert.ok(family);
  family.meds = [];
  family.checkins = [{ id: 'chk_test', type: 'ok', at: d1At(), ackAt: null, ackBy: null }];
  family.nextVisit = null;
  family.visits = [];
  family.createdAt = d1At();
  return family;
}

let d1MedSeq = 0;
function d1Med(fields = {}) {
  d1MedSeq += 1;
  return {
    drugName: `演示药${d1MedSeq}`, form: '片剂', perDose: 2, freqPerDay: 1,
    timing: '饭后', boxCount: 2, perBox: 20, startDate: d1Day(),
    source: 'family', status: 'pending', ...fields,
  };
}

function d1StoredMed(fields = {}) {
  return {
    ...d1Med(), id: 'med_test', status: 'active', confirmedAt: d1At(),
    filledAt: d1At(), filledBy: 'mem_demo_admin', updatedAt: d1At(), history: [], ...fields,
  };
}

function d1Envelope(body, status, code) {
  assert.ok(body && typeof body === 'object' && !Array.isArray(body));
  assert.match(body.requestId, /^[a-z0-9][a-z0-9_-]{0,63}$/);
  assert.equal(body.ok, status >= 200 && status < 300);
  if (body.ok) {
    assert.deepEqual(Object.keys(body).sort(), ['data', 'ok', 'requestId']);
    assert.ok(body.data && typeof body.data === 'object' && !Array.isArray(body.data));
    return body.data;
  }
  assert.deepEqual(Object.keys(body).sort(), ['error', 'ok', 'requestId']);
  assert.deepEqual(Object.keys(body.error).sort(), ['code', 'details', 'message', 'retryable']);
  assert.match(body.error.code, /^[A-Z][A-Z0-9_]*$/);
  if (code) assert.equal(body.error.code, code);
  assert.equal(typeof body.error.message, 'string');
  assert.ok(body.error.message.trim());
  assert.equal(typeof body.error.retryable, 'boolean');
  assert.ok(body.error.details && typeof body.error.details === 'object' && !Array.isArray(body.error.details));
  return body.error;
}

async function d1Json(route, options = {}) {
  const { method = 'GET', token = ADMIN_TOKEN, body, rawBody, status = 200, code, headers = {} } = options;
  const requestHeaders = { ...headers };
  if (token) requestHeaders.authorization = `Bearer ${token}`;
  if (body !== undefined || rawBody !== undefined) requestHeaders['content-type'] = 'application/json';
  const response = await fetch(baseUrl + route, {
    method, headers: requestHeaders,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(response.status, status, `${method} ${route}`);
  assert.match(response.headers.get('content-type') || '', /^application\/json\b/i);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return d1Envelope(await response.json(), response.status, code);
}

function d1Facts(items) {
  assert.ok(Array.isArray(items));
  for (const item of items) {
    for (const key of ['kind', 'text', 'at', 'ref']) assert.ok(Object.hasOwn(item, key), key);
    assert.ok(D1_KINDS.includes(item.kind), item.kind);
    assert.equal(typeof item.text, 'string');
    assert.ok(item.text.trim());
    assert.ok(Number.isFinite(Date.parse(item.at)));
    assert.ok(item.ref === null || typeof item.ref === 'string');
  }
}

function d1Events(frames) {
  return frames.join('').split(/\r?\n\r?\n/).flatMap(frame => {
    const lines = frame.split(/\r?\n/);
    const data = lines.find(line => line.startsWith('data: '));
    if (!data) return [];
    const event = JSON.parse(data.slice(6));
    assert.equal(lines.find(line => line.startsWith('id: ')), `id: ${event.id}`);
    assert.equal(lines.find(line => line.startsWith('event: ')), `event: ${event.type}`);
    assert.equal(String(event.seq), String(event.id));
    assert.ok(Number.isInteger(event.seq) && event.seq > 0);
    assert.ok(Number.isFinite(Date.parse(event.occurredAt)));
    assert.equal(typeof event.familyId, 'string');
    assert.ok(event.data && typeof event.data === 'object');
    return [event];
  });
}

function d1NoCountdown(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.doesNotMatch(key, /countdown|daysLeft|usedDays|perDay/i);
    d1NoCountdown(child);
  }
}

test('D1 meds：四态、三种精确来源文案与缺字段不猜测天数', async t => {
  d1Freeze(t);
  d1Baseline();
  const cases = [
    [{ drugName: '未填数量' }, 'unknown', null],
    [d1Med(), 'pending', null],
    [d1Med({ status: 'active' }), 'active', 20],
    [d1Med({ status: 'active', boxCount: 0 }), 'depleted', 0],
  ];
  for (const [body, state, daysLeft] of cases) {
    const { med } = await d1Json('/api/meds', { method: 'POST', body, status: 201 });
    assert.equal(med.state, state);
    assert.equal(med.daysLeft, daysLeft);
    assert.equal(med.note, '以药盒为准');
    assert.equal(med.filledBy, 'mem_demo_admin');
    assert.equal(med.startDate, d1Day());
    if (body.status === 'active') assert.equal(med.confirmedAt, d1At());
  }
  for (const field of ['perDose', 'freqPerDay', 'boxCount', 'perBox', 'startDate']) {
    const { med } = await d1Json('/api/meds', {
      method: 'POST', body: d1Med({ status: 'active', [field]: null }), status: 201,
    });
    assert.equal(med[field], null);
    assert.equal(med.state, 'unknown', field);
    assert.equal(med.daysLeft, null, field);
    assert.equal(med.note, '以药盒为准');
  }
  for (const [source, sourceLabel] of [
    ['family', '按「家属填写 · 02月29日」推算'],
    ['elder_confirmed', '按「老人已确认」推算'],
    ['hospital', '按「医院推送」推算'],
  ]) {
    const { med } = await d1Json('/api/meds', {
      method: 'POST', status: 201,
      body: d1Med({ source, filledAt: '2032-02-28T16:30:00.000Z' }),
    });
    assert.equal(med.sourceLabel, sourceLabel);
    assert.equal(med.note, '以药盒为准');
  }
});

test('D1 meds：有效数字上下界、闰日、未来开始日及北京时间日历公式', async t => {
  d1Freeze(t);
  d1Baseline();
  for (const [fields, daysLeft] of [
    [{ perDose: 0.5, freqPerDay: 1, boxCount: 1, perBox: 1 }, 2],
    [{ perDose: 10000, freqPerDay: 100, boxCount: 100000, perBox: 100000 }, 10000],
    [{ perDose: 3, boxCount: 1, perBox: 10 }, 3],
    [{ startDate: '2032-02-29' }, 19],
    [{ startDate: d1Day(1) }, 20],
    [{ startDate: d1Day(-1000) }, 0],
  ]) {
    const { med } = await d1Json('/api/meds', {
      method: 'POST', status: 201,
      body: d1Med({ status: 'active', filledBy: 'mem_demo_admin', ...fields }),
    });
    assert.equal(med.daysLeft, daysLeft, JSON.stringify(fields));
    assert.ok(med.daysLeft >= 0);
  }
  const { med } = await d1Json('/api/meds', {
    method: 'POST', status: 201,
    body: d1Med({ status: 'active', confirmedAt: '2032-03-01T10:00:00+08:00' }),
  });
  assert.equal(med.confirmedAt, '2032-03-01T02:00:00.000Z');
  t.mock.timers.setTime(Date.parse('2032-03-01T16:00:00.000Z'));
  const projected = (await d1Json('/api/today')).meds.find(item => item.id === med.id);
  assert.equal(projected.daysLeft, 19, '北京时间跨日时只扣一天，不等满24小时');
});

test('D1 meds：非法数字、日期、文本、冒名与计算字段均返回完整400信封', async t => {
  d1Freeze(t);
  const invalid = [
    { drugName: '' }, { drugName: 'x'.repeat(121) }, { drugName: '药\u0000名' },
    { form: 'x'.repeat(41) }, { timing: 'x'.repeat(81) },
    ...[0, -1, 10001, 1e-320, 1e-16, '2'].map(perDose => ({ perDose })),
    ...[0, 101, 1.5, '1'].map(freqPerDay => ({ freqPerDay })),
    ...[-1, 100001, 1.5, '2'].map(boxCount => ({ boxCount })),
    ...[0, 100001, 1.5, '20'].map(perBox => ({ perBox })),
    ...['2031-02-29', '2032-02-30', '2032-04-31', '2032-13-01', '2032-00-01',
      '2032-03-00', '2032-3-1', '2032-03-01T00:00:00Z'].map(startDate => ({ startDate })),
    { source: 'ai' }, { status: 'depleted' }, { state: 'active' }, { daysLeft: 999 },
    { sourceLabel: '伪造' }, { note: '伪造' }, { history: [] }, { copiedFromId: 'med_other' },
    { updatedAt: d1At() }, { filledBy: 'mem_demo_member' }, { familyId: 'fam_demo_002' },
    { filledAt: d1At(1) }, { filledAt: 'not-a-date' }, { filledAt: '2032-03-01T01:00:00' },
    { status: 'active', confirmedAt: d1At(1) }, { extra: true },
  ];
  for (const fields of invalid) {
    await d1Json('/api/meds', {
      method: 'POST', body: d1Med(fields), status: 400, code: 'VALIDATION_ERROR',
    });
  }
  await d1Json('/api/meds', { method: 'POST', body: {}, status: 400, code: 'VALIDATION_ERROR' });
  await d1Json('/api/meds', {
    method: 'POST', rawBody: '{"drugName":"非有限数","perDose":1e309}',
    status: 400, code: 'VALIDATION_ERROR',
  });
});

test('D1 meds：2改1立即翻倍、历史只追加且署名不可伪造、确认重试幂等', async t => {
  d1Freeze(t);
  d1Baseline();
  const { med: original } = await d1Json('/api/meds', {
    method: 'POST', body: d1Med({ status: 'active' }), status: 201,
  });
  assert.equal(original.daysLeft, 20);
  assert.ok(original.history.length > 0);
  assert.ok(original.history.every(row => row.by === 'mem_demo_admin'));
  assert.ok(original.history.some(row => row.field === 'perDose' && row.from === null && row.to === 2));
  t.mock.timers.setTime(D1_NOW + 1000);
  const { med: changed } = await d1Json('/api/meds', {
    method: 'POST', token: MEMBER_TOKEN, body: { id: original.id, perDose: 1 },
  });
  assert.equal(changed.daysLeft, original.daysLeft * 2);
  assert.equal(changed.status, 'active');
  assert.equal(changed.confirmedAt, original.confirmedAt);
  assert.equal(changed.filledBy, 'mem_demo_member');
  assert.deepEqual(changed.history.slice(0, original.history.length), original.history);
  assert.deepEqual(changed.history.filter(row => row.field === 'perDose').at(-1), {
    at: d1At(), field: 'perDose', from: 2, to: 1, by: 'mem_demo_member',
  });
  for (const row of changed.history) {
    assert.deepEqual(Object.keys(row).sort(), ['at', 'by', 'field', 'from', 'to']);
    assert.ok(Number.isFinite(Date.parse(row.at)));
  }
  for (const patch of [{ history: [] }, { filledBy: 'eld_demo_001' }, { daysLeft: 500 }]) {
    await d1Json('/api/meds', {
      method: 'POST', body: { id: original.id, ...patch }, status: 400, code: 'VALIDATION_ERROR',
    });
  }
  assert.deepEqual((await d1Json('/api/today')).meds.find(med => med.id === original.id), changed);
  const { med: retry } = await d1Json('/api/meds', {
    method: 'POST', token: MEMBER_TOKEN, body: { id: original.id, status: 'active' },
  });
  assert.deepEqual(retry.history, changed.history);
  assert.equal(retry.confirmedAt, original.confirmedAt);
  const { med: pending } = await d1Json('/api/meds', {
    method: 'POST', body: { id: original.id, status: 'pending' },
  });
  assert.equal(pending.confirmedAt, null);
  assert.equal(pending.state, 'pending');
  assert.equal(pending.daysLeft, null);
  const { med: confirmed } = await d1Json('/api/meds', {
    method: 'POST', body: { id: original.id, status: 'active' },
  });
  assert.equal(confirmed.confirmedAt, d1At());
  assert.equal(confirmed.daysLeft, 40);
});

test('D1 meds：停用药copyFromId今日重新待确认、来源历史保留、原记录不变与跨户404', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  const { med: original } = await d1Json('/api/meds', {
    method: 'POST', status: 201,
    body: d1Med({ status: 'active', startDate: d1Day(-5), filledAt: d1At(-D1_DAY) }),
  });
  const storedOriginal = family.meds.find(med => med.id === original.id);
  storedOriginal.status = 'stopped';
  const stoppedSnapshot = structuredClone(storedOriginal);
  const { med: copy } = await d1Json('/api/meds', {
    method: 'POST', token: MEMBER_TOKEN, status: 201, body: { copyFromId: original.id },
  });
  assert.notEqual(copy.id, original.id);
  for (const field of ['drugName', 'form', 'perDose', 'freqPerDay', 'boxCount', 'perBox', 'timing']) {
    assert.equal(copy[field], original[field], field);
  }
  assert.equal(copy.copiedFromId, original.id);
  assert.equal(copy.startDate, d1Day());
  assert.equal(copy.filledAt, d1At());
  assert.equal(copy.filledBy, 'mem_demo_member');
  assert.equal(copy.status, 'pending');
  assert.equal(copy.confirmedAt, null);
  assert.equal(copy.state, 'pending');
  assert.equal(copy.daysLeft, null);
  assert.ok(copy.history.some(row => row.field === 'copiedFromId' && row.from === null && row.to === original.id));
  assert.ok(copy.history.every(row => row.by === 'mem_demo_member'));
  const { med: confirmed } = await d1Json('/api/meds', {
    method: 'POST', body: { id: copy.id, status: 'active' },
  });
  assert.equal(confirmed.daysLeft, 20);
  await d1Json('/api/meds', {
    method: 'POST', status: 409, code: 'DUPLICATE_MED', body: { copyFromId: original.id, perDose: 1 },
  });
  await d1Json('/api/meds', {
    method: 'POST', body: { id: original.id, copyFromId: original.id }, status: 400, code: 'VALIDATION_ERROR',
  });
  for (const body of [{ copyFromId: original.id }, { id: original.id, status: 'active' }]) {
    await d1Json('/api/meds', { method: 'POST', token: D1_OTHER_TOKEN, body, status: 404, code: 'NOT_FOUND' });
  }
  await d1Json('/api/meds', {
    method: 'POST', body: { id: 'med_missing', perDose: 1 }, status: 404, code: 'NOT_FOUND',
  });
  assert.deepEqual(storedOriginal, stoppedSnapshot);
});

test('D1 meds：老人仅可确认且不能编辑数量，确认保留填写人并使用老人身份ID', async t => {
  d1Freeze(t);
  d1Baseline();
  const { med: pending } = await d1Json('/api/meds', { method: 'POST', body: d1Med(), status: 201 });
  for (const body of [
    d1Med(), { copyFromId: pending.id }, { id: pending.id, perDose: 1 },
    { id: pending.id, status: 'active', boxCount: 10 }, { id: pending.id, status: 'pending' },
  ]) {
    await d1Json('/api/meds', { method: 'POST', token: ELDER_TOKEN, body, status: 403, code: 'NOT_AUTHORIZED' });
  }
  t.mock.timers.setTime(D1_NOW + 1000);
  const { med: safeMed } = await d1Json('/api/meds', {
    method: 'POST', token: ELDER_TOKEN, body: { id: pending.id, status: 'active' },
  });
  const med = (await d1Json('/api/today')).meds.find(item => item.id === pending.id);
  d1AssertElderMed(safeMed, med);
  assert.equal(med.source, 'elder_confirmed');
  assert.equal(med.sourceLabel, '按「老人已确认」推算');
  assert.equal(med.filledBy, pending.filledBy);
  assert.equal(med.filledAt, pending.filledAt);
  assert.equal(med.perDose, 2);
  assert.equal(med.boxCount, 2);
  assert.equal(med.confirmedAt, d1At());
  assert.deepEqual(med.history.slice(0, pending.history.length), pending.history);
  assert.ok(med.history.length > pending.history.length);
  assert.ok(med.history.slice(pending.history.length).every(row => row.by === 'eld_demo_001'));
  const { med: retry } = await d1Json('/api/meds', {
    method: 'POST', token: ELDER_TOKEN, body: { id: med.id, status: 'active' },
  });
  d1AssertElderMed(retry, med);
  assert.deepEqual((await d1Json('/api/today')).meds.find(item => item.id === med.id).history, med.history);
  await d1Json('/api/meds', {
    method: 'POST', token: 'demo-elder-002', body: { id: med.id, status: 'active' }, status: 404, code: 'NOT_FOUND',
  });
});

test('D1 checkin：五种真实按键均算打卡，时区归一化，非法时间及冒名字段拒绝', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  family.checkins = [];
  for (const type of ['ok', 'help', 'emergency', 'arrived', 'lost']) {
    const { checkin } = await d1Json('/api/checkin', {
      method: 'POST', token: ELDER_TOKEN, status: 201, body: { type, at: '2032-03-01T11:00:00+08:00' },
    });
    assert.deepEqual(Object.keys(checkin).sort(), type === 'lost'
      ? ['ackAt', 'ackBy', 'at', 'id', 'triggerButton', 'triggerLabel', 'type']
      : ['ackAt', 'ackBy', 'at', 'id', 'type']);
    if (type === 'lost') {
      assert.equal(checkin.triggerButton, 'lost');
      assert.equal(checkin.triggerLabel, '老人端「问路」');
    }
    assert.match(checkin.id, /^[a-z0-9][a-z0-9_-]{0,63}$/);
    assert.equal(checkin.type, type);
    assert.equal(checkin.at, '2032-03-01T03:00:00.000Z');
    assert.equal(checkin.ackAt, null);
    assert.equal(checkin.ackBy, null);
    family.checkins = [family.checkins.find(item => item.id === checkin.id)];
    const today = await d1Json('/api/today');
    assert.equal(today.lastCheckinAt, checkin.at);
    assert.equal(today.noCheckinDays, 0, type);
    assert.deepEqual(today.checkins, [checkin]);
  }
  const { checkin } = await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, body: { type: 'ok' }, status: 201,
  });
  assert.equal(checkin.at, d1At());
  for (const body of [
    {}, { type: 'fine' }, { type: 'OK' }, { type: 'ok', at: d1At(1) },
    { type: 'ok', at: 'not-a-date' }, { type: 'ok', at: '2032-03-01T01:00:00' },
    { type: 'ok', ackBy: 'mem_demo_admin' }, { type: 'ok', ackAt: d1At() },
    { type: 'ok', familyId: 'fam_demo_002' }, { type: 'ok', note: '不应记录' },
  ]) {
    await d1Json('/api/checkin', { method: 'POST', token: ELDER_TOKEN, body, status: 400, code: 'VALIDATION_ERROR' });
  }
});

test('D1 checkin：家属确认幂等、身份与时间边界、不能伪造按键或刷新打卡', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  family.checkins = [];
  const { checkin: original } = await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, status: 201, body: { type: 'help', at: d1At(-D1_DAY) },
  });
  await d1Json('/api/checkin', {
    method: 'POST', token: MEMBER_TOKEN, body: { type: 'ok' }, status: 403, code: 'NOT_AUTHORIZED',
  });
  await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, body: { id: original.id }, status: 403, code: 'NOT_AUTHORIZED',
  });
  for (const fields of [
    { ackAt: d1At(1) }, { ackAt: d1At(-D1_DAY - 1) }, { ackAt: 'not-a-date' },
    { ackAt: '2032-03-01T01:00:00' }, { ackBy: 'mem_demo_admin' }, { type: 'ok' },
  ]) {
    await d1Json('/api/checkin', {
      method: 'POST', token: MEMBER_TOKEN, body: { id: original.id, ...fields }, status: 400, code: 'VALIDATION_ERROR',
    });
  }
  const { checkin: acked } = await d1Json('/api/checkin', {
    method: 'POST', token: MEMBER_TOKEN,
    body: { id: original.id, ackAt: d1At(-3 * D1_HOUR), ackBy: 'mem_demo_member' },
  });
  assert.equal(acked.ackAt, d1At(-3 * D1_HOUR));
  assert.equal(acked.ackBy, 'mem_demo_member');
  assert.equal(acked.at, original.at);
  const { checkin: retry } = await d1Json('/api/checkin', {
    method: 'POST', body: { id: original.id, ackAt: d1At(), ackBy: 'mem_demo_admin' },
  });
  assert.deepEqual(retry, acked);
  const today = await d1Json('/api/today');
  assert.equal(today.level, 'green');
  assert.equal(today.lastCheckinAt, original.at);
  assert.equal(today.noCheckinDays, 1);
  assert.equal(today.checkins.length, 1);
  for (const token of [D1_OTHER_TOKEN, ADMIN_TOKEN]) {
    await d1Json('/api/checkin', {
      method: 'POST', token, body: { id: token === ADMIN_TOKEN ? 'chk_missing' : original.id },
      status: 404, code: 'NOT_FOUND',
    });
  }
  const { checkin: equalAt } = await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, body: { type: 'ok' }, status: 201,
  });
  const { checkin: receipt } = await d1Json('/api/checkin', { method: 'POST', body: { id: equalAt.id } });
  assert.equal(receipt.ackAt, equalAt.at);
  assert.equal(receipt.ackBy, 'mem_demo_admin');
});

test('D1 API：缺令牌、角色、方法及JSON错误均采用完整统一信封', async t => {
  d1Freeze(t);
  for (const [route, method, body] of [
    ['/api/meds', 'POST', d1Med()], ['/api/checkin', 'POST', { type: 'ok' }],
    ['/api/today', 'GET'], ['/api/logs', 'GET'], ['/api/family/profile', 'POST', { elder: { name: '妈妈' } }],
  ]) {
    for (const token of [null, 'invalid-d1-token']) {
      await d1Json(route, { method, body, token, status: 401, code: 'SESSION_REQUIRED' });
    }
    await d1Json(route, {
      method: method === 'GET' ? 'POST' : 'GET', status: 405, code: 'METHOD_NOT_ALLOWED',
    });
  }
  for (const [route, method, body] of [
    ['/api/today', 'GET'], ['/api/logs', 'GET'], ['/api/family/profile', 'POST', { elder: { age: 68 } }],
  ]) {
    await d1Json(route, { method, body, token: ELDER_TOKEN, status: 403, code: 'NOT_AUTHORIZED' });
  }
  for (const route of ['/api/meds', '/api/checkin', '/api/family/profile']) {
    await d1Json(route, {
      method: 'POST', rawBody: '{', token: route === '/api/checkin' ? ELDER_TOKEN : ADMIN_TOKEN,
      status: 400, code: 'INVALID_JSON',
    });
  }
});

test('D1 today：每个红黄绿条件独立成立，恰好2小时、7/8/0天与未知态边界', async t => {
  d1Freeze(t);
  const cases = [
    ['无异常', 'green', () => {}],
    ['未确认emergency', 'red', f => { f.checkins[0].type = 'emergency'; }],
    ['已确认emergency', 'green', f => { Object.assign(f.checkins[0], { type: 'emergency', ackAt: d1At(), ackBy: 'mem_demo_admin' }); }],
    ['未确认help', 'yellow', f => { f.checkins[0].type = 'help'; }],
    ['未确认lost', 'yellow', f => { f.checkins[0].type = 'lost'; }],
    ['已确认lost', 'green', f => { Object.assign(f.checkins[0], { type: 'lost', ackAt: d1At(), ackBy: 'mem_demo_admin' }); }],
    ['help差1ms满2小时', 'yellow', f => { f.checkins = [{ id: 'chk_help', type: 'help', at: d1At(-3 * D1_HOUR), ackAt: d1At(-2 * D1_HOUR + 1), ackBy: 'mem_demo_admin' }]; }],
    ['help恰好2小时', 'green', f => { f.checkins = [{ id: 'chk_help', type: 'help', at: d1At(-3 * D1_HOUR), ackAt: d1At(-2 * D1_HOUR), ackBy: 'mem_demo_admin' }]; }],
    ['help超过2小时', 'green', f => { f.checkins = [{ id: 'chk_help', type: 'help', at: d1At(-3 * D1_HOUR), ackAt: d1At(-2 * D1_HOUR - 1), ackBy: 'mem_demo_admin' }]; }],
    ['pending药', 'yellow', f => { f.meds = [d1StoredMed({ status: 'pending', confirmedAt: null })]; }],
    ['active但缺确认时间', 'yellow', f => { f.meds = [d1StoredMed({ confirmedAt: null })]; }],
    ['余7天', 'yellow', f => { f.meds = [d1StoredMed({ perDose: 1, boxCount: 1, perBox: 7 })]; }],
    ['余8天', 'green', f => { f.meds = [d1StoredMed({ perDose: 1, boxCount: 1, perBox: 8 })]; }],
    ['余0天', 'red', f => { f.meds = [d1StoredMed({ boxCount: 0 })]; }],
    ['用完不为负', 'red', f => { f.meds = [d1StoredMed({ startDate: d1Day(-1000) })]; }],
    ['未知用量', 'green', f => { f.meds = [d1StoredMed({ perDose: null })]; }],
    ['待确认但缺数量', 'green', f => { f.meds = [d1StoredMed({ status: 'pending', confirmedAt: null, boxCount: null })]; }],
    ['预约在两天内', 'yellow', f => { f.nextVisit = { at: d1At(D1_DAY), dept: null, floor: null }; }],
    ['预约恰好两天', 'yellow', f => { f.nextVisit = { at: d1At(2 * D1_DAY), dept: null, floor: null }; }],
    ['预约两天外', 'green', f => { f.nextVisit = { at: d1At(3 * D1_DAY), dept: null, floor: null }; }],
    ['逾期未完成预约', 'yellow', f => { f.nextVisit = { at: d1At(-D1_DAY), dept: null, floor: null }; }],
  ];
  const headlines = { red: '妈那边有事，需要你现在看', yellow: '妈今天有点情况，不着急但要留意', green: '妈今天挺好' };
  for (const [name, level, arrange] of cases) {
    const family = d1Baseline();
    arrange(family);
    const today = await d1Json('/api/today');
    assert.equal(today.level, level, name);
    const hhmm = today.lastInteractionAt ? new Date(Date.parse(today.lastInteractionAt) + 8 * D1_HOUR).toISOString().slice(11, 16) : null;
    assert.equal(today.headline, level === 'green' ? `${headlines[level]}${hhmm ? ` · 最近互动 ${hhmm}` : ''}` : headlines[level], name);
    assert.equal(today.noCheckinDays, 0, name);
    d1Facts(today.evidence);
    for (const med of today.meds) {
      assert.equal(med.note, '以药盒为准');
      if (med.state === 'unknown' || med.state === 'pending') assert.equal(med.daysLeft, null, name);
      if (med.state === 'depleted') assert.equal(med.daysLeft, 0, name);
    }
  }
});

test('D1 today：有无历史按键均按北京时间算缺打卡0/1/2/3天，不触发黄红，确认不刷新', async t => {
  d1Freeze(t);
  for (const hasCheckin of [true, false]) {
    for (const days of [0, 1, 2, 3]) {
      const family = d1Baseline();
      family.createdAt = d1At(-days * D1_DAY);
      family.checkins = hasCheckin ? [{
        id: 'chk_old', type: 'ok', at: d1At(-days * D1_DAY), ackAt: d1At(), ackBy: 'mem_demo_admin',
      }] : [];
      const today = await d1Json('/api/today');
      assert.equal(today.noCheckinDays, days, `${hasCheckin}/${days}`);
      assert.equal(today.level, 'green');
      assert.equal(today.lastCheckinAt, hasCheckin ? family.checkins[0].at : null);
      if (!hasCheckin || days > 0) assert.equal(today.headline, '妈今天挺好');
    }
  }
  t.mock.timers.setTime(Date.parse('2032-03-01T16:00:00.000Z'));
  const family = d1Baseline();
  family.checkins[0].at = '2032-03-01T15:59:59.999Z';
  assert.equal((await d1Json('/api/today')).noCheckinDays, 1, '仅差1ms，但北京已跨日');
  family.checkins[0].at = '2032-03-01T16:00:00.000Z';
  assert.equal((await d1Json('/api/today')).noCheckinDays, 0);
});

test('D1 today：红优先黄，旧求助/报告/医疗原文不参与颜色', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  family.requests[0].triage = { urgency: 4, department: '心内科', summary: '\u8bca\u65ad\u9884\u8b66\u98ce\u9669\u539f\u6587' };
  family.exams[0].result = { status: 'ready', summary: '危急检查原文', abnormal: ['异常'], source: 'hospital' };
  assert.equal((await d1Json('/api/today')).level, 'green');
  for (const arrange of [
    f => { f.checkins[0].type = 'emergency'; f.meds = [d1StoredMed({ status: 'pending', confirmedAt: null })]; },
    f => { f.checkins[0].type = 'help'; f.meds = [d1StoredMed({ boxCount: 0 })]; },
    f => {
      f.calls = [{ id: 'call_missed', familyId: 'fam_demo_001', elderId: 'eld_demo_001', status: 'missed_escalated', createdAt: d1At(-6000), timeoutSec: 5, deadlineAt: d1At(-1000), answeredAt: null, answeredBy: null, endedAt: null, escalatedAt: d1At(-1000), ackAt: null, ackBy: null, booking: null }];
      f.nextVisit = { at: d1At(D1_DAY), dept: null, floor: null };
    },
  ]) {
    const isolated = d1Baseline();
    arrange(isolated);
    const today = await d1Json('/api/today');
    assert.equal(today.level, 'red');
    assert.ok(today.headline.startsWith('妈那边有事，需要你现在看'));
    assert.doesNotMatch(JSON.stringify(today.evidence), /危急检查原文/);
    assert.doesNotMatch(JSON.stringify(today.evidence), security.PROHIBITED_MEDICAL_RE);
  }
});

test('D1 today：预约优先显式值、回退最近未结束就医，待办仅返回未完成项', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  family.todos = [
    { id: 'todo_pending', title: '普通事实待办', dueAt: d1At(), source: 'family', status: 'pending', kind: 'followup' },
    { id: 'todo_done', title: '已完成', dueAt: null, source: 'family', status: 'done', kind: 'followup' },
    { id: 'todo_cancelled', title: '已取消', dueAt: null, source: 'family', status: 'cancelled', kind: 'followup' },
  ];
  family.visits = [
    { id: 'vis_done', status: 'finished', appointmentAt: d1At(-D1_DAY), dept: '已完成', finishedAt: d1At() },
    { id: 'vis_later', status: 'planned', appointmentAt: d1At(5 * D1_DAY), dept: '较晚科室', finishedAt: null },
    { id: 'vis_next', status: 'planned', appointmentAt: d1At(D1_DAY), finishedAt: null },
  ];
  delete family.nextVisit;
  const fallback = await d1Json('/api/today');
  assert.deepEqual(fallback.nextVisit, { at: d1At(D1_DAY), dept: null, floor: null, note: null });
  assert.equal(fallback.level, 'yellow');
  assert.deepEqual(fallback.todos, [{ id: 'todo_pending', title: '普通事实待办', dueAt: d1At(), source: 'family' }]);
  family.nextVisit = { at: d1At(4 * D1_DAY), dept: '显式科室', floor: '3楼' };
  const explicit = await d1Json('/api/today');
  assert.deepEqual(explicit.nextVisit, {
    at: family.nextVisit.at, dept: family.nextVisit.dept, floor: family.nextVisit.floor, note: null,
  });
  assert.equal(explicit.level, 'green');
  family.nextVisit = null;
  family.visits = [family.visits[0]];
  assert.equal((await d1Json('/api/today')).nextVisit, null);
  family.requests[0].authorization.expiresAt = d1At(-1);
  family.todos.push({
    id: 'todo_private', requestId: family.requests[0].id, kind: 'request',
    title: '已过期授权的医疗原文XYZ', source: 'elder', status: 'pending', dueAt: null,
  });
  const redacted = await d1Json('/api/today');
  assert.ok(redacted.todos.some(todo => todo.id === 'todo_private'));
  assert.doesNotMatch(JSON.stringify(redacted.todos), /医疗原文XYZ/);
});

test('D1 logs：四类事实齐备，固定模板不含医疗/自由文本，同户共享、跨户隔离且读幂等', async t => {
  d1Freeze(t, Date.parse('2032-03-01T15:59:59.000Z'));
  d1Baseline();
  d1Baseline('fam_demo_002');
  const secret = '\u8bca\u65ad\u9884\u8b66\u98ce\u9669\u81ea\u7531\u6587\u672cXYZ';
  const family = deps.auth.findFamily('fam_demo_001');
  family.requests[0].symptom = secret;
  family.exams[0].result.summary = secret;
  deps.sse.publish(family.id, 'agent.trace', { traceId: 'trc_private', output: { diagnosis: secret } });
  const { med } = await d1Json('/api/meds', {
    method: 'POST', status: 201, body: d1Med({ drugName: secret, timing: secret }),
  });
  await d1Json('/api/meds', { method: 'POST', token: ELDER_TOKEN, body: { id: med.id, status: 'active' } });
  const { checkin } = await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, body: { type: 'arrived' }, status: 201,
  });
  await d1Json('/api/checkin', { method: 'POST', body: { id: checkin.id } });
  await d1Json('/api/family/profile', {
    method: 'POST', body: {
      elder: { name: secret }, emergencyContacts: [{ name: secret, phone: '13900000001', relation: secret }],
      nextVisit: { at: d1At(5 * D1_DAY), dept: secret, floor: secret },
    },
  });
  await d1Json('/api/today');
  t.mock.timers.setTime(Date.parse('2032-03-01T16:00:00.000Z'));
  const { items } = await d1Json('/api/logs');
  d1Facts(items);
  assert.deepEqual([...new Set(items.map(item => item.kind))].sort(), [...D1_KINDS].sort());
  assert.equal(new Set(items.map(item => item.id)).size, items.length);
  for (const item of items) assert.match(item.id, /^[a-z0-9][a-z0-9_-]{0,63}$/);
  for (let i = 1; i < items.length; i += 1) assert.ok(Date.parse(items[i - 1].at) >= Date.parse(items[i].at));
  assert.doesNotMatch(JSON.stringify(items), /XYZ|胸口发闷/);
  assert.doesNotMatch(JSON.stringify(items), security.PROHIBITED_MEDICAL_RE);
  assert.ok(items.some(item => item.kind === 'press' && item.ref === med.id));
  assert.ok(items.some(item => item.kind === 'press' && item.ref === checkin.id));
  assert.ok(items.some(item => item.kind === 'fill' && item.ref === med.id));
  const today = await d1Json('/api/today');
  d1Facts(today.evidence);
  assert.doesNotMatch(JSON.stringify(today.evidence), /XYZ/);
  assert.doesNotMatch(JSON.stringify(today.evidence), security.PROHIBITED_MEDICAL_RE);
  assert.deepEqual((await d1Json('/api/logs')).items, items);
  assert.deepEqual((await d1Json('/api/logs', { token: MEMBER_TOKEN })).items, items);
  const other = await d1Json('/api/logs', { token: D1_OTHER_TOKEN });
  const ids = new Set(items.map(item => item.id));
  assert.ok(other.items.every(item => !ids.has(item.id) && item.ref !== med.id && item.ref !== checkin.id));
  const otherToday = await d1Json('/api/today', { token: D1_OTHER_TOKEN });
  assert.ok(otherToday.meds.every(item => item.id !== med.id));
  assert.ok(otherToday.checkins.every(item => item.id !== checkin.id));
});

test('D1 logs：help确认满2小时产生一次clock，不重复、不向老人广播倒计时', async t => {
  d1Freeze(t);
  d1Baseline();
  const { checkin } = await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, body: { type: 'help', at: d1At(-D1_HOUR) }, status: 201,
  });
  await d1Json('/api/checkin', { method: 'POST', body: { id: checkin.id } });
  assert.equal((await d1Json('/api/today')).level, 'yellow');
  const initial = (await d1Json('/api/logs')).items;
  const elder = fakeRes();
  const connection = deps.sse.connect(elder, { familyId: 'fam_demo_001', memberId: 'eld_demo_001', role: 'elder' });
  t.after(() => deps.sse.disconnect(connection));
  const eventsBefore = deps.store.state.eventLog.length;
  t.mock.timers.setTime(D1_NOW + 2 * D1_HOUR - 1);
  assert.equal((await d1Json('/api/today')).level, 'yellow');
  assert.deepEqual((await d1Json('/api/logs')).items, initial);
  t.mock.timers.setTime(D1_NOW + 2 * D1_HOUR);
  assert.equal((await d1Json('/api/today')).level, 'green');
  const expired = (await d1Json('/api/logs')).items;
  const newClocks = expired.filter(item => item.kind === 'clock' && !initial.some(old => old.id === item.id));
  assert.equal(newClocks.length, 1);
  await d1Json('/api/today');
  assert.deepEqual((await d1Json('/api/logs')).items, expired);
  assert.equal(deps.store.state.eventLog.length, eventsBefore);
  assert.deepEqual(d1Events(elder.frames).map(event => event.type), ['hello']);
  d1NoCountdown(d1Events(elder.frames));
});

test('D1 logs：预约进入两天窗口与日历推进均清扫clock/calc，同一时点只记一次', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  family.nextVisit = { at: d1At(3 * D1_DAY), dept: null, floor: null };
  family.meds = [d1StoredMed()];
  assert.equal((await d1Json('/api/today')).level, 'green');
  const initial = (await d1Json('/api/logs')).items;
  t.mock.timers.setTime(D1_NOW + D1_DAY);
  const today = await d1Json('/api/today');
  assert.equal(today.level, 'yellow');
  assert.equal(today.meds[0].daysLeft, 19);
  assert.equal(today.noCheckinDays, 1);
  const changed = (await d1Json('/api/logs')).items;
  const added = changed.filter(item => !initial.some(old => old.id === item.id));
  assert.ok(added.some(item => item.kind === 'clock'));
  assert.ok(added.some(item => item.kind === 'calc'));
  await d1Json('/api/today');
  assert.deepEqual((await d1Json('/api/logs')).items, changed);
});

test('D1 logs：读取后补录已到期预约和help确认不漏记，持久化重载不重复', async t => {
  d1Freeze(t);
  d1Baseline();
  await d1Json('/api/today');
  await d1Json('/api/family/profile', {
    method: 'POST', body: { nextVisit: { at: d1At(D1_DAY) } },
  });
  const { checkin } = await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, status: 201,
    body: { type: 'help', at: d1At(-4 * D1_HOUR) },
  });
  await d1Json('/api/checkin', {
    method: 'POST', body: { id: checkin.id, ackAt: d1At(-3 * D1_HOUR) },
  });
  const { items } = await d1Json('/api/logs');
  assert.equal(items.filter(item => item.kind === 'clock' && item.ref === 'next_visit').length, 1);
  assert.equal(items.filter(item => item.kind === 'clock' && item.ref === checkin.id).length, 1);
  assert.equal(deps.store.load(), true);
  assert.deepEqual((await d1Json('/api/logs')).items, items);
});

test('D1 profile：渐进更新保留未提交字段，年龄/联系人/预约可清空，成员无Token', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  const otherBefore = await d1Json('/api/today', { token: D1_OTHER_TOKEN });
  assert.equal((await d1Json('/api/today')).elder.age, 2032 - family.elder.birthYear);
  delete family.elder.name;
  delete family.elder.birthYear;
  delete family.elder.age;
  family.emergencyContacts = [];
  const blank = await d1Json('/api/today');
  assert.deepEqual(blank.elder, { name: null, age: null });
  assert.deepEqual(blank.emergencyContacts, []);
  const named = await d1Json('/api/family/profile', { method: 'POST', body: { elder: { name: '妈妈' } } });
  assert.deepEqual(named.elder, { name: '妈妈', age: null });
  const aged = await d1Json('/api/family/profile', { method: 'POST', token: MEMBER_TOKEN, body: { elder: { age: 68 } } });
  assert.deepEqual(aged.elder, { name: '妈妈', age: 68 });
  const contacts = [{ name: '小李', phone: '+86 (139) 0000-0001', relation: '家属' }];
  const contacted = await d1Json('/api/family/profile', { method: 'POST', body: { emergencyContacts: contacts } });
  assert.deepEqual(contacted.emergencyContacts, contacts);
  assert.deepEqual(contacted.elder, aged.elder);
  const planned = await d1Json('/api/family/profile', {
    method: 'POST', body: { nextVisit: { at: '2032-03-03T12:00:00+08:00' } },
  });
  assert.deepEqual(planned.nextVisit, { at: '2032-03-03T04:00:00.000Z', dept: null, floor: null, note: null });
  assert.deepEqual(planned.emergencyContacts, contacts);
  const replaced = await d1Json('/api/family/profile', {
    method: 'POST', body: { emergencyContacts: [{ name: '小王', phone: '13900000002' }] },
  });
  assert.equal(replaced.emergencyContacts.length, 1);
  assert.equal(replaced.emergencyContacts[0].name, '小王');
  for (const age of [0, 130, null]) {
    const data = await d1Json('/api/family/profile', { method: 'POST', body: { elder: { age } } });
    assert.deepEqual(data.elder, { name: '妈妈', age });
    assert.deepEqual(data.nextVisit, planned.nextVisit);
  }
  const cleared = await d1Json('/api/family/profile', { method: 'POST', body: { emergencyContacts: [], nextVisit: null } });
  assert.deepEqual(cleared.emergencyContacts, []);
  assert.equal(cleared.nextVisit, null);
  const today = await d1Json('/api/today');
  assert.ok(today.members.length >= 2);
  for (const member of today.members) {
    assert.deepEqual(Object.keys(member).sort(), ['id', 'joinedAt', 'name', 'role', 'status']);
  }
  const publicText = JSON.stringify({ today, named, aged, contacted, planned, replaced, cleared });
  for (const token of [ADMIN_TOKEN, MEMBER_TOKEN, ELDER_TOKEN, D1_OTHER_TOKEN]) assert.ok(!publicText.includes(token));
  assert.doesNotMatch(JSON.stringify(today.members), /token|permission|phone|authorization/i);
  const otherAfter = await d1Json('/api/today', { token: D1_OTHER_TOKEN });
  for (const field of ['elder', 'emergencyContacts', 'nextVisit', 'members']) assert.deepEqual(otherAfter[field], otherBefore[field]);
});

test('D1 profile：拒绝空更新、越界年龄、非法电话与家庭/成员/Token提权', async t => {
  d1Freeze(t);
  const beforeProfile = await d1Json('/api/today');
  for (const body of [
    {}, { elder: {} }, { elder: { age: -1 } }, { elder: { age: 131 } }, { elder: { age: 1.5 } },
    { elder: { age: '68' } }, { elder: { name: '妈妈\u0000' } },
    { emergencyContacts: [{ name: '家人', phone: 'javascript:123' }] },
    { emergencyContacts: Array.from({ length: 11 }, () => ({ name: '家人', phone: '13900000001' })) },
    { nextVisit: { at: 'not-a-date' } }, { nextVisit: { at: '2032-03-01T01:00:00' } },
    { familyId: 'fam_demo_002' }, { members: [] }, { token: 'replacement-token' }, { role: 'admin' },
    { elder: { token: 'replacement-token' } }, { elder: { id: 'eld_demo_002' } },
    { elder: { name: '不应写入' }, unknown: true },
  ]) {
    await d1Json('/api/family/profile', { method: 'POST', body, status: 400, code: 'VALIDATION_ERROR' });
  }
  const unchanged = await d1Json('/api/today');
  for (const field of ['elder', 'emergencyContacts', 'nextVisit', 'members']) assert.deepEqual(unchanged[field], beforeProfile[field]);
  assert.equal(deps.auth.resolveToken(ADMIN_TOKEN).role, 'admin');
  assert.equal(deps.auth.resolveToken(MEMBER_TOKEN).role, 'member');
});

test('D1 SSE：两个真实HTTP入口共用握手、鉴权和Last-Event-ID校验', async t => {
  d1Freeze(t);
  async function handshake(route, token) {
    const response = await fetch(baseUrl + route, {
      headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(5000),
    });
    if (response.status !== 200) d1Envelope(await response.json(), response.status);
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get('content-type') || '', /^text\/event-stream\b/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let received = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        assert.equal(done, false, '必须收到hello握手，而非普通页面或空响应');
        received += decoder.decode(value, { stream: true });
        const end = received.lastIndexOf('\n\n');
        if (end < 0) continue;
        const hello = d1Events([received.slice(0, end + 2)]).find(event => event.type === 'hello');
        if (hello) return hello;
      }
    } finally {
      await reader.cancel();
    }
  }
  for (const route of ['/api/stream', '/event-stream']) {
    const hello = await handshake(route, MEMBER_TOKEN);
    assert.equal(hello.familyId, 'fam_demo_001');
    assert.equal(hello.type, 'hello');
    assert.equal(hello.data.memberId, 'mem_demo_member');
    assert.equal(hello.data.role, 'member');
    assert.ok(Object.hasOwn(hello.data, 'lastEventId'));
    d1NoCountdown(hello);
    const elder = await handshake(`${route}?t=${ELDER_TOKEN}`, null);
    assert.equal(elder.familyId, 'fam_demo_001');
    assert.equal(elder.data.role, 'elder');
    const other = await handshake(route, D1_OTHER_TOKEN);
    assert.equal(other.familyId, 'fam_demo_002');
    await d1Json(route, { token: 'invalid-d1-token', status: 401, code: 'SESSION_REQUIRED' });
    await d1Json(route, { headers: { 'last-event-id': 'not-a-sequence' }, status: 400, code: 'VALIDATION_ERROR' });
  }
});

test('D1 SSE：九类业务不扩容，家属收到meds/checkin/profile，老人及跨户实时与重放隔离', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  const connections = [];
  t.after(() => connections.forEach(id => deps.sse.disconnect(id)));
  const contexts = [
    { familyId: 'fam_demo_001', memberId: 'mem_demo_admin', role: 'admin' },
    { familyId: 'fam_demo_001', memberId: 'mem_demo_member', role: 'member' },
    { familyId: 'fam_demo_001', memberId: 'eld_demo_001', role: 'elder' },
    { familyId: 'fam_demo_002', memberId: 'mem_demo_admin2', role: 'admin' },
    { familyId: 'fam_demo_002', memberId: 'eld_demo_002', role: 'elder' },
  ];
  function connect(ctx) {
    const res = fakeRes();
    connections.push(deps.sse.connect(res, ctx));
    return res;
  }
  const live = contexts.map(connect);
  const lastEventId = deps.sse.seq;
  const { med } = await d1Json('/api/meds', { method: 'POST', body: d1Med(), status: 201 });
  await d1Json('/api/meds', { method: 'POST', body: { id: med.id, perDose: 1 } });
  await d1Json('/api/meds', { method: 'POST', body: { id: med.id, status: 'active' } });
  family.meds.find(item => item.id === med.id).status = 'stopped';
  const { med: copy } = await d1Json('/api/meds', { method: 'POST', body: { copyFromId: med.id }, status: 201 });
  await d1Json('/api/meds', { method: 'POST', token: ELDER_TOKEN, body: { id: copy.id, status: 'active' } });
  const { checkin } = await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, body: { type: 'help' }, status: 201,
  });
  const { checkin: acked } = await d1Json('/api/checkin', { method: 'POST', body: { id: checkin.id } });
  await d1Json('/api/family/profile', { method: 'POST', body: { elder: { age: 68 } } });
  const isD1 = event => ['meds', 'checkin', 'profile'].includes(event.data?.resource);
  const increments = d1Events(live[0].frames).filter(isD1);
  assert.equal(D1_EVENT_TYPES.size, 9);
  assert.equal(increments.length, 8);
  assert.deepEqual(d1Events(live[1].frames).filter(isD1), increments);
  for (const res of live.slice(2)) assert.deepEqual(d1Events(res.frames).filter(isD1), []);
  for (let i = 0; i < increments.length; i += 1) {
    const event = increments[i];
    assert.equal(event.type, 'todo.updated');
    assert.equal(event.audience, 'family');
    assert.equal(event.familyId, 'fam_demo_001');
    assert.equal(event.data.snapshotRequired, true);
    assert.ok(['created', 'updated', 'confirmed', 'copied'].includes(event.data.action));
    assert.equal(typeof event.data.ref, 'string');
    assert.ok(event.data.ref);
    assert.deepEqual(Object.keys(event.data).sort(), event.data.resource === 'checkin'
      ? ['action', 'checkin', 'ref', 'resource', 'snapshotRequired']
      : ['action', 'ref', 'resource', 'snapshotRequired']);
    d1NoCountdown(event);
    if (i > 0) assert.ok(event.seq > increments[i - 1].seq);
  }
  assert.deepEqual(increments.filter(event => event.data.resource === 'meds').map(event => event.data.action),
    ['created', 'updated', 'confirmed', 'copied', 'confirmed']);
  const presses = increments.filter(event => event.data.resource === 'checkin');
  assert.deepEqual(presses.map(event => event.data.action), ['created', 'confirmed']);
  assert.deepEqual(presses[0].data.checkin, checkin);
  assert.deepEqual(presses[1].data.checkin, acked);
  assert.ok(presses.every(event => event.data.ref === checkin.id));
  assert.ok(deps.store.state.eventLog.every(event => D1_EVENT_TYPES.has(event.type)));
  for (let i = 0; i < contexts.length; i += 1) {
    const replay = connect({ ...contexts[i], lastEventId: String(lastEventId) });
    const events = d1Events(replay.frames).filter(isD1);
    assert.deepEqual(events, i < 2 ? increments : [], `重放身份 ${contexts[i].memberId}`);
    d1NoCountdown(events);
  }
});

test('D1 static：/pair和/pair/精确映射，编码/反斜杠穿越与前缀扩大均拒绝', async () => {
  const http = require('node:http');
  async function request(rawPath) {
    return new Promise((resolve, reject) => {
      const req = http.get({ hostname: '127.0.0.1', port: server.address().port, path: rawPath }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error(`静态请求超时: ${rawPath}`)));
    });
  }
  function denied(response, route, exactStatus) {
    if (exactStatus) assert.equal(response.status, exactStatus, route);
    else assert.ok([403, 404].includes(response.status), `${route}: ${response.status}`);
    // 静态HTML/SSE不是JSON接口；沿用静态纯文本拒绝，但JSON错误必须完整。
    if (/application\/json/.test(response.headers['content-type'] || '')) {
      d1Envelope(JSON.parse(response.body.toString()), response.status);
    } else {
      assert.match(response.body.toString().trim(), /^(?:forbidden|not found)$/i);
    }
    assert.doesNotMatch(response.body.toString(), /demo-member|demo-elder|module\.exports|hospitalSecret/);
  }
  const canonical = await request('/public/pair/index.html');
  const page = new URL('../public/pair/index.html', import.meta.url);
  const exists = fs.existsSync(page);
  for (const route of ['/pair', '/pair/']) {
    const response = await request(route);
    if (exists) {
      assert.equal(response.status, 200);
      assert.equal(canonical.status, 200);
      assert.match(response.headers['content-type'], /^text\/html\b/);
      assert.deepEqual(response.body, canonical.body);
      assert.deepEqual(response.body, fs.readFileSync(page));
    } else {
      denied(response, route, 404);
    }
  }
  if (!exists) denied(canonical, '/public/pair/index.html', 404);
  for (const payload of [
    '/pairing', '/pair/index.html', '/pair/anything', '/pair//', '/pair%5c',
    '/pair/..%2f..%2fserver.js', '/pair%2f..%2fserver.js', '/pair%5c..%5cserver.js',
    '/public/..%2fserver.js', '/public/%2e%2e%2fdata%2fstore.json',
    '/public/..%5cserver.js', '/public/%2e%2e%5csrc%5ccore%5cauth.js',
    '/public/%252e%252e%252fserver.js', '/public/..%2fpublic-secret%2findex.html',
    '/public/%00server.js', '/public\\..\\server.js', '/pair%00',
    '/v5-assets/..%5cpackage.json', '/data%5cstore.json', '/src/core/auth.js', '/package.json', '/.git/config',
  ]) {
    denied(await request(payload), payload);
  }
});

test('D1 reset：清单历史/打卡/事实日志/建档/派生缓存还原，保留新种子且关闭SSE', async t => {
  d1Freeze(t);
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const initial = await d1Json('/api/today');
  assert.equal(initial.level, 'yellow');
  assert.ok(initial.meds.some(med => med.state === 'active'));
  assert.ok(initial.meds.some(med => med.state === 'pending'));
  assert.ok(initial.checkins.length > 0);
  assert.ok(initial.members.length >= 2);
  assert.ok(initial.emergencyContacts.length > 0);
  const elderBefore = structuredClone(deps.auth.findFamily('fam_demo_001').elder);
  const pending = initial.meds.find(med => med.state === 'pending');
  await d1Json('/api/meds', { method: 'POST', body: { id: pending.id, perDose: 3, status: 'active' } });
  const { med: extra } = await d1Json('/api/meds', {
    method: 'POST', body: d1Med({ drugName: '复位前独有药名', status: 'active' }), status: 201,
  });
  const { checkin } = await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, body: { type: 'emergency' }, status: 201,
  });
  await d1Json('/api/family/profile', {
    method: 'POST', body: {
      elder: { name: '复位前名字', age: 99 }, emergencyContacts: [],
      nextVisit: { at: d1At(-D1_DAY), dept: '复位前科室', floor: '复位前楼层' },
    },
  });
  const oldLogs = (await d1Json('/api/logs')).items;
  const res = fakeRes();
  const connection = deps.sse.connect(res, { familyId: 'fam_demo_001', memberId: 'mem_demo_admin', role: 'admin' });
  t.after(() => deps.sse.disconnect(connection));
  t.mock.timers.setTime(D1_NOW + 400 * D1_DAY);
  assert.equal((await d1Json('/api/today')).level, 'red');
  const reset = await d1Json('/api/demo/reset', { method: 'POST', token: null });
  assert.equal(reset.reset, true);
  assert.equal(reset.seededAt, d1At());
  assert.equal(res.ended, true);
  assert.equal(deps.sse.count('fam_demo_001'), 0);
  assert.deepEqual(deps.store.state.eventLog, []);
  const restored = await d1Json('/api/today');
  assert.equal(restored.level, 'yellow');
  assert.equal(restored.noCheckinDays, 0);
  assert.equal(restored.lastCheckinAt.slice(0, 10), d1At().slice(0, 10));
  assert.equal(restored.meds.length, initial.meds.length);
  for (let i = 0; i < initial.meds.length; i += 1) {
    const med = restored.meds[i];
    const seed = initial.meds[i];
    for (const field of ['drugName', 'form', 'perDose', 'freqPerDay', 'boxCount', 'perBox', 'timing', 'source', 'status', 'state', 'daysLeft']) {
      assert.equal(med[field], seed[field], field);
    }
    assert.equal(med.history.length, seed.history.length);
  }
  assert.ok(restored.meds.every(med => med.id !== extra.id));
  assert.ok(restored.checkins.every(item => item.id !== checkin.id));
  assert.deepEqual(deps.auth.findFamily('fam_demo_001').elder, elderBefore);
  assert.deepEqual(restored.emergencyContacts, initial.emergencyContacts);
  assert.doesNotMatch(JSON.stringify(restored), /复位前/);
  assert.equal(restored.nextVisit === null, initial.nextVisit === null);
  const restoredLogs = (await d1Json('/api/logs')).items;
  const oldIds = new Set(oldLogs.map(item => item.id));
  assert.ok(restoredLogs.every(item => !oldIds.has(item.id) && item.ref !== extra.id && item.ref !== checkin.id));
  assert.deepEqual((await d1Json('/api/logs')).items, restoredLogs);
});

test('D1 token：模拟远期仍可访问，成员吊销后所有新API与SSE别名立即失效', async t => {
  d1Freeze(t, Date.parse('2099-12-31T04:00:00.000Z'));
  await d1Json('/api/today', { token: MEMBER_TOKEN });
  await d1Json('/api/logs', { token: MEMBER_TOKEN });
  const snapshot = await d1Json('/api/state/snapshot', { token: MEMBER_TOKEN });
  assert.equal(snapshot.requests[0].symptom, null, '永久Token不延长健康信息授权TTL');
  assert.equal(snapshot.requests[0].triage, null);
  const { med } = await d1Json('/api/meds', {
    method: 'POST', token: MEMBER_TOKEN, body: d1Med(), status: 201,
  });
  const { checkin } = await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, body: { type: 'ok' }, status: 201,
  });
  const res = fakeRes();
  const connection = deps.sse.connect(res, { familyId: 'fam_demo_001', memberId: 'mem_demo_member', role: 'member' });
  t.after(() => deps.sse.disconnect(connection));
  await d1Json('/api/family/members/mem_demo_member/remove', { method: 'POST' });
  assert.equal(res.ended, true);
  for (const [route, method, body] of [
    ['/api/today', 'GET'], ['/api/logs', 'GET'],
    ['/api/meds', 'POST', { id: med.id, status: 'active' }],
    ['/api/checkin', 'POST', { id: checkin.id }],
    ['/api/family/profile', 'POST', { elder: { age: 68 } }],
    ['/api/stream', 'GET'], ['/event-stream', 'GET'],
  ]) {
    await d1Json(route, { method, body, token: MEMBER_TOKEN, status: 401, code: 'TOKEN_REVOKED' });
  }
  assert.equal((await d1Json('/api/today')).members.find(member => member.id === 'mem_demo_member').status, 'removed');
  assert.ok((await d1Json('/api/today', { token: D1_OTHER_TOKEN })).members.every(member => member.status === 'active'));
});

/* ---------------- D1：老人安全视图与用药播报回执 ---------------- */

const D1_SAFE_MED_KEYS = ['id', 'drugName', 'form', 'perDose', 'freqPerDay', 'timing', 'status'];
const D1_BROADCAST_KEYS = ['id', 'status', 'sentAt', 'playedAt', 'confirmedAt', 'confirmedBy'];
const D1_SSE_CONTEXTS = [
  { familyId: 'fam_demo_001', memberId: 'mem_demo_admin', role: 'admin' },
  { familyId: 'fam_demo_001', memberId: 'mem_demo_member', role: 'member' },
  { familyId: 'fam_demo_001', memberId: 'eld_demo_001', role: 'elder' },
  { familyId: 'fam_demo_002', memberId: 'mem_demo_admin2', role: 'admin' },
  { familyId: 'fam_demo_002', memberId: 'eld_demo_002', role: 'elder' },
];

function d1Pick(value, keys) {
  return Object.fromEntries(keys.map(key => [key, value[key] ?? null]));
}

function d1AssertElderMed(actual, full) {
  assert.deepEqual(Object.keys(actual).sort(), [...D1_SAFE_MED_KEYS].sort());
  assert.deepEqual(actual, d1Pick(full, D1_SAFE_MED_KEYS));
}

function d1AssertBroadcast(broadcast, status) {
  assert.ok(broadcast, '家属清单必须包含最新播报元数据');
  assert.deepEqual(Object.keys(broadcast).sort(), [...D1_BROADCAST_KEYS].sort());
  assert.match(broadcast.id, /^[a-z0-9][a-z0-9_-]{0,63}$/);
  assert.equal(broadcast.status, status);
  assert.ok(Number.isFinite(Date.parse(broadcast.sentAt)));
  for (const key of ['playedAt', 'confirmedAt']) {
    assert.ok(broadcast[key] === null || Number.isFinite(Date.parse(broadcast[key])), key);
  }
  assert.equal(broadcast.confirmedBy, status === 'confirmed' ? 'eld_demo_001' : null);
  if (status === 'sent') assert.equal(broadcast.playedAt, null);
  if (status !== 'confirmed') assert.equal(broadcast.confirmedAt, null);
}

function d1AssertBanner(event, med) {
  assert.equal(event.type, 'reminder.banner');
  assert.equal(event.familyId, 'fam_demo_001');
  assert.equal(event.audience, 'elder');
  assert.equal(event.broadcastId, med.broadcast.id);
  assert.deepEqual(Object.keys(event.data).sort(), ['drugName', 'form', 'freqPerDay', 'medId', 'perDose', 'text', 'timing']);
  assert.deepEqual(d1Pick(event.data, ['drugName', 'form', 'perDose', 'freqPerDay', 'timing']),
    d1Pick(med, ['drugName', 'form', 'perDose', 'freqPerDay', 'timing']));
  assert.equal(event.data.medId, med.id);
  assert.equal(typeof event.data.text, 'string');
  assert.ok(event.data.text.includes(med.drugName));
  assert.doesNotMatch(event.data.text, /库存|剩余|倒计时|用完|断药|盒数|可用\s*\d+\s*天/);
  // freqPerDay 是允许的用法字段，不能套用旧 d1NoCountdown 的宽泛 perDay 正则。
  assert.doesNotMatch(JSON.stringify(event), /"(?:boxCount|perBox|daysLeft|state|startDate|history|sourceLabel|filledBy)"/);
}

function d1Connect(t, ctx) {
  const res = fakeRes();
  const id = deps.sse.connect(res, ctx);
  t.after(() => deps.sse.disconnect(id));
  return res;
}

const d1MedIncrements = events => events.filter(event => event.type === 'todo.updated' && event.data.resource === 'meds');
const d1Banners = events => events.filter(event => event.type === 'reminder.banner' && event.broadcastId);

async function d1Receipt(medId, broadcastId, status, options = {}) {
  const data = await d1Json(`/api/meds/${medId}/receipt`, {
    method: 'POST', token: ELDER_TOKEN, body: { broadcastId, status }, ...options,
  });
  if (!options.status || options.status === 200) {
    assert.deepEqual(Object.keys(data).sort(), ['broadcast', 'medId']);
    assert.equal(data.medId, medId);
    d1AssertBroadcast(data.broadcast, data.broadcast.status);
  }
  return data;
}

async function d1FamilyMed(id, token = ADMIN_TOKEN) {
  const med = (await d1Json('/api/today', { token })).meds.find(item => item.id === id);
  assert.ok(med, id);
  return med;
}

test('D1 elder/me：严格安全投影、缺省值、角色/跨户隔离与只读无推算副作用', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  family.meds = [d1StoredMed(), d1StoredMed({
    id: 'med_partial', drugName: '仅填药名', status: 'pending', confirmedAt: null,
    perDose: null, freqPerDay: null, form: null, timing: null,
  })];
  family.homeAddress = '安全住址';
  family.nextVisit = { at: d1At(D1_DAY), dept: '门诊', floor: '3楼', privateMemo: '不能透传预约内部字段' };
  family.meds[0].internalMemo = '不能透传库存及内部字段';
  const before = structuredClone(deps.store.state);
  const me = await d1Json('/api/elder/me', { token: ELDER_TOKEN });
  assert.deepEqual(Object.keys(me).sort(), ['activeCall', 'ageBand', 'birthYear', 'emergencyContacts', 'homeAddress', 'medBroadcasts', 'name', 'nextVisit', 'routeGuide', 'secondContact', 'todayMeds']);
  assert.deepEqual(Object.keys(me.routeGuide).sort(), ['arWaypoints', 'department', 'floor', 'hospital', 'routeText']);
  assert.equal(me.routeGuide.department, '门诊');
  assert.equal(me.routeGuide.floor, '3楼');
  assert.ok(Array.isArray(me.routeGuide.arWaypoints) && me.routeGuide.arWaypoints.length === 4);
  assert.equal(typeof me.routeGuide.routeText, 'string');
  for (const key of ['name', 'ageBand', 'birthYear']) assert.equal(me[key], family.elder[key]);
  assert.equal(me.homeAddress, family.homeAddress);
  assert.deepEqual(me.nextVisit, { at: d1At(D1_DAY), dept: '门诊', floor: '3楼', note: null });
  assert.deepEqual(me.emergencyContacts, family.emergencyContacts);
  assert.deepEqual(me.secondContact, family.emergencyContacts[1] ?? null);
  assert.equal(me.activeCall, null);
  for (const contact of me.emergencyContacts) assert.deepEqual(Object.keys(contact).sort(), ['name', 'phone', 'relation']);
  assert.equal(me.todayMeds.length, 2);
  me.todayMeds.forEach((med, i) => d1AssertElderMed(med, family.meds[i]));
  assert.deepEqual(me.medBroadcasts, []);
  for (const query of ['t', 'token']) {
    assert.deepEqual(await d1Json(`/api/elder/me?${query}=${ELDER_TOKEN}`, { token: null }), me);
  }
  t.mock.timers.setTime(D1_NOW + 30 * D1_DAY);
  assert.deepEqual(await d1Json('/api/elder/me', { token: ELDER_TOKEN }), me);
  assert.deepEqual(deps.store.state, before, '老人读取不能计算库存天数、刷新事实缓存或写日志');
  for (const token of [null, 'invalid-elder-token', ADMIN_TOKEN, MEMBER_TOKEN, D1_OTHER_TOKEN]) {
    await d1Json('/api/elder/me', { token, status: 401, code: 'TOKEN_INVALID' });
  }
  const other = await d1Json('/api/elder/me', { token: 'demo-elder-002' });
  assert.ok(other.todayMeds.every(med => !me.todayMeds.some(ours => ours.id === med.id)));
  assert.ok(!JSON.stringify(other).includes('安全住址'));
  assert.doesNotMatch(JSON.stringify(me), /不能透传|demo-member|demo-elder|familyId|history|daysLeft|boxCount|perBox/);
  await d1Json('/api/elder/me', { method: 'POST', token: ELDER_TOKEN, body: {}, status: 405, code: 'METHOD_NOT_ALLOWED' });
  for (const key of ['name', 'ageBand', 'birthYear']) delete family.elder[key];
  for (const key of ['homeAddress', 'emergencyContacts', 'meds']) delete family[key];
  family.nextVisit = null;
  const emptyMe = await d1Json('/api/elder/me', { token: ELDER_TOKEN });
  assert.deepEqual(Object.keys(emptyMe.routeGuide).sort(), ['arWaypoints', 'department', 'floor', 'hospital', 'routeText']);
  assert.equal(emptyMe.routeGuide.floor, '1楼');
  const { routeGuide: emptyRoute, ...emptyRest } = emptyMe;
  assert.ok(emptyRoute.routeText.length > 0);
  assert.deepEqual(emptyRest, {
    name: null, ageBand: null, birthYear: null, todayMeds: [], nextVisit: null,
    emergencyContacts: [], secondContact: null, homeAddress: null, medBroadcasts: [], activeCall: null,
  });
});

test('D1 profile：住址与预约说明边界、部分合并/visits回退与显式清空', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  delete family.homeAddress;
  assert.equal((await d1Json('/api/today')).homeAddress, null);
  const contacts = [{ name: '家人', phone: '13900000003', relation: '女儿' }];
  const initial = await d1Json('/api/family/profile', {
    method: 'POST', body: {
      homeAddress: '家', emergencyContacts: contacts,
      nextVisit: { at: '2032-03-05T12:00:00+08:00', dept: '心内科', floor: '3楼', note: '等' },
    },
  });
  assert.deepEqual(Object.keys(initial).sort(), ['elder', 'emergencyContacts', 'homeAddress', 'nextVisit']);
  const full = { at: '2032-03-05T04:00:00.000Z', dept: '心内科', floor: '3楼', note: '等' };
  assert.deepEqual(initial.nextVisit, full);
  const updated = await d1Json('/api/family/profile', {
    method: 'POST', token: MEMBER_TOKEN,
    body: { homeAddress: '址'.repeat(240), nextVisit: { note: '等'.repeat(240) } },
  });
  assert.equal(updated.homeAddress, '址'.repeat(240));
  assert.deepEqual(updated.nextVisit, { ...full, note: '等'.repeat(240) });
  assert.deepEqual(updated.emergencyContacts, contacts);
  assert.deepEqual(updated.elder, initial.elder);
  for (const view of [await d1Json('/api/today'), await d1Json('/api/elder/me', { token: ELDER_TOKEN })]) {
    for (const key of ['homeAddress', 'nextVisit', 'emergencyContacts']) assert.deepEqual(view[key], updated[key]);
  }
  const cleared = await d1Json('/api/family/profile', {
    method: 'POST', body: { homeAddress: null, nextVisit: { note: null } },
  });
  assert.equal(cleared.homeAddress, null);
  assert.deepEqual(cleared.nextVisit, { ...full, note: null });
  family.visits = [{ id: 'vis_merge', status: 'planned', appointmentAt: d1At(D1_DAY), dept: '回退科室', floor: '2楼', note: '回退说明' }];
  delete family.nextVisit;
  const fallback = await d1Json('/api/family/profile', { method: 'POST', body: { nextVisit: { note: '只补说明' } } });
  assert.deepEqual(fallback.nextVisit, { at: d1At(D1_DAY), dept: '回退科室', floor: '2楼', note: '只补说明' });
  await d1Json('/api/family/profile', { method: 'POST', body: { nextVisit: null } });
  assert.equal((await d1Json('/api/today')).nextVisit, null);
  assert.equal((await d1Json('/api/elder/me', { token: ELDER_TOKEN })).nextVisit, null);
  await d1Json('/api/family/profile', {
    method: 'POST', body: { nextVisit: { note: '已清空不应偷偷回退' } }, status: 400, code: 'VALIDATION_ERROR',
  });
});

test('D1 profile：住址/说明非法值和未知字段整体拒绝，不留下部分建档或日志/SSE', async t => {
  d1Freeze(t);
  d1Baseline();
  const before = structuredClone(deps.store.state);
  for (const body of [{ nextVisit: {} }, { nextVisit: { note: '没有预约不能只补说明' } }, { nextVisit: { dept: '无时间' } }]) {
    await d1Json('/api/family/profile', { method: 'POST', body, status: 400, code: 'VALIDATION_ERROR' });
    assert.deepEqual(deps.store.state, before);
  }
  await d1Json('/api/family/profile', {
    method: 'POST', body: { homeAddress: '原住址', nextVisit: { at: d1At(D1_DAY), note: '原说明' } },
  });
  const saved = structuredClone(deps.store.state);
  const invalidText = ['', ' ', '字'.repeat(241), '非法\u0000字符', '非法\n换行', 12, false, [], {}];
  const invalid = [
    ...invalidText.map(homeAddress => ({ elder: { name: '不能部分保存' }, homeAddress })),
    ...invalidText.map(note => ({ homeAddress: '不能部分保存', nextVisit: { note } })),
    { homeAddress: '不能部分保存', nextVisit: {} },
    { homeAddress: '不能部分保存', nextVisit: { note: '合法', unknown: true } },
    { homeAddress: '不能部分保存', nextVisit: { at: 'not-a-date', note: '合法' } },
    { homeAddress: '不能部分保存', elder: { name: '合法', token: '伪造身份' } },
    { nextVisit: { note: '不能部分保存' }, emergencyContacts: [{ name: '联系人', phone: '13900000001', token: '私密' }] },
    { homeAddress: '不能部分保存', unknown: true },
  ];
  for (const body of invalid) {
    await d1Json('/api/family/profile', { method: 'POST', body, status: 400, code: 'VALIDATION_ERROR' });
    assert.deepEqual(deps.store.state, saved, JSON.stringify(body));
  }
  await d1Json('/api/family/profile', {
    method: 'POST', token: ELDER_TOKEN, body: { homeAddress: '不能编辑', nextVisit: { note: '不能编辑' } },
    status: 403, code: 'NOT_AUTHORIZED',
  });
  assert.deepEqual(deps.store.state, saved);
});

test('D1 broadcast：每次正常保存仅一个meds增量，安全banner、未知用法不猜、无变化不重播', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  const seed = d1StoredMed();
  family.meds = [seed];
  assert.equal((await d1FamilyMed(seed.id)).broadcast, null);
  const elder = d1Connect(t, D1_SSE_CONTEXTS[2]);
  async function save(body, status, action) {
    const offset = deps.store.state.eventLog.length;
    const { med } = await d1Json('/api/meds', { method: 'POST', body, status });
    d1AssertBroadcast(med.broadcast, 'sent');
    assert.equal(med.broadcast.sentAt, d1At());
    const events = deps.store.state.eventLog.slice(offset);
    assert.equal(events.length, 2, '正常保存只发布一个banner和一个家属增量');
    const banners = d1Banners(events);
    assert.equal(banners.length, 1);
    d1AssertBanner(banners[0], med);
    const increments = d1MedIncrements(events);
    assert.equal(increments.length, 1);
    assert.equal(increments[0].audience, 'family');
    assert.deepEqual(increments[0].data, { resource: 'meds', action, ref: med.id, snapshotRequired: true });
    assert.deepEqual((await d1FamilyMed(med.id)).broadcast, med.broadcast);
    return med;
  }
  const original = await save(d1Med({ drugName: '用药专名XYZ', boxCount: 9876, perBox: 5432, broadcast: false }), 201, 'created');
  const changed = await save({ id: original.id, perDose: 1, broadcast: false }, 200, 'updated');
  const active = await save({ id: original.id, status: 'active' }, 200, 'confirmed');
  family.meds.find(item => item.id === original.id).status = 'stopped';
  const copy = await save({ copyFromId: original.id }, 201, 'copied');
  family.meds.find(item => item.id === original.id).status = 'active';
  assert.equal(new Set([original, changed, active, copy].map(med => med.broadcast.id)).size, 4);
  assert.equal(copy.status, 'pending');
  assert.equal(active.broadcast.confirmedAt, null, '家属确认清单不是老人播报回执');
  t.mock.timers.setTime(D1_NOW + 1000);
  const unchanged = structuredClone(deps.store.state);
  for (const body of [{ id: active.id, perDose: 1 }, { id: active.id, status: 'active' }, { id: active.id, broadcast: false }]) {
    const { med } = await d1Json('/api/meds', { method: 'POST', body });
    assert.deepEqual(med.broadcast, active.broadcast);
    assert.deepEqual(med.history, active.history);
    assert.deepEqual(deps.store.state, unchanged, '无变化重试不追加日志/history/事件');
  }
  const firstSeedSend = await save({ id: seed.id, status: 'active' }, 200, 'confirmed');
  assert.deepEqual(firstSeedSend.history, seed.history, '旧种子首次播报不伪造清单字段变化');
  const unknown = await save({ drugName: '未知用法XYZ' }, 201, 'created');
  const banner = d1Banners(d1Events(elder.frames)).at(-1);
  for (const key of ['perDose', 'freqPerDay', 'form', 'timing']) assert.equal(banner.data[key], null);
  assert.doesNotMatch(banner.data.text, /(?:每次|每天|每日)\s*\d|\d+\s*(?:片|粒|毫升|m[lL])/);
  assert.equal(unknown.state, 'unknown');
  const liquid = await save(d1Med({ drugName: '剂型核对XYZ', form: '液体剂', perDose: 0.5 }), 201, 'created');
  const liquidBanner = d1Banners(d1Events(elder.frames)).at(-1);
  assert.doesNotMatch(liquidBanner.data.text, /0\.5\s*(?:片|粒|毫升|m[lL])/);
  d1AssertBanner(liquidBanner, liquid);
  assert.ok(d1Banners(d1Events(elder.frames)).every(event => !/9876|5432/.test(event.data.text)));
  const logs = (await d1Json('/api/logs')).items;
  d1Facts(logs);
  assert.doesNotMatch(JSON.stringify(logs), /XYZ|液体剂|9876|5432/);
  const sendTexts = logs.filter(item => item.kind === 'fill' && item.ref === unknown.id).map(item => item.text).sort();
  assert.ok(sendTexts.length >= 1);
  assert.deepEqual(logs.filter(item => item.kind === 'fill' && item.ref === liquid.id).map(item => item.text).sort(), sendTexts,
    '发送事实使用固定文本，不随药名和用法改变');
});

test('D1 broadcast HTTP：真实POST至老人SSE收到安全banner小于3秒（只验传输）', { timeout: 10000 }, async t => {
  // 不冻结 Date，不 mock performance/hrtime，也不 sleep 等待事件。
  d1Baseline();
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
  let reader;
  try {
    const response = await fetch(`${baseUrl}/api/stream`, {
      headers: { authorization: `Bearer ${ELDER_TOKEN}` }, signal,
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') || '', /^text\/event-stream\b/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffered = '';
    async function nextEvent(type) {
      while (true) {
        const { value, done } = await reader.read();
        const receivedAt = process.hrtime.bigint();
        assert.equal(done, false, `SSE在${type}到达前断开`);
        buffered += decoder.decode(value, { stream: true });
        const end = buffered.lastIndexOf('\n\n');
        if (end < 0) continue;
        const events = d1Events([buffered.slice(0, end + 2)]);
        buffered = buffered.slice(end + 2);
        const event = events.find(item => item.type === type);
        if (event) return { event, receivedAt };
      }
    }
    const { event: hello } = await nextEvent('hello');
    assert.equal(hello.data.role, 'elder');
    const startedAt = process.hrtime.bigint();
    const [posted, received] = await Promise.all([
      (async () => {
        const result = await fetch(`${baseUrl}/api/meds`, {
          method: 'POST', signal,
          headers: { authorization: `Bearer ${ADMIN_TOKEN}`, 'content-type': 'application/json' },
          body: JSON.stringify(d1Med({ drugName: '实时传输核对药', status: 'active' })),
        });
        assert.equal(result.status, 201);
        return d1Envelope(await result.json(), 201);
      })(),
      nextEvent('reminder.banner'),
    ]);
    const elapsedMs = Number(received.receivedAt - startedAt) / 1e6;
    assert.ok(elapsedMs < 3000, `POST到收到banner耗时${elapsedMs.toFixed(1)}ms，应小于3000ms`);
    t.diagnostic(`真实HTTP POST → SSE banner: ${elapsedMs.toFixed(1)}ms；不声称浏览器已播放`);
    d1AssertBanner(received.event, posted.med);
    d1AssertBroadcast(posted.med.broadcast, 'sent');
    assert.equal(posted.med.broadcast.playedAt, null);
    assert.equal(posted.med.broadcast.confirmedAt, null);
  } finally {
    controller.abort();
    if (reader) {
      try { await reader.cancel(); } catch (error) {
        if (!['AbortError', 'TimeoutError'].includes(error.name)) throw error;
      }
    }
  }
});

test('D1 receipt：sent→played→confirmed分离清单/服药事实，同户家属单增量及幂等', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  const live = D1_SSE_CONTEXTS.slice(0, 3).map(ctx => d1Connect(t, ctx));
  const { med: sent } = await d1Json('/api/meds', {
    method: 'POST', body: d1Med({ drugName: '回执药名XYZ', timing: '用法自由文本XYZ' }), status: 201,
  });
  d1AssertBroadcast(sent.broadcast, 'sent');
  const checkinsBefore = structuredClone(family.checkins);
  const logsBefore = structuredClone(family.factLogs);
  t.mock.timers.setTime(D1_NOW + 1000);
  const played = await d1Receipt(sent.id, sent.broadcast.id, 'played');
  assert.deepEqual(played.broadcast, { ...sent.broadcast, status: 'played', playedAt: d1At() });
  const stillPending = await d1FamilyMed(sent.id, MEMBER_TOKEN);
  assert.equal(stillPending.status, 'pending');
  assert.equal(stillPending.source, 'family');
  assert.equal(stillPending.confirmedAt, null);
  assert.deepEqual(stillPending.history, sent.history);
  assert.deepEqual(stillPending.broadcast, played.broadcast);
  const playedLogs = family.factLogs.filter(row => !logsBefore.some(old => old.id === row.id));
  assert.equal(playedLogs.length, 1);
  assert.equal(playedLogs[0].kind, 'clock');
  assert.equal(playedLogs[0].ref, sent.id);
  assert.equal(playedLogs[0].at, d1At());
  assert.doesNotMatch(playedLogs[0].text, /XYZ|已服药|已经服药|已经吃药/);
  const playedState = structuredClone(deps.store.state);
  t.mock.timers.setTime(D1_NOW + 2000);
  assert.deepEqual(await d1Receipt(sent.id, sent.broadcast.id, 'played'), played);
  assert.deepEqual(deps.store.state, playedState, '重复played不改时间、history、日志或事件');
  t.mock.timers.setTime(D1_NOW + 3000);
  const confirmed = await d1Receipt(sent.id, sent.broadcast.id, 'confirmed');
  assert.deepEqual(confirmed.broadcast, {
    ...played.broadcast, status: 'confirmed', confirmedAt: d1At(), confirmedBy: 'eld_demo_001',
  });
  const active = await d1FamilyMed(sent.id);
  assert.equal(active.status, 'active');
  assert.equal(active.source, 'elder_confirmed');
  assert.equal(active.confirmedAt, d1At());
  assert.equal(active.filledAt, sent.filledAt);
  assert.equal(active.filledBy, sent.filledBy);
  assert.deepEqual(active.history.slice(0, sent.history.length), sent.history);
  const additions = active.history.slice(sent.history.length);
  assert.deepEqual(additions.map(row => row.field).sort(), ['confirmedAt', 'source', 'status']);
  for (const row of additions) {
    assert.equal(row.by, 'eld_demo_001');
    assert.equal(row.at, d1At());
    assert.equal(row.from, sent[row.field]);
    assert.equal(row.to, active[row.field]);
  }
  assert.deepEqual(family.checkins, checkinsBefore, '播放/确认清单不是新的服药打卡');
  const me = await d1Json('/api/elder/me', { token: ELDER_TOKEN });
  assert.deepEqual(me.medBroadcasts, [{ medId: sent.id, ...confirmed.broadcast }]);
  d1AssertElderMed(me.todayMeds[0], active);
  const logs = (await d1Json('/api/logs')).items;
  d1Facts(logs);
  assert.ok(logs.some(row => row.kind === 'press' && row.ref === sent.id && row.at === d1At()));
  assert.doesNotMatch(JSON.stringify(logs), /XYZ|已经服药|已经吃药/);
  const stable = structuredClone(deps.store.state);
  t.mock.timers.setTime(D1_NOW + 4000);
  for (const status of ['confirmed', 'played', 'confirmed']) {
    assert.deepEqual(await d1Receipt(sent.id, sent.broadcast.id, status), confirmed);
    assert.deepEqual(deps.store.state, stable);
  }
  const increments = d1MedIncrements(d1Events(live[0].frames));
  assert.deepEqual(increments.map(event => event.data.action), ['created', 'played', 'confirmed']);
  assert.deepEqual(d1MedIncrements(d1Events(live[1].frames)), increments);
  for (const event of increments) {
    assert.equal(event.audience, 'family');
    assert.deepEqual(event.data, { resource: 'meds', action: event.data.action, ref: sent.id, snapshotRequired: true });
  }
  assert.equal(d1Banners(d1Events(live[0].frames)).length, 0);
  assert.equal(d1Banners(d1Events(live[1].frames)).length, 0);
  assert.equal(d1Banners(d1Events(live[2].frames)).length, 1);
  assert.deepEqual(d1MedIncrements(d1Events(live[2].frames)), []);
});

test('D1 receipt：主动确认不伪造played，迟到played补时间不降级，旧确认接口不代写回执', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  const templates = [];
  for (const drugName of ['直接确认甲XYZ', '直接确认乙ABC']) {
    const { med } = await d1Json('/api/meds', { method: 'POST', body: d1Med({ drugName }), status: 201 });
    t.mock.timers.setTime(Date.now() + 1000);
    const first = await d1Receipt(med.id, med.broadcast.id, 'confirmed');
    assert.deepEqual(first.broadcast, {
      ...med.broadcast, status: 'confirmed', confirmedAt: d1At(), confirmedBy: 'eld_demo_001',
    });
    assert.equal(first.broadcast.playedAt, null);
    const full = await d1FamilyMed(med.id);
    assert.equal(full.source, 'elder_confirmed');
    assert.equal(full.status, 'active');
    const beforeLate = structuredClone(family.factLogs);
    const eventOffset = deps.store.state.eventLog.length;
    t.mock.timers.setTime(Date.now() + 1000);
    const late = await d1Receipt(med.id, med.broadcast.id, 'played');
    assert.deepEqual(late.broadcast, { ...first.broadcast, playedAt: d1At() });
    const afterLate = await d1FamilyMed(med.id);
    assert.deepEqual(afterLate.history, full.history);
    assert.equal(afterLate.confirmedAt, full.confirmedAt);
    const added = family.factLogs.filter(row => !beforeLate.some(old => old.id === row.id));
    assert.equal(added.length, 1);
    assert.equal(added[0].kind, 'clock');
    assert.equal(added[0].at, d1At());
    assert.equal(added[0].ref, med.id);
    assert.deepEqual(d1MedIncrements(deps.store.state.eventLog.slice(eventOffset)).map(event => event.data.action), ['played']);
    templates.push({
      clock: added[0].text,
      press: family.factLogs.filter(row => row.kind === 'press' && row.ref === med.id).map(row => row.text),
    });
    assert.ok(templates.at(-1).press.length > 0);
    const stable = structuredClone(deps.store.state);
    t.mock.timers.setTime(Date.now() + 1000);
    assert.deepEqual(await d1Receipt(med.id, med.broadcast.id, 'confirmed'), late);
    assert.deepEqual(await d1Receipt(med.id, med.broadcast.id, 'played'), late);
    assert.deepEqual(deps.store.state, stable);
  }
  assert.deepEqual(templates[0], templates[1], '回执事实文本不能拼接药名/用法');
  assert.doesNotMatch(JSON.stringify(templates), /XYZ|ABC/);
  const { med: legacy } = await d1Json('/api/meds', { method: 'POST', body: d1Med(), status: 201 });
  const offset = deps.store.state.eventLog.length;
  const { med: safe } = await d1Json('/api/meds', {
    method: 'POST', token: ELDER_TOKEN, body: { id: legacy.id, status: 'active' },
  });
  const full = await d1FamilyMed(legacy.id);
  d1AssertElderMed(safe, full);
  assert.equal(full.source, 'elder_confirmed');
  assert.deepEqual(full.broadcast, legacy.broadcast, '无broadcastId的旧确认不得冒充播报回执');
  assert.equal(d1Banners(deps.store.state.eventLog.slice(offset)).length, 0, '老人确认不得重新向自己发药品播报');
});

/* ---------------- V2：双向模拟呼叫与模拟代挂号 ---------------- */

test('V2 calls 分支1：发起幂等→接听→模拟代挂号更新nextVisit与visits→推老人安全banner→挂断', async t => {
  const family = d1Baseline();
  family.emergencyContacts = [
    { name: '小李', phone: '13900000001', relation: '儿子' },
    { name: '小王', phone: '13900000002', relation: '女儿' },
  ];
  const streams = D1_SSE_CONTEXTS.map(ctx => d1Connect(t, ctx));
  const [familyAdmin, familyMember, elder, otherFamily] = streams;

  const { call: created } = await d1Json('/api/calls', {
    method: 'POST', token: ELDER_TOKEN, body: {}, status: 201,
  });
  assert.equal(created.status, 'ringing');
  assert.equal(created.familyId, 'fam_demo_001');
  assert.equal(created.elderId, 'eld_demo_001');
  assert.equal(created.timeoutSec, 5);
  assert.equal(created.answeredAt, null);
  assert.equal(created.booking, null);

  // 幂等防连发：已有 ringing 呼叫时返回现有呼叫
  const { call: replayed } = await d1Json('/api/calls', {
    method: 'POST', token: ELDER_TOKEN, body: {}, status: 200,
  });
  assert.equal(replayed.id, created.id);

  // 响铃期间家属端为黄灯，老人端安全投影含 activeCall 和 secondContact
  const ringingToday = await d1Json('/api/today');
  assert.equal(ringingToday.level, 'yellow');
  assert.equal(ringingToday.activeCall.id, created.id);
  const meRinging = await d1Json('/api/elder/me', { token: ELDER_TOKEN });
  assert.deepEqual(Object.keys(meRinging.activeCall).sort(), ['booking', 'deadlineAt', 'id', 'source', 'status', 'timeoutSec', 'triggerButton', 'triggerLabel']);
  assert.equal(meRinging.activeCall.triggerButton, 'call_3tap');
  assert.equal(meRinging.activeCall.triggerLabel, '老人端「打电话（连点 3 次）」');
  assert.equal(meRinging.activeCall.status, 'ringing');
  assert.deepEqual(meRinging.secondContact, { name: '小王', phone: '13900000002', relation: '女儿' });
  d1NoCountdown(meRinging);

  // voice.incoming 仅推送给同户家属，不推给老人或其他家庭
  assert.equal(d1Events(familyAdmin.frames).filter(e => e.type === 'voice.incoming' && e.data.callId === created.id).length, 1);
  assert.equal(d1Events(familyMember.frames).filter(e => e.type === 'voice.incoming' && e.data.callId === created.id).length, 1);
  assert.equal(d1Events(elder.frames).filter(e => e.type === 'voice.incoming').length, 0);
  assert.equal(d1Events(otherFamily.frames).filter(e => e.type === 'voice.incoming').length, 0);

  // 家属接听
  const { call: answered } = await d1Json(`/api/calls/${created.id}/answer`, {
    method: 'POST', token: ADMIN_TOKEN, body: {}, status: 200,
  });
  assert.equal(answered.status, 'answered');
  assert.equal(answered.answeredBy, 'mem_demo_admin');
  assert.ok(answered.answeredAt);
  const answeredToday = await d1Json('/api/today');
  assert.equal(answeredToday.level, 'green');
  assert.ok(answeredToday.headline.startsWith('妈今天挺好 · 最近互动 '));
  assert.equal(answeredToday.activeCall.status, 'answered');

  // 双方均收到 voice.answered
  assert.ok(d1Events(elder.frames).some(e => e.type === 'voice.answered' && e.data.callId === created.id && e.data.status === 'answered'));
  assert.ok(d1Events(familyAdmin.frames).some(e => e.type === 'voice.answered' && e.data.callId === created.id && e.data.status === 'answered'));

  // 站内模拟代挂号
  const appt = new Date(Date.now() + 3 * D1_DAY).toISOString();
  const reg = await d1Json(`/api/calls/${created.id}/register`, {
    method: 'POST', token: MEMBER_TOKEN, status: 201,
    body: {
      hospitalName: '锦城市第一人民医院（演示）',
      dept: '心内科',
      floor: '3 楼',
      note: '到大厅后联系家人陪你上楼',
      appointmentAt: appt,
    },
  });
  assert.equal(reg.booking.isDemo, true);
  assert.equal(reg.booking.source, 'family_demo_booking');
  assert.equal(reg.nextVisit.isDemo, true);
  assert.equal(reg.nextVisit.source, 'family_demo_booking');
  assert.equal(reg.nextVisit.dept, '心内科');
  assert.equal(reg.nextVisit.floor, '3 楼');
  assert.ok(family.visits.some(v => v.id === reg.visit.id && v.isDemo === true && v.source === 'family_demo_booking'));

  // 老人端读取 nextVisit 与 activeCall.booking，且收到 reminder.banner 安全播报
  const meBooked = await d1Json('/api/elder/me', { token: ELDER_TOKEN });
  assert.equal(meBooked.nextVisit.dept, '心内科');
  assert.equal(meBooked.nextVisit.floor, '3 楼');
  assert.equal(meBooked.nextVisit.isDemo, true);
  assert.equal(meBooked.activeCall.booking.dept, '心内科');
  d1NoCountdown(meBooked);

  const elderBanners = d1Events(elder.frames).filter(e => e.type === 'reminder.banner');
  assert.equal(elderBanners.length, 1);
  assert.match(elderBanners[0].data.text, /家属正在帮你挂 心内科，3 楼/);
  assert.doesNotMatch(elderBanners[0].data.text, security.PROHIBITED_MEDICAL_RE);
  assert.doesNotMatch(elderBanners[0].data.text, /断药|剩余/);
  assert.equal(d1Events(familyAdmin.frames).filter(e => e.type === 'reminder.banner').length, 0);
  assert.ok(d1Events(familyAdmin.frames).some(e => e.type === 'todo.updated' && e.data.resource === 'profile' && e.data.snapshotRequired === true));

  // 挂断已接通通话
  const { call: ended } = await d1Json(`/api/calls/${created.id}/cancel`, {
    method: 'POST', token: ELDER_TOKEN, body: {}, status: 200,
  });
  assert.equal(ended.status, 'ended');
  assert.ok(ended.endedAt);
  assert.equal((await d1Json('/api/today')).activeCall, null);
  assert.equal((await d1Json('/api/elder/me', { token: ELDER_TOKEN })).activeCall, null);

  // 事实日志仅使用 4 类 kind 与固定模板，不拼接自由文本
  const logs = (await d1Json('/api/logs')).items;
  d1Facts(logs);
  assert.ok(logs.some(l => l.kind === 'press' && l.text === '连点 3 次发起通话' && l.ref === created.id && l.triggerButton === 'call_3tap'));
  assert.ok(logs.some(l => l.kind === 'fill' && l.text === '接听了老人来电' && l.ref === created.id));
  assert.ok(logs.some(l => l.kind === 'fill' && l.text === '登记了模拟代挂号' && l.ref === created.id));
  assert.doesNotMatch(JSON.stringify(logs), /心内科|锦城市第一人民医院|到大厅后/);
  assert.ok(deps.store.state.eventLog.every(e => D1_EVENT_TYPES.has(e.type)));
});

test('V2 calls 分支2：超时未接变missed_escalated→clock日志+红灯→ack恢复，及拒接/取消', async t => {
  const prevTimeout = process.env.CALL_TIMEOUT_SEC;
  process.env.CALL_TIMEOUT_SEC = '1';
  t.after(() => {
    if (prevTimeout === undefined) delete process.env.CALL_TIMEOUT_SEC;
    else process.env.CALL_TIMEOUT_SEC = prevTimeout;
  });

  d1Baseline();
  const familyAdmin = d1Connect(t, D1_SSE_CONTEXTS[0]);
  const elder = d1Connect(t, D1_SSE_CONTEXTS[2]);

  // 1) 超时升级
  const { call } = await d1Json('/api/calls', { method: 'POST', token: ELDER_TOKEN, body: {}, status: 201 });
  assert.equal(call.timeoutSec, 1);
  await new Promise(resolve => setTimeout(resolve, 1150));

  const redToday = await d1Json('/api/today');
  assert.equal(redToday.level, 'red');
  assert.equal(redToday.activeCall, null);
  assert.equal(redToday.missedCalls.length, 1);
  assert.equal(redToday.missedCalls[0].id, call.id);
  assert.equal(redToday.missedCalls[0].status, 'missed_escalated');
  assert.ok(redToday.missedCalls[0].escalatedAt);

  const logsAfterTimeout = (await d1Json('/api/logs')).items;
  assert.ok(logsAfterTimeout.some(l => l.kind === 'clock' && l.text === '来电 1 秒未接，已提示拨打 120' && l.ref === call.id));
  assert.ok(d1Events(elder.frames).some(e => e.type === 'voice.answered' && e.data.callId === call.id && e.data.status === 'missed_escalated'));
  assert.ok(d1Events(familyAdmin.frames).some(e => e.type === 'voice.answered' && e.data.callId === call.id && e.data.status === 'missed_escalated'));
  assert.ok(d1Events(familyAdmin.frames).some(e => e.type === 'todo.updated' && e.data.resource === 'checkin' && e.data.snapshotRequired === true));

  // 家属 ack 后恢复绿灯，重复 ack 幂等
  const { call: acked } = await d1Json(`/api/calls/${call.id}/ack`, { method: 'POST', token: ADMIN_TOKEN, body: {}, status: 200 });
  assert.ok(acked.ackAt);
  assert.equal(acked.ackBy, 'mem_demo_admin');
  const { call: ackedAgain } = await d1Json(`/api/calls/${call.id}/ack`, { method: 'POST', token: MEMBER_TOKEN, body: {}, status: 200 });
  assert.deepEqual(ackedAgain, acked);
  const greenToday = await d1Json('/api/today');
  assert.equal(greenToday.level, 'green');
  assert.equal(greenToday.missedCalls.length, 0);

  // 2) 家属拒接（decline）直接变 missed_escalated 红灯 -> ack 恢复
  const { call: call2 } = await d1Json('/api/calls', { method: 'POST', token: ELDER_TOKEN, body: {}, status: 201 });
  const { call: declined } = await d1Json(`/api/calls/${call2.id}/decline`, { method: 'POST', token: MEMBER_TOKEN, body: {}, status: 200 });
  assert.equal(declined.status, 'missed_escalated');
  assert.equal((await d1Json('/api/today')).level, 'red');
  assert.ok((await d1Json('/api/logs')).items.some(l => l.kind === 'fill' && l.text === '未接听老人来电' && l.ref === call2.id));
  await d1Json(`/api/calls/${call2.id}/ack`, { method: 'POST', token: ADMIN_TOKEN, body: {}, status: 200 });
  assert.equal((await d1Json('/api/today')).level, 'green');

  // 3) 老人取消呼叫（cancel）清定时器，不超时升级
  const { call: call3 } = await d1Json('/api/calls', { method: 'POST', token: ELDER_TOKEN, body: {}, status: 201 });
  const { call: cancelled } = await d1Json(`/api/calls/${call3.id}/cancel`, { method: 'POST', token: ELDER_TOKEN, body: {}, status: 200 });
  assert.equal(cancelled.status, 'cancelled');
  await new Promise(resolve => setTimeout(resolve, 1150));
  const afterCancelWait = await d1Json('/api/today');
  assert.equal(afterCancelWait.level, 'green');
  assert.equal(afterCancelWait.missedCalls.length, 0);
  assert.ok((await d1Json('/api/logs')).items.some(l => l.kind === 'press' && l.text === '取消了当前通话' && l.ref === call3.id));
});

test('V2 calls 安全边界：越权/跨户/违禁词/未知字段校验与 reset 清空定时器不串轮次', async () => {
  const prevTimeout = process.env.CALL_TIMEOUT_SEC;
  process.env.CALL_TIMEOUT_SEC = '1';
  try {
    d1Baseline();
    // 角色鉴权与方法校验
    await d1Json('/api/calls', { method: 'GET', token: ELDER_TOKEN, status: 405, code: 'METHOD_NOT_ALLOWED' });
    await d1Json('/api/calls', { method: 'POST', token: ADMIN_TOKEN, body: {}, status: 403, code: 'NOT_AUTHORIZED' });
    await d1Json('/api/calls', { method: 'POST', token: null, body: {}, status: 401, code: 'SESSION_REQUIRED' });

    const { call } = await d1Json('/api/calls', { method: 'POST', token: ELDER_TOKEN, body: {}, status: 201 });

    // 响铃中：老人不可 answer/decline/ack/register；家属不可 cancel；跨户 404
    for (const action of ['answer', 'decline', 'ack']) {
      await d1Json(`/api/calls/${call.id}/${action}`, { method: 'POST', token: ELDER_TOKEN, body: {}, status: 403, code: 'NOT_AUTHORIZED' });
      await d1Json(`/api/calls/${call.id}/${action}`, { method: 'POST', token: D1_OTHER_TOKEN, body: {}, status: 404, code: 'NOT_FOUND' });
    }
    await d1Json(`/api/calls/${call.id}/cancel`, { method: 'POST', token: ADMIN_TOKEN, body: {}, status: 403, code: 'NOT_AUTHORIZED' });
    await d1Json(`/api/calls/${call.id}/cancel`, { method: 'POST', token: 'demo-elder-002', body: {}, status: 404, code: 'NOT_FOUND' });
    await d1Json(`/api/calls/${call.id}/register`, {
      method: 'POST', token: ELDER_TOKEN,
      body: { hospitalName: '演示医院', dept: '心内科', appointmentAt: d1At(D1_DAY) },
      status: 403, code: 'NOT_AUTHORIZED',
    });

    // 接听后校验模拟代挂号必填、未知字段、违禁医疗词与跨户 404
    await d1Json(`/api/calls/${call.id}/answer`, { method: 'POST', token: ADMIN_TOKEN, body: {}, status: 200 });
    const validBooking = {
      hospitalName: '锦城市第一人民医院（演示）',
      dept: '心内科',
      floor: '3楼',
      note: '请到大厅联系家人',
      appointmentAt: d1At(D1_DAY),
    };
    await d1Json(`/api/calls/${call.id}/register`, {
      method: 'POST', token: D1_OTHER_TOKEN, body: validBooking, status: 404, code: 'NOT_FOUND',
    });
    for (const badBody of [
      {},
      { dept: '心内科', appointmentAt: d1At(D1_DAY) },
      { hospitalName: '演示医院', appointmentAt: d1At(D1_DAY) },
      { hospitalName: '演示医院', dept: '心内科' },
      { ...validBooking, isDemo: false },
      { ...validBooking, source: 'hospital' },
      { ...validBooking, extra: 'unknown' },
      { ...validBooking, note: '\u5b58\u5728\u98ce\u9669\u8bf7\u5c3d\u5feb\u68c0\u67e5' },
      { ...validBooking, note: '\u7cfb\u7edf\u53d1\u51fa\u9884\u8b66' },
      { ...validBooking, dept: '\u8bca\u65ad\u79d1' },
      { ...validBooking, note: '\u5efa\u8bae\u670d\u7528\u963f\u53f8\u5339\u6797' },
      { ...validBooking, note: '\u53ef\u80fd\u60a3\u6709\u9ad8\u8840\u538b' },
    ]) {
      await d1Json(`/api/calls/${call.id}/register`, {
        method: 'POST', token: ADMIN_TOKEN, body: badBody, status: 400, code: 'VALIDATION_ERROR',
      });
    }

    // reset 清空在途定时器与 calls，绝不串轮次
    const { call: callBeforeReset } = await d1Json('/api/calls', {
      method: 'POST', token: ELDER_TOKEN, body: {}, status: 201,
    });
    await d1Json('/api/demo/reset', { method: 'POST', token: null, status: 200 });
    await new Promise(resolve => setTimeout(resolve, 1150));

    const famAfterReset = deps.auth.findFamily('fam_demo_001');
    assert.deepEqual(famAfterReset.calls, []);
    assert.ok(!famAfterReset.factLogs.some(l => l.ref === callBeforeReset.id));
    assert.equal((await d1Json('/api/today')).missedCalls.length, 0);

    // 下一轮仍可正常发起呼叫
    const { call: nextRound } = await d1Json('/api/calls', {
      method: 'POST', token: ELDER_TOKEN, body: {}, status: 201,
    });
    assert.notEqual(nextRound.id, callBeforeReset.id);
    await d1Json(`/api/calls/${nextRound.id}/cancel`, { method: 'POST', token: ELDER_TOKEN, body: {}, status: 200 });
  } finally {
    if (prevTimeout === undefined) delete process.env.CALL_TIMEOUT_SEC;
    else process.env.CALL_TIMEOUT_SEC = prevTimeout;
  }
});

/* ---------------- Radar V3：动态复诊雷达、来源隔离与结构化 AI ---------------- */

const V3_LABEL_CALL = '老人端「打电话（连点 3 次）」';

test('V3 seed：无锡新吴地址、动态6天降压药、多药折叠与首诊开药快照', async t => {
  d1Freeze(t, Date.parse('2032-03-01T04:00:00.000Z'));
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const family = deps.auth.findFamily('fam_demo_001');
  assert.equal(family.homeAddress, '无锡市新吴区演示社区88号3栋2单元502室');
  assert.equal(deps.store.state.hospital.name, '演示医院（无锡新吴示范院区）');
  assert.deepEqual(family.emergencyContacts.map(c => c.name), ['小李', '小王']);
  const today = await d1Json('/api/today');
  const main = today.meds.find(med => med.drugName === '氨氯地平片');
  assert.equal(main.status, 'active');
  assert.equal(main.daysLeft, 6);
  assert.equal(main.startDate, '2032-02-06');
  assert.equal(today.radar.dueMeds.length, 1);
  assert.equal(today.radar.dueMeds[0].daysLeft, 6);
  assert.ok(today.nextVisit.at);
  assert.equal(today.aiEngine.mode, 'local_fallback');
  assert.equal(today.aiEngine.circuitOpen, false);
  assert.ok(Array.isArray(today.agentTraces));
  const pending = today.meds.find(med => med.status === 'pending');
  assert.ok(pending);
  assert.equal(pending.daysLeft, null);
  const context = await d1Json('/api/calls/booking-context');
  assert.equal(context.visitType, 'followup');
  assert.equal(context.visitCount, 1);
  assert.equal(context.firstVisitMeds[0].drugName, '氨氯地平片');
  assert.equal(context.currentMeds.length, 2);

  t.mock.timers.setTime(Date.parse('2032-03-01T16:00:00.000Z'));
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const next = await d1Json('/api/today');
  assert.equal(next.meds.find(med => med.drugName === '氨氯地平片').daysLeft, 6, '北京跨日 reset 后仍为6天');
});

test('V3 triggers：呼叫/问路/听一遍来源明确，AI用药外呼不能覆盖急救呼叫', async t => {
  d1Freeze(t);
  d1Baseline();
  const family = deps.auth.findFamily('fam_demo_001');
  family.calls = [];
  family.checkins = [];
  const familyEvents = d1Connect(t, D1_SSE_CONTEXTS[0]);
  const elderEvents = d1Connect(t, D1_SSE_CONTEXTS[2]);
  const { call } = await d1Json('/api/calls', {
    method: 'POST', token: ELDER_TOKEN, status: 201, body: { triggerButton: 'call_3tap' },
  });
  assert.equal(call.triggerButton, 'call_3tap');
  assert.equal(call.triggerLabel, V3_LABEL_CALL);
  assert.equal(call.source, 'elder_emergency_call');
  await d1Json('/api/agent/run', {
    method: 'POST', body: { tool: 'initiate_ai_voice_call', input: { templateId: 'med', script: '请核对已有用药安排' } },
  });
  const incoming = d1Events(familyEvents.frames).filter(e => e.type === 'voice.incoming');
  assert.equal(incoming[0].data.callId, call.id);
  assert.equal(incoming[0].data.triggerButton, 'call_3tap');
  assert.equal(incoming[0].data.triggerLabel, V3_LABEL_CALL);
  assert.equal(incoming[1].data.templateId, 'med');
  assert.equal(incoming[1].data.triggerButton, undefined);
  await d1Json(`/api/calls/${call.id}/answer`, { method: 'POST', body: {} });
  const { checkin: lost } = await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, status: 201, body: { type: 'lost' },
  });
  assert.equal(lost.triggerButton, 'lost');
  assert.equal(lost.triggerLabel, '老人端「问路」');
  const { checkin: listen } = await d1Json('/api/checkin', {
    method: 'POST', token: ELDER_TOKEN, status: 201, body: { type: 'listen' },
  });
  assert.equal(listen.triggerButton, 'listen');
  assert.equal(listen.triggerLabel, '老人端「听一遍」');
  const today = await d1Json('/api/today');
  assert.equal(today.recentElderAction.triggerButton, 'listen');
  assert.equal(today.recentElderAction.triggerLabel, '老人端「听一遍」');
  assert.ok(today.evidence.some(e => e.refType === 'call' && e.triggerButton === 'call_3tap' && e.text === '连点 3 次发起通话'));
  assert.doesNotMatch(JSON.stringify(today.activeCall || {}), /降压药|氨氯地平|二甲双胍/);
  const elderIncoming = d1Events(elderEvents.frames).filter(e => e.type === 'voice.incoming');
  assert.equal(elderIncoming.filter(e => e.data.callId === call.id && e.data.triggerButton === 'call_3tap').length, 0);
  assert.ok(elderIncoming.some(e => e.data.templateId === 'med'), 'AI用药外呼仍可到达老人端');
  await d1Json(`/api/calls/${call.id}/cancel`, { method: 'POST', token: ELDER_TOKEN, body: {} });
  for (const body of [{ triggerButton: 'lost' }, { triggerLabel: V3_LABEL_CALL }]) {
    await d1Json('/api/calls', { method: 'POST', token: ELDER_TOKEN, body, status: 400, code: 'VALIDATION_ERROR' });
  }
});

test('V3 booking：首复诊识别、独立挂号、原地增改删与署名历史', async t => {
  d1Freeze(t);
  const family = d1Baseline();
  family.visits = [];
  family.meds = [d1StoredMed({ id: 'med_keep', drugName: '氨氯地平片', perDose: 1, boxCount: 1, perBox: 30 })];
  delete family.nextVisit;
  let context = await d1Json('/api/calls/booking-context');
  assert.equal(context.visitType, 'first');
  assert.equal(context.visitCount, 0);
  const appointmentAt = d1At(6 * D1_DAY);
  const first = await d1Json('/api/bookings', {
    method: 'POST', status: 201,
    body: { hospitalName: '演示医院（无锡新吴示范院区）', dept: '全科医学', floor: '1楼', appointmentAt, visitType: 'first' },
  });
  assert.equal(first.visit.visitType, 'first');
  assert.equal(first.booking.isDemo, true);
  assert.equal(first.nextVisit.source, 'family_demo_booking');
  family.visits.filter(v => v.id === first.visit.id).forEach(v => { v.status = 'finished'; v.finishedAt = d1At(); });
  context = await d1Json('/api/calls/booking-context');
  assert.equal(context.visitType, 'followup');
  const beforeHistory = structuredClone(family.meds[0].history);
  const second = await d1Json('/api/bookings', {
    method: 'POST', status: 201,
    body: {
      hospitalName: '演示医院（无锡新吴示范院区）', dept: '全科医学', appointmentAt, visitType: 'followup',
      medEdits: [
        { action: 'upsert', id: 'med_keep', perDose: 2 },
        { action: 'upsert', drugName: '二甲双胍片', perDose: 1, freqPerDay: 1, status: 'active' },
      ],
    },
  });
  assert.equal(second.visit.visitType, 'followup');
  assert.equal(second.booking.visitTypeSource, 'manual');
  assert.ok(second.routeGuide && typeof second.routeGuide.routeText === 'string');
  const kept = family.meds.find(m => m.id === 'med_keep');
  assert.equal(kept.perDose, 2);
  assert.deepEqual(kept.history.slice(0, beforeHistory.length), beforeHistory);
  assert.ok(kept.history.some(row => row.field === 'perDose' && row.from === 1 && row.to === 2 && row.by === 'mem_demo_admin'));
  const added = family.meds.find(m => m.drugName === '二甲双胍片');
  assert.equal(added.status, 'active');
  const beforeFailedEdit = structuredClone(family.meds);
  const beforeFailedLogs = structuredClone(family.factLogs);
  const originalPersist = deps.store.persist;
  let failedRequestPersists = 0;
  deps.store.persist = (...args) => { failedRequestPersists += 1; return originalPersist.apply(deps.store, args); };
  try {
    await d1Json('/api/meds/edits', {
      method: 'POST', status: 400, code: 'VALIDATION_ERROR',
      body: { medEdits: [{ action: 'upsert', id: 'med_keep', perDose: 3 }, { action: 'upsert', drugName: '', perDose: 1 }] },
    });
  } finally {
    deps.store.persist = originalPersist;
  }
  assert.equal(failedRequestPersists, 0, '校验失败不得提前落盘');
  assert.deepEqual(family.meds, beforeFailedEdit);
  assert.deepEqual(family.factLogs, beforeFailedLogs);
  await d1Json('/api/meds/edits', {
    method: 'POST', body: { medEdits: [{ action: 'remove', id: added.id }] },
  });
  assert.equal(added.status, 'stopped');
  assert.ok(added.history.some(row => row.field === 'status' && row.to === 'stopped'));
  assert.ok(!(await d1Json('/api/calls/booking-context')).currentMeds.some(m => m.id === added.id));
  const afterStop = await d1Json('/api/today');
  assert.equal(afterStop.meds.find(med => med.id === added.id).state, 'stopped');
  assert.ok(!afterStop.radar.dueMeds.some(med => med.id === added.id));
  assert.ok(!(await d1Json('/api/elder/me', { token: ELDER_TOKEN })).todayMeds.some(med => med.id === added.id));
  const manualOverride = await d1Json('/api/bookings', {
    method: 'POST', status: 201,
    body: { hospitalName: '演示医院', dept: '全科', appointmentAt, visitType: 'first' },
  });
  assert.equal(manualOverride.booking.visitType, 'first');
  assert.equal(manualOverride.booking.visitTypeSource, 'manual');
  assert.equal(manualOverride.visit.visitType, 'first');
  const legacyAlias = await d1Json('/api/bookings', {
    method: 'POST', status: 201,
    body: { hospitalName: '演示医院', dept: '全科', appointmentAt, visitType: 'follow_up' },
  });
  assert.equal(legacyAlias.booking.visitType, 'followup');
  assert.equal(legacyAlias.booking.visitTypeSource, 'manual');
  const traces = (await d1Json('/api/today')).agentTraces;
  assert.ok(traces.some(trace => trace.tool === 'register_followup_booking' && trace.guardrailPassed === true && trace.engine === 'local_fallback'));
  await d1Json('/api/bookings', {
    method: 'POST', token: ELDER_TOKEN, status: 403, code: 'NOT_AUTHORIZED',
    body: { hospitalName: '演示医院', dept: '全科', appointmentAt },
  });
});

test('V3 recognize：camera/album与样张均生成pending卡，真实PNG校验、老人403和安全SSE', async t => {
  d1Freeze(t);
  d1Baseline();
  const family = deps.auth.findFamily('fam_demo_001');
  const elder = d1Connect(t, D1_SSE_CONTEXTS[2]);
  const admin = d1Connect(t, D1_SSE_CONTEXTS[0]);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  for (const [captureMode, body] of [
    ['camera', { captureMode: 'camera', imageBase64: png.toString('base64') }],
    ['album', { captureMode: 'album', sampleId: 'sample_metformin' }],
  ]) {
    const data = await d1Json('/api/meds/recognize', { method: 'POST', status: 201, body });
    assert.equal(data.drafts.length, 1);
    const med = data.drafts[0];
    assert.equal(med.status, 'pending');
    assert.equal(med.daysLeft, null);
    assert.equal(med.startDate, null);
    assert.equal(med.confirmedAt, null);
    assert.equal(med.recognition.captureMode, captureMode);
    assert.ok(family.meds.some(m => m.id === med.id && m.status === 'pending'));
    assert.equal(data.guardrailPassed, true);
  }
  const concurrent = await Promise.all([
    d1Json('/api/meds/recognize', { method: 'POST', status: 201, headers: { 'idempotency-key': 'v3-recognize-same' }, body: { captureMode: 'camera', sampleId: 'sample_amlodipine' } }),
    d1Json('/api/meds/recognize', { method: 'POST', status: 201, headers: { 'idempotency-key': 'v3-recognize-same' }, body: { captureMode: 'camera', sampleId: 'sample_amlodipine' } }),
  ]);
  assert.equal(concurrent[0].drafts[0].id, concurrent[1].drafts[0].id);
  assert.equal(family.meds.filter(m => m.recognition?.sampleId === 'sample_amlodipine').length, 1);
  await d1Json('/api/meds/recognize', {
    method: 'POST', status: 201, body: { captureMode: 'camera', sampleId: 'sample_amlodipine' },
  });
  await d1Json('/api/meds/recognize', {
    method: 'POST', token: ELDER_TOKEN, status: 403, code: 'NOT_AUTHORIZED',
    body: { captureMode: 'camera', sampleId: 'sample_amlodipine' },
  });
  await d1Json('/api/meds/recognize', {
    method: 'POST', status: 415, code: 'INVALID_IMAGE',
    body: { captureMode: 'camera', imageBase64: Buffer.from('not an image').toString('base64') },
  });
  const elderEvents = d1Events(elder.frames);
  assert.ok(elderEvents.filter(e => e.type === 'reminder.banner').length >= 3);
  assert.ok(elderEvents.filter(e => e.type === 'reminder.banner').every(e => e.audience === 'elder' && !e.broadcastId));
  assert.equal(d1Events(admin.frames).filter(e => e.type === 'reminder.banner').length, 0);
  const today = await d1Json('/api/today');
  assert.ok(today.agentTraces.filter(tr => tr.tool === 'recognize_med_sheet').length >= 3);
  assert.ok(today.agentTraces.every(tr => !JSON.stringify(tr.input).includes('iVBOR')));
});

test('V3 hospital：检查项客观标注、复诊双向同步与旧复诊提问接口下线', async t => {
  d1Freeze(t);
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const appointmentAt = d1At(6 * D1_DAY);
  const exam = await d1Json('/api/hospital/demo-exam', {
    method: 'POST', status: 201, body: { items: [
      { name: '指标高', value: 12, unit: 'U/L', referenceRange: '1-10' },
      { name: '指标低', value: 2, unit: 'U/L', referenceRange: '3-10' },
      { name: '指标内', value: 5, unit: 'U/L', referenceRange: '3-10' },
    ] },
  });
  assert.equal(exam.examId, 'exam_demo_001');
  let today = await d1Json('/api/today');
  assert.deepEqual(today.latestExam.items.map(i => i.flag), ['high', 'low', 'normal']);
  assert.equal(today.latestExam.items[0].analysisNote, '↑ 偏高 · 请告知医生');
  assert.ok(today.agentTraces.some(tr => tr.tool === 'annotate_exam_metrics' && tr.trigger === 'hospital.exam_reported' && tr.guardrailPassed === true && ['doubao_llm', 'local_fallback'].includes(tr.engine)));
  assert.ok(today.agentTraces.some(tr => tr.trigger === 'hospital.exam_reported' && tr.guardrailPassed !== false));
  const followup = await d1Json('/api/hospital/demo-followup', {
    method: 'POST', status: 201, body: { appointmentAt, dept: '全科医学', floor: '1楼', note: '带齐资料' },
  });
  assert.equal(followup.visitId, 'vis_demo_001');
  today = await d1Json('/api/today');
  assert.equal(today.nextVisit.at, appointmentAt);
  assert.equal(today.nextVisit.source, 'hospital_doctor_demo');
  assert.equal(today.radar.doctorFollowUp.at, appointmentAt);
  await d1Json('/api/followup-sheet', { method: 'GET', token: ADMIN_TOKEN, status: 404, code: 'NOT_FOUND' });
  await d1Json('/api/followup-sheet', { method: 'GET', token: ELDER_TOKEN, status: 404, code: 'NOT_FOUND' });
});

test('V3 LLM：2.5秒黑洞熔断、非法JSON回落、密钥不泄露与禁诊输出拦截', async () => {
  const http = require('node:http');
  const { createLlmAdapter } = require('../src/adapters/llm.js');
  const { createAgent } = require('../src/agent/engine.js');
  const { createLocationService } = require('../src/services/location.js');
  const { createRouteService } = require('../src/services/route.js');
  let mode = 'blackhole';
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (mode === 'blackhole') return;
      if (mode === 'invalid') { res.end('{bad'); return; }
      if (mode === 'fenced_json') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: '以下是整理结果：\n```json\n{"replyText":"建议到社区医院全科核对用药清单。","ttsText":"建议到社区医院核对用药清单。"}\n```' } }] }));
        return;
      }
      if (mode === 'prohibited') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
          replyText: '\u786e\u8bca\u9ad8\u8840\u538b\uff0c\u5efa\u8bae\u670d\u7528\u65b0\u836f\u5e76\u52a0\u81f3 2 \u7247',
          ttsText: '\u53ef\u80fd\u60a3\u6709\u9ad8\u8840\u538b',
        }) } }] }));
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ replyText: '建议到社区医院全科核对用药清单。', ttsText: '建议到社区医院核对用药清单。' }) } }] }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  try {
    const adapter = createLlmAdapter({ env: { LLM_BASE_URL: base, LLM_API_KEY: 'secret-v3-key', LLM_MODEL: 'demo', LLM_TIMEOUT_MS: '2500' }, cooldownMs: 30000 });
    const started = Date.now();
    const first = await adapter.completeJson({ capability: 'test', system: 'test', payload: {}, fallback: { replyText: '兜底回复' }, validate: x => x });
    assert.equal(first.engine, 'local_fallback');
    assert.equal(first.reason, 'timeout');
    assert.ok(Date.now() - started >= 2200);
    assert.equal(adapter.getEngineStatus().circuitOpen, true);
    const second = await adapter.completeJson({ capability: 'test', system: 'test', payload: {}, fallback: { replyText: '兜底回复' }, validate: x => x });
    assert.equal(second.reason, 'circuit_open');
    assert.ok(!JSON.stringify(adapter.getEngineStatus()).includes('secret'));
    mode = 'invalid';
    const invalid = await createLlmAdapter({ env: { LLM_BASE_URL: base, LLM_API_KEY: 'secret-v3-key', LLM_MODEL: 'demo' } }).completeJson({ capability: 'test', system: 'test', payload: {}, fallback: { replyText: '兜底' }, validate: x => x });
    assert.equal(invalid.reason, 'invalid_json');
    const family = { id: 'fam_guard', meds: [], exams: [], visits: [], traces: [], toolExecutions: {} };
    const store = { state: { families: [family], hospital: { id: 'hosp_demo_001', name: '演示医院（无锡新吴示范院区）' }, eventLog: [] }, makeId: makeIdForV3, persist() {} };
    const sse = { publish() { return { data: {} }; } };
    const loc = createLocationService({ store, sse, geofence: deps.geofence });
    const routeSvc = createRouteService({ store, location: loc });
    const agent = createAgent({
      store, sse, state: { publicData: (_f, x) => x, createTodo() { throw new Error('unused'); } },
      audio: { get: () => ({}) }, daily: { nextVisit: () => null, projectMed: med => ({ ...med, daysLeft: 6 }) },
      security, location: loc, routeService: routeSvc,
      llm: createLlmAdapter({ env: { LLM_BASE_URL: base, LLM_API_KEY: 'secret-v3-key', LLM_MODEL: 'demo' } }),
    });
    mode = 'prohibited';
    const reply = await agent.chat(family, { kind: 'member', memberId: 'mem_test' }, { message: '我该去哪个医院看病？', role: 'family' });
    assert.equal(reply.engineMode, 'local_fallback');
    assert.doesNotMatch(JSON.stringify(reply), security.PROHIBITED_MEDICAL_RE);
    assert.equal(family.traces.at(-1).guardrailBlocked, true);
    assert.equal(family.traces.at(-1).guardrailPassed, true);
    assert.ok(!JSON.stringify(family.traces).includes('secret-v3-key'));

    // LLM_TIMEOUT_MS 显式配置使用配置值，未配置严格默认 2500ms；支持剥离 markdown ```json 包裹
    assert.equal(createLlmAdapter({ env: {} }).timeoutMs, 2500);
    assert.equal(createLlmAdapter({ env: { LLM_TIMEOUT_MS: '8000' } }).timeoutMs, 8000);
    mode = 'fenced_json';
    const fenced = await createLlmAdapter({ env: { LLM_BASE_URL: base, LLM_API_KEY: 'secret-v3-key', LLM_MODEL: 'demo', LLM_TIMEOUT_MS: '8000' } })
      .completeJson({ capability: 'test', system: 'test', payload: {}, fallback: { replyText: '兜底' }, validate: x => x });
    assert.equal(fenced.engine, 'doubao_llm');
    assert.equal(fenced.output.replyText, '建议到社区医院全科核对用药清单。');
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
});

function makeIdForV3(prefix) {
  return `${prefix}_${cryptoRandomForV3()}`;
}
function cryptoRandomForV3() {
  return require('node:crypto').randomBytes(8).toString('hex');
}

test('V3 static scan：源码与契约中的违禁医疗原文为零，音频未改动', () => {
  const roots = ['src', 'public', 'scripts', 'server.js', 'docs/API_CONTRACT.md', '.trae/rules/project_rules.md'];
  const files = [];
  function walk(file) {
    const stat = fs.statSync(file);
    if (stat.isDirectory()) for (const child of fs.readdirSync(file)) walk(path.join(file, child));
    else if (/\.(?:js|mjs|json|html|css|md)$/.test(file)) files.push(file);
  }
  for (const root of roots) walk(path.join(process.cwd(), root));
  const hits = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    if (security.PROHIBITED_MEDICAL_RE.test(text)) hits.push(path.relative(process.cwd(), file));
  }
  assert.deepEqual(hits, []);
});

/* ---------------- V4 Pass 1：挂对科智能照护助手、定位推荐、独立挂号、自定义医院与统一路线 ---------------- */

test('V4 agent/chat：双端角色隔离、科普与产品向导、动作与SSE轨迹', async t => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const familyAdmin = d1Connect(t, D1_SSE_CONTEXTS[0]);
  const elder = d1Connect(t, D1_SSE_CONTEXTS[2]);
  const otherFamily = d1Connect(t, D1_SSE_CONTEXTS[3]);

  // 家属端看病/挂号意图返回 recommendedHospitals + actions
  const famBooking = await d1Json('/api/agent/chat', {
    method: 'POST', token: ADMIN_TOKEN,
    body: { message: '降压药快吃完了，想去附近社区医院挂号复诊', role: 'family' },
  });
  assert.equal(famBooking.engineMode, 'local_fallback');
  assert.equal(famBooking.disclaimer, '仅作健康科普与就医参考，不替代医生面诊');
  assert.ok(famBooking.recommendedHospitals.length >= 1);
  assert.ok(famBooking.actions.some(a => a.type === 'open_booking'));
  assert.ok(famBooking.actions.some(a => a.type === 'open_route'));
  assert.doesNotMatch(JSON.stringify(famBooking), security.PROHIBITED_MEDICAL_RE);

  // 家属端产品使用向导与检查单/识药意图
  const famGuide = await d1Json('/api/agent/chat', {
    method: 'POST', token: ADMIN_TOKEN,
    body: { message: '这个产品怎么用？怎么识药怎么看检查单？' },
  });
  assert.ok(famGuide.actions.some(a => a.type === 'open_meds_ocr'));
  assert.ok(famGuide.actions.some(a => a.type === 'open_exams'));
  assert.doesNotMatch(JSON.stringify(famGuide), security.PROHIBITED_MEDICAL_RE);

  // 老人端精简口语回复且不泄露天数/库存
  const elderMed = await d1Json('/api/agent/chat', {
    method: 'POST', token: ELDER_TOKEN,
    body: { message: '我的降压药还剩几天啊，怎么用？', role: 'elder' },
  });
  assert.equal(elderMed.engineMode, 'local_fallback');
  assert.ok(elderMed.ttsText.length <= 120);
  assert.doesNotMatch(elderMed.replyText, /(?:剩余|还有)\s*\d+\s*天|断药|库存/);
  assert.doesNotMatch(elderMed.ttsText, /(?:剩余|还有)\s*\d+\s*天|断药|库存/);
  assert.doesNotMatch(JSON.stringify(elderMed), security.PROHIBITED_MEDICAL_RE);

  // 越权伪造 role / 未知字段 / 未鉴权拒绝
  await d1Json('/api/agent/chat', {
    method: 'POST', token: ELDER_TOKEN, body: { message: '你好', role: 'family' }, status: 403, code: 'NOT_AUTHORIZED',
  });
  await d1Json('/api/agent/chat', {
    method: 'POST', token: ADMIN_TOKEN, body: { message: '你好', role: 'elder' }, status: 403, code: 'NOT_AUTHORIZED',
  });
  await d1Json('/api/agent/chat', {
    method: 'POST', token: null, body: { message: '你好' }, status: 401, code: 'SESSION_REQUIRED',
  });
  await d1Json('/api/agent/chat', {
    method: 'POST', token: ADMIN_TOKEN, body: { message: '你好', extra: 1 }, status: 400, code: 'VALIDATION_ERROR',
  });

  // 仅同户收到 agent.trace，跨户严格隔离
  const famTraces = d1Events(familyAdmin.frames).filter(e => e.type === 'agent.trace' && e.data.tool === 'nurse_doubao_chat');
  assert.ok(famTraces.length >= 3);
  assert.ok(famTraces.every(e => e.data.engineMode === 'local_fallback' && Array.isArray(e.data.toolChain) && e.data.guardrailPassed === true));
  assert.ok(d1Events(elder.frames).some(e => e.type === 'agent.trace' && e.data.tool === 'nurse_doubao_chat'));
  assert.equal(d1Events(otherFamily.frames).filter(e => e.type === 'agent.trace').length, 0);
});

test('V4 location：无锡新吴距离排序、实时SSE广播、eventLog脱敏与GPS 15分钟TTL', async t => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const familyAdmin = d1Connect(t, D1_SSE_CONTEXTS[0]);
  const otherFamily = d1Connect(t, D1_SSE_CONTEXTS[3]);

  const initial = await d1Json('/api/location/latest', { token: ADMIN_TOKEN });
  assert.equal(initial.location.source, 'demo_fallback');
  assert.match(initial.location.label, /无锡/);
  assert.ok(initial.recommendedHospitals.length >= 3);
  assert.equal(initial.recommendedHospitals[0].id, 'hosp_xw_wangzhuang');
  assert.ok(Array.isArray(initial.recommendedHospitals[0].routeSteps));

  // 切换上报至硕放社区附近坐标，距离排序应切换至硕放社区卫生服务中心
  const reported = await d1Json('/api/location/report', {
    method: 'POST', token: ELDER_TOKEN,
    body: { lat: 31.504, lng: 120.431, accuracy: 12, source: 'gps', label: '硕放示范公园' },
  });
  assert.equal(reported.location.source, 'gps');
  assert.ok(reported.location.expiresAt);
  assert.equal(reported.recommendedHospitals[0].id, 'hosp_xw_shuofang');
  assert.ok(reported.recommendedHospitals[0].distanceKm < 0.2);

  // 同户家属实时收到位置更新，跨户零泄露，且 eventLog 不留 lat/lng
  const locEvents = d1Events(familyAdmin.frames).filter(e => e.type === 'location.updated' && e.data.kind === 'realtime_report');
  assert.equal(locEvents.length, 1);
  assert.equal(locEvents[0].data.location.label, '硕放示范公园');
  assert.equal(d1Events(otherFamily.frames).filter(e => e.type === 'location.updated').length, 0);
  for (const evt of deps.store.state.eventLog.filter(e => e.type === 'location.updated')) {
    assert.equal(evt.data.last, null);
    assert.doesNotMatch(JSON.stringify(evt.data), /"(?:lat|lng)"\s*:/);
  }

  // GPS 定位过期后自动回落至示范社区坐标，不影响 locationShare
  const family = deps.auth.findFamily('fam_demo_001');
  family.latestLocation.expiresAt = new Date(Date.now() - 1000).toISOString();
  const afterExpire = await d1Json('/api/location/latest', { token: ADMIN_TOKEN });
  assert.equal(afterExpire.location.source, 'demo_fallback');
  assert.equal(afterExpire.recommendedHospitals[0].id, 'hosp_xw_wangzhuang');

  // 非法字段/坐标拒绝
  await d1Json('/api/location/report', {
    method: 'POST', token: ELDER_TOKEN, body: { lat: 99, lng: 120, source: 'gps' }, status: 400, code: 'VALIDATION_ERROR',
  });
});

test('V4 booking+hospitals+routeGuide：挂断后独立挂号、自定义医院持久化与双端路线同源', async t => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const appointmentAt = d1At(4 * D1_DAY);

  // 挂断/取消的呼叫不再阻塞模拟代挂号
  const { call } = await d1Json('/api/calls', { method: 'POST', token: ELDER_TOKEN, status: 201, body: {} });
  await d1Json(`/api/calls/${call.id}/cancel`, { method: 'POST', token: ELDER_TOKEN, body: {} });
  const decoupled = await d1Json(`/api/calls/${call.id}/register`, {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: { hospitalName: '自定义社区医院（示范）', dept: '心内科', floor: '3楼', note: '带医保卡', appointmentAt, visitType: 'first' },
  });
  assert.equal(decoupled.booking.visitType, 'first');
  assert.equal(decoupled.booking.visitTypeSource, 'manual');

  // 自定义医院增、查重409、跨户隔离、elder 403、snapshot/today 返回、reset 清空
  const added = await d1Json('/api/profile/hospitals', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: { action: 'add', name: '新吴区仁和社区门诊（示范）', note: '停车方便' },
  });
  assert.equal(added.customHospitals.length, 1);
  await d1Json('/api/profile/hospitals', {
    method: 'POST', token: ADMIN_TOKEN, status: 409, code: 'DUPLICATE_HOSPITAL',
    body: { action: 'add', name: '新吴区仁和社区门诊（示范）' },
  });
  await d1Json('/api/profile/hospitals', {
    method: 'POST', token: ELDER_TOKEN, status: 403, code: 'NOT_AUTHORIZED',
    body: { action: 'add', name: '越权医院' },
  });
  await d1Json('/api/profile/hospitals', {
    method: 'POST', token: D1_OTHER_TOKEN, status: 404, code: 'NOT_FOUND',
    body: { action: 'remove', id: added.hospital.id },
  });

  // 双端 routeGuide 100% 同源一致
  const elderMe = await d1Json('/api/elder/me', { token: ELDER_TOKEN });
  const elderSnap = await d1Json('/api/state/snapshot', { token: ELDER_TOKEN });
  const familySnap = await d1Json('/api/state/snapshot', { token: ADMIN_TOKEN });
  const today = await d1Json('/api/today', { token: ADMIN_TOKEN });
  assert.deepEqual(elderMe.routeGuide, familySnap.routeGuide);
  assert.deepEqual(elderSnap.routeGuide, familySnap.routeGuide);
  assert.deepEqual(today.routeGuide, familySnap.routeGuide);
  assert.equal(elderMe.routeGuide.hospital, '自定义社区医院（示范）');
  assert.equal(elderMe.routeGuide.department, '心内科');
  assert.equal(elderMe.routeGuide.floor, '3楼');
  assert.equal(familySnap.customHospitals.length, 1);
  assert.equal(today.customHospitals.length, 1);

  // remove 与 clear 可正常工作
  const removed = await d1Json('/api/profile/hospitals', {
    method: 'POST', token: ADMIN_TOKEN, body: { action: 'remove', id: added.hospital.id },
  });
  assert.equal(removed.customHospitals.length, 0);
  await d1Json('/api/profile/hospitals', {
    method: 'POST', token: ADMIN_TOKEN, status: 201, body: { action: 'add', name: '临时医院A' },
  });
  const cleared = await d1Json('/api/profile/hospitals', {
    method: 'POST', token: ADMIN_TOKEN, body: { action: 'clear' },
  });
  assert.equal(cleared.customHospitals.length, 0);

  // 再次添加并验证 demo/reset 还原
  await d1Json('/api/profile/hospitals', {
    method: 'POST', token: ADMIN_TOKEN, status: 201, body: { action: 'add', name: '复位前医院' },
  });
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const resetSnap = await d1Json('/api/state/snapshot', { token: ADMIN_TOKEN });
  assert.deepEqual(resetSnap.customHospitals, []);
  assert.doesNotMatch(resetSnap.routeGuide.routeText, /[。．.]{2,}/);
  assert.match(resetSnap.routeGuide.routeText, /[^。]。$/);
  const aliasToday = await d1Json('/api/today', { token: 'demo-family-001' });
  assert.equal(aliasToday.elder.name, '王秀兰');
  const avatarRes = await fetch(`${baseUrl}/public/shared/ai-nurse-avatar.png`);
  assert.equal(avatarRes.status, 200);
  assert.match(avatarRes.headers.get('content-type') || '', /^image\/png\b/);
  const avatarBuf = Buffer.from(await avatarRes.arrayBuffer());
  assert.ok(security.detectImageMagic(avatarBuf) !== null && avatarBuf.length > 0);
});

/* ---------------- V5 Pass 1：挂对科双端协同中枢 ---------------- */

const V5_PROPOSAL_KEYS = [
  'createdAt', 'decisionTrace', 'elderTriggerText', 'evidenceText', 'householdId', 'id', 'kind',
  'matterKey', 'origin', 'payload', 'resolvedAt', 'resolvedBy', 'status', 'summary',
  'targetKey', 'title', 'updatedAt',
];
const V5_PAYLOAD_KEYS = ['department', 'distanceKm', 'drugName', 'floor', 'hospital', 'note', 'visitType'];
const V5_TRACE_KEYS = ['detail', 'durationMs', 'label', 'node', 'status', 'step'];
const V5_ELDER_ANXIETY_RE = /(?:剩余|还有|余|只剩|还剩)\s*\d+\s*(?:天|日|片|粒|盒|瓶|袋|支)|断药|库存|\d+\s*(?:天|日)内(?:用完|吃完|断药)|倒计时|\d+\s*(?:片|粒|盒)\s*(?:库存|剩余|余量)/;

function v5AssertDecisionTrace(trace) {
  assert.ok(Array.isArray(trace) && trace.length === 4, 'decisionTrace must contain strictly 4 nodes');
  assert.deepEqual(trace.map((s) => s.step), [1, 2, 3, 4]);
  assert.deepEqual(trace.map((s) => s.node), ['sense', 'intent', 'plan', 'guard']);
  for (const step of trace) {
    assert.deepEqual(Object.keys(step).sort(), V5_TRACE_KEYS);
    assert.ok(['ok', 'fallback', 'sanitized'].includes(step.status), step.status);
    assert.equal(typeof step.label, 'string');
    assert.ok(step.label.length > 0);
    assert.equal(typeof step.detail, 'string');
    assert.ok(step.detail.length > 0);
    assert.ok(Number.isFinite(step.durationMs) && step.durationMs >= 0);
    assert.doesNotMatch(step.detail, security.PROHIBITED_MEDICAL_RE);
  }
}

function v5AssertProposalShape(proposal, householdId = 'fam_demo_001') {
  assert.deepEqual(Object.keys(proposal).sort(), V5_PROPOSAL_KEYS);
  assert.equal(proposal.householdId, householdId);
  assert.ok(['booking_sync', 'med_check', 'route_sync', 'care_checkin'].includes(proposal.kind));
  assert.ok(['proactive_care', 'elder_request', 'family_command'].includes(proposal.origin));
  assert.ok(['pending_approval', 'approved', 'dismissed', 'expired'].includes(proposal.status));
  assert.deepEqual(Object.keys(proposal.payload).sort(), V5_PAYLOAD_KEYS);
  assert.doesNotMatch(JSON.stringify(proposal), security.PROHIBITED_MEDICAL_RE);
  v5AssertDecisionTrace(proposal.decisionTrace);
}

test('V5 proactive：主动提案合成、4步decisionTrace、5维memorySummary、快照挂载、防打扰与reset清空', async t => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const eventCountBefore = deps.store.state.eventLog.length;

  const data = await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN });
  assert.equal(data.householdId, 'fam_demo_001');
  assert.ok(data.proposals.length === 1);
  const proactive = data.proposals[0];
  v5AssertProposalShape(proactive);
  assert.equal(proactive.kind, 'booking_sync');
  assert.equal(proactive.origin, 'proactive_care');
  assert.equal(proactive.status, 'pending_approval');
  assert.equal(proactive.targetKey, 'med:氨氯地平片');
  assert.equal(proactive.payload.drugName, '氨氯地平片');
  assert.equal(proactive.payload.visitType, 'followup');
  assert.ok(proactive.payload.hospital.includes('旺庄'));

  // 5 维感知摘要
  assert.deepEqual(
    Object.keys(data.memorySummary).sort(),
    ['exams', 'lastElderRequest', 'location', 'medications', 'nextVisit', 'updatedAt'],
  );
  assert.equal(data.memorySummary.medications.dueCount, 1);
  assert.ok(data.routeGuide && typeof data.routeGuide.routeText === 'string');
  assert.equal(deps.store.state.eventLog.length, eventCountBefore, '主动感知读取不刷SSE事件日志');

  // 重复拉取不重复堆叠提案
  const second = await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN });
  assert.equal(second.proposals.length, 1);
  assert.equal(second.proposals[0].id, proactive.id);

  // snapshot（仅家属侧）与 today 同步挂载；老人端快照不包含
  const familySnap = await d1Json('/api/state/snapshot', { token: ADMIN_TOKEN });
  const today = await d1Json('/api/today', { token: ADMIN_TOKEN });
  const elderSnap = await d1Json('/api/state/snapshot', { token: ELDER_TOKEN });
  assert.equal(familySnap.anbanProposals.length, 1);
  assert.equal(familySnap.anbanProposals[0].id, proactive.id);
  assert.ok(familySnap.anbanMemorySummary);
  assert.equal(today.anbanProposals.length, 1);
  assert.ok(today.anbanMemorySummary);
  assert.equal(Object.hasOwn(elderSnap, 'anbanProposals'), false);
  assert.equal(Object.hasOwn(elderSnap, 'anbanMemorySummary'), false);

  // 忽略后同状态不反复弹出骚扰
  const dismissed = await d1Json(`/api/anban/proposals/${proactive.id}/dismiss`, {
    method: 'POST', token: ADMIN_TOKEN, body: { reason: '已电话确认暂不安排' },
  });
  assert.equal(dismissed.proposal.status, 'dismissed');
  assert.equal(dismissed.replayed, false);
  const dismissedAgain = await d1Json(`/api/anban/proposals/${proactive.id}/dismiss`, {
    method: 'POST', token: ADMIN_TOKEN, body: {},
  });
  assert.equal(dismissedAgain.replayed, true);
  const afterDismiss = await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN });
  assert.equal(afterDismiss.proposals.length, 1);
  assert.equal(afterDismiss.proposals[0].status, 'dismissed');

  // reset 清空提案与防打扰缓存，并恢复干净初始态
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const famAfterReset = deps.auth.findFamily('fam_demo_001');
  assert.deepEqual(famAfterReset.proposals, []);
  const fresh = await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN });
  assert.equal(fresh.proposals.length, 1);
  assert.equal(fresh.proposals[0].status, 'pending_approval');
  assert.notEqual(fresh.proposals[0].id, proactive.id);
});

test('V5 elder command + merge：暖心单卡零直写、原地去重合并升级、同户SSE广播与route/emergency分支', async t => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const familyAdmin = d1Connect(t, D1_SSE_CONTEXTS[0]);
  const elderStream = d1Connect(t, D1_SSE_CONTEXTS[2]);
  const otherFamily = d1Connect(t, D1_SSE_CONTEXTS[3]);

  // 先生成主动提案（proactive_care）
  const init = await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN });
  const proactiveId = init.proposals[0].id;
  assert.equal(init.proposals[0].origin, 'proactive_care');

  const family = deps.auth.findFamily('fam_demo_001');
  const visitsBefore = structuredClone(family.visits);
  const nextVisitBefore = structuredClone(family.nextVisit);
  const medsBefore = structuredClone(family.meds);

  // 老人托付命中同一药名 -> 原地合并升级为 elder_request，绝不重复建卡、绝不直写挂号或用药表
  const cmd1 = await d1Json('/api/anban/command', {
    method: 'POST', token: ELDER_TOKEN,
    body: { text: '我的降压药快吃完了，想去医院挂号开药', role: 'elder' },
  });
  assert.equal(cmd1.engineMode, 'local_fallback');
  assert.equal(cmd1.disclaimer, '仅作健康科普与就医参考，不替代医生面诊');
  assert.equal(cmd1.directAction, 'none');
  assert.equal(cmd1.proposalId, proactiveId);
  assert.ok(cmd1.recommendedHospitals.length >= 1);
  assert.doesNotMatch(cmd1.receiptText, security.PROHIBITED_MEDICAL_RE);
  assert.doesNotMatch(cmd1.ttsText, security.PROHIBITED_MEDICAL_RE);
  assert.doesNotMatch(cmd1.receiptText, V5_ELDER_ANXIETY_RE);
  assert.doesNotMatch(cmd1.ttsText, V5_ELDER_ANXIETY_RE);
  v5AssertDecisionTrace(cmd1.decisionTrace);
  for (const step of cmd1.decisionTrace) {
    assert.doesNotMatch(step.detail, V5_ELDER_ANXIETY_RE);
  }
  assert.deepEqual(family.visits, visitsBefore);
  assert.deepEqual(family.nextVisit, nextVisitBefore);
  assert.deepEqual(family.meds, medsBefore);

  // 再次触发同一托付：业务去重合并，仍只有 1 张 pending 卡片
  const cmd2 = await d1Json('/api/anban/command', {
    method: 'POST', token: ELDER_TOKEN,
    body: { text: '氨氯地平想让家人帮忙挂个号去复诊' },
  });
  assert.equal(cmd2.proposalId, proactiveId);
  const afterMerge = await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN });
  const pendingBookings = afterMerge.proposals.filter((p) => p.kind === 'booking_sync' && p.status === 'pending_approval');
  assert.equal(pendingBookings.length, 1);
  assert.equal(pendingBookings[0].id, proactiveId);
  assert.equal(pendingBookings[0].origin, 'elder_request');
  assert.equal(pendingBookings[0].elderTriggerText, '氨氯地平想让家人帮忙挂个号去复诊');

  // 问路与急症分支 directAction
  const routeCmd = await d1Json('/api/anban/command', {
    method: 'POST', token: ELDER_TOKEN,
    body: { text: '医院科室怎么走，几楼啊？' },
  });
  assert.equal(routeCmd.directAction, 'open_route');
  assert.equal(routeCmd.proposalId, null);

  const urgentCmd = await d1Json('/api/anban/command', {
    method: 'POST', token: ELDER_TOKEN,
    body: { text: '我突然胸痛喘不上气' },
  });
  assert.equal(urgentCmd.directAction, 'open_call');
  assert.ok(urgentCmd.proposalId);
  assert.match(urgentCmd.receiptText, /120/);

  // 置顶排序：pending_approval 且 elder_request 在前
  const allProps = (await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN })).proposals;
  assert.ok(allProps.every((p) => p.status === 'pending_approval' && p.origin === 'elder_request'));

  // 同户家属收到 todo.updated（resource: 'proposal'）；老人与跨户不收 proposal 通知；仍严格保持 9 类 SSE 事件
  const famProposalEvents = d1Events(familyAdmin.frames).filter((e) => e.type === 'todo.updated' && e.data.resource === 'proposal');
  assert.ok(famProposalEvents.length >= 2);
  assert.ok(famProposalEvents.every((e) => e.audience === 'family' && e.data.snapshotRequired === true));
  assert.equal(d1Events(elderStream.frames).filter((e) => e.type === 'todo.updated' && e.data.resource === 'proposal').length, 0);
  assert.equal(d1Events(otherFamily.frames).filter((e) => e.type === 'todo.updated' && e.data.resource === 'proposal').length, 0);
  assert.ok(deps.store.state.eventLog.every((e) => D1_EVENT_TYPES.has(e.type)));
});

test('V5 security：未知字段400、角色不匹配403、老人禁读批复忽略403、跨家庭ID404与覆盖禁用词400', async () => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const fam1Prop = (await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN })).proposals[0];

  // 未鉴权 401
  await d1Json('/api/anban/proposals', { token: null, status: 401, code: 'SESSION_REQUIRED' });
  await d1Json('/api/anban/command', { method: 'POST', token: null, body: { text: '你好' }, status: 401, code: 'SESSION_REQUIRED' });
  await d1Json(`/api/anban/proposals/${fam1Prop.id}/approve`, { method: 'POST', token: null, body: {}, status: 401, code: 'SESSION_REQUIRED' });
  await d1Json(`/api/anban/proposals/${fam1Prop.id}/dismiss`, { method: 'POST', token: null, body: {}, status: 401, code: 'SESSION_REQUIRED' });

  // 方法不允许 405
  await d1Json('/api/anban/proposals', { method: 'POST', token: ADMIN_TOKEN, body: {}, status: 405, code: 'METHOD_NOT_ALLOWED' });
  await d1Json('/api/anban/command', { method: 'GET', token: ADMIN_TOKEN, status: 405, code: 'METHOD_NOT_ALLOWED' });

  // 老人端访问 proposals/approve/dismiss 返回 403
  await d1Json('/api/anban/proposals', { token: ELDER_TOKEN, status: 403, code: 'NOT_AUTHORIZED' });
  await d1Json(`/api/anban/proposals/${fam1Prop.id}/approve`, { method: 'POST', token: ELDER_TOKEN, body: {}, status: 403, code: 'NOT_AUTHORIZED' });
  await d1Json(`/api/anban/proposals/${fam1Prop.id}/dismiss`, { method: 'POST', token: ELDER_TOKEN, body: {}, status: 403, code: 'NOT_AUTHORIZED' });

  // 角色与 token 不匹配 403
  await d1Json('/api/anban/command', { method: 'POST', token: ELDER_TOKEN, body: { text: '你好', role: 'family' }, status: 403, code: 'NOT_AUTHORIZED' });
  await d1Json('/api/anban/command', { method: 'POST', token: ADMIN_TOKEN, body: { text: '你好', role: 'elder' }, status: 403, code: 'NOT_AUTHORIZED' });

  // 未知字段与非法参数 400
  for (const body of [
    {},
    { text: '你好', extra: 1 },
    { text: '你好', intentHint: 'invalid_intent' },
    { text: '你好', context: { badKey: 'x' } },
    { text: '你好', context: { lat: 99, lng: 120 } },
  ]) {
    await d1Json('/api/anban/command', { method: 'POST', token: ADMIN_TOKEN, body, status: 400, code: 'VALIDATION_ERROR' });
  }
  await d1Json(`/api/anban/proposals/${fam1Prop.id}/approve`, {
    method: 'POST', token: ADMIN_TOKEN, body: { extraField: true }, status: 400, code: 'VALIDATION_ERROR',
  });
  await d1Json(`/api/anban/proposals/${fam1Prop.id}/approve`, {
    method: 'POST', token: ADMIN_TOKEN, body: { note: '\u5b58\u5728\u98ce\u9669\u8bf7\u5c3d\u5feb\u68c0\u67e5' }, status: 400, code: 'VALIDATION_ERROR',
  });
  await d1Json(`/api/anban/proposals/${fam1Prop.id}/dismiss`, {
    method: 'POST', token: ADMIN_TOKEN, body: { extra: 1 }, status: 400, code: 'VALIDATION_ERROR',
  });

  // 跨家庭提案 ID 返回 404
  await d1Json(`/api/anban/proposals/${fam1Prop.id}/approve`, { method: 'POST', token: D1_OTHER_TOKEN, body: {}, status: 404, code: 'NOT_FOUND' });
  await d1Json(`/api/anban/proposals/${fam1Prop.id}/dismiss`, { method: 'POST', token: D1_OTHER_TOKEN, body: {}, status: 404, code: 'NOT_FOUND' });
});

test('V5 approve + family command：原子落盘挂号、同源routeGuide、幂等防重复、状态冲突409与家属指令动作卡', async t => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const familyAdmin = d1Connect(t, D1_SSE_CONTEXTS[0]);
  const elderStream = d1Connect(t, D1_SSE_CONTEXTS[2]);
  const otherFamily = d1Connect(t, D1_SSE_CONTEXTS[3]);

  const init = await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN });
  const prop = init.proposals[0];
  const visitsCountBefore = deps.auth.findFamily('fam_demo_001').visits.length;

  // 一键批复并微调医院/科室/楼层/首复诊
  const approved = await d1Json(`/api/anban/proposals/${prop.id}/approve`, {
    method: 'POST', token: ADMIN_TOKEN,
    body: { hospital: '无锡新吴区江溪街道社区卫生服务中心（示范）', department: '心内科', floor: '3楼', visitType: 'followup' },
  });
  assert.equal(approved.replayed, false);
  assert.equal(approved.proposal.status, 'approved');
  assert.equal(approved.proposal.resolvedBy, 'mem_demo_admin');
  assert.ok(approved.proposal.resolvedAt);
  assert.ok(approved.booking && approved.visit);
  assert.equal(approved.booking.hospitalName, '无锡新吴区江溪街道社区卫生服务中心（示范）');
  assert.equal(approved.booking.dept, '心内科');
  assert.equal(approved.booking.visitType, 'followup');
  assert.doesNotMatch(approved.elderReceiptText, security.PROHIBITED_MEDICAL_RE);
  assert.doesNotMatch(approved.elderReceiptText, V5_ELDER_ANXIETY_RE);
  assert.equal(deps.auth.findFamily('fam_demo_001').visits.length, visitsCountBefore + 1);

  // 同源 routeGuide 校验
  const elderMe = await d1Json('/api/elder/me', { token: ELDER_TOKEN });
  const familySnap = await d1Json('/api/state/snapshot', { token: ADMIN_TOKEN });
  const today = await d1Json('/api/today', { token: ADMIN_TOKEN });
  assert.deepEqual(approved.routeGuide, elderMe.routeGuide);
  assert.deepEqual(approved.routeGuide, familySnap.routeGuide);
  assert.deepEqual(approved.routeGuide, today.routeGuide);

  // 老人收到且仅收到一条脱敏批准回执 banner；跨户零泄露
  const elderBanners = d1Events(elderStream.frames).filter((e) => e.type === 'reminder.banner' && e.data.source === 'anban_proposal_approved');
  assert.equal(elderBanners.length, 1);
  assert.equal(elderBanners[0].data.elderReceiptText, approved.elderReceiptText);
  assert.doesNotMatch(elderBanners[0].data.text, V5_ELDER_ANXIETY_RE);
  assert.equal(d1Events(familyAdmin.frames).filter((e) => e.type === 'reminder.banner').length, 0);
  assert.equal(d1Events(otherFamily.frames).filter((e) => e.type === 'reminder.banner').length, 0);
  assert.ok(d1Events(familyAdmin.frames).some((e) => e.type === 'todo.updated' && e.data.resource === 'proposal' && e.data.action === 'approved'));

  // 幂等重复批复：不重复写 visits、不重复推 SSE
  const replayed = await d1Json(`/api/anban/proposals/${prop.id}/approve`, {
    method: 'POST', token: ADMIN_TOKEN, body: {},
  });
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.booking.id, approved.booking.id);
  assert.equal(deps.auth.findFamily('fam_demo_001').visits.length, visitsCountBefore + 1);
  assert.equal(d1Events(elderStream.frames).filter((e) => e.type === 'reminder.banner' && e.data.source === 'anban_proposal_approved').length, 1);

  // 已批复提案不可 dismiss -> 409
  await d1Json(`/api/anban/proposals/${prop.id}/dismiss`, {
    method: 'POST', token: ADMIN_TOKEN, body: {}, status: 409, code: 'PROPOSAL_STATE_CONFLICT',
  });

  // 批复后再次拉取不会立刻重复弹出同类主动提案
  const afterApprove = await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN });
  assert.equal(afterApprove.proposals.filter((p) => p.status === 'pending_approval').length, 0);

  // 家属端指令返回 proposal + actions + recommendedHospitals + decisionTrace
  const famCmd = await d1Json('/api/anban/command', {
    method: 'POST', token: ADMIN_TOKEN,
    body: { text: '帮我安排去硕放社区医院核对复诊挂号', role: 'family' },
  });
  assert.equal(famCmd.engineMode, 'local_fallback');
  assert.ok(famCmd.proposal && famCmd.proposal.origin === 'family_command');
  assert.ok(famCmd.actions.some((a) => a.type === 'open_booking'));
  assert.ok(famCmd.recommendedHospitals.length >= 1);
  v5AssertDecisionTrace(famCmd.decisionTrace);
});

test('V5 LLM + GuardNode：本地Mock协议、禁用词与老人倒计时拦截重写、非法JSON回落与2.5s黑洞熔断', async () => {
  const http = require('node:http');
  const { createLlmAdapter } = require('../src/adapters/llm.js');
  const { createAnbanEngine } = require('../src/agent/anban.js');
  const { createLocationService } = require('../src/services/location.js');
  const { createRouteService } = require('../src/services/route.js');
  const { createDailyService } = require('../src/services/daily.js');
  const { createCallsService } = require('../src/services/calls.js');

  let mode = 'valid';
  let hits = 0;
  const mockServer = http.createServer((req, res) => {
    hits += 1;
    req.resume();
    req.on('end', () => {
      if (mode === 'blackhole') return;
      if (mode === 'invalid') { res.end('{not-json'); return; }
      res.setHeader('content-type', 'application/json');
      const slotMap = {
        valid: { intent: 'booking_sync', targetDrug: '氨氯地平片', hospitalHint: null, departmentHint: '全科医学', urgency: 'soon', needRoute: true, warmSummary: '已收到您的复诊需求，家人会帮您核对。' },
        prohibited: { intent: 'booking_sync', targetDrug: '氨氯地平片', hospitalHint: null, departmentHint: '全科医学', urgency: 'soon', needRoute: true, warmSummary: '\u786e\u8bca\u9ad8\u8840\u538b\uff0c\u5efa\u8bae\u670d\u7528\u65b0\u836f' },
        countdown: { intent: 'med_check', targetDrug: '氨氯地平片', hospitalHint: null, departmentHint: null, urgency: 'soon', needRoute: false, warmSummary: '您的药剩余 6 天，库存 6 片。' },
      };
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(slotMap[mode]) } }] }));
    });
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${mockServer.address().port}/v1`;
  const env = { LLM_BASE_URL: base, LLM_API_KEY: 'v5-mock-key-not-real', LLM_MODEL: 'doubao-demo', LLM_TIMEOUT_MS: '2500' };

  function buildEngine(llm) {
    const fam = deps.store.seedState().families[0];
    const localStore = { state: { families: [fam], hospital: deps.store.seedState().hospital, eventLog: [] }, makeId: makeIdForV3, persist() {} };
    const localSse = { publish() { return { data: {} }; } };
    const loc = createLocationService({ store: localStore, sse: localSse, geofence: deps.geofence });
    const routeSvc = createRouteService({ store: localStore, location: loc });
    const dailySvc = createDailyService({ store: localStore, sse: localSse, state: { todos: () => [], requests: () => [] }, llm, location: loc, routeService: routeSvc });
    const callsSvc = createCallsService({ store: localStore, sse: localSse, audio: { get: () => ({}) }, daily: dailySvc, traces: null, routeService: routeSvc });
    const engine = createAnbanEngine({ store: localStore, sse: localSse, state: { requests: () => [] }, daily: dailySvc, calls: callsSvc, location: loc, routeService: routeSvc, llm, audio: { get: () => ({}) }, traces: null, security });
    return { engine, fam };
  }

  try {
    const { engine, fam } = buildEngine(createLlmAdapter({ env, cooldownMs: 30000 }));

    mode = 'valid';
    const live = await engine.handleCommand(fam, { kind: 'elder', elderId: fam.elder.id }, { text: '想去医院续方复诊' });
    assert.equal(live.engineMode, 'llm');
    assert.equal(live.decisionTrace[1].status, 'ok');
    assert.equal(live.decisionTrace[3].status, 'ok');
    v5AssertDecisionTrace(live.decisionTrace);

    mode = 'prohibited';
    const blocked = await engine.handleCommand(fam, { kind: 'member', memberId: 'mem_demo_admin' }, { text: '帮我安排复诊' });
    assert.equal(blocked.engineMode, 'local_fallback');
    assert.equal(blocked.decisionTrace[3].status, 'sanitized');
    assert.doesNotMatch(JSON.stringify(blocked), security.PROHIBITED_MEDICAL_RE);

    mode = 'countdown';
    const antiAnxiety = await engine.handleCommand(fam, { kind: 'elder', elderId: fam.elder.id }, { text: '药还够吗？' });
    assert.equal(antiAnxiety.engineMode, 'local_fallback');
    assert.equal(antiAnxiety.decisionTrace[3].status, 'sanitized');
    assert.doesNotMatch(antiAnxiety.receiptText, V5_ELDER_ANXIETY_RE);
    assert.doesNotMatch(antiAnxiety.ttsText, V5_ELDER_ANXIETY_RE);

    mode = 'invalid';
    const fallback = await engine.handleCommand(fam, { kind: 'member', memberId: 'mem_demo_admin' }, { text: '去医院复诊' });
    assert.equal(fallback.engineMode, 'local_fallback');
    assert.equal(fallback.decisionTrace[1].status, 'fallback');

    // 黑洞超时与熔断短路
    const breakerLlm = createLlmAdapter({ env, cooldownMs: 30000 });
    const breaker = buildEngine(breakerLlm);
    mode = 'blackhole';
    const beforeHits = hits;
    const t0 = Date.now();
    const timedOut = await breaker.engine.handleCommand(breaker.fam, { kind: 'member', memberId: 'mem_demo_admin' }, { text: '去医院挂号' });
    assert.equal(timedOut.engineMode, 'local_fallback');
    assert.equal(timedOut.decisionTrace[1].status, 'fallback');
    assert.ok(Date.now() - t0 >= 2200);
    assert.equal(hits - beforeHits, 1);

    const t1 = Date.now();
    const shortCircuited = await breaker.engine.handleCommand(breaker.fam, { kind: 'member', memberId: 'mem_demo_admin' }, { text: '再去医院挂号' });
    assert.equal(shortCircuited.engineMode, 'local_fallback');
    assert.ok(Date.now() - t1 < 300);
    assert.equal(hits - beforeHits, 1);
  } finally {
    mockServer.closeAllConnections?.();
    await new Promise((resolve) => mockServer.close(resolve));
  }
});

test('V5 full-repo static scan：源码/测试/契约/规则违禁医疗词为零', () => {
  const roots = ['src', 'public', 'scripts', 'server.js', 'tests', 'docs/API_CONTRACT.md', '.trae/rules/project_rules.md'];
  const files = [];
  function walk(target) {
    const stat = fs.statSync(target);
    if (stat.isDirectory()) for (const child of fs.readdirSync(target)) walk(path.join(target, child));
    else if (/\.(?:js|mjs|json|html|css|md)$/.test(fileOrTarget(target))) files.push(target);
  }
  function fileOrTarget(t) { return t; }
  for (const root of roots) walk(path.join(process.cwd(), root));
  const hits = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    if (security.PROHIBITED_MEDICAL_RE.test(text)) hits.push(path.relative(process.cwd(), file));
  }
  assert.deepEqual(hits, []);
});

test('V5.1 no-key domain NLU：免Key中文NLU 8类口语、时间归一化、同音纠偏、否定改口与老人零泄漏', async () => {
  const { createLlmAdapter } = require('../src/adapters/llm.js');
  const { createAnbanEngine } = require('../src/agent/anban.js');
  const { createLocationService } = require('../src/services/location.js');
  const { createRouteService } = require('../src/services/route.js');
  const { createDailyService } = require('../src/services/daily.js');
  const { createCallsService } = require('../src/services/calls.js');

  const noKeyAnxietyRe = /(?:剩余|还有|余|只剩|还剩)\s*\d+\s*(?:天|日|片|粒|盒|瓶|袋|支)|断药|库存|余药\s*\d+|\d+\s*(?:天|日)内(?:用完|吃完|断药)|倒计时|\d+\s*(?:片|粒|盒)\s*(?:库存|剩余|余量)/;

  function makeOfflineEngine() {
    const fam = deps.store.seedState().families[0];
    const localStore = { state: { families: [fam], hospital: deps.store.seedState().hospital, eventLog: [] }, makeId: makeIdForV3, persist() {} };
    const localSse = { publish() { return { data: {} }; } };
    const loc = createLocationService({ store: localStore, sse: localSse, geofence: deps.geofence });
    const routeSvc = createRouteService({ store: localStore, location: loc });
    const dailySvc = createDailyService({ store: localStore, sse: localSse, state: { todos: () => [], requests: () => [] }, llm: createLlmAdapter({ env: {} }), location: loc, routeService: routeSvc });
    const callsSvc = createCallsService({ store: localStore, sse: localSse, audio: { get: () => ({}) }, daily: dailySvc, traces: null, routeService: routeSvc });
    const engine = createAnbanEngine({
      store: localStore, sse: localSse, state: { requests: () => [] },
      daily: dailySvc, calls: callsSvc, location: loc, routeService: routeSvc,
      llm: createLlmAdapter({ env: {} }), audio: { get: () => ({}) }, traces: null, security,
    });
    return { engine, fam };
  }

  function assertElderZeroLeak(res) {
    assert.equal(res.engineMode, 'local_fallback');
    assert.equal(res.nluMode, 'domain_nlu');
    assert.doesNotMatch(res.receiptText, security.PROHIBITED_MEDICAL_RE);
    assert.doesNotMatch(res.ttsText, security.PROHIBITED_MEDICAL_RE);
    assert.doesNotMatch(res.receiptText, noKeyAnxietyRe);
    assert.doesNotMatch(res.ttsText, noKeyAnxietyRe);
    v5AssertDecisionTrace(res.decisionTrace);
    for (const st of res.decisionTrace) {
      assert.doesNotMatch(st.detail, noKeyAnxietyRe);
    }
  }

  const { engine, fam } = makeOfflineEngine();
  const elderCtx = { kind: 'elder', elderId: fam.elder.id };
  const famCtx = { kind: 'member', memberId: 'mem_demo_admin' };

  // 1) 老人大白话配药 + 时间归一化 + 就近匹配
  const s1 = await engine.handleCommand(fam, elderCtx, { text: '吃血压的那个药快见底了，明早想找个近点的地方开两盒' });
  assertElderZeroLeak(s1);
  assert.equal(s1.timeHint, '明天上午');
  assert.ok(s1.proposalId);
  const p1 = fam.proposals.find((p) => p.id === s1.proposalId);
  assert.equal(p1.payload.drugName, '氨氯地平片');
  assert.ok(p1.payload.hospital.includes('旺庄'));

  // 2) 语音同音错字纠偏（安陆地平 + 忘庄）
  const s2 = await engine.handleCommand(fam, elderCtx, { text: '安陆地平快没了，想去忘庄那边看看' });
  assertElderZeroLeak(s2);
  assert.ok(s2.proposalId);
  const p2 = fam.proposals.find((p) => p.id === s2.proposalId);
  assert.equal(p2.payload.drugName, '氨氯地平片');
  assert.ok(p2.payload.hospital.includes('旺庄'));
  assert.match(s2.decisionTrace[1].detail, /同音|模糊/);

  // 3) 否定改口 + 复合句（排除全科医学，换江溪挂心内科 + 顺便看路线）
  const s3 = await engine.handleCommand(fam, famCtx, { text: '别挂全科了，帮我换江溪那家挂个心内科，顺便看看怎么走' });
  assert.equal(s3.engineMode, 'local_fallback');
  assert.equal(s3.nluMode, 'domain_nlu');
  assert.ok(s3.proposal);
  assert.ok(s3.proposal.payload.hospital.includes('江溪'));
  assert.equal(s3.proposal.payload.department, '心内科');
  assert.equal(s3.proposal.payload.floor, '3楼');
  assert.match(s3.decisionTrace[1].detail, /排除科室=全科医学/);
  assert.match(s3.decisionTrace[1].detail, /复合意图/);
  assert.match(s3.receiptText, /全科医学/);
  assert.match(s3.receiptText, /江溪/);
  assert.match(s3.receiptText, /心内科/);
  assert.ok(s3.actions.some((a) => a.type === 'open_booking'));
  assert.ok(s3.actions.some((a) => a.type === 'open_route'));
  assert.doesNotMatch(JSON.stringify(s3), security.PROHIBITED_MEDICAL_RE);

  // 4) 仅问路/AR 口语消歧
  const s4 = await engine.handleCommand(fam, elderCtx, { text: '去医院的路线我又忘了，带我走一遍' });
  assertElderZeroLeak(s4);
  assert.equal(s4.directAction, 'open_route');
  assert.equal(s4.proposalId, null);

  // 5) 呼叫家人/亲属匹配
  const s5 = await engine.handleCommand(fam, elderCtx, { text: '帮我给闺女打个电话' });
  assertElderZeroLeak(s5);
  assert.equal(s5.directAction, 'open_call');
  assert.match(s5.receiptText, /小王/);
  assert.ok(s5.proposalId);

  // 6) 急症口语最高优先级（覆盖 intentHint）且 0 违禁词
  const s6 = await engine.handleCommand(fam, elderCtx, { text: '突然胸口闷得慌，有点喘不上气', intentHint: 'product_guide' });
  assertElderZeroLeak(s6);
  assert.equal(s6.directAction, 'open_call');
  assert.match(s6.receiptText, /120/);
  assert.match(s6.decisionTrace[1].detail, /intent=emergency/);

  // 7) 化验单与拍药盒口语
  const s7a = await engine.handleCommand(fam, famCtx, { text: '刚拿了化验单，帮我看看哪几项偏高' });
  assert.equal(s7a.nluMode, 'domain_nlu');
  assert.ok(s7a.actions.some((a) => a.type === 'open_exams'));
  assert.doesNotMatch(JSON.stringify(s7a), security.PROHIBITED_MEDICAL_RE);
  const s7b = await engine.handleCommand(fam, famCtx, { text: '帮我拍药盒识药' });
  assert.ok(s7b.actions.some((a) => a.type === 'open_meds_ocr'));

  // 8) 批复同步老人端回执零天数与库存泄漏
  const approved = engine.approveProposal(fam, famCtx, s3.proposal.id, {});
  assert.doesNotMatch(approved.elderReceiptText, security.PROHIBITED_MEDICAL_RE);
  assert.doesNotMatch(approved.elderReceiptText, noKeyAnxietyRe);
});

test('V5.1 full-repo redline scan：0违禁医疗词、0旧中文品牌、0外链CDN、0外部AI开发工具名', () => {
  const roots = ['src', 'public', 'scripts', 'server.js', 'tests', 'README.md', 'docs', '.trae/rules/project_rules.md', '.env.example'];
  const oldChineseBrandRe = new RegExp('\\u8c46\\u5305');
  const aiToolRe = new RegExp([
    'TR' + 'AE', 'Qo' + 'der', 'qod' + 'er', 'Clau' + 'de', 'Cur' + 'sor',
    'Copi' + 'lot', 'Wind' + 'surf', 'Cod' + 'ex', 'Chat' + 'GPT',
    'Antigra' + 'vity', 'Deep' + 'Seek', 'deep' + 'seek', 'Open' + 'AI', 'Anthro' + 'pic',
  ].join('|'));
  const files = [];
  function walk(target) {
    if (!fs.existsSync(target)) return;
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(target)) walk(path.join(target, child));
    } else if (/\.(?:js|mjs|json|html|css|md|webmanifest)$/.test(target) || path.basename(target) === '.env.example') {
      files.push(target);
    }
  }
  for (const root of roots) walk(path.join(process.cwd(), root));
  assert.ok(files.some((f) => path.basename(f) === '.env.example'), 'redline scan must include .env.example');

  const medHits = [];
  const brandHits = [];
  const toolHits = [];
  const cdnHits = [];
  for (const file of files) {
    const rel = path.relative(process.cwd(), file).replace(/\\/g, '/');
    const text = fs.readFileSync(file, 'utf8');
    if (security.PROHIBITED_MEDICAL_RE.test(text)) medHits.push(rel);
    if (oldChineseBrandRe.test(text)) brandHits.push(rel);
    if (aiToolRe.test(text) && rel !== 'docs/AGENT_EVAL.md') toolHits.push(rel);
    if (rel.startsWith('public/') && /\.(?:html|css|js|svg)$/.test(rel)) {
      const urls = text.match(/https?:\/\/[^\s"'<>)]+/g) || [];
      const badUrls = urls.filter((u) => !/^http:\/\/www\.w3\.org\/2000\/svg$/.test(u) && !/^http:\/\/192\.168\./.test(u));
      if (badUrls.length) cdnHits.push(`${rel}: ${badUrls.join(',')}`);
    }
  }
  assert.deepEqual(medHits, [], `医疗违禁词: ${medHits.join(', ')}`);
  assert.deepEqual(brandHits, [], `旧中文品牌: ${brandHits.join(', ')}`);
  assert.deepEqual(toolHits, [], `外部开发工具/AI助手名: ${toolHits.join(', ')}`);
  assert.deepEqual(cdnHits, [], `public 外链 CDN: ${cdnHits.join(', ')}`);
});

/* ---------------- V5.3：双端提醒防漏与确认回执闭环 ---------------- */

test('V5.3 notices：离线入队、上线补拉脱敏、确认回执SSE、幂等与reset清空', async t => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const v53AnxietyRe = /(?:剩余|还有|余|只剩|还剩|剩)\s*\d+\s*(?:天|日|片|粒|盒|瓶|袋|支)|断药|库存|余药\s*\d+|\d+\s*(?:天|日)内(?:用完|吃完|断药)|倒计时|\d+\s*(?:片|粒|盒)\s*(?:库存|剩余|余量)/;

  // 1) 在线状态感知：初始离线
  assert.equal(deps.sse.isRoleOnline('fam_demo_001', 'elder'), false);
  const familyAdmin = d1Connect(t, D1_SSE_CONTEXTS[0]);
  const otherFamily = d1Connect(t, D1_SSE_CONTEXTS[3]);
  assert.equal(deps.sse.isRoleOnline('fam_demo_001', 'family'), true);
  assert.equal(deps.sse.isRoleOnline('fam_demo_001', 'elder'), false);

  // 2) 离线批复复诊 -> elderDelivery.elderOnline=false, suggestCall=true
  const propList = await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN });
  const propId = propList.proposals[0].id;
  const approved = await d1Json(`/api/anban/proposals/${propId}/approve`, {
    method: 'POST', token: ADMIN_TOKEN, body: {},
  });
  assert.ok(approved.elderDelivery);
  assert.ok(approved.elderDelivery.noticeId);
  assert.equal(approved.elderDelivery.elderOnline, false);
  assert.equal(approved.elderDelivery.status, 'pending');
  assert.equal(approved.elderDelivery.suggestCall, true);

  // 3) 离线手动提醒吃药 + 用药核对确认（携带违禁词与剩余天数测试 GuardNode 脱敏）
  const badNote = '\u5b58\u5728\u98ce\u9669\u5e76\u4e14\u5269 6 \u5929\u836f';
  const reminded = await d1Json('/api/anban/notices/remind', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: { kind: 'med_remind', drugName: '氨氯地平片', targetId: 'med_demo_001', note: badNote },
  });
  assert.equal(reminded.elderOnline, false);
  assert.equal(reminded.suggestCall, true);
  assert.equal(reminded.notice.status, 'pending');
  assert.equal(reminded.notice.elderOnlineAtSend, false);
  assert.doesNotMatch(JSON.stringify(reminded.notice), security.PROHIBITED_MEDICAL_RE);
  assert.doesNotMatch(reminded.notice.text, v53AnxietyRe);
  assert.doesNotMatch(reminded.notice.ttsText, v53AnxietyRe);

  const confirmedNotice = await d1Json('/api/anban/notices/remind', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: { kind: 'med_confirmed', drugName: '二甲双胍片', targetId: 'med_demo_002', note: '剩 3 天药' },
  });
  assert.equal(confirmedNotice.elderOnline, false);
  assert.equal(confirmedNotice.suggestCall, true);
  assert.doesNotMatch(confirmedNotice.notice.text, v53AnxietyRe);
  assert.doesNotMatch(confirmedNotice.notice.ttsText, v53AnxietyRe);

  // 4) 老人随后上线：isRoleOnline=true，补拉 /pending 与 snapshot 拿到脱敏未读提醒
  const lastSeqBeforeElder = deps.sse.seq;
  const elderConnRes = fakeRes();
  const elderConnId = deps.sse.connect(elderConnRes, D1_SSE_CONTEXTS[2]);
  t.after(() => deps.sse.disconnect(elderConnId));
  assert.equal(deps.sse.isRoleOnline('fam_demo_001', 'elder'), true);
  assert.equal(deps.sse.isRoleOnline('fam_demo_002', 'elder'), false);

  const pendingElder = await d1Json('/api/anban/notices/pending', { token: ELDER_TOKEN });
  assert.equal(pendingElder.items.length, 3);
  for (const item of pendingElder.items) {
    assert.equal(Object.hasOwn(item, 'elderOnlineAtSend'), false);
    assert.equal(Object.hasOwn(item, 'householdId'), false);
    assert.doesNotMatch(JSON.stringify(item), security.PROHIBITED_MEDICAL_RE);
    assert.doesNotMatch(item.title, v53AnxietyRe);
    assert.doesNotMatch(item.text, v53AnxietyRe);
    assert.doesNotMatch(item.ttsText, v53AnxietyRe);
  }
  const elderSnap = await d1Json('/api/state/snapshot', { token: ELDER_TOKEN });
  assert.equal(elderSnap.pendingElderNotices.length, 3);
  const famSnap = await d1Json('/api/state/snapshot', { token: ADMIN_TOKEN });
  assert.equal(famSnap.elderOnline, true);
  assert.equal(famSnap.recentElderNotices.length, 3);
  const famToday = await d1Json('/api/today', { token: ADMIN_TOKEN });
  assert.equal(famToday.elderOnline, true);
  assert.equal(famToday.recentElderNotices.length, 3);

  // 5) 老人点击确认 ack（含幂等重复调用），家属端实时收到 todo.updated resource='elder_notice'
  const ack1 = await d1Json(`/api/anban/notices/${reminded.notice.id}/ack`, {
    method: 'POST', token: ELDER_TOKEN, body: { ackLabel: '已吃药，告诉家人' },
  });
  assert.equal(ack1.replayed, false);
  assert.equal(ack1.notice.status, 'acked');
  assert.ok(ack1.notice.ackedAt);
  assert.equal(ack1.notice.ackLabel, '已吃药，告诉家人');

  const ack2 = await d1Json(`/api/anban/notices/${reminded.notice.id}/ack`, {
    method: 'POST', token: ELDER_TOKEN, body: {},
  });
  assert.equal(ack2.replayed, true);
  assert.equal(ack2.notice.ackedAt, ack1.notice.ackedAt);

  const famAckEvents = d1Events(familyAdmin.frames).filter(
    e => e.type === 'todo.updated' && e.data?.resource === 'elder_notice' && e.data?.action === 'acked' && e.data?.noticeId === reminded.notice.id,
  );
  assert.equal(famAckEvents.length, 1);
  assert.equal(famAckEvents[0].audience, 'family');
  assert.equal(famAckEvents[0].data.kind, 'med_remind');
  assert.equal(famAckEvents[0].data.ackedAt, ack1.notice.ackedAt);
  assert.equal(d1Events(elderConnRes.frames).filter(e => e.data?.resource === 'elder_notice').length, 0);
  assert.equal(d1Events(otherFamily.frames).filter(e => e.data?.resource === 'elder_notice').length, 0);

  // 6) 已 ack 提醒不会在 Last-Event-ID 补发中重复推送给老人端
  const replayElder = fakeRes();
  const replayElderConnId = deps.sse.connect(replayElder, { ...D1_SSE_CONTEXTS[2], lastEventId: String(lastSeqBeforeElder) });
  t.after(() => deps.sse.disconnect(replayElderConnId));
  assert.equal(
    d1Events(replayElder.frames).filter(e => e.type === 'reminder.banner' && e.data?.noticeId === reminded.notice.id).length,
    0,
  );
  assert.ok(deps.store.state.eventLog.every(e => D1_EVENT_TYPES.has(e.type)));

  // 7) 断开所有老人 SSE 后在线感知恢复 false；reset 清空 elderNotices
  deps.sse.disconnect(replayElderConnId);
  deps.sse.disconnect(elderConnId);
  assert.equal(deps.sse.isRoleOnline('fam_demo_001', 'elder'), false);
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  assert.deepEqual(deps.auth.findFamily('fam_demo_001').elderNotices, []);
});

test('V5.3 notices security：401/403/404/400/405 权限与白名单边界', async () => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });

  // 未鉴权 401
  await d1Json('/api/anban/notices/remind', { method: 'POST', token: null, body: { kind: 'med_remind' }, status: 401, code: 'SESSION_REQUIRED' });
  await d1Json('/api/anban/notices/pending', { token: null, status: 401, code: 'SESSION_REQUIRED' });
  await d1Json('/api/anban/notices/ntc_missing/ack', { method: 'POST', token: null, body: {}, status: 401, code: 'SESSION_REQUIRED' });

  // 方法不允许 405
  await d1Json('/api/anban/notices/remind', { method: 'GET', token: ADMIN_TOKEN, status: 405, code: 'METHOD_NOT_ALLOWED' });
  await d1Json('/api/anban/notices/pending', { method: 'POST', token: ADMIN_TOKEN, body: {}, status: 405, code: 'METHOD_NOT_ALLOWED' });

  // 老人调 /remind -> 403
  await d1Json('/api/anban/notices/remind', {
    method: 'POST', token: ELDER_TOKEN,
    body: { kind: 'med_remind', drugName: '氨氯地平片' },
    status: 403, code: 'NOT_AUTHORIZED',
  });

  // 未知字段或非法 kind -> 400
  for (const body of [
    {},
    { kind: 'booking_sync', drugName: '氨氯地平片' },
    { kind: 'med_remind', extra: true },
    { kind: 'med_remind', targetId: 'invalid id!' },
  ]) {
    await d1Json('/api/anban/notices/remind', {
      method: 'POST', token: ADMIN_TOKEN, body,
      status: 400, code: 'VALIDATION_ERROR',
    });
  }

  const created = await d1Json('/api/anban/notices/remind', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: { kind: 'med_remind', drugName: '氨氯地平片', targetId: 'med_demo_001' },
  });

  // 家属调 /ack -> 403
  await d1Json(`/api/anban/notices/${created.notice.id}/ack`, {
    method: 'POST', token: ADMIN_TOKEN, body: {}, status: 403, code: 'NOT_AUTHORIZED',
  });
  // 跨家庭老人调 /ack -> 404
  await d1Json(`/api/anban/notices/${created.notice.id}/ack`, {
    method: 'POST', token: 'demo-elder-002', body: {}, status: 404, code: 'NOT_FOUND',
  });
  // 不存在 ID -> 404
  await d1Json('/api/anban/notices/ntc_missing/ack', {
    method: 'POST', token: ELDER_TOKEN, body: {}, status: 404, code: 'NOT_FOUND',
  });
  // ack 未知字段 -> 400
  await d1Json(`/api/anban/notices/${created.notice.id}/ack`, {
    method: 'POST', token: ELDER_TOKEN, body: { status: 'acked' }, status: 400, code: 'VALIDATION_ERROR',
  });
});

/* ---------------- V6.0 R1：复诊去重、回执状态机、幂等与全局紧急呼叫 ---------------- */

test('V6 R1 dedup & priority：同一复诊与余量提醒合并计1件、evidenceText准确、按紧急>主动>待跟进排序', async t => {
  d1Freeze(t, Date.parse('2032-03-01T04:00:00.000Z'));
  await d1Json('/api/demo/reset', { method: 'POST', token: null });

  // 1) 正向：先系统余量提醒（氨氯地平片 6 天）→ 老人发起泛化复诊请求 → 仍为 1 件且含 evidenceText
  const init = await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN });
  assert.equal(init.proposals.length, 1);
  assert.equal(init.proposals[0].matterKey, 'followup:primary');
  assert.equal(init.proposals[0].evidenceText, '氨氯地平片预计还够 6 天');

  const cmd = await d1Json('/api/anban/command', {
    method: 'POST', token: ELDER_TOKEN,
    body: { text: '想去医院复诊开药', role: 'elder' },
  });
  assert.equal(cmd.proposalId, init.proposals[0].id);
  const afterMerge = await d1Json('/api/today', { token: ADMIN_TOKEN });
  assert.equal(afterMerge.pendingTodoCount, 1);
  assert.equal(afterMerge.anbanProposals.filter(p => p.status === 'pending_approval').length, 1);
  assert.equal(afterMerge.anbanProposals[0].origin, 'elder_request');
  assert.equal(afterMerge.anbanProposals[0].matterKey, 'followup:primary');
  assert.equal(afterMerge.anbanProposals[0].evidenceText, '氨氯地平片预计还够 6 天');

  // 2) 反向：reset 后先老人主动请求 → 再触发系统主动感知 → 仍只计 1 件不降级
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const cmdFirst = await d1Json('/api/anban/command', {
    method: 'POST', token: ELDER_TOKEN,
    body: { text: '我的降压药快没了，帮我安排复诊', role: 'elder' },
  });
  const afterProactive = await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN });
  const pendingBookings = afterProactive.proposals.filter(p => p.status === 'pending_approval');
  assert.equal(pendingBookings.length, 1);
  assert.equal(pendingBookings[0].id, cmdFirst.proposalId);
  assert.equal(pendingBookings[0].origin, 'elder_request');
  assert.equal(pendingBookings[0].matterKey, 'followup:primary');
  assert.equal(pendingBookings[0].evidenceText, '氨氯地平片预计还够 6 天');

  // 3) 多独立待办优先级：紧急呼叫 > 老人主动请求 > 待跟进提醒
  const otherDeptCmd = await d1Json('/api/anban/command', {
    method: 'POST', token: ADMIN_TOKEN,
    body: { text: '顺便安排去骨科看看', role: 'family' },
  });
  const urgentCmd = await d1Json('/api/anban/command', {
    method: 'POST', token: ELDER_TOKEN,
    body: { text: '突然胸口闷得慌，有点喘不上气', role: 'elder' },
  });
  const todayMulti = await d1Json('/api/today', { token: ADMIN_TOKEN });
  assert.equal(todayMulti.pendingTodoCount, 3);
  assert.equal(todayMulti.actionItems[0].id, urgentCmd.proposalId);
  assert.equal(todayMulti.actionItems[0].kind, 'urgent_proposal');
  assert.equal(todayMulti.anbanProposals[0].id, urgentCmd.proposalId);
  assert.equal(todayMulti.anbanProposals[1].id, cmdFirst.proposalId);
  assert.equal(todayMulti.anbanProposals[2].id, otherDeptCmd.proposal.id);
  assert.ok(todayMulti.globalEmergency);
  assert.equal(todayMulti.globalEmergency.callId, urgentCmd.proposalId);
});

test('V6 R1 receipt state machine：sent->delivered->seen->taken单向演进、旧提醒晚到不覆盖新提醒、无伪造已播报', async t => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const familyAdmin = d1Connect(t, D1_SSE_CONTEXTS[0]);

  // 1) 老人离线发送晨间吃药提醒 -> sent (deliveredAt: null)
  const morning = await d1Json('/api/anban/notices/remind', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: { kind: 'med_remind', drugName: '氨氯地平片', targetId: 'med_demo_001' },
  });
  assert.equal(morning.notice.receiptState, 'sent');
  assert.equal(morning.notice.deliveredAt, null);
  assert.equal(morning.notice.seenAt, null);
  assert.equal(morning.notice.takenAt, null);
  assert.equal(morning.notice.ackAction, null);

  // 2) 老人上线拉取 /pending -> delivered (deliveredAt 写入 + 推送 family delivered 事件)
  const elderConn = d1Connect(t, D1_SSE_CONTEXTS[2]);
  const pulled = await d1Json('/api/anban/notices/pending', { token: ELDER_TOKEN });
  assert.equal(pulled.items.length, 1);
  assert.equal(pulled.items[0].receiptState, 'delivered');
  assert.ok(pulled.items[0].deliveredAt);
  assert.equal(pulled.items[0].seenAt, null);
  assert.equal(pulled.items[0].takenAt, null);

  const deliveredEvt = d1Events(familyAdmin.frames).find(
    e => e.type === 'todo.updated' && e.data?.resource === 'elder_notice' && e.data?.action === 'delivered',
  );
  assert.ok(deliveredEvt);
  assert.ok(deliveredEvt.data.noticeIds.includes(morning.notice.id));

  // 3) 老人点「先知道了」(action: 'seen') -> 仅标记 seenAt，绝不标记 takenAt
  const seenRes = await d1Json(`/api/anban/notices/${morning.notice.id}/ack`, {
    method: 'POST', token: ELDER_TOKEN,
    body: { action: 'seen', ackLabel: '先知道了' },
  });
  assert.equal(seenRes.replayed, false);
  assert.equal(seenRes.notice.receiptState, 'seen');
  assert.equal(seenRes.notice.ackAction, 'seen');
  assert.ok(seenRes.notice.seenAt);
  assert.equal(seenRes.notice.takenAt, null);

  // 4) 同一条提醒后续补点「已吃药，告诉家人」(action: 'taken') -> 单向升级为 taken
  const takenRes = await d1Json(`/api/anban/notices/${morning.notice.id}/ack`, {
    method: 'POST', token: ELDER_TOKEN,
    body: { action: 'taken', ackLabel: '已吃药，告诉家人' },
  });
  assert.equal(takenRes.replayed, false);
  assert.equal(takenRes.notice.receiptState, 'taken');
  assert.equal(takenRes.notice.ackAction, 'taken');
  assert.equal(takenRes.notice.seenAt, seenRes.notice.seenAt);
  assert.ok(takenRes.notice.takenAt);

  // 5) 晚到旧 action: 'seen' 绝不降级已 taken 的条目
  const downgrade = await d1Json(`/api/anban/notices/${morning.notice.id}/ack`, {
    method: 'POST', token: ELDER_TOKEN,
    body: { action: 'seen', ackLabel: '先知道了' },
  });
  assert.equal(downgrade.replayed, true);
  assert.equal(downgrade.notice.receiptState, 'taken');
  assert.equal(downgrade.notice.takenAt, takenRes.notice.takenAt);

  // 6) 独立记录：早间未吃提醒 vs 午间已吃提醒，早间晚到 seen 绝不覆盖午间 latestMedNotices
  await new Promise(resolve => setTimeout(resolve, 15));
  const morning2 = await d1Json('/api/anban/notices/remind', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: { kind: 'med_remind', drugName: '二甲双胍片', targetId: 'med_demo_002' },
  });
  await new Promise(resolve => setTimeout(resolve, 15));
  const noon2 = await d1Json('/api/anban/notices/remind', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: { kind: 'med_remind', drugName: '二甲双胍片', targetId: 'med_demo_002' },
  });
  await d1Json(`/api/anban/notices/${noon2.notice.id}/ack`, {
    method: 'POST', token: ELDER_TOKEN,
    body: { action: 'taken', ackLabel: '已吃药，告诉家人' },
  });
  await d1Json(`/api/anban/notices/${morning2.notice.id}/ack`, {
    method: 'POST', token: ELDER_TOKEN,
    body: { action: 'seen', ackLabel: '先知道了' },
  });
  const familyState = await d1Json('/api/today', { token: ADMIN_TOKEN });
  assert.equal(familyState.latestMedNotices.med_demo_002.id, noon2.notice.id);
  assert.equal(familyState.latestMedNotices.med_demo_002.receiptState, 'taken');
  assert.equal(familyState.latestMedNotices.med_demo_002.ackAction, 'taken');
  assert.doesNotMatch(JSON.stringify(familyState.recentElderNotices), /已播报/);
  assert.ok(deps.store.state.eventLog.every(e => D1_EVENT_TYPES.has(e.type)));
  assert.equal(d1Events(elderConn.frames).filter(e => e.data?.resource === 'elder_notice').length, 0);
});

test('V6 R1 idempotency & globalEmergency：复诊批复与预约幂等防重、跨页紧急呼叫带callId并可消除', async t => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const elderStream = d1Connect(t, D1_SSE_CONTEXTS[2]);
  const prop = (await d1Json('/api/anban/proposals', { token: ADMIN_TOKEN })).proposals[0];
  const visitsBefore = deps.auth.findFamily('fam_demo_001').visits.length;

  // 1) 并发 5 次批复同一复诊提案 -> 仅 1 次实际执行、4 次 replayed，只产生 1 条 visit 与 1 条老人 banner
  const results = await Promise.all(
    Array.from({ length: 5 }, () => d1Json(`/api/anban/proposals/${prop.id}/approve`, {
      method: 'POST', token: ADMIN_TOKEN, body: {},
    })),
  );
  assert.equal(results.filter(r => r.replayed === false).length, 1);
  assert.equal(results.filter(r => r.replayed === true).length, 4);
  const firstBookingId = results[0].booking.id;
  assert.ok(results.every(r => r.booking.id === firstBookingId));
  assert.equal(deps.auth.findFamily('fam_demo_001').visits.length, visitsBefore + 1);
  assert.equal(
    d1Events(elderStream.frames).filter(e => e.type === 'reminder.banner' && e.data?.proposalId === prop.id).length,
    1,
  );

  // 2) POST /api/bookings 幂等键防重放与异体冲突 409
  const bookingBody = {
    hospitalName: '演示医院（无锡新吴示范院区）',
    dept: '全科医学',
    floor: '1楼',
    appointmentAt: d1At(4 * D1_DAY),
    visitType: 'followup',
  };
  const b1 = await d1Json('/api/bookings', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    headers: { 'idempotency-key': 'bkg-idem-r1-1' },
    body: bookingBody,
  });
  const b2 = await d1Json('/api/bookings', {
    method: 'POST', token: ADMIN_TOKEN, status: 200,
    headers: { 'idempotency-key': 'bkg-idem-r1-1' },
    body: bookingBody,
  });
  assert.equal(b2.replayed, true);
  assert.equal(b2.booking.id, b1.booking.id);
  await d1Json('/api/bookings', {
    method: 'POST', token: ADMIN_TOKEN, status: 409, code: 'IDEMPOTENCY_CONFLICT',
    headers: { 'idempotency-key': 'bkg-idem-r1-1' },
    body: { ...bookingBody, dept: '心内科' },
  });

  // 3) 老人发起呼叫 -> today & snapshot 均带唯一 callId 的 globalEmergency，处理后消除
  const { call } = await d1Json('/api/calls', {
    method: 'POST', token: ELDER_TOKEN, status: 201, body: { triggerButton: 'call_3tap' },
  });
  const todayEm = await d1Json('/api/today', { token: ADMIN_TOKEN });
  const snapEm = await d1Json('/api/state/snapshot', { token: ADMIN_TOKEN });
  assert.equal(todayEm.globalEmergency.callId, call.id);
  assert.equal(todayEm.globalEmergency.kind, 'call');
  assert.equal(todayEm.globalEmergency.status, 'ringing');
  assert.deepEqual(snapEm.globalEmergency, todayEm.globalEmergency);

  await d1Json(`/api/calls/${call.id}/answer`, { method: 'POST', token: ADMIN_TOKEN, body: {} });
  await d1Json(`/api/calls/${call.id}/cancel`, { method: 'POST', token: ADMIN_TOKEN, body: {} });
  const afterClear = await d1Json('/api/today', { token: ADMIN_TOKEN });
  assert.equal(afterClear.globalEmergency, null);
});

test('V6 R2 family UI & redline：顶栏去角标、单点离线提示、翡翠薄荷设计令牌、3列粉彩工具与收口校验', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'public/family/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(process.cwd(), 'public/family/family.css'), 'utf8');
  const radarJs = fs.readFileSync(path.join(process.cwd(), 'public/family/radar-panels.js'), 'utf8');
  const aiJs = fs.readFileSync(path.join(process.cwd(), 'public/family/ai-assistant.js'), 'utf8');

  // 顶栏精简与移除旧版深灰离线横幅
  assert.match(html, /name="theme-color" content="#FAF7F2"/);
  assert.doesNotMatch(html, /id="logOpen"|id="logCount"|id="offline"/);
  assert.match(html, /id="todayStatusHero"/);
  assert.match(html, /id="todayTodoSection"/);
  assert.match(html, /id="todayQuickTools"/);
  assert.match(html, /id="todayRecentSection"/);
  assert.match(html, /id="meSyncLogBox"/);

  // V6.0-R2 视觉令牌与动画无障碍
  for (const token of ['#FAF7F2', '#1FA667', '#39B67B', '#62CA98', '#FBF0D9', '#9A6318', '#FAF5EA', '#1F2A24', '#5E6E65', '#FDECEC', '#C93838', '#F0FAF4', '#F0F6FD', '#EEF8F7', 'prefers-reduced-motion']) {
    assert.ok(css.includes(token), `family.css 应包含 ${token}`);
  }

  // 首页五大模块、常用工具无「院内位置问路」、用药默认折叠、助手徽标
  for (const copy of ['健康小记 · 妈妈今日状态', '今天待办', '常用工具', '拍照识药核对', '报告指标解读', '随身就诊卡', '当前离线，保留上次数据 · 点击重试', '查看详情', '位置与路线']) {
    assert.ok(radarJs.includes(copy), `radar-panels.js 应包含 ${copy}`);
  }
  const toolsBlockMatch = radarJs.match(/function renderQuickTools\(\)[\s\S]*?\n  \}/);
  assert.ok(toolsBlockMatch, '应存在 renderQuickTools');
  assert.doesNotMatch(toolsBlockMatch[0], /院内位置问路/);
  assert.ok(aiJs.includes('挂对科·助手'));
  assert.match(css, /\.anban-fab\{[^}]*width:50px;height:50px/);
});

/* ---------------- V6.0 Final：自定义吃药时间 + 到点自动提醒 + 本地药库 ---------------- */

test('V6 Final schedule API：HH:MM校验去重排序、4时段上限、持久化、权限与reset复原', async () => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const initial = await d1Json('/api/today', { token: ADMIN_TOKEN });
  const aml = initial.meds.find(m => m.drugName === '氨氯地平片');
  const met = initial.meds.find(m => m.drugName === '二甲双胍片');
  const ato = initial.meds.find(m => m.drugName === '阿托伐他汀钙片');
  assert.deepEqual(aml.reminderTimes, ['08:00']);
  assert.equal(aml.autoRemindEnabled, true);
  assert.deepEqual(met.reminderTimes, ['08:00']);
  assert.equal(met.freqPerDay, 1);
  assert.deepEqual(ato.reminderTimes, ['21:00']);

  // 老人端 /api/elder/me 严禁透出多余字段或剩余天数
  const elderMe = await d1Json('/api/elder/me', { token: ELDER_TOKEN });
  for (const em of elderMe.todayMeds) {
    assert.deepEqual(Object.keys(em).sort(), [...D1_SAFE_MED_KEYS].sort());
  }

  // PATCH 合法时间：去重 + 升序排列 + 持久化重载
  const patched = await d1Json(`/api/meds/${met.id}/schedule`, {
    method: 'PATCH', token: ADMIN_TOKEN,
    body: { reminderTimes: ['20:00', '08:00', '12:30', '08:00'], autoRemindEnabled: true },
  });
  assert.deepEqual(patched.med.reminderTimes, ['08:00', '12:30', '20:00']);
  assert.equal(patched.med.autoRemindEnabled, true);

  assert.equal(deps.store.load(), true);
  const afterReload = await d1Json('/api/today', { token: ADMIN_TOKEN });
  assert.deepEqual(afterReload.meds.find(m => m.id === met.id).reminderTimes, ['08:00', '12:30', '20:00']);

  // 关闭开关持久化；清空时段自动视为关闭
  const disabled = await d1Json(`/api/meds/${met.id}/schedule`, {
    method: 'PATCH', token: ADMIN_TOKEN,
    body: { autoRemindEnabled: false },
  });
  assert.equal(disabled.med.autoRemindEnabled, false);
  const cleared = await d1Json(`/api/meds/${met.id}/schedule`, {
    method: 'PATCH', token: ADMIN_TOKEN,
    body: { reminderTimes: [], autoRemindEnabled: true },
  });
  assert.deepEqual(cleared.med.reminderTimes, []);
  assert.equal(cleared.med.autoRemindEnabled, false);

  // 非法时间格式、超过 4 个时段、空体与未知字段均返回 400
  for (const badBody of [
    {},
    { reminderTimes: ['24:00'] },
    { reminderTimes: ['8:00'] },
    { reminderTimes: ['12:60'] },
    { reminderTimes: ['not-a-time'] },
    { reminderTimes: '08:00' },
    { reminderTimes: ['07:00', '08:00', '12:00', '18:00', '21:00'] },
    { autoRemindEnabled: 'yes' },
    { reminderTimes: ['08:00'], extra: 1 },
  ]) {
    await d1Json(`/api/meds/${met.id}/schedule`, {
      method: 'PATCH', token: ADMIN_TOKEN, body: badBody, status: 400, code: 'VALIDATION_ERROR',
    });
  }

  // 权限与跨户隔离
  await d1Json(`/api/meds/${met.id}/schedule`, {
    method: 'PATCH', token: ELDER_TOKEN, body: { reminderTimes: ['08:00'] }, status: 403, code: 'NOT_AUTHORIZED',
  });
  await d1Json(`/api/meds/${met.id}/schedule`, {
    method: 'PATCH', token: D1_OTHER_TOKEN, body: { reminderTimes: ['08:00'] }, status: 404, code: 'NOT_FOUND',
  });
  await d1Json(`/api/meds/${met.id}/schedule`, {
    method: 'PATCH', token: null, body: { reminderTimes: ['08:00'] }, status: 401, code: 'SESSION_REQUIRED',
  });

  // POST /api/meds 同步支持 reminderTimes & autoRemindEnabled
  const created = await d1Json('/api/meds', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: d1Med({ drugName: '缬沙坦胶囊', reminderTimes: ['21:30', '07:30', '07:30'], autoRemindEnabled: true }),
  });
  assert.deepEqual(created.med.reminderTimes, ['07:30', '21:30']);
  assert.equal(created.med.autoRemindEnabled, true);

  // reset 后恢复默认种子时段
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const restored = await d1Json('/api/today', { token: ADMIN_TOKEN });
  assert.deepEqual(restored.meds.find(m => m.drugName === '二甲双胍片').reminderTimes, ['08:00']);
  assert.equal(restored.meds.find(m => m.drugName === '二甲双胍片').freqPerDay, 1);
  assert.equal(restored.meds.find(m => m.drugName === '二甲双胍片').autoRemindEnabled, true);
});

test('V6 Final scheduled dispatch：同槽位幂等防重、已服药不再重发、轮询命中与严格9类SSE', async t => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const familyAdmin = d1Connect(t, D1_SSE_CONTEXTS[0]);
  const elderStream = d1Connect(t, D1_SSE_CONTEXTS[2]);
  const otherFamily = d1Connect(t, D1_SSE_CONTEXTS[3]);

  // 1) 同源演示触发接口：第一次 201 发送带 scheduledSlot 的通知与 SSE
  const first = await d1Json('/api/meds/med_demo_002/trigger-scheduled', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: { slotTime: '08:00' },
  });
  assert.equal(first.skipped, false);
  assert.equal(first.replayed, false);
  assert.equal(first.triggerSource, 'scheduled');
  assert.equal(first.scheduledSlot, '08:00');
  assert.equal(first.notice.title, '08:00 到点吃药啦');
  assert.equal(first.notice.triggerSource, 'scheduled');
  assert.equal(first.notice.scheduledSlot, '08:00');
  assert.doesNotMatch(first.notice.text, security.PROHIBITED_MEDICAL_RE);
  assert.doesNotMatch(first.notice.text, V5_ELDER_ANXIETY_RE);

  // 验证老人端收到 reminder.banner、家属端收到 todo.updated、跨户零泄露、锁死 9 类 SSE 事件
  const elderBanners = d1Events(elderStream.frames).filter(e => e.type === 'reminder.banner' && e.data?.noticeId === first.notice.id);
  assert.equal(elderBanners.length, 1);
  assert.equal(elderBanners[0].data.triggerSource, 'scheduled');
  assert.equal(elderBanners[0].data.scheduledSlot, '08:00');
  assert.equal(elderBanners[0].data.title, '08:00 到点吃药啦');
  assert.ok(d1Events(familyAdmin.frames).some(e => e.type === 'todo.updated' && e.data?.resource === 'elder_notice' && e.data?.noticeId === first.notice.id));
  assert.equal(d1Events(otherFamily.frames).filter(e => e.data?.resource === 'elder_notice').length, 0);
  assert.ok(deps.store.state.eventLog.every(e => D1_EVENT_TYPES.has(e.type)));

  // 2) 同天同药同时段重复触发 -> skipped already_dispatched，不重发
  const dup = await d1Json('/api/meds/med_demo_002/trigger-scheduled', {
    method: 'POST', token: ADMIN_TOKEN, status: 200,
    body: { slotTime: '08:00' },
  });
  assert.equal(dup.skipped, true);
  assert.equal(dup.replayed, true);
  assert.equal(dup.reason, 'already_dispatched');
  assert.equal(d1Events(elderStream.frames).filter(e => e.type === 'reminder.banner' && e.data?.scheduledSlot === '08:00').length, 1);

  // 3) 若该药品今日该时段已有 taken 回执（即便清除派发索引）-> skipped already_taken
  await d1Json(`/api/anban/notices/${first.notice.id}/ack`, {
    method: 'POST', token: ELDER_TOKEN,
    body: { action: 'taken', ackLabel: '已吃药，告诉家人' },
  });
  const fam = deps.auth.findFamily('fam_demo_001');
  fam.scheduledMedDispatches = {};
  const afterTaken = await d1Json('/api/meds/med_demo_002/trigger-scheduled', {
    method: 'POST', token: ADMIN_TOKEN, status: 200,
    body: { slotTime: '08:00' },
  });
  assert.equal(afterTaken.skipped, true);
  assert.equal(afterTaken.reason, 'already_taken');

  // 4) 后台轮询 tickMedSchedule 固定 UTC+8 命中 18:30（UTC 10:30），且 UTC 18:30 不误触发
  const utc1830Ms = Date.UTC(2032, 4, 15, 18, 30, 0, 0); // 北京时间 2032-05-16 02:30
  const bj1830UtcMs = Date.UTC(2032, 4, 15, 10, 30, 0, 0); // 北京时间 2032-05-15 18:30
  await d1Json('/api/meds/med_demo_002/schedule', {
    method: 'PATCH', token: ADMIN_TOKEN,
    body: { reminderTimes: ['08:00', '18:30'], autoRemindEnabled: true },
  });
  await d1Json('/api/meds/med_demo_001/schedule', {
    method: 'PATCH', token: ADMIN_TOKEN,
    body: { reminderTimes: ['18:30'], autoRemindEnabled: false },
  });
  deps.scheduler.tickMedSchedule(utc1830Ms);
  const noticesAfterWrongTz = (await d1Json('/api/today', { token: ADMIN_TOKEN })).recentElderNotices;
  assert.ok(!noticesAfterWrongTz.some(n => n.targetId === 'med_demo_002' && n.scheduledSlot === '18:30'));
  assert.ok(!fam.scheduledMedDispatches['fam_demo_001|med_demo_002|2032-05-15|18:30']);
  deps.scheduler.tickMedSchedule(bj1830UtcMs);
  const noticesAfterTick = (await d1Json('/api/today', { token: ADMIN_TOKEN })).recentElderNotices;
  assert.ok(noticesAfterTick.some(n => n.targetId === 'med_demo_002' && n.scheduledSlot === '18:30' && n.triggerSource === 'scheduled'));
  assert.ok(!noticesAfterTick.some(n => n.targetId === 'med_demo_001' && n.scheduledSlot === '18:30'));
  assert.ok(fam.scheduledMedDispatches['fam_demo_001|med_demo_002|2032-05-15|18:30']);

  // 5) 非法 slotTime 与越权校验 + 定时器可安全启停
  await d1Json('/api/meds/med_demo_002/trigger-scheduled', {
    method: 'POST', token: ADMIN_TOKEN, body: { slotTime: '99:99' }, status: 400, code: 'VALIDATION_ERROR',
  });
  await d1Json('/api/meds/med_demo_002/trigger-scheduled', {
    method: 'POST', token: ELDER_TOKEN, body: { slotTime: '12:00' }, status: 403, code: 'NOT_AUTHORIZED',
  });
  deps.scheduler.start();
  deps.scheduler.stop();
});

test('V6 Final drug-library：24-30种中性药库、四层匹配、去重过滤与合规红线', () => {
  const lib = require('../public/family/drug-library.js');
  assert.ok(Array.isArray(lib.entries));
  assert.ok(lib.entries.length >= 24 && lib.entries.length <= 30, `entries length=${lib.entries.length}`);

  for (const entry of lib.entries) {
    assert.ok(entry.name && entry.category && entry.pinyin && entry.initials && entry.form && entry.note);
    assert.ok(Array.isArray(entry.aliases) && entry.aliases.length > 0);
    assert.ok(Array.isArray(entry.typos) && entry.typos.length > 0);
    assert.match(entry.note, /请以实物药盒说明书及医嘱为准/);
    assert.doesNotMatch(JSON.stringify(entry), security.PROHIBITED_MEDICAL_RE);
  }

  const existingMeds = [
    { id: 'med_demo_001', drugName: '氨氯地平片', status: 'active' },
    { id: 'med_demo_002', drugName: '二甲双胍片', status: 'active' },
    { id: 'med_demo_003', drugName: '阿托伐他汀钙片', status: 'pending' },
  ];

  // 四层匹配：通用名、俗称、首字母/全拼、错字
  assert.equal(lib.matchExistingMeds(existingMeds, '氨氯地平')[0].drugName, '氨氯地平片');
  assert.equal(lib.matchExistingMeds(existingMeds, '降压')[0].drugName, '氨氯地平片');
  assert.equal(lib.matchExistingMeds(existingMeds, 'aldp')[0].drugName, '氨氯地平片');
  assert.equal(lib.matchExistingMeds(existingMeds, '安氯地平')[0].drugName, '氨氯地平片');
  assert.equal(lib.matchExistingMeds(existingMeds, '二甲双瓜')[0].drugName, '二甲双胍片');
  assert.equal(lib.matchExistingMeds(existingMeds, '阿托伐他丁')[0].drugName, '阿托伐他汀钙片');

  // 同类去重与未添加药匹配
  const hyHits = lib.matchDrugs('降压');
  assert.ok(hyHits.length >= 4);
  const hyUnadded = lib.filterUnadded(hyHits, existingMeds);
  assert.ok(hyUnadded.length >= 3);
  assert.ok(!hyUnadded.some(e => e.name === '氨氯地平片'));

  const xstExisting = lib.matchExistingMeds(existingMeds, 'xst');
  assert.equal(xstExisting.length, 0);
  const xstUnadded = lib.filterUnadded(lib.matchDrugs('xst'), existingMeds);
  assert.ok(xstUnadded.some(e => e.name === '缬沙坦胶囊'));

  assert.equal(lib.matchDrugs('zzzyyy').length, 0);
  assert.equal(lib.matchExistingMeds(existingMeds, 'zzzyyy').length, 0);
});

test('V6.0.1 regression：pending药品严禁到点提醒且跨天旧定时通知自动过期', async t => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const elderStream = d1Connect(t, D1_SSE_CONTEXTS[2]);
  const fam = deps.auth.findFamily('fam_demo_001');
  const med3 = fam.meds.find(m => m.id === 'med_demo_003');
  assert.ok(med3);
  assert.equal(med3.status, 'pending');
  assert.deepEqual(med3.reminderTimes, ['21:00']);
  assert.equal(med3.autoRemindEnabled, true);

  // 21:00 北京时间（13:00 UTC）定时轮询不得派发 pending 药提醒
  deps.scheduler.tickMedSchedule(Date.UTC(2026, 4, 15, 13, 0, 0, 0));
  assert.ok(!(fam.elderNotices || []).some(n => n.targetId === 'med_demo_003'));
  assert.equal(Object.keys(fam.scheduledMedDispatches || {}).filter(k => k.includes('med_demo_003')).length, 0);
  assert.equal(d1Events(elderStream.frames).filter(e => e.type === 'reminder.banner' && e.data?.targetId === 'med_demo_003').length, 0);

  // 模拟触发接口拦截 pending 药并返回明确错误码与提示
  for (const body of [{ slotTime: '21:00' }, {}]) {
    const err = await d1Json('/api/meds/med_demo_003/trigger-scheduled', {
      method: 'POST', token: ADMIN_TOKEN, body, status: 409, code: 'MED_NOT_ACTIVE',
    });
    assert.equal(err.message, '请先核对药盒生效后再触发到点提醒');
  }
  assert.ok(!(fam.elderNotices || []).some(n => n.targetId === 'med_demo_003'));
  assert.equal(d1Events(elderStream.frames).filter(e => e.type === 'reminder.banner' && e.data?.targetId === 'med_demo_003').length, 0);

  // 跨天旧定时通知自动过期且不标记 delivered，当天定时与旧手动通知保留
  const nowIso = new Date().toISOString();
  const twoDaysAgoIso = new Date(Date.now() - 2 * D1_DAY).toISOString();
  const staleSched = deps.store.createElderNotice(fam, {
    id: 'ntc_stale_sched', kind: 'med_remind', targetId: 'med_demo_001', drugName: '氨氯地平片',
    title: '08:00 到点吃药啦', text: '旧的定时提醒', ttsText: '旧的定时提醒',
    triggerSource: 'scheduled', scheduledSlot: '08:00', elderOnlineAtSend: false, createdAt: twoDaysAgoIso,
  });
  const todaySched = deps.store.createElderNotice(fam, {
    id: 'ntc_today_sched', kind: 'med_remind', targetId: 'med_demo_001', drugName: '氨氯地平片',
    title: '08:00 到点吃药啦', text: '今天的定时提醒', ttsText: '今天的定时提醒',
    triggerSource: 'scheduled', scheduledSlot: '08:00', elderOnlineAtSend: false, createdAt: nowIso,
  });
  const oldManual = deps.store.createElderNotice(fam, {
    id: 'ntc_old_manual', kind: 'med_remind', targetId: 'med_demo_002', drugName: '二甲双胍片',
    title: '该吃药啦', text: '旧的手动提醒', ttsText: '旧的手动提醒',
    triggerSource: 'manual', elderOnlineAtSend: false, createdAt: twoDaysAgoIso,
  });
  const pendingRes = await d1Json('/api/anban/notices/pending', { token: ELDER_TOKEN });
  const ids = pendingRes.items.map(n => n.id);
  assert.ok(!ids.includes(staleSched.id));
  assert.ok(ids.includes(todaySched.id));
  assert.ok(ids.includes(oldManual.id));
  const storedStale = fam.elderNotices.find(n => n.id === staleSched.id);
  assert.equal(storedStale.status, 'expired');
  assert.equal(storedStale.deliveredAt, null);

  // 北京时间跨零点边界校验（当前 UTC 仍为 2026-05-15 16:30，北京时间已跨到 2026-05-16 00:30）
  d1Freeze(t, Date.UTC(2026, 4, 15, 16, 30, 0, 0));
  deps.store.createElderNotice(fam, {
    id: 'ntc_bj_prev', kind: 'med_remind', targetId: 'med_demo_001', drugName: '氨氯地平片',
    title: '23:59 到点吃药啦', text: '前一天提醒', ttsText: '前一天提醒',
    triggerSource: 'scheduled', scheduledSlot: '23:59', elderOnlineAtSend: false, createdAt: '2026-05-15T15:59:00.000Z',
  });
  deps.store.createElderNotice(fam, {
    id: 'ntc_bj_curr', kind: 'med_remind', targetId: 'med_demo_001', drugName: '氨氯地平片',
    title: '00:01 到点吃药啦', text: '当天提醒', ttsText: '当天提醒',
    triggerSource: 'scheduled', scheduledSlot: '00:01', elderOnlineAtSend: false, createdAt: '2026-05-15T16:01:00.000Z',
  });
  const bjRes = await d1Json('/api/anban/notices/pending', { token: ELDER_TOKEN });
  const bjIds = bjRes.items.map(n => n.id);
  assert.equal(fam.elderNotices.find(n => n.id === 'ntc_bj_prev').status, 'expired');
  assert.equal(fam.elderNotices.find(n => n.id === 'ntc_bj_curr').status, 'pending');
  assert.ok(!bjIds.includes('ntc_bj_prev'));
  assert.ok(bjIds.includes('ntc_bj_curr'));
});

test('V6.0.1 regression：expired通知确认返回409且不误挡今天同槽位提醒', async t => {
  d1Freeze(t);
  const fam = deps.auth.findFamily('fam_demo_001');
  const stale = deps.store.createElderNotice(fam, {
    id: 'ntc_expired_ack', kind: 'med_remind', targetId: 'med_demo_001', drugName: '氨氯地平片',
    title: '08:00 到点吃药啦', text: '昨天的定时提醒', ttsText: '昨天的定时提醒',
    triggerSource: 'scheduled', scheduledSlot: '08:00', elderOnlineAtSend: false, createdAt: d1At(-D1_DAY),
  });

  let expiredSnapshot;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const err = await d1Json(`/api/anban/notices/${stale.id}/ack`, {
      method: 'POST', token: ELDER_TOKEN, status: 409, code: 'NOTICE_EXPIRED',
      body: { action: 'taken', ackLabel: '已吃药，告诉家人' },
    });
    assert.equal(err.message, '这条提醒已过期，不用再点了。');
    const stored = fam.elderNotices.find(n => n.id === stale.id);
    assert.equal(stored.status, 'expired');
    assert.equal(stored.takenAt, null);
    assert.equal(stored.ackedAt, null);
    if (attempt === 0) expiredSnapshot = structuredClone(stored);
    else assert.deepEqual(stored, expiredSnapshot);
  }

  const dispatch = await d1Json('/api/meds/med_demo_001/trigger-scheduled', {
    method: 'POST', token: ADMIN_TOKEN, status: 201, body: { slotTime: '08:00' },
  });
  assert.equal(dispatch.skipped, false);
  assert.equal(dispatch.scheduledSlot, '08:00');
  assert.equal(dispatch.notice.triggerSource, 'scheduled');
  assert.notEqual(dispatch.notice.id, stale.id);
});

test('V6.0.1 regression：重复POST /api/meds同名药返回409 DUPLICATE_MED、编辑自身不误报与软胶囊归一化一致', async () => {
  await d1Json('/api/demo/reset', { method: 'POST', token: null });
  const family = deps.auth.findFamily('fam_demo_001');
  assert.equal(family.meds.find(med => med.id === 'med_demo_001').status, 'active');
  const medCount = family.meds.length;
  await d1Json('/api/meds', {
    method: 'POST', token: ADMIN_TOKEN, status: 409, code: 'DUPLICATE_MED',
    body: { copyFromId: 'med_demo_001' },
  });
  assert.equal(family.meds.length, medCount);

  const lib = require('../public/family/drug-library.js');
  assert.equal(lib.stripSuffix('骨化三醇软胶囊'), '骨化三醇');

  // 精确与归一化重复均返回 409 DUPLICATE_MED
  for (const dupName of ['氨氯地平片', '氨氯地平', ' 二甲双胍缓释片 ', '阿托伐他汀钙片']) {
    const err = await d1Json('/api/meds', {
      method: 'POST', token: ADMIN_TOKEN, status: 409, code: 'DUPLICATE_MED',
      body: d1Med({ drugName: dupName }),
    });
    assert.equal(err.message, '该药品已在用药卡中，请直接编辑现有卡片');
  }

  // 软胶囊与胶囊/无后缀归一化查重一致
  const softCap = await d1Json('/api/meds', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: d1Med({ drugName: '骨化三醇软胶囊', form: '软胶囊' }),
  });
  assert.equal(softCap.med.drugName, '骨化三醇软胶囊');
  for (const dupSoft of ['骨化三醇胶囊', '骨化三醇']) {
    await d1Json('/api/meds', {
      method: 'POST', token: ADMIN_TOKEN, status: 409, code: 'DUPLICATE_MED',
      body: d1Med({ drugName: dupSoft }),
    });
  }

  // 编辑自身不误报 409（保持原名、仅改剂量或状态、去后缀改自身名）
  const edited1 = await d1Json('/api/meds', {
    method: 'POST', token: ADMIN_TOKEN, status: 200,
    body: { id: 'med_demo_001', drugName: '氨氯地平片', perDose: 2 },
  });
  assert.equal(edited1.med.perDose, 2);
  const edited2 = await d1Json('/api/meds', {
    method: 'POST', token: ADMIN_TOKEN, status: 200,
    body: { id: 'med_demo_001', drugName: '氨氯地平', perDose: 1 },
  });
  assert.equal(edited2.med.perDose, 1);
  const activated = await d1Json('/api/meds', {
    method: 'POST', token: ADMIN_TOKEN, status: 200,
    body: { id: 'med_demo_003', status: 'active' },
  });
  assert.equal(activated.med.status, 'active');

  // 编辑改名为另一张未停用药 -> 409 DUPLICATE_MED
  await d1Json('/api/meds', {
    method: 'POST', token: ADMIN_TOKEN, status: 409, code: 'DUPLICATE_MED',
    body: { id: 'med_demo_002', drugName: '氨氯地平片' },
  });

  // 停用后允许重新添加，且跨户不互相拦截
  await d1Json('/api/meds/edits', {
    method: 'POST', token: ADMIN_TOKEN, status: 200,
    body: { medEdits: [{ action: 'remove', id: 'med_demo_002' }] },
  });
  const readded = await d1Json('/api/meds', {
    method: 'POST', token: ADMIN_TOKEN, status: 201,
    body: d1Med({ drugName: '二甲双胍片' }),
  });
  assert.equal(readded.med.drugName, '二甲双胍片');
  const otherFamAdded = await d1Json('/api/meds', {
    method: 'POST', token: D1_OTHER_TOKEN, status: 201,
    body: d1Med({ drugName: '氨氯地平片' }),
  });
  assert.equal(otherFamAdded.med.drugName, '氨氯地平片');
});

