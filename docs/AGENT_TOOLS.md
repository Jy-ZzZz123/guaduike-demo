# 《挂对科》V5.1 协同中枢与受约束工具契约

状态：V5.1 合并升级版。系统所有智能协同与受约束自动化能力统一收口于单一工程内核（`src/agent/nlu.js` + `src/agent/anban.js` + `src/adapters/llm.js` + `src/agent/engine.js` + `src/agent/tools.js` + `src/agent/trace.js`），核心特色为 **免外部 API Key 的零依赖适老中文 NLU 引擎（动态家庭词典 + 同音纠偏 + 否定改口解析）+ 确定性 4 节点状态机**：
- **《挂对科》双端协同中枢**（免 Key 中文 NLU + 4 节点确定性流水线 + 共享提案仓 `Launch → Pause → Resume` 状态机，挂载于 `/api/anban/*`）；
- **8 个标准受约束工具**（挂载于 `POST /api/agent/run` 及对应业务路由 `POST /api/meds/recognize`、`POST /api/hospital/demo-exam` 等）；
- **1 类挂号协同业务轨迹**（`register_followup_booking`）与 **向后兼容问答入口**（`POST /api/agent/chat`）。

---

## 1. 挂对科 4 节点协同流水线与免 Key 中文 NLU（`src/agent/nlu.js` + `src/agent/anban.js`）

### 1.1 确定性 4 节点单向流水线与 `decisionTrace`

每次主动提案合成（`syncProactiveProposals`）与双端行动指令（`POST /api/anban/command`）严格按顺序单向执行 4 个节点，输出长度为 4 的 `decisionTrace` 数组：

```json
[
  {
    "step": 1,
    "node": "sense",
    "label": "家庭记忆与状态感知",
    "status": "ok",
    "detail": "已聚合 5 维快照：定位「无锡市新吴区旺庄示范社区」（最近 无锡新吴区旺庄街道社区卫生服务中心（示范） 0.53km）；临期用药 1 项 / 待核对 1 项；检查单 暂无；复诊 全科医学（6天后）；最近托付 无。",
    "durationMs": 0.12
  },
  {
    "step": 2,
    "node": "intent",
    "label": "受限语义槽位抽取",
    "status": "ok",
    "detail": "受限 LLM 槽位抽取完成：intent=booking_sync，urgency=soon。",
    "durationMs": 620.4
  },
  {
    "step": 3,
    "node": "plan",
    "label": "确定性规划与提案装配",
    "status": "ok",
    "detail": "确定性规划完成：动作=booking_sync，医院=无锡新吴区旺庄街道社区卫生服务中心（示范），科室=全科医学（复诊），targetKey=med:氨氯地平片，未允许模型直写数据库。",
    "durationMs": 0.05
  },
  {
    "step": 4,
    "node": "guard",
    "label": "终审合规与防焦虑护栏",
    "status": "ok",
    "detail": "合规检查通过：0 禁用词、老人端无敏感数量透出。",
    "durationMs": 0.04
  }
]
```

- **免 Key 中文 NLU 与受限槽位 Schema（`IntentNode`）**：无外部 Key 时由 `src/agent/nlu.js` 完成口语清洗、时间归一化（`timeHint`）、动态家庭词典绑定、无锡新吴社区医院别名与同音/编辑距离纠偏、复合长句多意图及否定改口解析（`excludedDepartments` / `excludedHospitals`），响应保持 `engineMode: "local_fallback"` 并附只读字段 `nluMode: "domain_nlu"` 与 `timeHint`；若配置兼容模型，仅允许输出 `{ intent, targetDrug, hospitalHint, departmentHint, urgency, needRoute, warmSummary }`，急症口语与否定改口约束由确定性后置逻辑硬保障。
- **终审重写保护（`GuardNode`）**：若任一输出文本或槽位润色命中 `src/core/security.js` 医疗禁诊正则（或老人端命中剩余天数、片数、盒数、余药、库存、倒计时规则），节点 4 自动重写为安全中性模板、标记 `status: "sanitized"` 并将 `engineMode` 强制降级为 `"local_fallback"`。

### 1.2 共享提案仓 `proposals[]` 与 `Launch → Pause → Resume` 接口

