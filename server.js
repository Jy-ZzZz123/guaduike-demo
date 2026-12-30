'use strict';

/**
 * server.js — elder-link 单进程服务入口。
 *
 * 职责：
 *  - 监听 0.0.0.0，打印所有本机局域网 IPv4 访问地址（手机扫码直连）。
 *  - 可选 HTTPS（环境变量 HTTS_CERT / HTTPS_KEY 指定证书与私钥），默认 HTTP 启动，
 *    避免手机端证书告警。
 *  - 静态服务：/elder / /family / /pair / /hospital / public/** 零依赖直出。
 *  - 只读挂载 `/v5-assets/*` -> `../1480ef68/web/*`（复用 V5.1 规则与插画资产），
 *    带路径穿越防护，绝不写回 V5.1 仓库。
 *  - 核心防冲突挂载：启动时探测 `src/routes/index.js`，存在则挂真实业务路由，
 *    否则自动降级挂载 `src/routes/stub_routes.js`（前后端并行开发零冲突）。
 *
 * 所有文件路径使用 `path.join`，Windows / macOS 跨平台。
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');

const createStore = require('./src/core/store').createStore;
const createSseHub = require('./src/core/sse').createSseHub;
const createAuth = require('./src/core/auth').createAuth;
const security = require('./src/core/security');
const geofence = require('./src/core/geofence');
const createScheduler = require('./src/core/scheduler').createScheduler;
const { loadEnvIntoProcess } = require('./src/adapters/llm');

const ROOT = __dirname;
const V5_WEB_ROOT = path.join(ROOT, '..', '1480ef68', 'web'); // 只读挂载 V5.1 静态站
const PUBLIC_ROOT = path.join(ROOT, 'public');

/** 根目录显式白名单：默认留空，拒绝一切根目录静态直读，杜绝源码/数据泄露与旧残留文件依赖。 */
const ROOT_FILES = new Set();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
};

/** 路径穿越防护：解析并确认目标仍位于 root 之内。 */
function safeResolve(root, rel) {
  if (typeof rel !== 'string' || rel.includes('\0')) return null;
  const full = path.resolve(root, rel);
  const relCheck = path.relative(root, full);
  if (relCheck === '') return full;
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) return null;
  return full;
}

