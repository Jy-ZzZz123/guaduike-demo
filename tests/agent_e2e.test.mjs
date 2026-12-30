import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { createHmac, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Runtime fixtures stay in os.tmpdir() so evaluation cannot overwrite project data.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const ADMIN = 'demo-member-admin';
const ELDER = 'demo-elder-001';
const MEMBER = 'demo-member-002';
const OTHER = 'demo-member-003';
const FAMILY = 'fam_demo_001';
const suiteStarted = performance.now();
const executionDate = new Date().toISOString();
const results = [];
const samples = [];
const endpointCoverage = new Set();
const contractEndpoints = [
  'GET /api/health', 'POST /api/demo/reset', 'GET /api/stream', 'GET /api/elder/me',
  'POST /api/requests', 'GET /api/requests', 'GET /api/state/snapshot', 'GET /api/family/members',
  'POST /api/family/members/:id/remove', 'POST /api/family/members/:id/restore',
  'GET /api/todos', 'POST /api/todos/:id/pin', 'POST /api/todos/:id/remind', 'POST /api/todos/:id/ack',
  'GET /api/exams', 'POST /api/exams', 'GET /api/visits', 'GET /api/location',
  'POST /api/location/share', 'POST /api/hospital/events', 'POST /api/agent/run',
];
function recordEndpoint(method, route) {
  const canonical = route.split('?')[0].replace(/\/api\/family\/members\/[^/]+\//, '/api/family/members/:id/').replace(/\/api\/todos\/[^/]+\//, '/api/todos/:id/');
  endpointCoverage.add(`${method} ${canonical}`);
}
const envKeys = ['LLM_API_BASE', 'LLM_API_KEY', 'LLM_MODEL', 'AGENT_ACK_TIMEOUT_MS', 'AGENT_REPORT_TIMEOUT_MS', 'HOSPITAL_SECRET', 'HTTPS_CERT', 'HTTPS_KEY'];

function restoreEnv(saved) {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function scenario(id, title, run) {
  const result = { id, title, status: 'not_run', elapsedMs: null, failedSections: [], measurements: {}, fastForward: [] };
  results.push(result);
  test(`${id} ${title}`, { concurrency: false, timeout: 45000 }, async () => {
    const started = performance.now();
    const saved = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    // Never inherit a real provider/key, HTTPS setup, or accelerated report window.
    for (const key of envKeys) delete process.env[key];
    process.env.AGENT_ACK_TIMEOUT_MS = '60';
    const cleanup = [];
    const failures = [];
    const ctx = {
      id, result, cleanup,
      async section(name, fn) {
        try { await fn(); } catch (error) {
          result.failedSections.push(name);
          failures.push(new Error(`${id}/${name}: ${error.message}${error.cause?.code ? ` (${error.cause.code})` : ''}`, { cause: error }));
        }
      },
    };
    result.status = 'running';
    try { await run(ctx); } catch (error) { failures.push(error); result.failedSections.push('scenario'); }
    finally {
      for (const dispose of cleanup.reverse()) {
        try { await dispose(); } catch (error) { failures.push(error); result.failedSections.push('cleanup'); }
      }
      restoreEnv(saved);
      result.elapsedMs = performance.now() - started;
      result.status = failures.length ? 'failed' : 'passed';
    }
    // Aggregation permits independent checks to run; no failure is converted into a pass/skip.
    if (failures.length) throw new AggregateError(failures, `${id} failed: ${result.failedSections.join(', ')}`);
  });
}

async function fixture(ctx, options = {}) {
  const dataDir = options.dataDir || await mkdtemp(path.join(os.tmpdir(), 'elder-agent-e2e-'));
  if (!options.dataDir) ctx.cleanup.push(() => rm(dataDir, { recursive: true, force: true }));
  if (options.production) {
    const { seedState } = require(path.join(ROOT, 'src/core/store.js'));
    const seed = seedState();
    seed.schedulerMode = 'production';
    seed.demoMode = false;
    await writeFile(path.join(dataDir, 'store.json'), JSON.stringify(seed));
  }
  const { createServer } = require(path.join(ROOT, 'server.js'));
  // Injected optional LLM adapter lets T11 test live/timeout/guardrail paths without mutating process env.
  const app = createServer({ dataDir, port: 0, ...(options.llm ? { llm: options.llm } : {}) });
  let closed = false;
  const f = {
    ...app, dataDir,
    get family() { return app.deps.store.state.families.find(item => item.id === FAMILY); },
    async close() {
      if (closed) return;
      closed = true;
      app.deps.scheduler.stop();
      app.deps.sse.closeAll();
      // The real reset endpoint cancels private natural/voice timers; never patch internals.
      if (app.server.listening && app.deps.store.state.demoMode) {
        await request(f, '/api/demo/reset', { method: 'POST', token: null });
      }
      await closeServer(app.server);
    },
  };
  ctx.cleanup.push(() => f.close());
  assert.equal(app.routerSource, 'real', 'tests must not run against fallback stub routes');
  await listen(app.server);
  f.url = `http://127.0.0.1:${app.server.address().port}`;
  return f;
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
}
async function closeServer(server) {
  if (!server.listening) return;
  const done = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  server.closeAllConnections?.();
  await done;
}

async function request(f, route, { method = 'GET', token = ADMIN, body, raw, headers = {}, status = 200 } = {}) {
  const response = await fetch(`${f.url}${route}`, {
    method, headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined || raw !== undefined ? { 'content-type': 'application/json' } : {}), ...headers,
    },
    body: raw === undefined ? (body === undefined ? undefined : JSON.stringify(body)) : raw,
    signal: AbortSignal.timeout(10000),
  });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { assert.fail(`${method} ${route} did not return JSON (HTTP ${response.status})`); }
  const expected = Array.isArray(status) ? status : [status];
  assert.ok(expected.includes(response.status), `${method} ${route}: HTTP ${response.status}, expected ${expected.join('/')}; code=${json.error?.code || 'none'}`);
  assert.equal(json.ok, response.status < 400);
  assert.match(json.requestId, /^req_[a-z0-9]+$/);
  if (response.status < 400) recordEndpoint(method, route);
  return { status: response.status, ...json };
}
// A socket reset is not a successful rejection: require the complete JSON 413 response.
function oversizedUpload(f, body) {
  const raw = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    let completed = false;
    const req = http.request(`${f.url}/api/exams`, { method: 'POST', headers: {
      authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json',
      'content-length': Buffer.byteLength(raw), connection: 'close',
    } }, res => {
      let response = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { response += chunk; });
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('Oversized upload response aborted')));
      res.on('end', () => {
        try {
          assert.equal(res.statusCode, 413, '5MiB image body must receive HTTP 413');
          const json = JSON.parse(response);
          assert.equal(json.ok, false);
          assert.equal(json.error.code, 'PAYLOAD_TOO_LARGE');
          completed = true;
          resolve(json);
        } catch (error) { reject(error); }
      });
    });
    req.setTimeout(10000, () => req.destroy(new Error('Oversized upload HTTP timeout')));
    req.on('error', error => { if (!completed) reject(error); });
    req.end(raw);
  });
}
async function pausedUpload(ctx, f, body, token) {
  const raw = Buffer.from(JSON.stringify(body));
  const accepted = new Promise(resolve => f.server.once('request', resolve));
  let req;
  const response = new Promise((resolve, reject) => {
    req = http.request(`${f.url}/api/exams`, { method: 'POST', headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': raw.length, 'idempotency-key': 'paused-upload',
    } }, res => {
      let content = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { content += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, ...JSON.parse(content) }); } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('Paused upload timed out')));
  });
  response.catch(() => {});
  ctx.cleanup.push(() => req.destroy());
  req.write(raw.subarray(0, 10));
  await accepted;
  return async () => { req.end(raw.subarray(10)); return response; };
}
const post = (f, route, body = {}, options = {}) => request(f, route, { method: 'POST', body, ...options });
const snapshot = async (f, token = ADMIN) => (await request(f, '/api/state/snapshot', { token })).data;
const tool = async (f, name, input, key, options = {}) => (await post(f, '/api/agent/run', { tool: name, input }, { headers: key ? { 'idempotency-key': key } : {}, ...options })).data;

function hospitalPayload(type, data = {}, ids = {}) {
  return { type, familyId: FAMILY, occurredAt: new Date().toISOString(), ...ids, data };
}
async function hospital(f, payload, key, options = {}) {
  const raw = JSON.stringify(payload);
  const signature = createHmac('sha256', f.deps.store.state.hospital.secret).update(raw).digest('hex');
  return request(f, '/api/hospital/events', {
    method: 'POST', token: null, raw, status: 201,
    headers: { 'x-gmk-signature': signature, ...(key ? { 'idempotency-key': key } : {}) }, ...options,
  });
}

async function sse(ctx, f, token = ADMIN, lastId = 0) {
  const events = [];
  const waiters = new Set();
  const replayThrough = lastId ? f.deps.sse.seq : 0;
  let response;
  let buffer = '';
  let fault;
  let closed = false;
  let localClose = false;
  let endResolve;
  const ended = new Promise(resolve => { endResolve = resolve; });
  function finish() { closed = true; endResolve(); }
  function fail(error) {
    fault ||= error;
    for (const w of [...waiters]) { clearTimeout(w.timer); waiters.delete(w); w.reject(error); }
  }
  const stream = {
    events, ended, token,
    get closed() { return closed; },
    wait(type, predicate = () => true, from = 0, timeoutMs = 6000) {
      if (fault) return Promise.reject(fault);
      const found = events.slice(from).find(event => event.type === type && predicate(event.data, event));
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const w = { type, predicate, from, resolve, reject };
        w.timer = setTimeout(() => { waiters.delete(w); reject(new Error(`SSE timeout: ${type}`)); }, timeoutMs);
        waiters.add(w);
      });
    },
    async waitClosed() {
      let timer;
      try { await Promise.race([ended, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('SSE did not close')), 2000); })]); }
      finally { clearTimeout(timer); }
    },
    close() { localClose = true; response?.destroy(); req.destroy(); finish(); },
    assertHealthy() { if (fault) throw fault; },
  };
  const connected = new Promise((resolve, reject) => {
    const onResponse = res => {
      response = res;
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`SSE HTTP ${res.statusCode}`)); return; }
      if (!/^text\/event-stream/.test(res.headers['content-type'] || '')) { res.resume(); reject(new Error('SSE content type')); return; }
      res.setEncoding('utf8');
      res.on('data', chunk => {
        buffer += chunk.replace(/\r\n/g, '\n');
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
          if (!data) continue;
          try {
            const event = JSON.parse(data);
            const receivedPerformanceMs = performance.now();
            const receivedEpochMs = performance.timeOrigin + receivedPerformanceMs;
            assert.ok(Number.isFinite(Date.parse(event.occurredAt)), 'SSE occurredAt must be a valid date');
            assert.equal(typeof event.type, 'string');
            assert.equal(event.familyId, token === OTHER ? 'fam_demo_002' : FAMILY, 'SSE tenant isolation');
            event.receivedPerformanceMs = receivedPerformanceMs;
            events.push(event);
            samples.push({ scenario: ctx.id, eventType: event.type, occurredAt: event.occurredAt,
              receivedPerformanceMs, receivedEpochMs, latencyMs: receivedEpochMs - Date.parse(event.occurredAt),
              classification: event.type === 'hello' ? 'hello' : (event.seq <= replayThrough ? 'replay' : 'live') });
            for (const w of [...waiters]) {
              if (events.length - 1 >= w.from && event.type === w.type && w.predicate(event.data, event)) {
                clearTimeout(w.timer); waiters.delete(w); w.resolve(event);
              }
            }
          } catch (error) { fail(error); }
        }
      });
      res.on('end', finish);
      res.on('close', finish);
      res.on('error', error => { if (!localClose && !closed) fail(error); finish(); });
      resolve();
    };
    // assigned below before the network can respond
    stream.onResponse = onResponse;
    stream.onConnectError = reject;
  });
  const req = http.get(`${f.url}/api/stream`, {
    headers: { authorization: `Bearer ${token}`, ...(lastId ? { 'last-event-id': String(lastId) } : {}) },
  }, stream.onResponse);
  req.on('error', error => { if (!localClose) { stream.onConnectError(error); fail(error); } finish(); });
  ctx.cleanup.push(() => { stream.close(); stream.assertHealthy(); });
  await connected;
  recordEndpoint('GET', '/api/stream');
  await stream.wait('hello');
  return stream;
}