| 接口 | 鉴权角色 | 状态机阶段与核心契约 |
| --- | --- | --- |
| `GET /api/anban/proposals` | 仅家属（老人端 `403`） | 触发确定性主动感知 `syncProactiveProposals`，返回排序后的 `proposals[]`、5 维家庭记忆摘要 `memorySummary`、同源 `routeGuide` 与 `engineStatus`（同时增量挂载于家属视角 `GET /api/today` 与 `GET /api/state/snapshot`）。 |
| `POST /api/anban/command` | 老人或家属（`role` 必须匹配登录态，否则 `403`） | **Launch → Pause**：入参严格白名单 `{ text, role?, intentHint?, context?: { lat?, lng?, hospitalHint?, departmentHint?, drugName? } }`。老人端物理上零直写挂号/用药权限，涉及挂号/核对/照护事项时按 `(householdId, kind, targetKey)` 创建或原地合并升级 `pending_approval` 提案（如将 `proactive_care` 原地升级为 `elder_request`），并向同户家属广播 SSE `todo.updated (resource: "proposal")`；同时写入 `anban_command` 决策轨迹。 |
| `POST /api/anban/proposals/:id/approve` | 仅家属（老人端 `403`，跨户 `404`） | **Resume**：可选覆盖字段 `{ hospital?, department?, floor?, visitType?, appointmentAt?, note?, drugName? }`（全量过禁诊校验）。`booking_sync` 原子落盘挂号并更新双端同源 `routeGuide`，向老人端定向推送脱敏 `reminder.banner (source: "anban_proposal_approved")`，向家属端推送 `todo.updated`。重复批复幂等返回 `replayed: true`；对已忽略提案返回 `409 PROPOSAL_STATE_CONFLICT`。 |
| `POST /api/anban/proposals/:id/dismiss` | 仅家属（老人端 `403`，跨户 `404`） | 可选入参 `{ reason? }`。将提案置为 `dismissed` 并写入 `proactiveResolvedKeys` 状态指纹防止同状态重复弹窗；对已批复提案返回 `409 PROPOSAL_STATE_CONFLICT`。 |

---

## 2. 统一工具执行模型与结构化 `agent.trace`

除挂对科协同流水线外，手动中控入口 `POST /api/agent/run`（仅家属 Token，请求体 `{ "tool": "<name>", "input": {} }`，支持 `Idempotency-Key`）与各专项业务路由共享同一套四阶段结构化轨迹记录器（`src/agent/trace.js`）：**`perceive`（感知）→ `reason_plan`（决策）→ `act`（执行）→ `verify`（核验）**。

### 双模引擎与硬超时熔断降级

- **语义增强模式（`engineMode: "llm"`, `mode: "llm_live"`）**：配置 `LLM_API_KEY` 与 `LLM_MODEL`（多模态识药优先使用 `LLM_VISION_MODEL`）且上游在超时窗口内返回合法合规 JSON 时启用。
- **本地确定性模式（`engineMode: "local_fallback"`, `mode: "deterministic_fallback"`）**：未配置密钥、断网、超过硬超时上限（默认 `2500ms`，开启 30 秒熔断冷却 `circuitOpen: true`）、返回非法 JSON 或触发禁诊护栏时无缝接管，主业务零阻塞。
- **轨迹隐私红线**：`trace.input.imageBase64` 恒定脱敏为 `"[image omitted]"`；导航话术轨迹隐去精细坐标；任何响应与日志绝不输出 API Key。

### `agent.trace` 结构示例

```json
{
  "traceId": "trc_m9x8a1b2",
  "tool": "annotate_exam_metrics",
  "status": "completed",
  "startedAt": "2026-12-27T08:30:00.000Z",
  "finishedAt": "2026-12-27T08:30:00.004Z",
  "at": "2026-12-27T08:30:00.004Z",
  "durationMs": 4.12,
  "mode": "deterministic_fallback",
  "engine": "local_fallback",
  "trigger": "hospital.exam_reported",
  "guardrailPassed": true,
  "summary": "已客观标注 4 项检验指标。",
  "reason": "no_key",
  "input": { "examId": "exam_demo_001", "metrics": [] },
  "output": { "examId": "exam_demo_001", "metrics": [], "guardrailPassed": true },
  "error": null,
  "steps": [
    { "phase": "perceive", "trigger": "hospital.exam_reported", "elapsedMs": 0.05 },
    { "phase": "reason_plan", "mode": "deterministic_fallback", "elapsedMs": 0.09 },
    { "phase": "act", "tool": "annotate_exam_metrics", "validated": true, "idempotent": false, "elapsedMs": 0.42 },
    { "phase": "verify", "verified": true, "evidence": "persisted_resource", "elapsedMs": 3.56 }
  ],
  "familyId": "fam_demo_001"
}
```

---

## 3. 8 个标准受约束工具 + 业务协同轨迹清单

### 3.1 `recognize_med_sheet` — 拍照 / 相册识药生成待核对草稿（`POST /api/meds/recognize`）
- **Input**：`{ "captureMode": "camera" | "album", "imageBase64": "<PNG/JPEG Base64>" }` 或 `{ "captureMode": "album", "sampleId": "sample_amlodipine" | "sample_metformin" }`（严格二选一）。
- **安全与护栏不变量**：
  - 严格校验 Base64 体积与 PNG/JPEG 文件头魔数，非真实图片头直接返回 `415 INVALID_IMAGE`；
  - 药名与剂型经 `assertMedicalSafe` 校验；
  - 产出的草稿强制锁定 `status: "pending"`、`perDose: null`、`boxCount: null`、`startDate: null`、`confirmedAt: null`、**`daysLeft: null`（未经家属在 2 步核对浮层确认前，严禁猜测剂量或推算剩余天数）**。
- **SSE**：向同户家属发送 `todo.updated (resource: "meds", action: "created")`；仅向本户老人（`audience: "elder"`）发送温和核对提示 `reminder.banner`。

