# 《挂对科》V5.1 静态资产盘点与升级基线

> V5.1 合并升级摘要：主项目名统一恢复为《挂对科》；新增零依赖适老领域中文 NLU 引擎 `src/agent/nlu.js`（免外部 API Key 支持动态家庭词典、同音/模糊纠偏、复合长句多意图与否定改口解析）并接入确定性 4 节点状态机；家属端首页「挂对科 · 协同中枢」瘦身至半屏以内（320–360px），右下角悬浮入口轻量化为 48×48px 圆形徽标按钮。

以下为早期改造前静态基线记录：

- 盘点时间：2026-12-09
- 盘点对象：`1480ef68/`（挂对科 V5.1 静态家属端，`package.json` → `guaduike-family-v5@5.1.0`）+ `elder-link/`（长辈零安装三键原型 + 需求对齐文档）
- 盘点方式：目录全量遍历 + 源码定点阅读（`web/index.html`、`web/app.js`、`web/family-v5.js`、`web/styles.css`、`web/design-system.css`、`build.cjs`、`server/index.js`）+ 关键选择器/接口名 grep
- 结论一句话：**V5.1 是「零依赖纯静态 PWA + 可选 Node 增强后端」的双模站**，家属端 4 个底部 Tab（首页/就医/报告/我的）承载 AI 导诊与 4 步就医进度，所有语音/音频资产当前**完全缺失**，是本轮改造要补的第一块。

---

## 1. 仓库结构总览

```
1480ef68/                      ← 项目根（当前工作目录）
├─ elder-link/                 ← 长辈端零安装原型（本轮改造主战场）
│  ├─ elder.html   4.1 KB      长辈三键页（身体不舒服 / 需要人陪 / 刚看完病）
│  ├─ elder.css    2.9 KB      字号 ≥20px、按钮 ≥72px、一屏不滚动
│  ├─ family.html  5.4 KB      家属接收页（.pinbar 置顶待办 + SSE）
│  ├─ family.css   4.3 KB
│  ├─ pair.html    1.9 KB      双屏演示（390×844 两个 iframe，自动点击老人按钮）
│  ├─ server.js    5.7 KB      原生 http：静态 + /api + SSE，端口 8951，零依赖
│  ├─ e2e.cjs      4.4 KB      端到端断言脚本
│  ├─ shot-*.png   5 张        演示截图（老人页/家属页/配对页）
│  ├─ 需求对齐与实施方案.md 17.8 KB   七条需求的架构/数据模型/分期（改造依据）
│  └─ docs/V5_INVENTORY.md     ← 本文件（Step 0 产出）
└─ 1480ef68/                   ← V5.1 静态站本体
   ├─ web/                     ← 源码（唯一可编辑入口）
   │  ├─ index.html   48.5 KB  单页多视图应用（7 个 .view + V5 壳层 4 Tab）
   │  ├─ app.js      116.8 KB  视图路由 + 分步导诊 + 结果 + 路线 + 打印
   │  ├─ data.js     137.1 KB  规则库（症状/科室/院区/楼层，纯数据）
   │  ├─ v2-ext.js    41.5 KB  文字规则、设置、草稿、朗读、分享、缓存提示
   │  ├─ family-v5.js 107.6 KB V5 家属端壳层（请求/授权/计划/报告/AI 卡/进度条）
   │  ├─ family.js   109.7 KB  本机家庭卡、接收校验、二维码
   │  ├─ qr.js        13.7 KB  二维码编码
   │  ├─ styles.css   50.6 KB  主样式（--scale 适老化倍率在此定义）
   │  ├─ design-system.css 38.4 KB  统一视觉层 + 断点矩阵
   │  ├─ family-v5.css 32.8 KB V5 壳层样式（含 .v5-progress 进度条）
   │  ├─ family.css   15.2 KB
   │  ├─ v2-ext.css    7.5 KB
   │  ├─ privacy.html 13.6 KB  隐私说明（键清单/备份/分类删除）
   │  ├─ selftest-v5.html 22.7 KB  V5 自检页（iframe 375/768/1440 三档）
   │  ├─ sw.js         8.8 KB  Service Worker（CACHE + ASSETS 清单）
   │  ├─ manifest.json   1.0 KB  PWA 清单
   │  ├─ hospital-floor-schema.md 3.4 KB  楼层结构（自绘院区示意）
   │  ├─ icon*.png / icon.svg / og-1200x630.png / hero-illustration.png / favicon.ico / care-illustration.svg / demo-medicine.svg
   │  └─ dist/                  ← build.cjs 产物（37 个公共文件，勿手改）
   ├─ server/index.js 47.9 KB   可选增强后端（兼容大模型代理 + 家庭成员/请求/计划/时间线）
   ├─ server/data.json 3.9 KB
   ├─ server/API_CONTRACT.md 45.8 KB  接口契约（改造时必须对齐）
   ├─ build.cjs        6.0 KB   构建：SRI + 冻结校验 + release-manifest.json
   ├─ _serve.js        0.9 KB   本地预览（8899）
   ├─ package.json      401 B   scripts: build / start / serve:static / pack
   ├─ .env.example      842 B   LLM_API_KEY / BASE_URL / PORT / ALLOWED_HOSTS / ALLOWED_ORIGINS / DEMO_MODE
   ├─ qa/                       ← 证据与自动化（v4 / v42 / v43 / v5 / v51-*，含 PNG/PDF/JSON 报告）
   ├─ release/                  ← 已打包 zip：V4.3-demo、V5.1-static-dist、V5.1-cloud-bundle
   └─ 文档：README / ARCHITECTURE / DESIGN_SYSTEM / CHANGELOG / RELEASE_CHECKLIST / SECURITY_AND_PRIVACY /
            KNOWN_ISSUES / FINAL_QA_REPORT / DEPLOYMENT_REPORT / 等
```