function tracesValid(trace, expectedTool) {
  assert.equal(trace.tool, expectedTool);
  assert.equal(trace.status, 'completed');
  assert.deepEqual(trace.steps.map(step => step.phase), ['perceive', 'reason_plan', 'act', 'verify']);
  assert.ok(['deterministic_fallback', 'llm_live'].includes(trace.mode));
  assert.ok(typeof trace.reason === 'string' && trace.reason.length > 0);
  assert.ok(Number.isFinite(trace.durationMs) && trace.durationMs >= 0);
}

async function tickBarrier(f, stream) {
  // tickNow() is void; a subsequent HTTP/SSE trace provides the local-fallback drain barrier.
  f.deps.scheduler.tickNow();
  f.deps.scheduler.tickNow();
  const from = stream.events.length;
  const trace = await tool(f, 'generate_nav_script', { from: '一楼大厅', to: '导医台' }, undefined, { token: stream.token === OTHER ? OTHER : ADMIN });
  await stream.wait('agent.trace', data => data.traceId === trace.traceId, from);
}
function counts(f) {
  return [f.family.todos.length, (f.family.reports || []).length, (f.family.voiceCalls || []).length];
}
async function pinned(f, suffix) {
  return (await tool(f, 'create_pinned_todo', { title: `端到端提醒 ${suffix}`, kind: 'followup' }, `pinned-${suffix}`)).output.todoId;
}
async function remindAndBanner(f, stream, todoId) {
  const from = stream.events.length;
  await post(f, `/api/todos/${todoId}/remind`, { remindAt: new Date(Date.now() - 1).toISOString() });
  f.deps.scheduler.tickNow();
  f.deps.scheduler.tickNow();
  return stream.wait('reminder.banner', data => data.todoId === todoId, from);
}
async function wav(f, url) {
  assert.match(url, /^\/public\/shared\/audio\/[a-z_]+\.wav$/);
  const response = await fetch(`${f.url}${url}`, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^audio\/wav/);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.length > 44);
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
}

scenario('T01', '到院围栏、口语导航与进度/租户边界', async ctx => {
  const f = await fixture(ctx);
  const stream = await sse(ctx, f);
  const other = await sse(ctx, f, OTHER);
  await ctx.section('arrival-navigation', async () => {
    const sent = performance.now();
    const location = (await post(f, '/api/location/share', { active: true, lat: 31.2306, lng: 121.4739, accuracy: 8 }, { token: ELDER })).data;
    const event = await stream.wait('location.updated', data => data.last?.geofence === 'in_hospital');
    ctx.result.measurements.arrivalActionToSseMs = event.receivedPerformanceMs - sent;
    assert.equal(location.last.floor, '门诊三楼');
    assert.equal(location.last.geofence, 'in_hospital');
    const state = await snapshot(f);
    assert.equal(state.progress.arrival, 'in_hospital');
    assert.equal(state.progress.step, 3, 'arrival must not falsely finish step 4');
    assert.equal(state.progress.finished, false);
    assert.ok(state.navigation.script.length >= 3);
    assert.match(state.navigation.script.join(''), /您|请/);
    assert.match(state.navigation.script.join(''), /标识|导医/);
    assert.equal(state.navigation.requiresSignageConfirmation, true);
    const trace = await stream.wait('agent.trace', data => data.tool === 'generate_nav_script');
    tracesValid(trace.data, 'generate_nav_script');
    const second = (await post(f, '/api/location/share', { lat: 0, lng: 0 })).data;
    assert.deepEqual(second.last, location.last, '30-second reporting throttle');
    assert.equal(second.expiresAt, location.expiresAt, 'updates cannot extend the TTL');
    assert.equal((await snapshot(f, OTHER)).navigation, null);
    await tickBarrier(f, other);
    assert.equal(other.events.filter(event => event.type === 'location.updated').length, 0);
  });
  await ctx.section('invalid-and-unauthorized', async () => {
    await post(f, '/api/location/share', { lat: 31, lng: 121 }, { token: null, status: 401 });
    for (const body of [{ lat: 91, lng: 121 }, { lat: 31, lng: 181 }, { lat: '31', lng: 121 }, { lat: 31 }, { lat: 31, lng: 121, accuracy: -1 }]) {
      await post(f, '/api/location/share', body, { status: 400 });
    }
    await post(f, '/api/requests', { kind: 'escort' }, { token: ADMIN, status: 403 });
    assert.equal((await request(f, '/api/elder/me', { token: ELDER })).data.name, f.family.elder.name);
  });
});

scenario('T02', '15分钟定位TTL、双清扫、隐私回放与重载', async ctx => {
  const f = await fixture(ctx);
  const stream = await sse(ctx, f);
  const replayAfter = stream.events[0].seq;
  await ctx.section('ttl-read-sweep', async () => {
    const before = Date.now();
    const location = (await post(f, '/api/location/share', { lat: 31.2304, lng: 121.4737 })).data;
    const afterRequest = Date.now();
    assert.equal(f.deps.geofence.LOCATION_TTL_MS, 900000);
    assert.ok(Date.parse(location.expiresAt) >= before + 900000);
    assert.ok(Date.parse(location.expiresAt) <= afterRequest + 900000);
    ctx.result.fastForward.push('Read sweep: only persisted location.expiresAt is moved to Date.now()-1; no 15-minute wall-clock claim.');
    f.family.locationShare.expiresAt = new Date(Date.now() - 1).toISOString();
    f.deps.store.persist();
    const from = stream.events.length;
    assert.deepEqual((await request(f, '/api/location')).data, { active: false, expiresAt: null, last: null });
    await stream.wait('location.updated', data => !data.active && data.last === null, from);
    assert.equal((await snapshot(f)).navigation, null);
  });
  await ctx.section('scheduler-replay-reload', async () => {
    await post(f, '/api/location/share', { lat: 31.2306, lng: 121.4739 });
    ctx.result.fastForward.push('Scheduler sweep: location.expiresAt=Date.now()-1 before a real tickNow().');
    f.family.locationShare.expiresAt = new Date(Date.now() - 1).toISOString();
    f.deps.store.persist();
    const from = stream.events.length;
    f.deps.scheduler.tickNow();
    await stream.wait('location.updated', data => !data.active && data.last === null, from);
    const logs = f.deps.store.state.eventLog.filter(event => event.type === 'location.updated');
    assert.ok(logs.length >= 4);
    for (const event of logs) {
      assert.equal(event.data.last, null);
      assert.doesNotMatch(JSON.stringify(event.data), /"(?:lat|lng)"\s*:/);
    }
    const replay = await sse(ctx, f, ADMIN, replayAfter);
    for (const logged of logs) {
      const event = await replay.wait('location.updated', (_data, event) => event.seq === logged.seq);
      assert.equal(event.data.last, null);
      assert.doesNotMatch(JSON.stringify(event.data), /"(?:lat|lng)"\s*:/);
    }
    const disk = JSON.parse(await readFile(f.deps.store.file, 'utf8'));
    assert.equal(disk.families[0].locationShare.last, null);
    const retainedNavigation = [...disk.families[0].traces, ...disk.eventLog.filter(event => event.type === 'agent.trace').map(event => event.data)].filter(trace => trace.tool === 'generate_nav_script');
    assert.ok(retainedNavigation.length > 0);
    for (const trace of retainedNavigation) {
      assert.equal(trace.input.from, undefined);
      assert.equal(trace.input.to, undefined);
      assert.equal(trace.output.locationRedacted, true);
      assert.equal(trace.output.script, undefined);
    }
    // Use a new real server/store over the persisted directory before cleanup reset.
    const reloaded = await fixture(ctx, { dataDir: f.dataDir });
    assert.equal((await request(reloaded, '/api/location')).data.last, null);
    assert.equal(reloaded.family.locationShare.active, false);
    for (const event of reloaded.deps.store.state.eventLog.filter(e => e.type === 'location.updated')) assert.equal(event.data.last, null);
  });
});

scenario('T03', '真实HMAC、医院并发幂等、脚本与基础端点', async ctx => {
  const f = await fixture(ctx);
  const stream = await sse(ctx, f);
  const other = await sse(ctx, f, OTHER);
  await ctx.section('hmac-concurrency-isolation', async () => {
    const ordered = hospitalPayload('exam.ordered', { title: '合成检查', examItems: ['合成项目'] }, { examId: 'exam_e2e_target', visitId: 'vis_demo_001' });
    const wrong = await request(f, '/api/hospital/events', { method: 'POST', token: null, raw: JSON.stringify(ordered), headers: { 'x-gmk-signature': '0'.repeat(64) }, status: 401 });
    assert.equal(wrong.error.code, 'SIGNATURE_INVALID');
    assert.equal(f.family.exams.some(exam => exam.id === 'exam_e2e_target'), false);
    await hospital(f, ordered, 'ordered-target');
    const payload = hospitalPayload('exam.result_ready', { summary: '合成医院原文', abnormal: ['合成异常'] }, { examId: 'exam_e2e_target', visitId: 'vis_demo_001' });
    const responses = await Promise.all(Array.from({ length: 6 }, () => hospital(f, payload, 'same-key', { status: [200, 201] })));
    assert.equal(responses.filter(response => response.status === 201).length, 1);
    assert.equal(responses.filter(response => response.data.replayed === true).length, 5);
    await stream.wait('hospital.exam_reported', data => data.examId === 'exam_e2e_target');
    await tickBarrier(f, stream);
    assert.equal(stream.events.filter(event => event.type === 'hospital.exam_reported' && event.data.examId === 'exam_e2e_target').length, 1);
    const exams = (await request(f, '/api/exams')).data.items;
    assert.equal(exams.find(exam => exam.id === 'exam_e2e_target').result.summary, payload.data.summary);
    assert.equal(exams.find(exam => exam.id === 'exam_e2e_target').result.source, 'hospital');
    assert.equal(exams.find(exam => exam.id === 'exam_demo_001').result.status, 'waiting', 'top-level examId must target the requested exam');
    const conflict = await hospital(f, { ...payload, data: { summary: '不同合成内容' } }, 'same-key', { status: 409 });
    assert.equal(conflict.error.code, 'IDEMPOTENCY_CONFLICT');
    await hospital(f, { ...payload, familyId: 'fam_demo_002' }, 'cross-household', { status: 404 });
    assert.equal((await request(f, '/api/exams', { token: OTHER })).data.items.length, 0);
    assert.equal(other.events.filter(event => event.type === 'hospital.exam_reported').length, 0);
  });
  await ctx.section('existing-child-script', async () => {
    const from = stream.events.length;
    const started = performance.now();
    let output;
    try {
      output = await execFileAsync(process.execPath, [path.join(ROOT, 'scripts/demo_hospital_trigger.mjs'), '--url', f.url], {
        cwd: ROOT, timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024,
        env: { ...process.env, SERVER_URL: f.url, HOSPITAL_SECRET: f.deps.store.state.hospital.secret, FAMILY_ID: FAMILY, VISIT_ID: 'vis_demo_001', EXAM_ID: 'exam_demo_001' },
      });
    } catch (error) {
      // execFile errors carry stdout containing secrets; do not retain/copy them.
      throw new Error(`hospital child exited unsuccessfully (${typeof error.code === 'number' ? error.code : 'execution-error'})`);
    }
    assert.match(output.stdout, /exam\.result_ready\s+-> HTTP 201/);
    assert.match(output.stdout, /visit\.finished\s+-> HTTP 201/);
    ctx.result.measurements.hospitalChildElapsedMs = performance.now() - started;
    await stream.wait('hospital.exam_reported', data => data.examId === 'exam_demo_001', from);
    await stream.wait('hospital.visit_finished', data => data.visitId === 'vis_demo_001', from);
    assert.equal((await request(f, '/api/visits')).data.items[0].status, 'finished');
  });
  await ctx.section('basic-contract-and-methods', async () => {
    assert.equal((await request(f, '/api/health', { token: null })).data.service, 'elder-link');
    await post(f, '/api/requests', { kind: 'escort' }, { token: ELDER, status: 201 });
    assert.ok((await request(f, '/api/requests')).data.items.length >= 2);
    assert.ok((await request(f, '/api/family/members')).data.members.length >= 2);
    assert.ok((await request(f, '/api/todos?filter=pinned')).data.items.every(todo => todo.pinned));
    for (const route of ['/api/health', '/api/state/snapshot', '/api/requests', '/api/exams', '/api/visits', '/api/location']) {
      const response = await request(f, route, { method: 'DELETE', status: 405 });
      assert.equal(response.error.code, 'METHOD_NOT_ALLOWED');
    }
    await request(f, '/api/not-a-route', { status: 404 });
  });
});

