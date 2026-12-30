# 《挂对科》V5.1 系统工程架构说明

状态：V5.1 合并升级版。本文档阐明零第三方依赖单进程同源架构、**免外部 API Key 的适老领域中文 NLU 引擎（`src/agent/nlu.js`）**、**确定性 4 节点单向流水线（`Sense → Intent → Plan → Guard`）**、**共享业务态提案仓与 `Launch → Pause → Resume` 人机协同状态机**，以及**老人端零写权限与 0 医疗违禁词硬护栏**。

---

## 1. 一句话架构与核心设计哲学

**一个零第三方依赖的 Node.js 单进程，同源承载四个端面，以「免外部 Key 的适老中文 NLU 引擎 + 确定性业务状态机」为主脑（可选受限兼容模型仅作语义增强），实现老人零门槛托付、家属半屏一目了然一键批复、双端毫秒级同源同步。**

```text
                       ┌────────────────────── 单进程 node server.js（零第三方依赖）──────────────────────┐
 老人端 H5      ───────┤ /elder     100dvh 三色块盲操 · 连点3次呼叫 · 4步模拟AR导航 · 「说一句」暖心单卡 │
 家属端 PWA     ───────┤ /family    瘦身版协同中枢(320-360px) · 5维折叠条 · 48px圆形指令钮 · A4随身卡    │
 双屏演示台     ───────┤ /pair      左右双 390×844 真实视口 · 30秒高光链路 · 一键复位 · font-size:0 自检 │
 模拟医院中控台 ───────┤ /hospital  模拟检查单推送 · 医生填写复诊安排 · HMAC-SHA256 签名院端事件触发     │
                       │                                                                                 │
                       │  src/routes/index.js                                                            │
                       │    ├─> src/agent/anban.js（确定性 4 节点：Sense -> Intent -> Plan -> Guard）    │
                       │    │     ├─> src/agent/nlu.js（免 Key 中文 NLU：动态词典/同音纠偏/否定改口）     │
                       │    │     ├─> proposals[] 共享提案仓（Launch -> Pause -> Family Approve Resume） │
                       │    │     ├─> src/adapters/llm.js（可选语义增强 + 2.5s 硬超时 30s 熔断回落）      │
                       │    │     └─> src/core/security.js（0 禁诊词硬护栏 + 老人端防焦虑数字剥离）      │
                       │    ├─> src/services/*（daily | calls | location | route | hospital | exams）    │
                       │    └─> src/agent/engine.js + tools.js + trace.js（8 个受约束工具 + 统一轨迹）   │
                       │                                                                                 │
                       │  src/core/store.js（临时文件 rename 原子落盘 + 动态 6 天种子）                  │
                       │  src/core/sse.js（按家庭租户 + elder/family 受众物理隔离 + Last-Event-ID 补发） │
                       └─────────────────────────────────────────────────────────────────────────────────┘
```

- **免 Key 即满血运行**：不配置任何外部 API Key 时，前端指令台明确展示 **`挂对科 · 本地中文语义引擎`**，响应附只读字段 `nluMode: "domain_nlu"` 与 `engineMode: "local_fallback"`，零阻塞、零外网依赖。
- **零外部运行时依赖**：仅使用 Node.js 原生内置模块与原生浏览器 Web API，无 `node_modules`、无打包器、无外部 CDN。

---

## 2. 免 Key 适老领域中文 NLU 引擎（`src/agent/nlu.js`）

针对长辈口语表达随意、语音转写易出错字、常在一句话里夹杂“否定改口”与多意图的问题，`src/agent/nlu.js` 在纯原生 Node.js 中实现五层解析：

1. **口语清洗与时间归一化**：剔除填充词（`那个、帮我、麻烦、一下、啊、呢、吧`）；解析 `明早/明天上午/明天下午/后天/这两天/周三/上午/下午` 并归一化写入 `timeHint`。
2. **动态绑定家庭词典**：运行时读取本户在服药名（`family.meds`）、历史就诊医院/科室（`family.visits` / `family.nextVisit`）、自定义医院与推荐社区医院列表。
3. **别名库 + 同音/字符级模糊纠偏**：内置无锡新吴社区医院别名库（如 `旺庄/忘庄/网庄`、`江溪/江西/姜溪`、`硕放/说放/朔放`、`新安`、`梅村`、`鸿山`）及适老口语药名映射（如「吃血压的药 / 安陆地平 → 氨氯地平片」、「血糖药」、「护心药」）；采用 2-gram Dice 相似度与编辑距离 1–2 字容错，并对 2 字地名/科室加锚点约束防误命中。
4. **复合长句、多意图与否定改口**：按标点与替换连接词（`换成|改挂|改成|改去|换|顺便`）切分分句；识别 `别|不要|不用|不挂|不去` 极性并将旧科室/旧医院写入 `excludedDepartments` / `excludedHospitals`；保留新目标及复合意图 `secondaryIntents`（如附带 `route_sync`）。
5. **急症口语最高优先级与语境化回执**：急症表达（`胸口闷得慌|喘不上气|半边身子麻|眼前发黑|站不稳|头晕得厉害`）无条件高于一切意图提示，0 禁诊词引导拨打 120 或呼叫家人；`buildNaturalReply` 依据实际槽位组装温和自然回执，老人端严格剥离剩余天数、库存、盒数与片数敏感词。

---

## 3. 确定性 4 节点单向流水线（`Sense → Intent → Plan → Guard`）