体量特征：**代码 0 依赖**（Node 原生 + 浏览器原生），仓库重量几乎全在 `qa/` 的截图与 PDF 证据、`release/` 的 zip（V5.1 静态包 597 KB、云端包 1.2 MB）。

---

## 2. 页面入口

| 入口 | 文件 | 用途 | 关键说明 |
| --- | --- | --- | --- |
| 家属端主应用 `/` | `web/index.html` | 单页应用，7 个 `.view` + V5 壳层 | 首屏默认 `#view-v5`；旧视图 `triage/family/route/checklist/escort/about` 通过 `data-view` 切换 |
| V5 底部 4 Tab | `#v5-tab-home / care / reports / mine` | 首页 / 就医 / 报告 / 我的 | `role="tab"` + `aria-controls="v5-shell-*"`，是 V5 唯一导航层（`app.js:1800+` 接管） |
| 隐私说明 | `web/privacy.html` | 本机数据键清单、备份、分类删除 | 独立页面，与首页各自读键，不互写 |
| V5 自检页 | `web/selftest-v5.html` | iframe 375 / 768 / 1440 三档尺寸自检 | 375px 基线在这里被显式使用 |
| 演示双屏 | `elder-link/pair.html` | 390×844 两屏并排，1.4 s 后自动点老人按钮 | 只用于演示链路，不参与生产路由 |
| 长辈端 | `elder-link/elder.html?t=<token>` | 三个大按钮 + 6 个症状二级页 | 零安装零注册，写入点唯一：`POST /api/requests` |
| 家属接收端（原型） | `elder-link/family.html` | 置顶待办条 + SSE 秒亮 + ack | `.pinbar` 是未来「置顶待办」的雏形 |
| 构建产物 | `web/dist/` | 与 `web/` 同字节发布（37 文件） | 任何 `web/` 改动后必须 `node build.cjs` |