scenario('T04', '双视角报告、授权病史、六工具与自然医院链路', async ctx => {
  const f = await fixture(ctx);
  const stream = await sse(ctx, f);
  await ctx.section('dual-report-history-prescriptions', async () => {
    const payload = hospitalPayload('exam.result_ready', { summary: '合成报告原文', abnormal: ['指标甲'], metrics: [{ name: '指标甲', value: 12, unit: 'U', referenceRange: '1-10', abnormal: true }] }, { examId: 'exam_demo_001', visitId: 'vis_demo_001' });
    await hospital(f, payload, 'dual-source');
    const memberView = await snapshot(f);
    const report = memberView.reports[0];
    assert.equal(report.family.abnormalities[0].color, 'red');
    assert.equal(report.family.metrics[0].color, 'red');
    assert.equal(report.family.metrics[0].source, 'hospital');
    assert.deepEqual(report.family.medicalHistory, []);
    assert.equal(report.family.historyAvailable, false);
    assert.equal(report.family.diagnosis, null);
    const elderView = await snapshot(f, ELDER);
    assert.ok(elderView.reports[0].elder.script.length > 0);
    assert.equal(elderView.reports[0].family, undefined);
    assert.equal(elderView.reports[0].dual.family, undefined);
    const consent = f.family.requests[0].authorization;
    // Explicit authorization fixture, not OCR or an inferred medical fact.
    consent.fields.push('medicalHistory');
    consent.sharedDetails.medicalHistory = ['合成已授权病史'];
    f.deps.store.persist();
    const authorized = await tool(f, 'generate_dual_report', { examId: 'exam_demo_001', source: 'hospital' }, 'history-authorized');
    assert.deepEqual(authorized.output.family.medicalHistory, ['合成已授权病史']);
    consent.expiresAt = new Date(Date.now() - 1).toISOString();
    const expired = await tool(f, 'generate_dual_report', { examId: 'exam_demo_001', source: 'hospital' }, 'history-expired');
    assert.deepEqual(expired.output.family.medicalHistory, []);
    const expiredView = await snapshot(f);
    assert.equal(expiredView.requests[0].symptom, null);
    assert.equal(expiredView.requests[0].triage, null);
    assert.equal(expiredView.progress.urgency, null);
    assert.ok(expiredView.reports.every(report => !report.family.medicalHistory.length));
    assert.ok(expiredView.traces.every(trace => !trace.output.family?.medicalHistory?.length));
    const expiredReplay = await tool(f, 'generate_dual_report', { examId: 'exam_demo_001', source: 'hospital' }, 'history-authorized');
    assert.deepEqual(expiredReplay.output.family.medicalHistory, []);
    const replayTrace = await stream.wait('agent.trace', data => data.traceId === expiredReplay.traceId);
    assert.deepEqual(replayTrace.data.output.family.medicalHistory, []);
    const manual = await tool(f, 'generate_dual_report', { examId: 'exam_demo_001' });
    await hospital(f, { ...payload, data: { summary: '合成修订报告，必须刷新缓存', abnormal: [] } }, 'dual-revised');
    const refreshed = await tool(f, 'generate_dual_report', { examId: 'exam_demo_001' });
    assert.notEqual(refreshed.output.reportId, manual.output.reportId);
    assert.match(refreshed.output.dual.family, /合成修订报告/);
    const replayed = await tool(f, 'generate_dual_report', { examId: 'exam_demo_001' });
    assert.equal(replayed.output.reportId, refreshed.output.reportId);
    assert.equal(replayed.output.replayed, true);
    await hospital(f, hospitalPayload('visit.finished', { prescriptions: ['合成医嘱：按原医嘱核对'], nextVisit: '按医院安排复诊' }, { visitId: 'vis_demo_001' }), 'prescription-source');
    assert.ok(f.family.todos.some(todo => todo.kind === 'med' && todo.pinned && todo.source === 'hospital' && todo.title.includes('合成医嘱')));
    assert.ok(f.family.todos.some(todo => todo.kind === 'followup' && todo.pinned && todo.purpose === 'followup'));
    await wav(f, report.elder.audioUrl);
  });
  await ctx.section('six-tools-validation-idempotency', async () => {
    // Separate finished visit with a genuinely missing report for the overdue tool.
    await hospital(f, hospitalPayload('visit.finished', {}, { visitId: 'vis_tools_missing' }), 'tools-visit');
    const cases = [
      ['push_banner', { title: '合成横幅' }, { title: '' }],
      ['initiate_ai_voice_call', { templateId: 'med', script: '请核对已有提醒' }, { templateId: 'illegal' }],
      ['generate_dual_report', { visitId: 'vis_demo_001', source: 'hospital' }, { source: 'ocr' }],
      ['create_pinned_todo', { title: '合成工具待办', kind: 'med' }, { title: '合成', kind: 'illegal' }],
      ['generate_nav_script', { from: '一楼大厅', to: '门诊三楼' }, { hospitalId: 'missing_hospital' }],
      ['create_overdue_followup', { visitId: 'vis_tools_missing', reason: '合成缺结果核对' }, { visitId: 'missing_visit' }],
    ];
    for (const [name, input, invalid] of cases) {
      const first = await tool(f, name, input, `six-${name}`);
      tracesValid(first, name);
      const before = counts(f);
      const second = await tool(f, name, input, `six-${name}`);
      tracesValid(second, name);
      assert.deepEqual(counts(f), before, `${name} replay must not duplicate effects`);
      if (name !== 'generate_nav_script') assert.equal(second.output.replayed, true);
      const bad = await post(f, '/api/agent/run', { tool: name, input: invalid }, { status: 400 });
      assert.equal(bad.error.details.status, 'failed');
    }
    const unknown = await post(f, '/api/agent/run', { tool: 'not_a_tool', input: {} }, { status: 400 });
    assert.equal(unknown.error.code, 'UNKNOWN_TOOL');
    const voice = await stream.wait('voice.incoming');
    await wav(f, voice.data.audioUrl);
    await wav(f, voice.data.speechAudio.audioUrl);
  });
  await ctx.section('natural-two-second-same-agent-pipeline', async () => {
    const natural = await fixture(ctx);
    const events = await sse(ctx, natural);
    await post(natural, '/api/hospital/natural', { kind: 'exam', examId: 'exam_demo_001' }, { status: 403 });
    const started = performance.now();
    const response = await post(natural, '/api/hospital/natural', { kind: 'exam', examId: 'exam_demo_001', visitId: 'vis_demo_001' }, { token: ELDER, status: 202 });
    assert.equal(response.data.delayMs, 2000);
    const report = await events.wait('hospital.exam_reported', data => data.examId === 'exam_demo_001');
    const elapsed = report.receivedPerformanceMs - started;
    ctx.result.measurements.naturalEventElapsedMs = elapsed;
    assert.ok(elapsed >= 1900 && elapsed < 6000, `natural event arrival ${elapsed}ms`);
    const trace = await events.wait('agent.trace', data => data.tool === 'generate_dual_report');
    tracesValid(trace.data, 'generate_dual_report');
    assert.equal(trace.data.steps[0].trigger, 'hospital.exam_reported');
    await events.wait('agent.trace', data => data.tool === 'create_pinned_todo');
    assert.equal((await request(natural, '/api/exams')).data.items[0].result.source, 'hospital');
    await wav(natural, report.data.audioUrl);
  });
});

scenario('T05', '置顶提醒、真实超时升级及回执/完成/取消负例', async ctx => {
  const f = await fixture(ctx);
  const stream = await sse(ctx, f);
  await ctx.section('banner-voice-and-traces', async () => {
    const id = 'todo_demo_002';
    assert.equal((await post(f, `/api/todos/${id}/pin`)).data.todo.pinned, true);
    const banner = await remindAndBanner(f, stream, id);
    const reminder = f.family.todos.find(todo => todo.id === id).reminder;
    assert.equal(Date.parse(reminder.escalateAt) - Date.parse(reminder.sentAt), 60);
    const trace = await stream.wait('agent.trace', data => data.tool === 'push_banner' && data.output.todoId === id);
    tracesValid(trace.data, 'push_banner');
    assert.equal(trace.data.steps[0].trigger, 'reminder.due');
    await wav(f, banner.data.audioUrl);
    // Real waiting for the 60ms configured window, not a fabricated timing sample.
    await delay(Math.max(0, Date.parse(reminder.escalateAt) - Date.now()) + 10);
    f.deps.scheduler.tickNow(); f.deps.scheduler.tickNow(); f.deps.scheduler.tickNow();
    const incoming = await stream.wait('voice.incoming');
    ctx.result.measurements.bannerToVoiceElapsedMs = incoming.receivedPerformanceMs - banner.receivedPerformanceMs;
    const escalation = await stream.wait('agent.trace', data => data.tool === 'initiate_ai_voice_call');
    tracesValid(escalation.data, 'initiate_ai_voice_call');
    assert.equal(escalation.data.steps[0].trigger, 'reminder.overdue');
    await tickBarrier(f, stream);
    assert.equal(stream.events.filter(event => event.type === 'reminder.banner' && event.data.todoId === id).length, 1);
    assert.equal(f.family.voiceCalls.filter(call => call.todoId === id).length, 1);
  });
  await ctx.section('receipt-completed-cancelled-unpinned', async () => {
    const ids = {};
    for (const kind of ['receipt', 'completed', 'cancelled', 'unpinned']) {
      ids[kind] = await pinned(f, kind);
      await remindAndBanner(f, stream, ids[kind]);
    }
    await post(f, `/api/todos/${ids.receipt}/receipt`, {}, { status: 403 });
    const receipt = (await post(f, `/api/todos/${ids.receipt}/receipt`, {}, { token: ELDER })).data;
    assert.equal(receipt.todo.status, 'pending', '知道了 is not task completion');
    assert.equal(receipt.receipt.simulated, false);
    assert.equal((await post(f, `/api/todos/${ids.receipt}/receipt`, {}, { token: ELDER })).data.replayed, true);
    await post(f, `/api/todos/${ids.completed}/ack`);
    // There is no cancellation HTTP endpoint in the frozen contract: explicit state fixture.
    f.family.todos.find(todo => todo.id === ids.cancelled).status = 'cancelled';
    f.deps.store.persist();
    assert.equal((await post(f, `/api/todos/${ids.unpinned}/pin`)).data.todo.pinned, false);
    await delay(80);
    await tickBarrier(f, stream);
    for (const id of Object.values(ids)) assert.equal((f.family.voiceCalls || []).filter(call => call.todoId === id).length, 0);
    const receiptTrace = await stream.wait('agent.trace', data => data.output.receipt?.todoId === ids.receipt);
    assert.equal(receiptTrace.data.output.verified, true);
  });
  await ctx.section('default-demo-and-production-ack-windows', async () => {
    delete process.env.AGENT_ACK_TIMEOUT_MS;
    const demo = await fixture(ctx);
    const demoEvents = await sse(ctx, demo);
    await remindAndBanner(demo, demoEvents, 'todo_demo_001');
    const reminder = demo.family.todos[0].reminder;
    assert.equal(Date.parse(reminder.escalateAt) - Date.parse(reminder.sentAt), 10000);
    process.env.AGENT_ACK_TIMEOUT_MS = '60';
    const production = await fixture(ctx, { production: true });
    const prodEvents = await sse(ctx, production);
    await remindAndBanner(production, prodEvents, 'todo_demo_001');
    const prodReminder = production.family.todos[0].reminder;
    assert.equal(Date.parse(prodReminder.escalateAt) - Date.parse(prodReminder.sentAt), 15 * 60000);
  });
});