function createServer(options = {}) {
  const dataDir = options.dataDir || path.join(ROOT, 'data');
  const host = options.host || '0.0.0.0';
  const port = options.port != null ? Number(options.port) : Number(process.env.PORT || 8951);
  const useHttps = !!options.https || !!(process.env.HTTPS_CERT && process.env.HTTPS_KEY && fs.existsSync(process.env.HTTPS_CERT) && fs.existsSync(process.env.HTTPS_KEY));
  const hospitalSecret = options.hospitalSecret || process.env.HOSPITAL_SECRET || null;

  /* ---------------- 组装依赖 ---------------- */
  const store = createStore({ dataDir });
  const sse = createSseHub({ store });
  const auth = createAuth(store, sse);
  const scheduler = createScheduler({ mode: store.state.schedulerMode === 'production' ? 'production' : 'demo' });

  /* ---------------- 防冲突路由挂载 ---------------- */
  let routerModule = require('./src/routes/stub_routes');
  let routerSource = 'stub';
  const realRoutePath = path.join(ROOT, 'src', 'routes', 'index.js');
  if (fs.existsSync(realRoutePath)) {
    try {
      routerModule = require(realRoutePath);
      routerSource = 'real';
    } catch (e) {
      if (e && e.code !== 'MODULE_NOT_FOUND') throw e;
    }
  }
  const router = routerModule.createRouter({ store, auth, sse, security, geofence, scheduler, ...(options.llm ? { llm: options.llm } : {}), config: { hospitalSecret, demoMode: store.state.demoMode } });

  /* ---------------- 静态服务 ---------------- */
  function serveStatic(req, res, pathname) {
    let file = null;
    let isV5 = false;

    if (pathname === '/' || pathname === '' || pathname === '/elder' || pathname === '/elder/' || pathname === '/elder.html') {
      file = path.join(ROOT, 'public', 'elder', 'index.html');
    } else if (pathname === '/family' || pathname === '/family/' || pathname === '/family.html') {
      file = path.join(ROOT, 'public', 'family', 'index.html');
    } else if (pathname === '/hospital' || pathname === '/hospital/') {
      file = path.join(ROOT, 'public', 'hospital', 'index.html');
    } else if (pathname === '/pair' || pathname === '/pair/' || pathname === '/pair.html') {
      file = path.join(PUBLIC_ROOT, 'pair', 'index.html');
    } else if (pathname.startsWith('/v5-assets/')) {
      const rel = pathname.slice('/v5-assets/'.length);
      file = safeResolve(V5_WEB_ROOT, rel);
      isV5 = true;
    } else if (pathname.startsWith('/public/')) {
      // 以 public/ 自身为根解析：/public/../server.js 之类的前缀逃逸一律落到根外 -> 403。
      const rel = pathname.slice('/public/'.length);
      file = safeResolve(PUBLIC_ROOT, rel);
      if (file) {
        try {
          if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
        } catch (_e) { /* handled below */ }
      }
    } else {
      // 根目录下的白名单静态文件（仅显式名单，且拒绝一切路径分隔符）
      const rel = pathname.replace(/^\/+/, '');
      if (!rel || rel.includes('/') || rel.includes('\\') || !ROOT_FILES.has(rel)) return false;
      file = safeResolve(ROOT, rel);
    }

    if (!file) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('forbidden');
      return true;
    }

    let stat;
    try {
      stat = fs.statSync(file);
    } catch (_e) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return true;
    }
    if (stat.isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return true;
    }

    const ext = path.extname(file).toLowerCase();
    const headers = { 'content-type': MIME[ext] || 'application/octet-stream' };
    if (ext === '.html' || ext === '.css' || ext === '.js' || ext === '.mjs' || ext === '.json' || ext === '.webmanifest') {
      headers['cache-control'] = 'no-store';
    } else {
      headers['cache-control'] = isV5 ? 'public, max-age=3600' : 'no-store';
    }
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
    return true;
  }

  /* ---------------- 主处理 ---------------- */
  const handler = async (req, res) => {
    const u = new URL(req.url, 'http://local');
    let pathname;
    try {
      pathname = decodeURIComponent(u.pathname);
    } catch (_e) {
      pathname = u.pathname;
    }

    if (pathname.startsWith('/api/') || pathname === '/event-stream') {
      try {
        const handled = await router.handle(req, res);
        if (handled) return;
      } catch (e) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: '服务内部错误。', retryable: true, details: {} }, requestId: store.makeId('req') }));
        return;
      }
      // 未处理的 API 路由 -> 404
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: '接口不存在。', retryable: false, details: {} }, requestId: store.makeId('req') }));
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (store.state.demoMode && !u.searchParams.get('token')) {
        if (pathname === '/' || pathname === '' || pathname === '/family' || pathname === '/family/' || pathname === '/family.html') {
          res.writeHead(302, { location: '/family?token=demo-member-admin', 'cache-control': 'no-store' });
          res.end();
          return;
        }
        if (pathname === '/elder' || pathname === '/elder/' || pathname === '/elder.html') {
          res.writeHead(302, { location: '/elder?token=demo-elder-001', 'cache-control': 'no-store' });
          res.end();
          return;
        }
      }
      if (serveStatic(req, res, pathname)) return;
    }

    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  };

  const server = useHttps
    ? https.createServer({ key: fs.readFileSync(process.env.HTTPS_KEY), cert: fs.readFileSync(process.env.HTTPS_CERT) }, handler)
    : http.createServer(handler);

  return { server, deps: { store, sse, auth, security, geofence, scheduler }, routerSource, useHttps, host, port, hospitalSecret };
}

/** 枚举本机局域网 IPv4 地址。 */
function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

function printBanner(port, useHttps, routerSource, store) {
  const scheme = useHttps ? 'https' : 'http';
  const lines = [];
  lines.push('');
  lines.push(`elder-link 服务已启动 (${scheme}, 路由源: ${routerSource})`);
  lines.push(`  老人端:   ${scheme}://127.0.0.1:${port}/elder?token=demo-elder-001`);
  lines.push(`  家属端:   ${scheme}://127.0.0.1:${port}/family?token=demo-member-admin`);
  lines.push(`  医院台:   ${scheme}://127.0.0.1:${port}/hospital`);
  lines.push(`  健康检查: ${scheme}://127.0.0.1:${port}/api/health`);
  lines.push(`  V5 资产:  ${scheme}://127.0.0.1:${port}/v5-assets/index.html`);
  for (const ip of lanAddresses()) {
    lines.push(`  局域网中控: ${scheme}://${ip}:${port}/hospital`);
    lines.push(`  局域网老人: ${scheme}://${ip}:${port}/elder?token=demo-elder-001`);
    lines.push(`  局域网家属: ${scheme}://${ip}:${port}/family?token=demo-member-admin`);
  }
  lines.push(`  演示 Token: elder=demo-elder-001 | admin=demo-member-admin | member=demo-member-002`);
  lines.push(`  数据文件: ${store.file}`);
  lines.push('');
  console.log(lines.join('\n'));
}

function main() {
  loadEnvIntoProcess(ROOT);
  const app = createServer();
  app.server.listen(app.port, app.host, () => {
    printBanner(app.port, app.useHttps, app.routerSource, app.deps.store);
    app.deps.scheduler.start();
  });
}

if (require.main === module) {
  main();
}

module.exports = { createServer, printBanner, lanAddresses, safeResolve, MIME };