加载顺序（`index.html` 底部 script）：`data.js → app.js → v2-ext.js → qr.js → family.js → family-v5.js`。顺序不可调换：`app.js` 依赖 `data.js` 的规则表，`family-v5.js` 依赖 `app.js` 暴露的 `GMK` 全局。

---

## 3. 核心交互一：AI 辅助导诊

存在**两条互不相同的 AI 链路**，改造时不能混为一谈：

### 3.1 规则导诊（离线、确定性、默认路径）
- 引擎：`web/app.js` 的分步状态机，`VIEWS` 含 `triage`（`app.js:258`）。
- 步骤：给谁看 / 多大年纪 → 哪儿不舒服（`SYMPTOMS` 大类）→ 细分症状多选 → 基础病 → 复核 → 结果。
- 进度持久化：`localStorage['gmk.v2.triage']`（`app.js:26-43`），断点续填条插在 `#view-triage` 顶部（`app.js:67`）；**只写本机，不上传**；读取失败会锁存 `triageStorageBlocked`，拒绝覆盖旧记录。
- 结果页固定文案：`这是导诊建议，不是医疗结论。症状突然严重时，先呼叫急救。`（`app.js:628`），紧急态触发 `body[data-emergency=true]` 全局拦截（遮罩 + 120 + 阻断挂号/支付/打印）。
- 数据来源：`web/data.js`（137 KB 纯规则表，无网络调用）。

### 3.2 V5 家属端「AI 导诊建议」卡（按授权字段渲染）
- 渲染点：`web/family-v5.js:1057` `detailCard('AI 导诊建议')`。
- 数据来自长辈端共享的 `triage` 字段；未授权时**不推测科室/医院/紧急程度**，只显示：`本次未共享导诊建议，不推测科室、医院或紧急程度。`（`family-v5.js:1068`）。
- 授权判据：`request.authorization.status === 'granted'` + `fields` 含 `triage`；过期即 `authorization.status='expired'` 并清空共享明细（`family-v5.js:540-550`）。
- 报告侧另有「AI 辅助解读」：`family-v5.js:1408` 区分 `live_llm` / `fallback` 来源标签，合规声明固定在 `index.html:193`：`报告由家属拍照上传，AI 辅助解读，仅供参考，以医生医疗结论为准`；落到 `POST /api/reports/parse`（`server/index.js`，Key 为空时自动降级本地规则摘录）。
- 大字牌：导诊结论回流到 `.d-board`（`family-v5.js:1312` 的 `sd-urg` 行：`导诊参考：<科室>（本机规则整理，到院请医生或导医确认）`）。

**改造红线**：AI 只出「建议/参考」，不出现医疗结论、处方、真实挂号回执；无授权即无内容，禁止用兜底文案假装有数据。

---

## 4. 核心交互二：4 步就医进度条

- DOM：`index.html:157`
  ```html
  <div class="v5-care-progress-bar">
    <ol class="v5-progress" id="v5-care-progress" aria-label="本次就医四步进度">
      <li><span>1</span><b>症状<br>描述</b></li>
      <li><span>2</span><b>AI导诊<br>建议</b></li>
      <li><span>3</span><b>家属协助<br>挂号</b></li>
      <li><span>4</span><b>就医完成<br>/报告</b></li>
    </ol>
    <p id="v5-progress-note" class="v5-muted"></p>
  </div>
  ```
  同一结构在 `index.html:143` 还有一份（首屏/演示区副本），两处必须同步改。