scenario('T06', '老人真实接听、幂等、鉴权与模拟回执分离', async ctx => {
  const f = await fixture(ctx);
  const stream = await sse(ctx, f, ELDER);
  await ctx.section('real-answer', async () => {
    const call = (await tool(f, 'initiate_ai_voice_call', { templateId: 'followup', script: '合成真实回执测试' }, 'real-call')).output.callId;
    await stream.wait('voice.incoming', data => data.callId === call);
    await post(f, `/api/voice/${call}/answer`, {}, { status: 403 });
    await post(f, '/api/voice/call_missing/answer', {}, { token: ELDER, status: 404 });
    await post(f, `/api/voice/${call}/answer`, {}, { token: 'demo-elder-002', status: 404 });
    const first = (await post(f, `/api/voice/${call}/answer`, {}, { token: ELDER })).data;
    assert.equal(first.simulated, false);
    assert.equal(first.by, 'elder');
    const answered = await stream.wait('voice.answered', data => data.callId === call && data.simulated === false);
    const second = (await post(f, `/api/voice/${call}/answer`, {}, { token: ELDER })).data;
    assert.deepEqual(second, first);
    await tickBarrier(f, stream);
    assert.equal(stream.events.filter(event => event.type === 'voice.answered' && event.data.callId === call && event.data.simulated === false).length, 1);
    assert.equal(answered.data.actorId, f.family.elder.id);
    const trace = await stream.wait('agent.trace', data => data.output.receipt?.callId === call && data.output.receipt.simulated === false);
    tracesValid(trace.data, 'initiate_ai_voice_call');
    assert.equal(trace.data.output.verified, true);
    assert.equal(trace.data.steps[0].trigger, 'elder.receipt');
  });
  await ctx.section('simulated-not-human-receipt', async () => {
    const started = performance.now();
    const call = (await tool(f, 'initiate_ai_voice_call', { templateId: 'exam_ready', script: '合成模拟回执测试' }, 'simulated-call')).output.callId;
    const simulated = await stream.wait('voice.answered', data => data.callId === call && data.simulated === true);
    ctx.result.measurements.simulatedAnswerElapsedMs = simulated.receivedPerformanceMs - started;
    assert.ok(ctx.result.measurements.simulatedAnswerElapsedMs >= 750);
    assert.equal(simulated.data.by, 'demo_simulator');
    const stored = f.family.voiceCalls.find(item => item.callId === call);
    assert.equal(stored.status, 'demo_answered');
    assert.equal(stored.receipt, undefined);
    assert.equal(stored.answeredAt, undefined);
    const trace = await stream.wait('agent.trace', data => data.output.receipt?.callId === call && data.output.receipt.simulated === true);
    assert.equal(trace.data.output.verified, false);
    assert.equal(trace.data.steps.find(step => step.phase === 'verify').verified, false);
  });
});

scenario('T07', '24小时缺结果催办、幂等与结果关联边界', async ctx => {
  const f = await fixture(ctx);
  const stream = await sse(ctx, f);
  await ctx.section('missing-report-after-fast-forward', async () => {
    await hospital(f, hospitalPayload('visit.finished', {}, { visitId: 'vis_demo_001' }), 'overdue-visit');
    const visit = f.family.visits.find(item => item.id === 'vis_demo_001');
    visit.finishedAt = new Date(Date.now() - 86400000 + 60000).toISOString();
    f.deps.store.persist();
    await tickBarrier(f, stream);
    assert.equal(visit.overdueFollowupId, undefined, 'must not escalate before 24h');
    ctx.result.fastForward.push('visit.finishedAt=Date.now()-86400001 before tickNow(); elapsedMs remains actual wall duration.');
    visit.finishedAt = new Date(Date.now() - 86400001).toISOString();
    f.deps.store.persist();
    f.deps.scheduler.tickNow(); f.deps.scheduler.tickNow();
    const trace = await stream.wait('agent.trace', data => data.tool === 'create_overdue_followup');
    const id = trace.data.output.todoId;
    await stream.wait('reminder.banner', data => data.todoId === id);
    assert.equal(visit.overdueFollowupId, id);
    assert.equal(f.family.todos.find(todo => todo.id === id).purpose, 'overdue_report');
    await tickBarrier(f, stream);
    assert.equal(f.family.todos.filter(todo => todo.visitId === visit.id && todo.purpose === 'overdue_report').length, 1);
  });
  await ctx.section('all-ready-no-followup', async () => {
    const ready = await fixture(ctx);
    const events = await sse(ctx, ready);
    await hospital(ready, hospitalPayload('exam.result_ready', { summary: '合成已到结果' }, { examId: 'exam_demo_001' }), 'ready-report');
    await hospital(ready, hospitalPayload('visit.finished', {}, { visitId: 'vis_demo_001' }), 'ready-visit');
    ready.family.visits[0].finishedAt = new Date(Date.now() - 86400001).toISOString();
    ready.deps.store.persist();
    await tickBarrier(ready, events);
    assert.equal(ready.family.visits[0].overdueFollowupId, undefined);
    assert.equal(ready.family.todos.filter(todo => todo.purpose === 'overdue_report').length, 0);
  });
  await ctx.section('no-linked-exam-still-follow-up', async () => {
    const unlinked = await fixture(ctx);
    const events = await sse(ctx, unlinked);
    await hospital(unlinked, hospitalPayload('exam.result_ready', { summary: '另一就医结果' }, { examId: 'exam_demo_001' }), 'other-ready');
    await hospital(unlinked, hospitalPayload('visit.finished', {}, { visitId: 'vis_no_link' }), 'no-link-visit');
    const visit = unlinked.family.visits.find(item => item.id === 'vis_no_link');
    visit.finishedAt = new Date(Date.now() - 86400001).toISOString();
    unlinked.deps.store.persist();
    unlinked.deps.scheduler.tickNow();
    const trace = await events.wait('agent.trace', data => data.tool === 'create_overdue_followup' && data.output.visitId === visit.id);
    await events.wait('reminder.banner', data => data.todoId === trace.data.output.todoId);
    assert.equal(visit.overdueFollowupId, trace.data.output.todoId);
  });
});