### 3.2 `annotate_exam_metrics` — 检验指标参考区间算术权威标注
- **触发入口**：模拟医院推送检查单（`POST /api/hospital/demo-exam`）、HMAC 院端事件 `exam.result_ready` 或 `POST /api/agent/run`。
- **Input**：`{ "examId": "exam_demo_001", "metrics": [{ "name": "空腹血糖", "value": 7.2, "unit": "mmol/L", "referenceRange": "3.9–6.1" }] }`。
- **算术权威与禁诊护栏**：
  - 由本地确定性 `parseRange()` 解析参考区间（`a-b` / `< x` / `> x`）并比对实测值，产出不可被外部模型篡改的权威 `flag`（`high` / `low` / `normal`）；
  - 固定输出客观提示 `analysisNote`：`↑ 偏高 · 请告知医生` / `↓ 偏低 · 请告知医生` / `请核对原报告与参考范围`，全量通过 `assertMedicalSafe`。

### 3.3 `push_banner` — 推送低打扰提醒横幅
- **Input**：`{ "title": "复诊提醒", "body": "明天上午九点心内科复诊", "tone": "gentle" | "urgent", "memberId"?: "mem_demo_admin" }`。
- **Output**：`{ "bannerId": "bnr_x", "todoId": "todo_x", "deliveredTo": "sse", "receipt": "pending" }`。
- **SSE**：`reminder.banner` + `todo.updated`。

### 3.4 `initiate_ai_voice_call` — 发起模拟语音提醒外呼
- **Input**：`{ "templateId": "followup" | "med" | "exam_ready", "script": "王阿姨您好，提醒您按时复诊。", "urgency": "normal" }`。
- **防串台约束**：写入 `family.voiceCalls` 并标记 `source: "agent_voice"` 与 `templateId`，与老人连点 3 次紧急呼叫表 `family.calls` 物理隔离。
- **SSE**：`voice.incoming`（绑定 `ringtone.wav`），随后模拟回执广播 `voice.answered`。

### 3.5 `generate_dual_report` — 生成老人 / 家属双视角客观核对摘要
- **Input**：`{ "visitId"?: "vis_demo_001", "examId"?: "exam_demo_001", "source": "hospital" }`（须关联已有院端结果或完结就诊记录，拒绝凭空编造）。
- **Output**：`dual.elder` 提供低焦虑口语说明并绑定对应本地音频；`dual.family` 汇总需向医生核对的客观指标与已授权基础病史（未授权时绝不推测基础病史）。
- **SSE**：`todo.updated`（新增置顶核对待办）。

### 3.6 `create_pinned_todo` — 创建置顶协同待办
- **Input**：`{ "title": "带妈妈去复诊", "kind": "followup", "source": "family", "dueAt": null, "remindAt": null }`。
- **Output**：`{ "todoId": "todo_x", "title": "带妈妈去复诊", "pinned": true }`。
- **SSE**：`todo.updated (pinned: true)`。

### 3.7 `generate_nav_script` — 生成院内分步指路话术卡
- **Input**：`{ "from": "一楼大厅", "to": "门诊三楼 心内科", "hospitalId": "hosp_demo_001" }`。
- **Output**：返回 3 段带现场标识确认提示的分步口语脚本与 `requiresSignageConfirmation: true`（轨迹广播自动隐去精细位置详情）。

### 3.8 `create_overdue_followup` — 24 小时缺检查结果催办
- **Input**：`{ "visitId": "vis_demo_001", "reason": "就医结束超时未出结果" }`（仅当该次就诊已 `finished` 且确实存在未出结果的关联检查时放行）。
- **Output**：`{ "todoId": "todo_x", "visitId": "vis_demo_001", "reason": "就医结束超时未出结果" }`。

### 3.9 业务协同轨迹与向后兼容问答接口
- **`anban_command` / `anban_proactive_proposal` / `anban_proposal_approve`**：记录《挂对科》4 节点 `decisionTrace`、免 Key 中文 NLU 命中依据（或语义增强模式）与护栏重写状态，在家属端右上角抽屉内嵌可视化时间线展示。
- **`register_followup_booking`**：由 `POST /api/bookings`、提案批复与 `POST /api/calls/:id/register` 统一写入，记录首/复诊识别结果（`visitType`）、原地核对用药修改条数（`medEditCount`）、`bookingId` 与 `visitId`。
- **向后兼容问答入口（`POST /api/agent/chat`）**：保留 V4 角色绑定契约（`{ message, role?, context? }`），底层复用同一受限大模型熔断适配器、禁诊硬护栏与老人防焦虑过滤，确保既有集成测试 100% 兼容。

---

## 4. 幂等防重放与落盘核验保证

- 所有写型工具在 24 小时窗口内按 `tool + idempotencyKey`（或规范化入参及上下文版本哈希）执行幂等去重；相同幂等键入参不一致严格返回 `409 IDEMPOTENCY_CONFLICT`。
- 每个工具的 `verify(family, output)` 在落盘前校验目标资源存在性与状态不变量，核验不通过立即回滚并返回 `400 TOOL_ERROR`，确保每一条 `completed` 轨迹都对应真实可追溯的持久化事实。