- 样式：`web/family-v5.css` 的 `.v5-progress` / `.v5-care-progress-bar`。
- 逻辑：`family-v5.js:1285 paintProgress(target, step, finished)` —— 逐项 toggle `is-complete` / `is-current`，完成项把序号换成 `✓`，当前项写 `aria-current="step"`；`finished` 时全部置完成。
- 状态映射（`renderCare`，`family-v5.js:1294-1302`）：
  | 条件 | step 值 | 读法 |
  | --- | --- | --- |
  | 无 request | `-1` | 未开始，「收到请求后开始协助」 |
  | 有 request（未保存计划） | `2` | 前两步完成，停在第 3 步「家属协助挂号」 |
  | 计划已保存 / `status='planned'` | `3` | 停在第 4 步 |
  | `status='closed'` | `3` + `finished` | 四步全绿，「请求已结束」 |
- 底部说明文案（`#v5-progress-note`）随状态切换，且明确写「**不代表已挂号或就诊完成**」——进度条是家属自述，不是医院回执。
- 另有 `standaloneProgress()`（`family-v5.js:552`）给离线 mock 状态机输出同构进度，供无后端演示用。

**改造红线**：进度只能由「本人确认 + 授权状态」推动，不得由时间或动画自动前进；第 4 步不得自动置完成。

---

## 5. 核心交互三：375px 适老化样式

375px 是**验收基线**而非唯一宽度（`selftest-v5.html` 用 iframe 375 / 768 / 1440 三档，`qa/` 探针实际跑 320 / 390 / 1440）。

- 字号倍率链（`web/styles.css:17-23`）：
  ```css
  --site-type: 1;                       /* 站点字号档位 */
  --pf-font: 1;                         /* 使用者画像倍率 */
  --scale: calc(1.125 * var(--site-type) * var(--pf-font));
  ```
  所有尺寸写成 `calc(Npx * var(--scale))`，改字号不改布局（`design-system.css` 全篇如此，如 `.d-tile strong{font-size:calc(23px * var(--scale))}`）。
- 断点矩阵（`design-system.css:8-11` 及后段 140-260 行）：
  - `min-width:1000px` 桌面双栏
  - `max-width:999px` 平板两列
  - `max-width:760px` 手机主断点（顶栏收紧、`#main` padding 16px、`.d-fixed-call` 右侧留 172px 急救位）
  - `max-width:399px` / `max-width:359px` 超窄屏（单列、隐藏副标题）
  - `prefers-reduced-motion:reduce` 全量关动画（`:13`）
  - 375px 落在 361–399 区间：两列/紧凑档，**这是必须保持的验收口径**。
- 触控尺寸下限：`.btn/.d-btn` `min-height:48px`，`.d-btn` 56px，`.d-primary/.btn-solid` 60px，`.d-fixed-call .d-danger` 60px + 24px 字（`design-system.css:130`）；长辈原型更硬：`elder.css` 字号 ≥20px、按钮 ≥82px、一屏不滚动。
- 大字/朗读/高对比：`data-large-text` 落在 `html` 上（`design-system.css:12` 用它把 timeline/表单强制单列）；朗读走 Web Speech（`index.html:67` 顶栏按钮），设置面板 `#view-settings` 在 `index.html:74-98`。
- 版本守卫：`index.html:19-30` 的内联脚本在 CSS/JS 带 `integrity` 且加载失败时，只显示 `#gmk-recovery` 兜底页（含 `tel:120`），否则隐藏全站 —— 加新静态资源必须同步 SRI 与 `sw.js ASSETS`，否则整站白屏。

**改造红线**：新增音频/组件不得写死 px（走 `--scale`）；不得破坏 359/399/760/999/1000 五档；不得移除 `tel:120` 与紧急态拦截。

---

## 6. 协同侧现状（elder-link）