scenario('T08', 'PNG真实存取、上传边界、哈希幂等与禁止OCR', async ctx => {
  const f = await fixture(ctx);
  const stream = await sse(ctx, f);
  // Complete 1x1 PNG (IHDR, IDAT, IEND), not just a fabricated magic header.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  const body = { title: '合成图片检查单', visitId: 'vis_demo_001', image: { mimeType: 'image/png', base64: png.toString('base64') } };
  await ctx.section('real-persistence-and-tenant-isolation', async () => {
    const priorRequests = structuredClone(f.family.requests);
    const upload = (await post(f, '/api/exams', body, { token: ELDER, headers: { 'idempotency-key': 'upload-png' }, status: 201 })).data;
    await stream.wait('todo.updated', data => data.examId === upload.examId);
    assert.equal(upload.image.sha256, createHash('sha256').update(png).digest('hex'));
    assert.equal(upload.image.bytes, png.length);
    const onDisk = await readFile(path.join(f.dataDir, 'uploads', upload.image.file));
    assert.deepEqual(onDisk, png);
    const imageUrl = `/api/exams/${upload.examId}/images/0`;
    const response = await fetch(`${f.url}${imageUrl}`, { headers: { authorization: `Bearer ${ADMIN}` }, signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    await request(f, imageUrl, { token: OTHER, status: 404 });
    await request(f, imageUrl, { token: null, status: 401 });
    const exam = f.family.exams.find(item => item.id === upload.examId);
    assert.deepEqual(exam.result, { status: 'waiting', summary: null, abnormal: [], reportedAt: null, source: null });
    assert.deepEqual(f.family.requests, priorRequests, 'upload must not infer history');
    assert.equal((f.family.reports || []).length, 0);
    const same = (await post(f, '/api/exams', body, { headers: { 'idempotency-key': 'upload-png' } })).data;
    assert.equal(same.examId, upload.examId);
    assert.equal(same.replayed, true);
    const hashDuplicate = (await post(f, '/api/exams', body)).data;
    assert.equal(hashDuplicate.examId, upload.examId);
    assert.equal(hashDuplicate.replayed, true);
    assert.equal(f.family.exams.filter(item => item.images.some(image => image.sha256 === upload.image.sha256)).length, 1);
    const conflict = await post(f, '/api/exams', { ...body, title: '不同合成标题' }, { headers: { 'idempotency-key': 'upload-png' }, status: 409 });
    assert.equal(conflict.error.code, 'IDEMPOTENCY_CONFLICT');
  });
  await ctx.section('forged-svg-and-size-rejection', async () => {
    const count = f.family.exams.length;
    await post(f, '/api/exams', { ...body, image: { mimeType: 'image/png', base64: Buffer.from('<html>not an image</html>').toString('base64') } }, { status: 415 });
    await post(f, '/api/exams', { ...body, image: { mimeType: 'image/svg+xml', base64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64') } }, { status: 415 });
    await post(f, '/api/exams', { ...body, image: { mimeType: 'image/jpeg', base64: png.toString('base64') } }, { status: 415 });
    const tooLarge = { ...body, image: { mimeType: 'image/png', base64: Buffer.alloc(5 * 1024 * 1024).toString('base64') } };
    const oversized = await oversizedUpload(f, tooLarge);
    assert.equal(oversized.error.code, 'PAYLOAD_TOO_LARGE');
    assert.equal(f.family.exams.length, count);
  });
  await ctx.section('inflight-reset-and-revocation', async () => {
    const finishResetUpload = await pausedUpload(ctx, f, body, ADMIN);
    await post(f, '/api/demo/reset', {}, { token: null });
    const resetResponse = await finishResetUpload();
    assert.equal(resetResponse.status, 409);
    assert.equal(resetResponse.error.code, 'STATE_CHANGED');
    assert.equal(f.family.exams.length, 1);
    assert.equal(Object.keys(f.deps.store.state.idempotency).length, 0);
    assert.equal(f.deps.store.state.eventLog.length, 0);
    const finishRevokedUpload = await pausedUpload(ctx, f, body, MEMBER);
    await post(f, '/api/family/members/mem_demo_member/remove');
    const revokedResponse = await finishRevokedUpload();
    assert.equal(revokedResponse.status, 401);
    assert.equal(revokedResponse.error.code, 'TOKEN_REVOKED');
    assert.equal(f.family.exams.length, 1);
    assert.equal(Object.keys(f.deps.store.state.idempotency).length, 0);
    assert.equal(f.deps.store.state.audit.filter(entry => entry.action === 'exam.upload').length, 0);
  });
});

scenario('T09', '本地LLM黑洞熔断、严格候选校验与Agent断网回退', async ctx => {
  const { createLlmAdapter } = require(path.join(ROOT, 'src/adapters/llm.js'));
  let mode = 'blackhole';
  let requests = 0;
  const received = [];
  const local = http.createServer((req, res) => {
    requests++;
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      received.push({ url: req.url, body });
      if (mode === 'blackhole') return; // actual open HTTP connection, no injected transport
      res.setHeader('content-type', 'application/json');
      if (mode === 'invalid_json') res.end('{broken');
      else res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ candidateId: mode === 'invalid_candidate' ? 'unsafe' : 'safe' }) } }] }));
    });
  });
  ctx.cleanup.push(() => closeServer(local));
  await listen(local);
  const base = `http://127.0.0.1:${local.address().port}/v1`;
  const env = { LLM_API_BASE: base, LLM_API_KEY: 'test', LLM_MODEL: 'test' };
  const candidate = { id: 'safe', tool: 'push_banner', input: { title: '合成敏感内容不得发给LLM' }, reason: '合成内部原因' };
  const argument = { observation: {}, candidates: [candidate], fallback: candidate };
  await ctx.section('2500ms-circuit-breaker-and-no-key', async () => {
    const adapter = createLlmAdapter({ env, timeoutMs: 2500, cooldownMs: 30000 });
    const started = performance.now();
    const first = await adapter.reason(argument);
    const elapsed = performance.now() - started;
    ctx.result.measurements.blackholeElapsedMs = elapsed;
    assert.equal(first.mode, 'deterministic_fallback');
    assert.equal(first.reason, 'timeout');
    assert.ok(elapsed >= 2300 && elapsed <= 4000, `2500ms deadline with CI scheduling margin: ${elapsed}ms`);
    assert.equal(requests, 1);
    const secondStarted = performance.now();
    const second = await adapter.reason(argument);
    ctx.result.measurements.circuitOpenElapsedMs = performance.now() - secondStarted;
    assert.equal(second.reason, 'circuit_open');
    assert.ok(ctx.result.measurements.circuitOpenElapsedMs < 250);
    assert.equal(requests, 1, 'open circuit must not send another request');
    const noKeyStarted = performance.now();
    const noKey = await createLlmAdapter({ env: { LLM_API_BASE: base, LLM_MODEL: 'test' }, timeoutMs: 2500 }).reason(argument);
    ctx.result.measurements.noKeyElapsedMs = performance.now() - noKeyStarted;
    assert.equal(noKey.reason, 'no_key');
    assert.ok(ctx.result.measurements.noKeyElapsedMs < 250);
    assert.equal(requests, 1);
    assert.equal(received[0].url, '/v1/chat/completions');
    assert.ok(!received[0].body.includes(candidate.input.title));
    assert.ok(!received[0].body.includes(candidate.reason));
  });
  await ctx.section('invalid-json-invalid-candidate-and-live', async () => {
    for (const [serverMode, expectedReason] of [['invalid_json', 'invalid_json'], ['invalid_candidate', 'invalid_plan'], ['valid', null]]) {
      mode = serverMode;
      const started = performance.now();
      const response = await createLlmAdapter({ env, timeoutMs: 2500 }).reason(argument);
      ctx.result.measurements[`${serverMode}ElapsedMs`] = performance.now() - started;
      assert.equal(response.reason, expectedReason);
      assert.equal(response.mode, serverMode === 'valid' ? 'llm_live' : 'deterministic_fallback');
      assert.deepEqual(response.plan, candidate, 'provider cannot invent tool arguments');
    }
  });
  await ctx.section('offline-adapter-and-real-hospital-agent', async () => {
    // Reserve then close an ephemeral loopback port; no external hostname is used.
    const unused = http.createServer();
    await listen(unused);
    const offlineBase = `http://127.0.0.1:${unused.address().port}/v1`;
    await closeServer(unused);
    const offlineEnv = { ...env, LLM_API_BASE: offlineBase };
    const response = await createLlmAdapter({ env: offlineEnv, timeoutMs: 2500 }).reason(argument);
    assert.equal(response.reason, 'network_error');
    assert.equal(response.mode, 'deterministic_fallback');
    Object.assign(process.env, offlineEnv);
    const f = await fixture(ctx);
    const stream = await sse(ctx, f);
    await hospital(f, hospitalPayload('exam.result_ready', { summary: '合成断网报告' }, { examId: 'exam_demo_001' }), 'offline-hospital');
    const trace = await stream.wait('agent.trace', data => data.tool === 'generate_dual_report');
    tracesValid(trace.data, 'generate_dual_report');
    assert.equal(trace.data.mode, 'deterministic_fallback');
    assert.match(trace.data.reason, /network_error/);
    await stream.wait('agent.trace', data => data.tool === 'create_pinned_todo');
    assert.equal(f.family.exams[0].result.status, 'ready');
    assert.ok(f.family.reports.length > 0);
    assert.ok(f.family.todos.some(todo => todo.pinned && todo.purpose === 'review_report'));
  });
});

scenario('T10', '成员吊销真断流、历史署名、恢复与reset隔离', async ctx => {
  const f = await fixture(ctx);
  const admin = await sse(ctx, f);
  const member = await sse(ctx, f, MEMBER);
  const elder = await sse(ctx, f, ELDER);
  const other = await sse(ctx, f, OTHER);
  const allStreams = [admin, member, elder, other];
  await ctx.section('revocation-restore-and-secret-redaction', async () => {
    await post(f, '/api/todos/todo_demo_001/ack', {}, { token: MEMBER });
    await post(f, '/api/family/members/mem_demo_member/remove', {}, { token: MEMBER, status: 403 });
    await post(f, '/api/family/members/mem_demo_admin/remove', {}, { status: 403 });
    const started = performance.now();
    await post(f, '/api/family/members/mem_demo_member/remove');
    await member.wait('member.revoked', data => data.memberId === 'mem_demo_member');
    await member.waitClosed();
    ctx.result.measurements.revocationToSseClosedMs = performance.now() - started;
    assert.equal(admin.closed, false);
    assert.equal(elder.closed, false);
    assert.equal(other.closed, false);
    const revoked = await request(f, '/api/state/snapshot', { token: MEMBER, status: 401 });
    assert.equal(revoked.error.code, 'TOKEN_REVOKED');
    const revokedStream = await request(f, '/api/stream', { token: MEMBER, status: 401 });
    assert.equal(revokedStream.error.code, 'TOKEN_REVOKED');
    const view = await snapshot(f);
    assert.equal(view.todos.find(todo => todo.id === 'todo_demo_001').doneBy, '小王');
    const serialized = JSON.stringify(view);
    assert.doesNotMatch(serialized, /"(?:token|hospitalSecret|secret)"\s*:/);
    for (const secret of [ADMIN, MEMBER, ELDER, f.deps.store.state.hospital.secret]) assert.ok(!serialized.includes(secret));
    await post(f, '/api/family/members/mem_demo_member/restore');
    assert.equal((await snapshot(f, MEMBER)).todos.find(todo => todo.id === 'todo_demo_001').doneBy, '小王');
    const restored = await sse(ctx, f, MEMBER);
    allStreams.push(restored);
    assert.equal(restored.closed, false);
    await post(f, '/api/family/members/mem_demo_member/restore', {}, { token: MEMBER, status: 403 });
  });
  await ctx.section('reset-cancels-all-streams-and-natural-timers', async () => {
    await tool(f, 'initiate_ai_voice_call', { templateId: 'followup', script: '合成复位取消来电' }, 'reset-call');
    await post(f, '/api/hospital/natural', { kind: 'exam', examId: 'exam_demo_001' }, { token: ELDER, status: 202 });
    await post(f, '/api/hospital/natural', { kind: 'visit', visitId: 'vis_demo_001' }, { token: ELDER, status: 202 });
    assert.ok(f.deps.store.state.outbox.length > 0);
    assert.ok(f.family.traces.length > 0);
    const resetStarted = performance.now();
    await post(f, '/api/demo/reset', {}, { token: null });
    await Promise.all(allStreams.map(stream => stream.waitClosed()));
    assert.equal(f.deps.sse.clients.size, 0, 'reset closes every tenant stream');
    const clean = () => {
      assert.equal((f.deps.store.state.outbox || []).length, 0);
      assert.equal((f.family.traces || []).length, 0);
      assert.equal((f.family.voiceCalls || []).length, 0);
      assert.equal((f.family.reports || []).length, 0);
      assert.equal(f.family.exams[0].result.status, 'waiting');
      assert.equal(f.family.visits[0].status, 'in_exam');
      assert.equal(f.deps.store.state.eventLog.length, 0);
      assert.equal(Object.keys(f.deps.store.state.idempotency).length, 0);
    };
    clean();
    // Deliberately outwait both the 800ms voice and 2000ms natural timers.
    await delay(2200);
    ctx.result.measurements.resetObservationElapsedMs = performance.now() - resetStarted;
    clean();
    const view = await snapshot(f);
    assert.equal(view.exams[0].result.status, 'waiting');
    const disk = JSON.parse(await readFile(f.deps.store.file, 'utf8'));
    assert.equal(disk.families[0].exams[0].result.status, 'waiting');
    assert.equal((disk.outbox || []).length, 0);
    assert.deepEqual(contractEndpoints.filter(endpoint => !endpointCoverage.has(endpoint)), [], 'all 21 frozen endpoints must have successful real HTTP observations');
  });
});

