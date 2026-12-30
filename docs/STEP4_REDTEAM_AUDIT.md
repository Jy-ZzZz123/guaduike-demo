# Step 4 红队审计报告（elder-link 终审）

- 审计身份：异构红队安全审计专家 + 赛事技术评审主席
- 审计时间：2026-12-12T00:54 ~ 01:01 (Asia/Shanghai)（UTC 2026-12-11T16:54 ~ 17:01）
- 审计对象：`C:\Users\22104\Desktop\1480ef68\elder-link\`（commit `ba57f6e` 基线）
- 审计方式：源码白盒 + 真实链路黑盒（8951 实盘）+ 全量回归测试
- 结论：**发现 1 个严重级路径穿越漏洞族（5 条利用链）→ 已现场修复并通过回归**；其余红线全部 PASS。

---

## 〇、执行摘要

| 类别 | 结果 |
| --- | --- |
| 全量回归测试 | **21/21 通过**（合约安全 11 项 + 智能体 E2E 10 项） |
| 真实 HMAC 外部接入 | 201 ×2，签名校验与幂等命中正常 |
| 严重漏洞 | **CVE 级：静态路由路径穿越 → `data/store.json` 全量泄露**（已修复） |
| 修复后复测 | 全部穿越载荷 403/404，正常路由零回归 |
| 合规红线（CDN/回环/OCR/医疗结论/tel:120/定位 TTL/上传限制） | 全部 PASS |
| 评测数据真实性 | `docs/AGENT_EVAL.md` 为测试自动生成的真实运行输出，已刷新至最新 |

---

## 一、全量回归与真链路验证 —— PASS

### 1.1 测试套件

| 套件 | 命令 | 结果 | 耗时 |
| --- | --- | --- | --- |
| 合约与安全 | `node --test tests/contract_security.test.mjs` | **11/11** | 233ms |
| 智能体 E2E | `node --test tests/agent_e2e.test.mjs` | **10/10** | 9523ms |

注：原 18 项 = 合约 8 + E2E 10；本次红队新增 3 项路径穿越回归用例，合计 21 项全绿。

### 1.2 8951 端口与真实 HMAC

- 审计开始时 8951 已有旧进程（PID 61304，加载的是存在穿越漏洞的旧 `server.js`）——漏洞即在此实盘进程上黑盒复现。
- 修复后已重启 8951（后台常驻，加载修复版代码）。
- `node scripts/demo_hospital_trigger.mjs` 实测：
  - `exam.result_ready` → HTTP **201**（签名 `6f7502f5…`，幂等键命中机制正常）
  - `visit.finished` → HTTP **201**（签名 `f37632cb…`，自动生成复诊待办 `todo_mxj8cgkdf2f0da58`）
  - 医院事件经 Agent 翻译链路产出置顶待办与双视角报告，家属端 SSE 应秒亮。

---

## 二、重点红队安全与合规审查 —— 逐项判定

### 2.1 Step 3 静态路由改动审查 —— **FAIL → FIXED**

**漏洞（实测，旧代码实盘复现）：**

| # | 载荷（原始 HTTP） | 旧行为 | 危害 |
| --- | --- | --- | --- |
| C1 | `GET /public/..%2fserver.js` | 200 | 服务端源码泄露 |
| C2 | `GET /public/%2e%2e%2fdata%2fstore.json` | **200** | **数据存储全量泄露：全部 Token、成员姓名/电话、求助症状、定位快照、审计日志** |
| C3 | `GET /public/..%5cdata%5cstore.json` | **200** | 同上（Windows 反斜杠分隔符穿越） |
| C4 | `GET /data%5cstore.json` | **200** | 根白名单分支只检查 `/` 未检查 `\`，直达数据目录 |
| C5 | `GET /server.js` | 200 | 根白名单按扩展名放行 `.js`，`server.js` 源码可直读 |

根因：`serveStatic` 的 `/public/` 分支以仓库根 `ROOT` 而非 `public/` 目录为解析根，`safeResolve` 只防逃出 ROOT、不防逃出 `public/` 前缀；根白名单分支未拦截反斜杠、且按扩展名通配放行。

**修复（`server.js`）：**
1. 新增 `PUBLIC_ROOT = path.join(ROOT, 'public')`，`/public/*` 一律以 `public/` 自身为根做 `safeResolve`，前缀逃逸 → 403。
2. 根目录白名单从「扩展名通配」改为**显式文件名集合** `ROOT_FILES`（仅 3 个 HTML、2 个 CSS、5 张演示截图），并同时拒绝 `/` 与 `\` 两类分隔符 → `server.js`、`data\store.json` 均不可达。
3. `safeResolve` 增加 NUL 字节拦截。

**修复后实盘复测（原始 HTTP 发包，全部达标）：**

```
/public/../server.js          => 404    /public/..%2fserver.js        => 403
/public/%2e%2e%2fdata%2fstore.json => 403 /public/..%5cdata%5cstore.json => 403
/data%5cstore.json            => 404    /server.js                    => 404
/v5-assets/../package.json    => 404    /public/shared/（目录）        => 404 无列表
/public/elder/                => 200    /elder /family /hospital       => 200
/elder.html                   => 200    /public/shared/api.js         => 200
/api/health                   => 200    /api 未知端点                  => 404 JSON(NOT_FOUND)
```

- 目录列表：目录无 `index.html` → 404，有则返回 `index.html`，物理上不可能出现目录枚举输出。
- `/api/*` 在静态服务之前短路进入业务路由，实测 `/api/health` 200、未知 API 404 JSON，未被静态路由误拦截。

**回归护栏**：新增 3 个测试用例固化至 [tests/contract_security.test.mjs](tests/contract_security.test.mjs)（「/public/ 前缀逃逸全部拒绝」「根白名单拒绝反斜杠绕过与源码直读」「v5-assets 逃逸拒绝、目录无列表、/api 不被误拦截」）。

### 2.2 权限与多租户隔离审计 —— PASS

- **成员移除后旧 Token 全端点吊销（实盘黑盒压测）**：管理员移除 `mem_demo_member`（demo-member-002）后，用旧 Token 依次探测 **21 个 API 端点**（snapshot / members / todos / requests / exams / visits / location / location.share / requests / exams 上传 / agent.run / pin / remind / ack / receipt / voice.answer / hospital.natural / member.remove / member.restore / elder.me），**100% 返回 401**；`GET /api/stream` 重连亦 401。`/api/health` 为无鉴权健康检查（设计内 200）。restore 后旧 Token 恢复有效（软删除设计），随后 reset 复位。
- 机制核查：[src/routes/index.js](src/routes/index.js) `context()` 在角色校验之前先判 `status === 'removed'` → 401 `TOKEN_REVOKED`；`handle()` 收尾二次校验防 TOCTOU；[src/core/auth.js](src/core/auth.js) `revokeMember` 同时 `closeMember` 断流 + 广播 `member.revoked`。测试 T10 验证「吊销真断流 + 历史署名保留 + restore + reset 隔离」。
- **前端 Token 抹除**：[public/shared/api.js](public/shared/api.js) `resolveToken` 在页面加载首行执行：URL `?token=`/`?t=` 优先 → 写入**本标签页 sessionStorage**（不落 localStorage）→ `history.replaceState` 立即抹除 URL 参数。老人端 [public/elder/elder.js](public/elder/elder.js) 与家属端 [public/family/family.js](public/family/family.js) 均在建立 SSE 连接（`channel.start()`）之前完成抹除，故：
  - 浏览器历史/地址栏/截图不再残留敏感 Token；
  - 局域网扫码首屏登录不受影响（token 在抹除前已被读取并用于后续所有请求）。
- 补充观察（提示级）：角色切换胶囊 `setToken` 会按用户主动操作把演示 Token 写入 localStorage；仅演示身份，非敏感凭证，且 sessionStorage 优先读取不受污染。

### 2.3 离线与真机红线审计 —— PASS

- **零外部 CDN**：全局检索 `public/`、`server.js`、`src/` 中 `http(s)://` 外链 → **0 命中**。仅存的匹配为：注释文案、SVG 的 `xmlns` 命名空间声明（非网络请求）、`docs/` 内的 JSON Schema 示例。字体/图标/二维码均本地实现（[public/shared/qr-svg.js](public/shared/qr-svg.js) 纯 JS 生成）。
- **零业务逻辑 localhost 硬编码**：`127.0.0.1`/`localhost` 仅出现在 ①`server.js` 启动横幅（红线允许）②`scripts/`、`tests/`、`e2e.cjs`（红线允许）③`src/routes/index.js` 的 `new URL(req.url, 'http://local')` 解析基址（非网络目标）。唯一业务代码出现点是 [public/hospital/hospital.js](public/hospital/hospital.js) L7 的**回环地址检测**——它不发起任何指向回环的请求，仅用于提示「当前为本机回环地址，手机无法访问，请改用局域网 IP 打开本页再扫码」，属 UX 防护而非硬编码依赖，判定合规。前端所有请求一律相对路径（`/api/...`），双手机局域网 IP 扫码零异常。

### 2.4 医疗与隐私合规红线 —— PASS

- **无医疗 OCR**：全仓检索 `OCR/ocr/光学识别/文字识别` → 0 实现；`src/services/exams.js` 只做「传输与查看」（`readImage` 直接吐原始字节 + `nosniff`）；Agent 工具 [src/agent/tools.js](src/agent/tools.js) 明确拒绝 `source: 'ocr'`（测试 T08「禁止OCR」验证），且 trace 里写明「不从图片识别医疗内容」。
- **无越权医疗结论/处方**：`diagnosis`/`prescriptions` 仅作为**医院 provider 事件字段**原样转录展示（HMAC 验签后），Agent 不生成新医疗结论、不生成新处方（[src/agent/engine.js](src/agent/engine.js) 注释「仅转录医院已经提供的用药交代，由家属核对，不生成新处方」）；所有双视角报告强制附加 `disclaimer: '演示数据；仅供核对参考，不构成医疗结论或处方'`，未授权病史时输出「未提供已授权基础病史，不推测基础疾病」。
- **双端常驻 `tel:120` 入口完好**：老人端 [public/elder/index.html](public/elder/index.html) 3 处（SOS 常驻按钮、求助页急症提示、大按钮）+ 求助接口返回 `emergencyAction: 'tel:120'`；家属端 [public/family/index.html](public/family/index.html) header 常驻「急救 120」pill；旧版 [family.html](family.html) 亦有。胸痛/呼吸困难按钮直接引导拨打 120、不让用户等 AI。
- **位置数据零轨迹 + 15 分钟 TTL 完好**：
  - 存储结构只有 `locationShare { active, expiresAt, last }`，**无 history/track/trajectory 类字段**；`eventLog` 中 `location.updated` 事件在写入时即被 [src/services/state.js](src/services/state.js) `publishLocation` 强制改写为 `last: null`（重放日志不能成为历史轨迹）；
  - `geofence.sweepExpiredLocations` 到期后**物理清空** `active/expiresAt/last` 并 `persist()`，双清扫路径（读接口 `state.sweep()` + 调度器 `onTick`）均在位，测试 T02 验证「15分钟TTL、双清扫、隐私回放与重载」；
  - 实盘抽查 `data/store.json`：两租户 `locationShare` 均为 `active:false, expiresAt:null, last:null`，eventLog 中 location 事件 0 条。
- **图片上传 5MB + magic bytes 完好**：[src/routes/index.js](src/routes/index.js) `body()` 以 `MAX_BODY_BYTES = 5MiB` 限流（超限 413 `PAYLOAD_TOO_LARGE`，先排空再响应避免 RST）；[src/core/security.js](src/core/security.js) `detectImageMagic` 只认 PNG/JPEG/WebP 文件头且必须与声明 `mimeType` 一致（不信任 Content-Type）；`readImage` 路径白名单正则 `^[a-f0-9]{24}/[a-f0-9]{16}\.(png|jpg|webp)$` 阻断二次穿越。测试 T08 + 合约「伪造图片文件头被拒」双覆盖。

### 2.5 评测数据真实性复核 —— PASS

- [docs/AGENT_EVAL.md](docs/AGENT_EVAL.md) 由 [tests/agent_e2e.test.mjs](tests/agent_e2e.test.mjs) 末尾**自动写盘**（非手工编造），内容含执行时间戳、命令、Node 版本、逐场景真实 elapsedMs、232 条 SSE 网络到达样本（每条含 `occurredAt` 服务端时间与 `performance.now` 客户端到达时间，负值 hello 样本未清洗）。
- 交叉核验：修复前我实跑输出 `T01 183.8855 / T02 84.8531 / … / duration 9425.9049` 与文档上轮记录（`183.1326 / 84.7407 / … / 9293.4712`）量级一致、逐项吻合；本轮修复后重跑输出 `T01 193.6186 / … / duration 9523.2874`，文档已自动刷新为 `Execution date 2026-12-11T16:58:25.368Z / elapsedMs 9360.52 / 10/10`，与本次实测一一对应。**无虚构指标**。

---

## 三、修复清单（本次 Step 4 产出）

| 文件 | 改动 | 性质 |
| --- | --- | --- |
| [server.js](server.js) | `/public/` 以 `PUBLIC_ROOT` 为解析根；根白名单改显式文件名集合并拒绝反斜杠；`safeResolve` 加 NUL 拦截 | **安全修复** |
| [tests/contract_security.test.mjs](tests/contract_security.test.mjs) | +3 项路径穿越回归用例（8 → 11） | **回归护栏** |
| [docs/AGENT_EVAL.md](docs/AGENT_EVAL.md) | 修复后重跑 E2E 自动刷新实测报告 | **数据刷新** |

8951 已重启并加载修复版代码，实盘复测全部穿越载荷 403/404，业务路由零回归。

## 四、遗留观察（提示级，非阻塞）

1. CORS 为 `access-control-allow-origin: *`——演示环境多设备直连的便利设计；生产建议收敛为局域网 origin 白名单。
2. `POST /api/demo/reset` 在 demoMode 下无鉴权（评委中控台便利设计），生产 `demoMode: false` 时自动 403，已在代码中闭合。
3. 医院台页面的 HMAC 密钥输入框与演示密钥为合成演示值；生产由环境变量 `HOSPITAL_SECRET` 覆盖，密钥不出现在前端。

## 五、终审结论

**通过。** Step 2A/2B/3 合并后的代码存在 1 个严重级静态路由路径穿越漏洞族（可全量拖取 `data/store.json` 敏感数据），已当场修复、加回归护栏、重启服务复测，21/21 测试全绿；权限吊销、Token 抹除、离线真机、医疗隐私红线与评测数据真实性均复核 PASS。仓库可进入 `step4-redteam-verified` 打标。