- 服务：`server.js` 单进程 8951，原生 `http`，路由 `/api/elder/me`、`POST /api/requests`、`GET /api/requests`、`GET /api/stream`（SSE，15 s 心跳）、`POST /api/requests/:id/ack`；静态白名单校验 `file.startsWith(ROOT)` 防穿越。
- 存储：纯内存 `requests[]`，24 h TTL 后 `symptom` 自动脱敏成「授权已过期，详情已隐藏」。
- 长辈端：`elder.html` 三键 → `pickSymptom()` 六症状（头晕/胸闷/发烧/咳嗽/肚子疼/腿疼走不动）→ 失败文案「没发出去，请再点一次，或者直接打电话给家人」。
- 家属端：`.pinbar` 置顶待办 + `EventSource('/api/stream')` 秒亮 + 点击 ack，`hello` 事件做首屏对齐，`seen` Set 去重。
- 与 V5.1 的关系：`需求对齐与实施方案.md` 第 5 节明确 —— **V5 静态站保持不动作为离线资料侧，协同侧在 `elder-link` 长成服务端应用**。本轮的 `public/shared/audio/` 即协同侧第一个共享静态资产目录（尚无任何调用方，属于 Step 0 预置）。

---

## 7. 后端接口与数据（可选增强层）

`server/index.js`（47.9 KB）暴露：`POST /api/members`、`POST /api/members/bind`、`GET/POST /api/requests`、`POST /api/requests/mock-incoming`、`POST /api/plans`、`GET /api/timeline`、`POST /api/reports/parse`。

- 全部接口：Origin/Host 白名单校验、`Idempotency-Key` 幂等、请求体大小上限（`reports/parse` 6 MB，其余 64 KB）。
- `reports/parse`：兼容模型 Key 存在则代理 `LLM_BASE_URL/chat/completions`，缺失或失败降级本地规则摘录（前端 `source` 字段区分）。
- 契约细节以 `server/API_CONTRACT.md`（45.8 KB）为准，改造任何字段前先改契约。

---

## 8. 构建 / 发布 / 校验链

`node build.cjs` 做的事（`build.cjs:1-98`）：

1. 从 `web/sw.js` 的 `const urls` 前段 `vm` 求值拿到 `{CACHE, ASSETS}`，ASSETS 即公共文件白名单；缺失 → 直接抛错（点名缺哪个）。
2. 读 `qa/frozen/registry.json` → 冻结集（当前只登记 v5；v4 的 124+5 已归档不再校验），逐个比对 SHA-256，**任何篡改直接 build fail**。
3. 给 `index.html` 的 `<link href>` / `<script src>` 重算 `integrity="sha256-…"`（SRI）。
4. 生成 `const CACHE='gmk-v5-0-<fingerprint>'` 与 `INTEGRITY`，写回 `sw.js`。
5. 语法校验（`new vm.Script` 对每个 JS 与每个内联 `<script>`）。
6. 清掉 `dist/` 里不在本次清单的陌生文件（先存证据到 `qa/v5/stale-dist-<ts>.json`），再整目录复制，最后校验输出哈希写 `release-manifest.json`。

发布面：`web/dist`（静态）+ `server/index.js`（可选后端）；`release/` 已有三个 zip 包与对应 `.sha256`。

---

## 9. 静态资产缺口（Step 0 要补的）

| 资产 | 现状 | 本轮处理 |
| --- | --- | --- |
| 语音提醒（复诊 / 吃药 / 报告解读） | **完全缺失**，`需求对齐与实施方案.md` §4 只有 TTS 文本 + Web Speech 现场播报 | 生成 3 条预合成人声 `followup_remind` / `med_remind` / `exam_report` |
| 来电提示音 | 缺失 | 纯 Node PCM/WAV 合成 3 s 柔和提示音 `ringtone.wav` |
| 共享静态目录 | 不存在 | 新建 `elder-link/public/shared/audio/` + `manifest.json` |
| 生成脚本 | 不存在 | 新建跨平台 `elder-link/scripts/generate_audio.mjs`（无 `.sh`） |

音频约束（写进脚本，别靠人记）：中文、语速偏慢、清晰温和；单文件 > 10 KB；`manifest.json` 记录真实文件名/格式/字节大小；人声优先 `edge-tts (zh-CN-XiaoxiaoNeural, --rate=-15%)`，环境无 Python/edge-tts 或网络不可达时自动降级 Windows `System.Speech` 产出 `.wav`。