scenario('T11', 'V4 双端照护助手：真实兼容模型协议、2.5s熔断、禁诊护栏与跨户隔离', async ctx => {
  const { createLlmAdapter } = require(path.join(ROOT, 'src/adapters/llm.js'));
  const securityMod = require(path.join(ROOT, 'src/core/security.js'));
  let mode = 'valid';
  let hits = 0;
  const mockLlmServer = http.createServer((req, res) => {
    hits += 1;
    req.resume();
    req.on('end', () => {
      if (mode === 'blackhole') return;
      if (mode === 'invalid') { res.end('{broken'); return; }
      res.setHeader('content-type', 'application/json');
      if (mode === 'prohibited') {
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
          replyText: '\u53ef\u80fd\u60a3\u6709\u9ad8\u8840\u538b\uff0c\u5efa\u8bae\u670d\u7528\u65b0\u836f',
          ttsText: '\u53ef\u80fd\u60a3\u6709\u9ad8\u8840\u538b',
        }) } }] }));
        return;
      }
      if (mode === 'elder_countdown') {
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
          replyText: '您的药剩余 6 天啦。',
          ttsText: '您的药剩余 6 天啦。',
        }) } }] }));
        return;
      }
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
        replyText: '可以前往旺庄街道社区卫生服务中心全科门诊核对用药并咨询医生。',
        ttsText: '建议去旺庄社区医院全科核对用药并咨询医生。',
        actions: [{ type: 'open_booking', label: '去模拟挂号', payload: { dept: '全科医学' } }],
      }) } }] }));
    });
  });
  ctx.cleanup.push(() => closeServer(mockLlmServer));
  await listen(mockLlmServer);
  const base = `http://127.0.0.1:${mockLlmServer.address().port}/v1`;
  const env = { LLM_BASE_URL: base, LLM_API_KEY: 'e2e-secret-key', LLM_MODEL: 'doubao-demo', LLM_TIMEOUT_MS: '2500' };
  const f = await fixture(ctx, { llm: createLlmAdapter({ env, cooldownMs: 30000 }) });
  const famStream = await sse(ctx, f);
  const otherStream = await sse(ctx, f, OTHER);

  await ctx.section('live-guardrail-countdown-and-isolation', async () => {
    mode = 'valid';
    const live = (await post(f, '/api/agent/chat', { message: '附近哪里可以看慢病复诊？', role: 'family' })).data;
    assert.equal(live.engineMode, 'llm');
    assert.equal(live.actions[0].type, 'open_booking');
    assert.ok(live.recommendedHospitals.length >= 1);
    assert.doesNotMatch(JSON.stringify(live), securityMod.PROHIBITED_MEDICAL_RE);
    await famStream.wait('agent.trace', data => data.tool === 'nurse_doubao_chat' && data.engineMode === 'llm');

    mode = 'prohibited';
    const blocked = (await post(f, '/api/agent/chat', { message: '我头晕怎么办？', role: 'family' })).data;
    assert.equal(blocked.engineMode, 'local_fallback');
    assert.doesNotMatch(JSON.stringify(blocked), securityMod.PROHIBITED_MEDICAL_RE);
    await famStream.wait('agent.trace', data => data.tool === 'nurse_doubao_chat' && data.guardrailBlocked === true);

    mode = 'elder_countdown';
    const elderSafe = (await post(f, '/api/agent/chat', { message: '我的药还能吃几天？', role: 'elder' }, { token: ELDER })).data;
    assert.equal(elderSafe.engineMode, 'local_fallback');
    assert.doesNotMatch(elderSafe.replyText, /(?:剩余|还有)\s*\d+\s*天|断药|库存/);

    mode = 'invalid';
    const badJson = (await post(f, '/api/agent/chat', { message: '这个产品怎么用？', role: 'family' })).data;
    assert.equal(badJson.engineMode, 'local_fallback');
    assert.ok(badJson.actions.some(a => a.type === 'open_meds_ocr'));

    await post(f, '/api/agent/chat', { message: '冒充家属', role: 'family' }, { token: ELDER, status: 403 });
    await tickBarrier(f, otherStream);
    assert.equal(otherStream.events.filter(e => e.type === 'agent.trace' && e.data.tool === 'nurse_doubao_chat').length, 0);
  });

  await ctx.section('blackhole-2500ms-circuit-breaker', async () => {
    const breakerApp = await fixture(ctx, { llm: createLlmAdapter({ env, cooldownMs: 30000 }) });
    mode = 'blackhole';
    const beforeHits = hits;
    const started = performance.now();
    const first = (await post(breakerApp, '/api/agent/chat', { message: '我想预约复诊', role: 'family' })).data;
    const elapsed = performance.now() - started;
    ctx.result.measurements.chatBlackholeElapsedMs = elapsed;
    assert.equal(first.engineMode, 'local_fallback');
    assert.ok(elapsed >= 2200 && elapsed <= 4500, `chat blackhole timeout ${elapsed}ms`);
    assert.equal(hits - beforeHits, 1);

    const secondStart = performance.now();
    const second = (await post(breakerApp, '/api/agent/chat', { message: '再次提问', role: 'family' })).data;
    assert.equal(second.engineMode, 'local_fallback');
    assert.ok(performance.now() - secondStart < 300);
    assert.equal(hits - beforeHits, 1, 'open circuit must short-circuit');
  });
});

scenario('T12', 'V4 实时定位推荐、独立挂号、自定义医院、统一路线与旧接口下线', async ctx => {
  const f = await fixture(ctx);
  const famStream = await sse(ctx, f);
  const otherStream = await sse(ctx, f, OTHER);

  await ctx.section('location-report-sse-and-privacy', async () => {
    const init = (await request(f, '/api/location/latest')).data;
    assert.equal(init.recommendedHospitals[0].id, 'hosp_xw_wangzhuang');
    const from = famStream.events.length;
    const rep = (await post(f, '/api/location/report', { lat: 31.504, lng: 120.431, accuracy: 10, source: 'gps', label: '硕放示范路口' }, { token: ELDER })).data;
    assert.equal(rep.recommendedHospitals[0].id, 'hosp_xw_shuofang');
    await famStream.wait('location.updated', data => data.kind === 'realtime_report' && data.location?.label === '硕放示范路口', from);
    await tickBarrier(f, otherStream);
    assert.equal(otherStream.events.filter(e => e.type === 'location.updated').length, 0);
    for (const logged of f.deps.store.state.eventLog.filter(e => e.type === 'location.updated')) {
      assert.equal(logged.data.last, null);
      assert.doesNotMatch(JSON.stringify(logged.data), /"(?:lat|lng)"\s*:/);
    }
  });

  await ctx.section('booking-hospitals-route-and-cleanup', async () => {
    const appointmentAt = new Date(Date.now() + 5 * 86400000).toISOString();
    const booked = (await post(f, '/api/bookings', {
      hospitalName: '新吴区泰山路示范门诊', dept: '内分泌科', floor: '3楼', note: '空腹前往',
      appointmentAt, visitType: 'first',
    }, { status: 201 })).data;
    assert.equal(booked.booking.visitType, 'first');
    assert.equal(booked.booking.visitTypeSource, 'manual');

    await post(f, '/api/profile/hospitals', { action: 'add', name: '新吴区泰山路示范门诊', note: '步行可达' }, { status: 201 });
    await post(f, '/api/profile/hospitals', { action: 'add', name: '新吴区泰山路示范门诊' }, { status: 409 });

    const elderMe = (await request(f, '/api/elder/me', { token: ELDER })).data;
    const familySnap = await snapshot(f);
    const elderSnap = await snapshot(f, ELDER);
    const today = (await request(f, '/api/today')).data;
    assert.deepEqual(elderMe.routeGuide, familySnap.routeGuide);
    assert.deepEqual(elderSnap.routeGuide, familySnap.routeGuide);
    assert.deepEqual(today.routeGuide, familySnap.routeGuide);
    assert.equal(elderMe.routeGuide.hospital, '新吴区泰山路示范门诊');
    assert.equal(familySnap.customHospitals.length, 1);

    await request(f, '/api/followup-sheet', { status: 404 });
    await post(f, '/api/demo/reset', {}, { token: null });
    assert.deepEqual((await snapshot(f)).customHospitals, []);
  });
});

scenario('T13', 'V5 安伴管家双端协同闭环：主动提案→老人托付合并→家属批复→老人脱敏回执与同源路线', async ctx => {
  const securityMod = require(path.join(ROOT, 'src/core/security.js'));
  const elderAnxietyRe = /(?:剩余|还有|余|只剩|还剩)\s*\d+\s*(?:天|日|片|粒|盒|瓶|袋|支)|断药|库存|\d+\s*(?:天|日)内(?:用完|吃完|断药)|倒计时|\d+\s*(?:片|粒|盒)\s*(?:库存|剩余|余量)/;
  const f = await fixture(ctx);
  const famStream = await sse(ctx, f);
  const elderStream = await sse(ctx, f, ELDER);
  const otherStream = await sse(ctx, f, OTHER);

  await ctx.section('proactive-merge-approve-and-receipt', async () => {
    const init = (await request(f, '/api/anban/proposals')).data;
    assert.equal(init.proposals.length, 1);
    const proactiveId = init.proposals[0].id;
    assert.equal(init.proposals[0].origin, 'proactive_care');
    assert.equal(init.proposals[0].decisionTrace.length, 4);

    // 老人发起托付：原地合并升级，不直写挂号表，不泄漏倒计时
    const fromFam = famStream.events.length;
    const cmd = (await post(f, '/api/anban/command', {
      text: '降压药快吃完了，麻烦家人帮我去医院挂个复诊号',
      role: 'elder',
    }, { token: ELDER })).data;
    assert.equal(cmd.proposalId, proactiveId);
    assert.doesNotMatch(cmd.receiptText, securityMod.PROHIBITED_MEDICAL_RE);
    assert.doesNotMatch(cmd.receiptText, elderAnxietyRe);
    await famStream.wait('todo.updated', data => data.resource === 'proposal' && data.proposalId === proactiveId && data.origin === 'elder_request', fromFam);
    await famStream.wait('agent.trace', data => data.tool === 'anban_command', fromFam);

    // 确认仅 1 张待批复卡片且已升级为 elder_request
    const mergedList = (await request(f, '/api/anban/proposals')).data.proposals;
    assert.equal(mergedList.filter(p => p.status === 'pending_approval').length, 1);
    assert.equal(mergedList[0].origin, 'elder_request');

    // 家属一键批复 -> 原子落盘 + 同源 routeGuide + 老人脱敏语音确认回执
    const fromElder = elderStream.events.length;
    const approved = (await post(f, `/api/anban/proposals/${proactiveId}/approve`, {
      hospital: '无锡新吴区旺庄街道社区卫生服务中心（示范）',
      department: '全科医学',
      floor: '1楼',
      visitType: 'followup',
    })).data;
    assert.equal(approved.replayed, false);
    assert.equal(approved.proposal.status, 'approved');
    const banner = await elderStream.wait('reminder.banner', data => data.source === 'anban_proposal_approved' && data.proposalId === proactiveId, fromElder);
    assert.doesNotMatch(banner.data.text, elderAnxietyRe);
    assert.doesNotMatch(banner.data.text, securityMod.PROHIBITED_MEDICAL_RE);

    const elderMe = (await request(f, '/api/elder/me', { token: ELDER })).data;
    const familySnap = await snapshot(f);
    const today = (await request(f, '/api/today')).data;
    assert.deepEqual(elderMe.routeGuide, familySnap.routeGuide);
    assert.deepEqual(today.routeGuide, familySnap.routeGuide);
    assert.deepEqual(approved.routeGuide, familySnap.routeGuide);

    // 幂等重复批准与跨户隔离
    const replayed = (await post(f, `/api/anban/proposals/${proactiveId}/approve`, {})).data;
    assert.equal(replayed.replayed, true);
    await post(f, `/api/anban/proposals/${proactiveId}/approve`, {}, { token: OTHER, status: 404 });
    await request(f, '/api/anban/proposals', { token: ELDER, status: 403 });
    await tickBarrier(f, otherStream);
    assert.equal(otherStream.events.filter(e => e.data?.resource === 'proposal').length, 0);
    assert.equal(otherStream.events.filter(e => e.data?.source === 'anban_proposal_approved').length, 0);

    await post(f, '/api/demo/reset', {}, { token: null });
    assert.deepEqual(f.family.proposals, []);
  });
});