每次主动感知合成与双端行动指令严格单向执行一次，输出 4 步 `decisionTrace`：

| 顺序 | 节点 | 权威职责 | 状态胶囊映射 |
| --- | --- | --- | --- |
| Step 1 | `sense`（家庭记忆与状态感知） | 只读聚合 5 维快照：定位与就近社区医院 Top-3、备药四态余量（老人视角裁剪敏感数字）、最新检查单标注、下次复诊与同源路线、脱敏老人托付。 | `ok` → `确定性执行` |
| Step 2 | `intent`（受限语义槽位抽取） | 主动感知 0 模型调用；用户指令先运行 `src/agent/nlu.js` 获取高精度本地槽位与命中依据（动态药典/同音纠偏/否定改口/复合意图及毫秒耗时）。配置兼容模型时仅允许输出 7 字段 JSON 槽位；无 Key/超时/非法 JSON/触发否定改口约束时确定性保底。 | `fallback`（中文 NLU）→ `本地中文 NLU`<br>`ok`（增强）→ `语义增强`<br>`ok`（主动）→ `确定性执行` |
| Step 3 | `plan`（确定性规划与提案装配） | 纯代码计算目标医院（尊重排除列表）、推导科室与对应楼层（切换新科室如心内科时自动匹配 3 楼）、判定首/复诊与去重键 `targetKey`，生成 `proposalDraft`、家属 `actions[]` 与老人 `directAction`。 | `ok` → `确定性执行` |
| Step 4 | `guard`（终审合规与防焦虑护栏） | 统一过 `security.PROHIBITED_MEDICAL_RE`；老人端额外拦截剩余天数、库存、余药数字与倒计时。命中即重写并标记 `sanitized`，执行二次断言守门。 | `ok` → `合规通过`<br>`sanitized` → `合规拦截` |

---

## 4. 共享业务态提案仓与 `Launch → Pause → Resume` 状态机

- **Launch（发起与原地合并升级）**：主动记忆扫描与双端指令按 `(householdId, kind, targetKey)` 定位未终结 `pending_approval` 提案；老人托付命中同一目标时原地合并并升级为 `elder_request`。家属显式换科改挂（如排除全科改挂心内科）时使用独立 `dept:心内科` 键避免污染既有全科提案。
- **Pause（挂起与权限隔离）**：老人端物理上无权直接写挂号或用药表，无权访问提案列表与批复/忽略接口（`403`）。
- **Resume（家属批复原子执行）**：`POST /api/anban/proposals/:id/approve` 原子调用 `calls.createBooking` 落盘挂号并重算同源 `routeGuide`，向老人定向推送 `reminder.banner (source: "anban_proposal_approved")`；重复提交幂等返回 `replayed: true`。

---

## 5. 家属端首页瘦身与视觉交互原则

- **半屏以内信息架构（320–360px）**：`375×812` 视口下「挂对科 · 协同中枢」采用单行深绿头栏、默认折叠为单行的 5 维记忆条（点击 `展开5维 ▾` 展开）、去除四重复读的 1–2 行紧凑信息条与单行操作栏（`一键批复并同步` + `调整` + `忽略`），首屏直接露出下方概览卡。
- **48×48px 圆形悬浮指令按钮**：去宽大文字横条化，采用居中原创盾牌徽标与在线圆点，保留 `aria-label="打开挂对科指令台"` 与零重叠布局间距。

---

## 6. V5.3 双端提醒防漏与确认回执闭环

- **实时在线感知**：`src/core/sse.js` 提供 `isRoleOnline(householdId, role)` 只读查询同户老人 SSE 在线态；零新增第 10 类 SSE 事件，继续复用 `reminder.banner` 与 `todo.updated`（`resource: 'elder_notice'`）。
- **持久化未读队列**：家庭仓新增 `elderNotices[]`（随 `demo/reset` 清空），覆盖「一键批复复诊」「用药核对确认」「手动提醒吃药」三大场景；文案全量经过 `GuardNode` 过滤（0 医疗违禁词、0 剩余天数与库存数字）。
- **老人端防漏补弹与优雅降级**：首次加载、SSE `hello`/重连、`online` 与 `visibilitychange` 切回前台自动补拉 `/api/anban/notices/pending`（按 `noticeId` 去重不重复弹）；主按钮点击后调 `POST /api/anban/notices/:id/ack`（幂等）真实回传家属；后台切入时按授权状态尝试原生 `Notification`，可见时按需调用 `navigator.wakeLock?.request('screen')`，不可用时静默降级零 Console Error。
- **家属端单行回执条与离线转电话**：保持「今天」页已批复中枢 `<= 220px` 的极简高度，用 1 行紧凑状态条呈现 `已推老人端 · 等待确认`、`妈妈已确认收到 / 妈妈已确认吃药`，或在老人离线或超过 60 秒未确认时即时翻为暖琥珀 `老人暂未查看 · 一键打电话`（桌面/双屏下拦截协议跳转保持 SSE 不中断，手机端拉起真实 `tel:`）。

---

## 7. 安全边界与离线自动化守门

- **全仓红线**：0 医疗违禁词、0 外部 CDN、0 旧中文品牌残留、0 外部开发工具或 AI 助手名称、老人端响应与轨迹 0 剩余天数与库存数字泄漏。
- **验证入口**：
  - `node --test tests/contract_security.test.mjs`
  - `node --test tests/agent_e2e.test.mjs`