本机探测结果：`python` 为 0 字节 Store 存根（exit 9009，不可用）、`edge-tts` 未安装、`ffmpeg` 不存在、`node v26.14.0` 可用、`System.Speech` 在 PowerShell 中可用且已装 `Microsoft Huihui Desktop (zh-CN, Female)` → 本轮走降级路径，产物为 `.wav`。

---

## 10. 改造不可破坏项（动手前对照）

1. `qa/frozen/registry.json` 登记的 v5 冻结文件哈希 —— 改这些文件必须同步更新冻结集，否则 build 失败。
2. `web/sw.js` 的 `ASSETS` 清单与 `index.html` 的 SRI —— 加资源必同步，否则 `#gmk-recovery` 白屏兜底。
3. `body[data-emergency=true]` 的全局拦截与 `tel:120` 常驻入口。
4. 4 步进度条「不代表已挂号/就诊完成」文案与不自动推进的语义。
5. 未授权即无内容（AI 卡、报告、位置）—— 禁止兜底编造。
6. 老人端三键 + 不注册不输入的产品形态；`elder.css` 的 20px / 72px / 一屏下限。
7. `web/` 改动后必须 `node build.cjs`，发布只用 `web/dist`。

---

## 11. Step 0 执行结果（2026-12-09）

### 11.1 Git 基线

- 真实仓库根：`1480ef68/.git`（工作区根 `C:\Users\22104\Desktop\1480ef68` 本身不是仓库；`elder-link/` 位于仓库之外，不参与该 Tag）。
- 既有历史：`8b2ce2f` 等 V5.1 提交，既有标签 `v4.3-baseline` / `v5.0-final` / `v5.1-final`。
- 本轮先提交快照 `27cf680 chore(v5.1): snapshot before Step 0 refactor (inventory + audio assets)`，再打**附注签** `v5.1-static-archive` → 指向 `27cf680`，`git describe --exact-match HEAD` 已验证。工作树干净。
- 提交内容含 `web/`、`web/dist/`、`server/`、`qa/`、`release/` 与文档；`.env` 由 `1480ef68/.gitignore` 排除，密钥不入库。

### 11.2 音频资产实测（`elder-link/public/shared/audio/`）

edge-tts 探测：`edge-tts → ENOENT`、`python -m edge_tts → 9009`（Store 存根）、`py → ENOENT`、`python3 → 9009`，全部不可用 → 走 Windows `System.Speech` 降级（`Microsoft Huihui Desktop`，`Rate=-2`，22050 Hz / 16bit / mono）。

| 文件 | 格式 | 字节 | 大小 | 时长 | 引擎 |
| --- | --- | --- | --- | --- | --- |
| `followup_remind.wav` | wav | 822466 | 803.2 KB | 18.65 s | windows-system-speech |
| `med_remind.wav` | wav | 650872 | 635.6 KB | 14.76 s | windows-system-speech |
| `exam_report.wav` | wav | 855042 | 835.0 KB | 19.39 s | windows-system-speech |
| `ringtone.wav` | wav | 264644 | 258.4 KB | 3.00 s | node-pcm-synth |

校验结论：4/4 均 > 10 KB（最小 258.4 KB），4/4 PCM 非静音（峰值 0.34–0.90，RMS 0.069–0.093），`manifest.json` 记录每条的文件名 / 格式 / 字节 / 时长 / 采样参数 / 峰值 / RMS / sha256 / 引擎 / 原文。铃声为 44100 Hz 纯 Node 合成，C5–E5–G5–C6 柔和琶音叠 C4 垫音，首尾淡入淡出，峰值压到 0.34。

复跑：`node elder-link/scripts/generate_audio.mjs`（幂等覆盖）；`--force-edge` 可强制只走 edge-tts，失败即报错。