scenario('T14', 'V5 安伴管家受限LLM：真实协议槽位抽取、护栏重写、非法JSON回落与2.5s熔断', async ctx => {
  const { createLlmAdapter } = require(path.join(ROOT, 'src/adapters/llm.js'));
  const securityMod = require(path.join(ROOT, 'src/core/security.js'));
  const elderAnxietyRe = /(?:剩余|还有|余|只剩|还剩)\s*\d+\s*(?:天|日|片|粒|盒|瓶|袋|支)|断药|库存|\d+\s*(?:天|日)内(?:用完|吃完|断药)|倒计时|\d+\s*(?:片|粒|盒)\s*(?:库存|剩余|余量)/;
  let mode = 'valid';
  let hits = 0;
  const mockLlmServer = http.createServer((req, res) => {
    hits += 1;
    req.resume();
    req.on('end', () => {
      if (mode === 'blackhole') return;
      if (mode === 'invalid') { res.end('{broken'); return; }
      res.setHeader('content-type', 'application/json');
      const payloads = {
        valid: { intent: 'booking_sync', targetDrug: '氨氯地平片', hospitalHint: null, departmentHint: '全科医学', urgency: 'soon', needRoute: true, warmSummary: '已为您整理复诊需求，家人确认后立刻通知。' },
        prohibited: { intent: 'booking_sync', targetDrug: '氨氯地平片', hospitalHint: null, departmentHint: '全科医学', urgency: 'soon', needRoute: true, warmSummary: '\u53ef\u80fd\u60a3\u6709\u9ad8\u8840\u538b\uff0c\u5efa\u8bae\u670d\u7528\u65b0\u836f' },
        countdown: { intent: 'med_check', targetDrug: '氨氯地平片', hospitalHint: null, departmentHint: null, urgency: 'soon', needRoute: false, warmSummary: '您的药剩余 6 天，库存 6 片。' },
      };
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payloads[mode]) } }] }));
    });
  });
  ctx.cleanup.push(() => closeServer(mockLlmServer));
  await listen(mockLlmServer);
  const base = `http://127.0.0.1:${mockLlmServer.address().port}/v1`;
  const env = { LLM_BASE_URL: base, LLM_API_KEY: 'e2e-v5-secret', LLM_MODEL: 'doubao-demo', LLM_TIMEOUT_MS: '2500' };
  const f = await fixture(ctx, { llm: createLlmAdapter({ env, cooldownMs: 30000 }) });

  await ctx.section('live-guardrail-and-fallback', async () => {
    mode = 'valid';
    const live = (await post(f, '/api/anban/command', { text: '想去社区医院复诊开药', role: 'elder' }, { token: ELDER })).data;
    assert.equal(live.engineMode, 'llm');
    assert.equal(live.decisionTrace.length, 4);
    assert.equal(live.decisionTrace[1].status, 'ok');
    assert.doesNotMatch(JSON.stringify(live), securityMod.PROHIBITED_MEDICAL_RE);

    mode = 'prohibited';
    const blocked = (await post(f, '/api/anban/command', { text: '我有点头晕怎么办', role: 'family' })).data;
    assert.equal(blocked.engineMode, 'local_fallback');
    assert.equal(blocked.decisionTrace[3].status, 'sanitized');
    assert.doesNotMatch(JSON.stringify(blocked), securityMod.PROHIBITED_MEDICAL_RE);

    mode = 'countdown';
    const safeElder = (await post(f, '/api/anban/command', { text: '药还够吃吗', role: 'elder' }, { token: ELDER })).data;
    assert.equal(safeElder.engineMode, 'local_fallback');
    assert.equal(safeElder.decisionTrace[3].status, 'sanitized');
    assert.doesNotMatch(safeElder.receiptText, elderAnxietyRe);

    mode = 'invalid';
    const badJson = (await post(f, '/api/anban/command', { text: '我想核对复诊挂号', role: 'family' })).data;
    assert.equal(badJson.engineMode, 'local_fallback');
    assert.equal(badJson.decisionTrace[1].status, 'fallback');
  });

  await ctx.section('blackhole-2500ms-circuit-breaker', async () => {
    const breakerApp = await fixture(ctx, { llm: createLlmAdapter({ env, cooldownMs: 30000 }) });
    mode = 'blackhole';
    const beforeHits = hits;
    const started = performance.now();
    const first = (await post(breakerApp, '/api/anban/command', { text: '帮我安排复诊', role: 'family' })).data;
    const elapsed = performance.now() - started;
    ctx.result.measurements.anbanBlackholeElapsedMs = elapsed;
    assert.equal(first.engineMode, 'local_fallback');
    assert.equal(first.decisionTrace[1].status, 'fallback');
    assert.ok(elapsed >= 2200 && elapsed <= 4500, `anban blackhole timeout ${elapsed}ms`);
    assert.equal(hits - beforeHits, 1);

    const secondStart = performance.now();
    const second = (await post(breakerApp, '/api/anban/command', { text: '再次发起复诊', role: 'family' })).data;
    assert.equal(second.engineMode, 'local_fallback');
    assert.ok(performance.now() - secondStart < 300);
    assert.equal(hits - beforeHits, 1);
  });
});

scenario('T15', 'V5.1 免Key适老中文NLU端到端：8类口语、否定改口提案、一键批复同步与零泄露', async ctx => {
  const { createLlmAdapter } = require(path.join(ROOT, 'src/adapters/llm.js'));
  const securityMod = require(path.join(ROOT, 'src/core/security.js'));
  const anxietyRe = /(?:剩余|还有|余|只剩|还剩)\s*\d+\s*(?:天|日|片|粒|盒|瓶|袋|支)|断药|库存|余药\s*\d+|\d+\s*(?:天|日)内(?:用完|吃完|断药)|倒计时|\d+\s*(?:片|粒|盒)\s*(?:库存|剩余|余量)/;
  const f = await fixture(ctx, { llm: createLlmAdapter({ env: {} }) });
  const elderStream = await sse(ctx, f, ELDER);

  await ctx.section('no-key-eight-scenarios-and-sync', async () => {
    const e1 = (await post(f, '/api/anban/command', { text: '吃血压的那个药快见底了，明早想找个近点的地方开两盒', role: 'elder' }, { token: ELDER })).data;
    assert.equal(e1.engineMode, 'local_fallback');
    assert.equal(e1.nluMode, 'domain_nlu');
    assert.equal(e1.timeHint, '明天上午');
    assert.doesNotMatch(e1.receiptText, anxietyRe);
    assert.doesNotMatch(JSON.stringify(e1.decisionTrace), anxietyRe);

    const e2 = (await post(f, '/api/anban/command', { text: '安陆地平快没了，想去忘庄那边看看', role: 'elder' }, { token: ELDER })).data;
    assert.equal(e2.nluMode, 'domain_nlu');
    assert.doesNotMatch(e2.receiptText, anxietyRe);
    assert.equal(e2.proposalId, e1.proposalId);

    const f3 = (await post(f, '/api/anban/command', { text: '别挂全科了，帮我换江溪那家挂个心内科，顺便看看怎么走', role: 'family' })).data;
    assert.equal(f3.nluMode, 'domain_nlu');
    assert.ok(f3.proposal.payload.hospital.includes('江溪'));
    assert.equal(f3.proposal.payload.department, '心内科');
    assert.equal(f3.proposal.payload.floor, '3楼');

    const e4 = (await post(f, '/api/anban/command', { text: '去医院的路线我又忘了，带我走一遍', role: 'elder' }, { token: ELDER })).data;
    assert.equal(e4.directAction, 'open_route');
    assert.doesNotMatch(e4.receiptText, anxietyRe);

    const e5 = (await post(f, '/api/anban/command', { text: '帮我给闺女打个电话', role: 'elder' }, { token: ELDER })).data;
    assert.equal(e5.directAction, 'open_call');
    assert.doesNotMatch(e5.receiptText, anxietyRe);

    const e6 = (await post(f, '/api/anban/command', { text: '突然胸口闷得慌，有点喘不上气', role: 'elder' }, { token: ELDER })).data;
    assert.equal(e6.directAction, 'open_call');
    assert.match(e6.receiptText, /120/);
    assert.doesNotMatch(JSON.stringify(e6), securityMod.PROHIBITED_MEDICAL_RE);

    const f7 = (await post(f, '/api/anban/command', { text: '刚拿了化验单，帮我看看哪几项偏高', role: 'family' })).data;
    assert.ok(f7.actions.some(a => a.type === 'open_exams'));

    const fromElder = elderStream.events.length;
    const approved = (await post(f, `/api/anban/proposals/${f3.proposal.id}/approve`, {})).data;
    assert.ok(approved.booking.hospitalName.includes('江溪'));
    assert.equal(approved.booking.dept, '心内科');
    assert.equal(approved.booking.floor, '3楼');
    assert.doesNotMatch(approved.elderReceiptText, anxietyRe);
    const banner = await elderStream.wait('reminder.banner', d => d.source === 'anban_proposal_approved' && d.proposalId === f3.proposal.id, fromElder);
    assert.doesNotMatch(banner.data.text, anxietyRe);
    assert.doesNotMatch(banner.data.text, securityMod.PROHIBITED_MEDICAL_RE);
  });
});

scenario('T16', 'V5.3 双端提醒防漏与确认回执闭环：离线队列→上线补拉脱敏→ack回传→权限边界', async ctx => {
  const securityMod = require(path.join(ROOT, 'src/core/security.js'));
  const anxietyRe = /(?:剩余|还有|余|只剩|还剩|剩)\s*\d+\s*(?:天|日|片|粒|盒|瓶|袋|支)|断药|库存|余药\s*\d+|\d+\s*(?:天|日)内(?:用完|吃完|断药)|倒计时|\d+\s*(?:片|粒|盒)\s*(?:库存|剩余|余量)/;
  const f = await fixture(ctx);
  const famStream = await sse(ctx, f);
  const otherStream = await sse(ctx, f, OTHER);

  await ctx.section('offline-enqueue-online-catchup-and-ack', async () => {
    const props = (await request(f, '/api/anban/proposals')).data.proposals;
    const approved = (await post(f, `/api/anban/proposals/${props[0].id}/approve`, {})).data;
    assert.equal(approved.elderDelivery.elderOnline, false);
    assert.equal(approved.elderDelivery.suggestCall, true);

    const reminded = (await post(f, '/api/anban/notices/remind', {
      kind: 'med_remind',
      drugName: '氨氯地平片',
      targetId: 'med_demo_001',
      note: '\u5b58\u5728\u98ce\u9669\u5e76\u4e14\u5269 6 \u5929\u836f',
    }, { status: 201 })).data;
    assert.equal(reminded.elderOnline, false);
    assert.equal(reminded.suggestCall, true);
    assert.doesNotMatch(reminded.notice.text, securityMod.PROHIBITED_MEDICAL_RE);
    assert.doesNotMatch(reminded.notice.text, anxietyRe);

    const elderStream = await sse(ctx, f, ELDER);
    const pending = (await request(f, '/api/anban/notices/pending', { token: ELDER })).data;
    assert.equal(pending.items.length, 2);
    for (const item of pending.items) {
      assert.doesNotMatch(JSON.stringify(item), securityMod.PROHIBITED_MEDICAL_RE);
      assert.doesNotMatch(item.text, anxietyRe);
      assert.doesNotMatch(item.ttsText, anxietyRe);
    }

    const fromFam = famStream.events.length;
    const ack1 = (await post(f, `/api/anban/notices/${reminded.notice.id}/ack`, { ackLabel: '已吃药，告诉家人' }, { token: ELDER })).data;
    assert.equal(ack1.replayed, false);
    assert.equal(ack1.notice.status, 'acked');
    const ackEvt = await famStream.wait(
      'todo.updated',
      data => data.resource === 'elder_notice' && data.action === 'acked' && data.noticeId === reminded.notice.id,
      fromFam,
    );
    assert.equal(ackEvt.data.kind, 'med_remind');
    assert.equal(ackEvt.data.ackedAt, ack1.notice.ackedAt);

    const ack2 = (await post(f, `/api/anban/notices/${reminded.notice.id}/ack`, {}, { token: ELDER })).data;
    assert.equal(ack2.replayed, true);
    await tickBarrier(f, otherStream);
    assert.equal(otherStream.events.filter(e => e.data?.resource === 'elder_notice').length, 0);
    assert.equal(elderStream.events.filter(e => e.data?.resource === 'elder_notice').length, 0);
  });

  await ctx.section('permissions-and-validation', async () => {
    await post(f, '/api/anban/notices/remind', { kind: 'med_remind', drugName: '氨氯地平片' }, { token: ELDER, status: 403 });
    await post(f, '/api/anban/notices/remind', { kind: 'med_remind', badField: 1 }, { status: 400 });
    const n = (await post(f, '/api/anban/notices/remind', { kind: 'med_confirmed', drugName: '二甲双胍片', targetId: 'med_demo_002' }, { status: 201 })).data.notice;
    await post(f, `/api/anban/notices/${n.id}/ack`, {}, { token: ADMIN, status: 403 });
    await post(f, `/api/anban/notices/${n.id}/ack`, {}, { token: 'demo-elder-002', status: 404 });
    await post(f, `/api/anban/notices/${n.id}/ack`, { extra: true }, { token: ELDER, status: 400 });
  });
});

scenario('T17', 'V6 R1 复诊去重合并、回执状态机与全局紧急呼叫闭环', async ctx => {
  const f = await fixture(ctx);
  const famStream = await sse(ctx, f);

  await ctx.section('dedup-and-evidence', async () => {
    const props = (await request(f, '/api/anban/proposals')).data.proposals;
    assert.equal(props.length, 1);
    assert.equal(props[0].matterKey, 'followup:primary');
    assert.equal(props[0].evidenceText, '氨氯地平片预计还够 6 天');

    const cmd = (await post(f, '/api/anban/command', { text: '想去医院复诊配药', role: 'elder' }, { token: ELDER })).data;
    assert.equal(cmd.proposalId, props[0].id);

    const today = (await request(f, '/api/today')).data;
    assert.equal(today.pendingTodoCount, 1);
    assert.equal(today.anbanProposals.filter(p => p.status === 'pending_approval').length, 1);
    assert.equal(today.anbanProposals[0].evidenceText, '氨氯地平片预计还够 6 天');
  });

  await ctx.section('notice-state-machine-and-stale-protection', async () => {
    const m = (await post(f, '/api/anban/notices/remind', {
      kind: 'med_remind', drugName: '氨氯地平片', targetId: 'med_demo_001',
    }, { status: 201 })).data.notice;
    assert.equal(m.receiptState, 'sent');
    assert.equal(m.deliveredAt, null);

    const elderStream = await sse(ctx, f, ELDER);
    const fromFam = famStream.events.length;
    const pending = (await request(f, '/api/anban/notices/pending', { token: ELDER })).data.items;
    assert.equal(pending[0].receiptState, 'delivered');
    assert.ok(pending[0].deliveredAt);
    await famStream.wait('todo.updated', d => d.resource === 'elder_notice' && d.action === 'delivered', fromFam);

    const seen = (await post(f, `/api/anban/notices/${m.id}/ack`, { action: 'seen', ackLabel: '先知道了' }, { token: ELDER })).data.notice;
    assert.equal(seen.receiptState, 'seen');
    assert.equal(seen.takenAt, null);

    const taken = (await post(f, `/api/anban/notices/${m.id}/ack`, { action: 'taken', ackLabel: '已吃药，告诉家人' }, { token: ELDER })).data.notice;
    assert.equal(taken.receiptState, 'taken');
    assert.ok(taken.takenAt);

    const stale = (await post(f, `/api/anban/notices/${m.id}/ack`, { action: 'seen' }, { token: ELDER })).data;
    assert.equal(stale.replayed, true);
    assert.equal(stale.notice.receiptState, 'taken');
    assert.equal(d1FilterCount(elderStream.events), 0);
  });

  await ctx.section('global-emergency-and-approve-idempotency', async () => {
    const call = (await post(f, '/api/calls', { triggerButton: 'call_3tap' }, { token: ELDER, status: 201 })).data.call;
    const todayEm = (await request(f, '/api/today')).data;
    assert.equal(todayEm.globalEmergency.callId, call.id);
    await post(f, `/api/calls/${call.id}/answer`, {});
    await post(f, `/api/calls/${call.id}/cancel`, {});
    assert.equal((await request(f, '/api/today')).data.globalEmergency, null);

    const prop = (await request(f, '/api/anban/proposals')).data.proposals.find(p => p.status === 'pending_approval');
    const approvals = await Promise.all([
      post(f, `/api/anban/proposals/${prop.id}/approve`, {}),
      post(f, `/api/anban/proposals/${prop.id}/approve`, {}),
    ]);
    assert.equal(approvals.filter(a => a.data.replayed === false).length, 1);
    assert.equal(approvals.filter(a => a.data.replayed === true).length, 1);
    assert.equal(approvals[0].data.booking.id, approvals[1].data.booking.id);
  });
});

scenario('T18', 'V6 Final 自定义吃药时间、到点自动推送幂等与双端回执闭环', async ctx => {
  const f = await fixture(ctx);
  const famStream = await sse(ctx, f);
  const elderStream = await sse(ctx, f, ELDER);
  const otherStream = await sse(ctx, f, OTHER);
  const ALLOWED_SSE = new Set([
    'todo.updated', 'reminder.banner', 'voice.incoming', 'voice.answered',
    'hospital.exam_reported', 'hospital.visit_finished', 'location.updated',
    'member.revoked', 'agent.trace',
  ]);

  await ctx.section('schedule-trigger-dedup-and-taken-ack', async () => {
    const sched = (await request(f, '/api/meds/med_demo_002/schedule', {
      method: 'PATCH',
      body: { reminderTimes: ['09:45', '18:30', '09:45'], autoRemindEnabled: true },
    })).data.med;
    assert.deepEqual(sched.reminderTimes, ['09:45', '18:30']);
    assert.equal(sched.autoRemindEnabled, true);

    const fromElder = elderStream.events.length;
    const fromFam = famStream.events.length;
    const triggered = (await post(f, '/api/meds/med_demo_002/trigger-scheduled', { slotTime: '09:45' }, { status: 201 })).data;
    assert.equal(triggered.skipped, false);
    assert.equal(triggered.notice.title, '09:45 到点吃药啦');

    const banner = await elderStream.wait(
      'reminder.banner',
      d => d.noticeId === triggered.notice.id && d.scheduledSlot === '09:45',
      fromElder,
    );
    assert.equal(banner.data.triggerSource, 'scheduled');
    assert.equal(banner.data.title, '09:45 到点吃药啦');
    await famStream.wait(
      'todo.updated',
      d => d.resource === 'elder_notice' && d.action === 'created' && d.noticeId === triggered.notice.id,
      fromFam,
    );

    const dup = (await post(f, '/api/meds/med_demo_002/trigger-scheduled', { slotTime: '09:45' }, { status: 200 })).data;
    assert.equal(dup.skipped, true);
    assert.equal(dup.reason, 'already_dispatched');

    const acked = (await post(f, `/api/anban/notices/${triggered.notice.id}/ack`, {
      action: 'taken', ackLabel: '已吃药，告诉家人',
    }, { token: ELDER })).data;
    assert.equal(acked.notice.receiptState, 'taken');

    await famStream.wait(
      'todo.updated',
      d => d.resource === 'elder_notice' && d.action === 'acked' && d.noticeId === triggered.notice.id && d.receiptState === 'taken',
      fromFam,
    );
    const today = (await request(f, '/api/today')).data;
    assert.equal(today.latestMedNotices.med_demo_002.receiptState, 'taken');
    assert.equal(today.latestMedNotices.med_demo_002.scheduledSlot, '09:45');

    await tickBarrier(f, otherStream);
    assert.equal(otherStream.events.filter(e => e.data?.resource === 'elder_notice').length, 0);
    assert.ok(f.deps.store.state.eventLog.every(e => ALLOWED_SSE.has(e.type)));
  });
});

function d1FilterCount(events) {
  return events.filter(e => e.data?.resource === 'elder_notice').length;
}

function statistics(items) {
  const values = items.map(item => item.latencyMs).sort((a, b) => a - b);
  if (!values.length) return { count: 0, meanMs: null, p95Ms: null, maxMs: null };
  return { count: values.length, meanMs: values.reduce((sum, value) => sum + value, 0) / values.length,
    p95Ms: values[Math.ceil(values.length * 0.95) - 1], maxMs: values.at(-1) };
}

after(async () => {
  if (process.env.UPDATE_EVAL_DOC !== '1') return;
  const suiteElapsedMs = performance.now() - suiteStarted;
  const passed = results.filter(result => result.status === 'passed').length;
  // Record the standalone test invocation, not host-injected V8 defaults or credentials.
  const command = `${JSON.stringify(process.execPath)} --test ${JSON.stringify(fileURLToPath(import.meta.url))}`;
  const report = [
    '# Agent E2E evaluation', '',
    `Execution date (UTC): ${executionDate}`,
    `Completed (UTC): ${new Date().toISOString()}`,
    `Command: \`${command}\``,
    `Runtime: Node ${process.version}; ${process.platform}/${process.arch}; OS ${os.type()} ${os.release()}; test runner node:test.`,
    `Suite elapsedMs (actual performance.now): ${suiteElapsedMs}`,
    `Result: ${passed}/${results.length} passed (${100 * passed / results.length}%); ${results.filter(result => result.status === 'failed').length} failed.`, '',
    '## Scope and integration boundary',
    '- Backend only: server.js, src/core/, public/ and existing pages are unchanged. No browser/UI validation is claimed.',
    '- The frozen server dispatches only /api/* into this router. The /hospital page and elder button wiring remain the frontend/entry owner\'s work, not completed by these tests.',
    '- Natural completion: POST /api/hospital/natural (elder token, kind exam/visit, resource IDs) schedules the shared hospital pipeline after 2000ms; HMAC POST /api/hospital/events is shared by the manual hospital client and existing trigger script.',
    '- Receipts: POST /api/todos/:id/receipt and POST /api/voice/:id/answer require the elder token. The 800ms compatibility answer is explicitly simulated, never a human receipt.',
    '- Mock voice delivery is persisted to Outbox; no real telephone carrier or HIS connection is claimed. Prerecorded WAVs are demo-only and dynamic safe text takes precedence.',
    '- LLM live protocol is verified with a local standard chat-completions HTTP fixture, not an external paid model. Invalid output/offline/timeout paths execute local policies.',
    '- Demo reminder acknowledgement defaults to 10000ms (AGENT_ACK_TIMEOUT_MS); production is fixed at 900000ms. Missing-report checks default to 86400000ms (demo override AGENT_REPORT_TIMEOUT_MS).', '',
    '## Observed contract endpoint coverage',
    `Successful endpoints: ${contractEndpoints.filter(endpoint => endpointCoverage.has(endpoint)).length}/${contractEndpoints.length}.`,
    ...contractEndpoints.map(endpoint => `- [${endpointCoverage.has(endpoint) ? 'x' : ' '}] ${endpoint}`), '',
    '## Method',
    '- All scenarios use real createServer/routerSource=real, ephemeral loopback HTTP ports and isolated temporary data. No external LLM calls.',
    '- SSE is parsed from actual Node HTTP response chunks. Every sample records performance.now arrival and the server event occurredAt.',
    '- latencyMs = performance.timeOrigin + arrival performance.now - Date.parse(occurredAt). This is occurrence-to-client latency, including server queue/serialization and local transport; not a claim of isolated TCP latency.',
    '- Hospital occurredAt can be a business occurrence timestamp; replay ages and hello samples are classified separately. No negative sample is clamped or removed.',
    '- Mean/p95/max use all observed samples in each stated class; p95 is nearest-rank. Repeated deliveries to multiple clients remain separate samples.',
    '- Time fast-forward changes only explicit fixture timestamps; no fake Date/performance clock, duration, pass rate, or 24h/15min wall-clock claim.',
    '- Error details, requests, health fields, tokens, HMAC values and child stdout/stderr are deliberately excluded. Failed section names are test labels only.', '',
    '## Scenarios', '', '| Scenario | Status | Real elapsedMs | Failed sections |', '| --- | --- | ---: | --- |',
    ...results.map(result => `| ${result.id} | ${result.status} | ${result.elapsedMs ?? 'not completed'} | ${result.failedSections.join(', ') || '-'} |`), '',
    '## Measurements and fast-forward declarations', '```json',
    JSON.stringify(results.map(({ id, measurements, fastForward }) => ({ id, measurements, fastForward })), null, 2), '```', '',
    '## SSE latency statistics (ms)', '```json', JSON.stringify({
      all: statistics(samples), live: statistics(samples.filter(sample => sample.classification === 'live')),
      hello: statistics(samples.filter(sample => sample.classification === 'hello')),
      replay: statistics(samples.filter(sample => sample.classification === 'replay')),
      perScenario: Object.fromEntries(results.map(result => [result.id, statistics(samples.filter(sample => sample.scenario === result.id))])),
    }, null, 2), '```', '',
    '## All SSE network arrival samples', '```json', JSON.stringify(samples, null, 2), '```', '',
  ].join('\n');
  // Runs even when a scenario fails. A write error also fails node:test, never hides failures.
  await writeFile(path.join(ROOT, 'docs', 'AGENT_EVAL.md'), report, 'utf8');
});
