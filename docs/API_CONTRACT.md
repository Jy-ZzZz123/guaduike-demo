# elder-link 协同侧 API 契约

状态：V4 Pass 1（含 Radar V3 基础能力），真实业务路由为 `src/routes/index.js`；`stub_routes.js` 仅在真实路由文件缺失时由 `server.js` 降级加载，不与真实路由同时挂载。保留 Step 4 安全边界与既有接口；冲突字段以第 4C 节为准。

- 字段风格对齐 `../1480ef68/server/API_CONTRACT.md`（统一响应、JSON Schema 2020-12、错误码枚举）。
- 所有成功响应与失败响应都是可解析 JSON；前端不得因接口失败而白屏。

---

## 1. 范围

覆盖：成员绑定/管理、求助请求、待办与提醒、检查单上传、就医进度、位置共享、医院事件（HMAC）、Agent 工具、SSE 实时事件、全量快照与一键复位。

不含：真实登录、真实挂号/支付/处方、真实远程推送、医院 HIS 对接、医疗 OCR。

演示红线：医院、科室、成员、请求、计划、检查结果均为合成演示数据，不构成医疗结论、预约或急诊承诺；急症只提示「立即拨打 120 或前往急诊」，不自动呼叫、不让用户等待 AI。

---

## 2. 服务约定

### 2.1 地址与传输

- 默认基地址 `http://127.0.0.1:8951`；监听 `0.0.0.0`（局域网可直连），端口由 `PORT` 调整。
- 可选 HTTPS：设置 `HTTPS_CERT` + `HTTPS_KEY` 环境变量（证书/私钥路径），默认 HTTP。
- `Content-Type: application/json; charset=utf-8`；`Cache-Control: no-store`。
- 请求体默认上限 **5 MiB**（`readBody` 硬限，防 OOM）；超限返回 `413 PAYLOAD_TOO_LARGE`。
- 时间为 ISO 8601 UTC（`2026-12-09T13:00:00.000Z`）；`occurredAt` 允许带时区，服务端归一化为 UTC。
- ID 为 1–64 位小写字母、数字、连字符或下划线（`req_`、`todo_`、`exam_`、`vis_`、`trc_`、`call_`、`bnr_`、`rpt_` 等前缀）。
- 所有自由文本去除首尾空白、拒绝控制字符；前端用 `textContent` 渲染，禁止拼 HTML。

### 2.2 鉴权

- Token 优先从 `Authorization: Bearer <token>` 读取；老人页长链兼容 `?t=<token>` / `?token=<token>`。
- 老人 Token 与家属成员 Token 各自独立（见 store.js 种子）。默认演示模式；`DEMO_MODE=1` 显式启用，`DEMO_MODE=0` 禁用演示复位。演示 Token 没有时间有效期，永久可用，但成员移除仍即时吊销；健康信息共享授权的 TTL 不因此延长。
- 无 Token / Token 无效 → `401 SESSION_REQUIRED`；成员被移除后的旧 Token → `401 TOKEN_REVOKED`。
- 角色：`admin`（管理员）/ `member`（普通成员）/ `elder`（老人端）。仅 admin 可移除成员。

### 2.3 统一响应结构

成功：

```json
{ "ok": true, "data": {}, "requestId": "req_ab12cd" }
```

失败：

```json
{
  "ok": false,
  "error": { "code": "SIGNATURE_INVALID", "message": "HMAC 签名校验失败。", "retryable": false, "details": {} },
  "requestId": "req_ab12cd"
}
```

### 2.4 通用状态码

| HTTP | 含义 | 主要 code |
| --- | --- | --- |
| 200 | 查询成功 / 幂等命中 / 复位成功 | `OK` |
| 201 | 资源创建 / 事件首次处理 | `CREATED` |
| 400 | JSON / 字段非法 | `VALIDATION_ERROR`、`INVALID_JSON`、`UNKNOWN_EVENT_TYPE` |
| 401 | 无令牌 / 令牌失效 / 签名错误 | `SESSION_REQUIRED`、`TOKEN_REVOKED`、`TOKEN_INVALID`、`SIGNATURE_INVALID` |
| 403 | 权限不足 / 路径穿越 | `NOT_AUTHORIZED` |
| 404 | 资源不存在 | `NOT_FOUND`、`FAMILY_NOT_FOUND`、`MEMBER_NOT_FOUND` |
| 405 | 方法不允许 | `METHOD_NOT_ALLOWED` |
| 409 | 冲突 | `IDEMPOTENCY_CONFLICT`、`ALREADY_REMOVED`、`NOT_REMOVED` |
| 413 | 请求体过大 | `PAYLOAD_TOO_LARGE` |
| 415 | 图片类型不支持 / 头不符 | `UNSUPPORTED_MEDIA_TYPE`、`INVALID_IMAGE` |
| 500 | 内部错误 | `INTERNAL_ERROR` |

---

## 3. 共享 Schema

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "id": { "type": "string", "minLength": 1, "maxLength": 64, "pattern": "^[a-z0-9][a-z0-9_-]*$" },
    "dateTime": { "type": "string", "format": "date-time" },
    "member": {
      "type": "object",
      "required": ["id", "name", "role", "status"],
      "properties": {
        "id": { "$ref": "#/$defs/id" },
        "name": { "type": "string", "minLength": 1, "maxLength": 40 },
        "role": { "type": "string", "enum": ["admin", "member"] },
        "status": { "type": "string", "enum": ["active", "removed"] },
        "joinedAt": { "$ref": "#/$defs/dateTime" }
      }
    },
    "elder": {
      "type": "object",
      "required": ["id", "name", "ageBand"],
      "properties": {
        "id": { "$ref": "#/$defs/id" },
        "name": { "type": "string", "maxLength": 40 },
        "ageBand": { "type": "string", "enum": ["elder", "adult", "unknown"] },
        "birthYear": { "type": "integer" }
      }
    },
    "todo": {
      "type": "object",
      "required": ["id", "kind", "title", "source", "pinned", "status", "createdAt"],
      "properties": {
        "id": { "$ref": "#/$defs/id" },
        "kind": { "type": "string", "enum": ["request", "exam", "followup", "med", "report", "banner"] },
        "title": { "type": "string", "minLength": 1, "maxLength": 120 },
        "source": { "type": "string", "enum": ["elder", "hospital", "system", "family", "agent"] },
        "pinned": { "type": "boolean" },
        "pinnedAt": { "anyOf": [{ "$ref": "#/$defs/dateTime" }, { "type": "null" }] },
        "dueAt": { "anyOf": [{ "$ref": "#/$defs/dateTime" }, { "type": "null" }] },
        "remindAt": { "anyOf": [{ "$ref": "#/$defs/dateTime" }, { "type": "null" }] },
        "status": { "type": "string", "enum": ["pending", "done", "cancelled"] },
        "createdAt": { "$ref": "#/$defs/dateTime" },
        "doneAt": { "anyOf": [{ "$ref": "#/$defs/dateTime" }, { "type": "null" }] },
        "doneBy": { "anyOf": [{ "type": "string" }, { "type": "null" }] }
      }
    },
    "exam": {
      "type": "object",
      "required": ["id", "title", "hospitalName", "result", "createdAt"],
      "properties": {
        "id": { "$ref": "#/$defs/id" },
        "visitId": { "anyOf": [{ "$ref": "#/$defs/id" }, { "type": "null" }] },
        "title": { "type": "string", "maxLength": 120 },
        "hospitalName": { "type": "string", "maxLength": 200 },
        "examItems": { "type": "array", "items": { "type": "string" } },
        "images": {
          "type": "array",
          "items": {
            "type": "object",
            "required": ["file", "sha256", "bytes", "mime", "uploadedBy", "uploadedAt"],
            "properties": {
              "file": { "type": "string" },
              "sha256": { "type": "string" },
              "bytes": { "type": "integer" },
              "mime": { "type": "string", "enum": ["image/jpeg", "image/png", "image/webp"] },
              "uploadedBy": { "type": "string", "enum": ["elder", "member"] },
              "uploadedAt": { "$ref": "#/$defs/dateTime" }
            }
          }
        },
        "result": {
          "type": "object",
          "required": ["status"],
          "properties": {
            "status": { "type": "string", "enum": ["waiting", "ready"] },
            "summary": { "anyOf": [{ "type": "string" }, { "type": "null" }] },
            "abnormal": { "type": "array", "items": { "type": "string" } },
            "reportedAt": { "anyOf": [{ "$ref": "#/$defs/dateTime" }, { "type": "null" }] },
            "source": { "anyOf": [{ "type": "string", "enum": ["hospital"] }, { "type": "null" }] }
          }
        },
        "createdAt": { "$ref": "#/$defs/dateTime" }
      }
    },
    "visit": {
      "type": "object",
      "required": ["id", "hospitalId", "dept", "status"],
      "properties": {
        "id": { "$ref": "#/$defs/id" },
        "hospitalId": { "$ref": "#/$defs/id" },
        "dept": { "type": "string", "maxLength": 120 },
        "appointmentAt": { "anyOf": [{ "$ref": "#/$defs/dateTime" }, { "type": "null" }] },
        "status": { "type": "string", "enum": ["planned", "checked_in", "in_exam", "finished"] },
        "finishedAt": { "anyOf": [{ "$ref": "#/$defs/dateTime" }, { "type": "null" }] },
        "diagnosis": { "anyOf": [{ "type": "string" }, { "type": "null" }] },
        "prescriptions": { "type": "array", "items": { "type": "string" } }
      }
    },
    "locationShare": {
      "type": "object",
      "required": ["active", "expiresAt", "last"],
      "properties": {
        "active": { "type": "boolean" },
        "expiresAt": { "anyOf": [{ "$ref": "#/$defs/dateTime" }, { "type": "null" }] },
        "last": {
          "anyOf": [{
            "type": "object",
            "required": ["lat", "lng", "at", "geofence"],
            "properties": {
              "lat": { "type": "number" },
              "lng": { "type": "number" },
              "accuracy": { "anyOf": [{ "type": "number" }, { "type": "null" }] },
              "at": { "$ref": "#/$defs/dateTime" },
              "geofence": { "type": "string", "enum": ["in_hospital", "nearby", "unknown"] },
              "floor": { "anyOf": [{ "type": "string" }, { "type": "null" }] }
            }
          }, { "type": "null" }]
        }
      }
    },
    "progress": {
      "type": "object",
      "required": ["requestId", "status", "step", "department", "urgency", "plannedVisitAt", "finished"],
      "properties": {
        "requestId": { "anyOf": [{ "$ref": "#/$defs/id" }, { "type": "null" }] },
        "status": { "type": "string" },
        "step": { "type": "integer", "minimum": 0, "maximum": 4 },
        "department": { "anyOf": [{ "type": "string" }, { "type": "null" }] },
        "urgency": { "anyOf": [{ "type": "integer" }, { "type": "null" }] },
        "plannedVisitAt": { "anyOf": [{ "$ref": "#/$defs/dateTime" }, { "type": "null" }] },
        "finished": { "type": "boolean" }
      }
    }
  }
}
```

---

## 4. 端点

### 4.1 `GET /api/health`

无鉴权。返回服务存活与运行模式。

响应 `200`：

```json
{ "ok": true, "data": { "ok": true, "service": "elder-link", "time": "2026-12-09T13:00:00.000Z", "mode": "demo" }, "requestId": "req_x" }
```

### 4.2 `POST /api/demo/reset`

一键复位到演示种子态（无鉴权，演示用）。复位后所有 SSE 连接被关闭，客户端需重连。

响应 `200`：

```json
{ "ok": true, "data": { "reset": true, "seededAt": "2026-12-09T13:00:00.000Z" }, "requestId": "req_x" }
```

### 4.3 `GET /api/stream`（SSE）

鉴权：`Authorization: Bearer <token>` 或 `?t=<token>`；无 Token 时兼容旧页面，默认绑定演示家庭 `fam_demo_001`。

请求头：`Last-Event-ID: <seq>`（可选，断线补发）。

成功建立后持续推送，见第 5 节事件协议。连接失败（Token 已吊销）返回 `401 TOKEN_REVOKED`。

### 4.4 `GET /api/elder/me`

鉴权：老人 Token（`Authorization: Bearer`、`?t=` 或 `?token=`），仅返回当前家庭的无焦虑只读视图。响应 `200`：

```json
{ "ok": true, "data": { "name": "王秀兰", "ageBand": "elder", "birthYear": 1958, "todayMeds": [{ "id": "med_demo_001", "drugName": "演示药 A", "form": "片剂", "perDose": 2, "freqPerDay": 1, "timing": "饭后", "status": "active" }], "nextVisit": { "at": "2026-12-16T01:00:00.000Z", "dept": "心内科", "floor": "3楼", "note": "到大厅后联系家人陪你上楼" }, "emergencyContacts": [{ "name": "小李", "phone": "13900000001", "relation": "家属" }], "homeAddress": "演示住址", "medBroadcasts": [] }, "requestId": "req_x" }
```

- `todayMeds` 每项严格只有 `id/drugName/form/perDose/freqPerDay/timing/status` 七个字段，未填用法为 null；既含 pending 也含 active，pending 仅用于核对，不是已确认服药指令。不得透传库存、推算状态/天数、开始日期、history 或 family 数据。
- `nextVisit` 为 `{ at, dept, floor, note } | null`，未填说明为 null；选择规则同 `/api/today`。`emergencyContacts` 保持 `{ name, phone, relation }[]`，住址单列 `homeAddress: string | null`，不改变联系人数组形状，缺省 `[]`/null。
- `medBroadcasts` 仅为当前各药最新播报的回执元数据：`[{ medId, id, status, sentAt, playedAt, confirmedAt, confirmedBy }]`，无播报时为 `[]`。用于首次进入、断线重连时与 todayMeds 合并恢复“听一遍”，按播报 id 去重；不能从 status 推断服药事实。
- 此接口不计算天数，也不写事实日志。未填身份字段为 null；错误沿用 `401 TOKEN_INVALID`，吊销为 `401 TOKEN_REVOKED`。
- 老人端 `POST /api/meds` 的 `data.med` 也只返回上述七字段；完整清单、history、推算结果与最新 `broadcast` 仅向家属返回。

### 4.5 `POST /api/requests`（老人发起求助）

请求（`token` 可放 body、`Authorization` 或 `?t=`）：

```json
{ "token": "demo-elder-001", "kind": "unwell", "symptom": "胸口发闷两天" }
```

- `kind`：`unwell | escort | report`。
- 成功创建求助并同步一条置顶待办，广播 `todo.updated`。

响应 `201`：

```json
{ "ok": true, "data": { "requestId": "req_x", "todoId": "todo_x" }, "requestId": "req_x" }
```

### 4.6 `GET /api/requests`

鉴权：成员 Token（无 Token 兼容演示家庭）。响应 `200`：

```json
{ "ok": true, "data": { "items": [/* careRequest */], "progress": { /* progress */ } }, "requestId": "req_x" }
```

### 4.7 `GET /api/state/snapshot`（全量快照）

鉴权：成员 Token。返回租户全量状态，供「快照 + 增量」对账。

响应 `200`：

```json
{
  "ok": true,
  "data": {
    "familyId": "fam_demo_001",
    "name": "王秀兰家庭",
    "elder": { "id": "eld_demo_001", "name": "王秀兰", "ageBand": "elder", "birthYear": 1958 },
    "members": [{ "id": "mem_demo_admin", "name": "小李", "role": "admin", "status": "active" }],
    "requests": [],
    "todos": [],
    "exams": [],
    "visits": [],
    "locationShare": { "active": false, "expiresAt": null, "last": null },
    "progress": { "requestId": null, "status": "idle", "step": 0, "department": null, "urgency": null, "plannedVisitAt": null, "finished": false },
    "hospital": { "id": "hosp_demo_001", "name": "锦城市第一人民医院（演示）", "floors": [] },
    "audio": { "manifestUrl": "/public/shared/audio/manifest.json" }
  },
  "requestId": "req_x"
}
```

> 快照中的 Token 一律脱敏为 `"***"`，不泄露长链。音频文件统一引用 `public/shared/audio/manifest.json` 中的真实文件名。

### 4.8 `GET /api/family/members`

鉴权：成员 Token。响应 `200`：

```json
{ "ok": true, "data": { "members": [/* member[] */] }, "requestId": "req_x" }
```

### 4.9 `POST /api/family/members/:id/remove`

鉴权：管理员 Token。移除成员（软删除 + 吊销 Token + 断 SSE + 保留署名）。

响应 `200`：

```json
{ "ok": true, "data": { "member": { "id": "mem_x", "name": "小王", "role": "member", "status": "removed" } }, "requestId": "req_x" }
```

错误：`403 NOT_AUTHORIZED`（非管理员）、`404 MEMBER_NOT_FOUND`、`409 ALREADY_REMOVED`。

### 4.10 `POST /api/family/members/:id/restore`

鉴权：管理员 Token。撤销移除。响应同 4.9（`status: "active"`）。错误：`409 NOT_REMOVED`。

### 4.11 `GET /api/todos`

鉴权：成员 Token。可选 `?filter=pinned|pending|done` 或 `?status=`。响应 `200`：

```json
{ "ok": true, "data": { "items": [/* todo[] */] }, "requestId": "req_x" }
```

### 4.12 `POST /api/todos/:id/pin`

鉴权：成员 Token。切换置顶。广播 `todo.updated`。响应 `200`：`{ "data": { "todo": {} } }`。

### 4.13 `POST /api/todos/:id/remind`

鉴权：成员 Token。设置提醒时间。请求 `{ "remindAt": "ISO" }`（缺省 1 分钟后）。广播 `todo.updated`。

### 4.14 `POST /api/todos/:id/ack`

鉴权：成员 Token。完成待办，记录 `doneBy`。广播 `todo.updated`。

### 4.15 `GET /api/exams`

鉴权：成员 Token。响应 `200`：`{ "data": { "items": [/* exam[] */] } }`。

### 4.16 `POST /api/exams`（检查单上传）

鉴权：成员或老人 Token。请求：

```json
{
  "visitId": "vis_demo_001",
  "title": "血常规",
  "image": { "mimeType": "image/png", "base64": "<base64>" }
}
```

- `mimeType`：`image/jpeg | image/png | image/webp`。
- 服务端解码后校验 magic bytes，头不符返回 `415 INVALID_IMAGE`。
- 支持 `Idempotency-Key`。

响应 `201`：

```json
{ "ok": true, "data": { "examId": "exam_x", "image": { "file": "a1b2….png", "sha256": "…", "bytes": 123, "mime": "image/png", "uploadedBy": "member", "uploadedAt": "…" } }, "requestId": "req_x" }
```

### 4.17 `GET /api/visits`

鉴权：成员 Token。响应 `200`：`{ "data": { "items": [/* visit[] */] } }`。

### 4.18 `GET /api/location`

鉴权：成员 Token。读取位置共享（先执行 TTL 清扫）。响应 `200`：

```json
{ "ok": true, "data": { "active": false, "expiresAt": null, "last": null }, "requestId": "req_x" }
```

### 4.19 `POST /api/location/share`

鉴权：成员/老人 Token。开启（默认 15 分钟 TTL）或关闭。请求：

```json
{ "active": true, "lat": 31.2304, "lng": 121.4737, "accuracy": 20 }
```

- `active: false` 立即关闭并清空 `last`。
- 开启时若带坐标，立即上报并做围栏匹配。广播 `location.updated`。

### 4.20 `POST /api/hospital/events`（HMAC 验签 + 幂等）

请求头：

```
X-GMK-Signature: <HMAC-SHA256(rawBody, hospitalSecret) hex 小写>
Idempotency-Key: <可选>
```

请求体：

```json
{
  "type": "exam.result_ready | visit.finished | visit.checked_in | exam.ordered",
  "familyId": "fam_demo_001",
  "visitId": "vis_demo_001",
  "examId": "exam_demo_001",
  "occurredAt": "2026-12-09T13:00:00+08:00",
  "data": {}
}
```

- 验签失败 `401 SIGNATURE_INVALID`。
- 幂等：同键同体返回 `200 { replayed:true }`；同键异体 `409 IDEMPOTENCY_CONFLICT`。
- `exam.result_ready` → 更新检查单结果，广播 `hospital.exam_reported`。
- `visit.finished` → 结束就医 + 生成复诊待办，广播 `hospital.visit_finished` + `todo.updated`。

响应 `201`：

```json
{ "ok": true, "data": { "event": "visit.finished", "visitId": "vis_x", "followupTodoId": "todo_x" }, "requestId": "req_x" }
```

### 4.21 `POST /api/agent/run`（Agent 工具）

鉴权：成员 Token。请求：`{ "tool": "<6 工具之一>", "input": {} }`。见 `docs/AGENT_TOOLS.md`。成功返回 `200`，响应 `data` 为结构化 `agent.trace`。

---

## 4A. 方向一：今日事实与渐进建档（D1）

以下 JSON 接口一律使用第 2.3 节完整响应信封（含 `requestId`），错误一律包含 `code/message/retryable/details`；不得返回裸业务对象。缺少 Token 为 401、角色不符为 403、字段非法为 400、同户资源不存在为 404、方法不符为 405。客户端只读字段和未知字段会被拒绝，跨家庭 ID 不可访问。

### `POST /api/meds`

家属可新增、按 `id` 部分更新、确认或复刻；老人只能按 `id` 确认，不能编辑用量。首次创建 201，修改/确认 200，`data: { med }`。家属的 `med` 包含原始字段、`id`、`updatedAt`、`history`、下述计算字段与 `broadcast`（未发送为 null）；老人响应仅含第 4.4 节七字段。

```json
{
  "drugName": "演示药 A", "form": "片剂", "perDose": 2, "freqPerDay": 1,
  "timing": "饭后", "boxCount": 2, "perBox": 20, "startDate": "2026-12-14",
  "source": "family", "status": "pending"
}
```

- `drugName` 必填，1–120 字；`form`（≤40 字）、`timing`（≤80 字）可渐进补充。
- `perDose` 为大于 0 且不超过 10000 的有限数；`freqPerDay` 为 1–100 整数；`boxCount` 为 0–100000 整数；`perBox` 为 1–100000 整数。未填数字允许 `null`，绝不猜测用量；完整数量/用量组合计算出的总天数须处于 JavaScript 安全整数范围，超出或溢出返回 400。
- `startDate` 为严格有效的 `YYYY-MM-DD`，按北京时间（UTC+08:00）日历日计算；缺省为当天，允许 `null` 表示未填；未来开始日期按已用 0 天处理。
- `source` 仅 `family | elder_confirmed | hospital`，默认 `family`；`hospital` 表示录入时标注的原始来源，不代表新增真实 HIS 对接。`filledBy` 为本次填写成员 ID（若传入必须等于当前身份）；`filledAt` 缺省服务端当前时间，可传不晚于当前时刻的 ISO 时间。确认不覆盖原填写人/填写时间。
- `status` 仅 `pending | active`，默认 `pending`。确认请求 `{ "id": "med_x", "status": "active" }`，`confirmedAt` 缺省当前时间；可传不晚于当前时刻的确认时间。老人确认自动标为 `source: "elder_confirmed"`。改回 `pending` 清空 `confirmedAt`；已确认记录的部分修改保留确认态并立即重算，可显式改为 `pending` 再核对。
- 每次真实字段变更追加 `history: [{ at, field, from, to, by }]`，`by` 为认证身份 ID，`at` 为服务端修改时刻；新增字段的 `from` 为 `null`。客户端不可覆盖 history；未发生改变的确认重试不重复追加。
- 「和上次一样」：`{ "copyFromId": "med_x" }`，只能复制同户记录，不能同时传 `id`；新 ID、新填写时间、默认从当天开始、默认 `pending` 且重新确认，沿用药名/剂型/用量/数量/服用时点，允许同时覆盖字段。新记录 `copiedFromId` 与 history 保留复制来源，原记录及其历史不变。

四态投影（服务端计算，不接受客户端指定）：

1. 用量、数量或开始日期缺失 → `state: "unknown", daysLeft: null`。
2. 字段齐全但 `status !== "active"` 或无 `confirmedAt` → `state: "pending", daysLeft: null`。
3. 已确认且字段齐全：`perDay = perDose * freqPerDay`，`total = boxCount * perBox`，`usedDays = max(0, 北京时间当天 - 开始日的日历天数)`；`daysLeft = Math.floor((boxCount * perBox - Math.min(total, usedDays * perDay)) / perDay)`。`daysLeft <= 0` 为 `depleted`，否则为 `active`；结果不为负数。
4. 所有状态均附 `note: "以药盒为准"`；`sourceLabel` 只按 source 映射为 `按「家属填写 · MM月DD日」推算` / `按「老人已确认」推算` / `按「医院推送」推算`，月份日期来自 `filledAt` 的北京时间。

### 用药播报与回执（D4 / D6）

- 家属新增、复刻、真实修改或确认清单时，在同一 POST 请求内立即发布 `reminder.banner`，不等待 scheduler；无字段变化的确认重试不重复发送。对尚无播报的旧清单确认也会发送。可用 `{ "id": "med_x", "broadcast": true }` 明确重新播报，生成新播报 id；`broadcast` 仅家属可传布尔值，false 不强制重播、不抑制正常提交。显式 true 是新发送意图，不是幂等重试。
- SSE 信封额外携带 `audience: "elder", broadcastId: "brd_x"`；`data` 严格为 `{ medId, drugName, form, perDose, freqPerDay, timing, text }`，只含药名、用法和服务端组合的大白话核对文案。未填用量不猜测，剂型不擅自转换为剂量单位，不带库存/天数/推算状态。客户端以纯文本展示，并按内容播报；不能用固定通用音频播放结束冒充具体用药卡已播报。
- 在线老人端收到后应在 3 秒内开始播报；后端验收测量真实 HTTP 提交到 SSE 收到事件的耗时小于 3 秒。设备离线、系统禁自动播放或音频失败时不保证实际播放，不自动生成播放回执。客户端首次连接/重连读取 `/api/elder/me`，核对当前 broadcastId 后播报；旧版本或已确认播报不再通过 SSE 重放，已播报版本按 id 去重，仅“听一遍”主动重听。
- 家属 `med.broadcast: { id, status: "sent" | "played" | "confirmed", sentAt, playedAt, confirmedAt, confirmedBy }`。标签依次是“已发送 / 已播报 / 老人已确认”；sent 只代表服务端已发出，不代表设备收到。`playedAt`/`confirmedAt` 初始 null，`confirmedBy` 仅为老人身份 ID。它与清单 `status/confirmedAt` 分开：家属确认清单绝不能标记老人已确认，也不代表老人已服药。
- `POST /api/meds/:id/receipt` 仅老人 Token，JSON `{ "broadcastId": "brd_x", "status": "played" | "confirmed" }`，200 `data: { medId, broadcast }`。`played` 必须由具体播报完成回调发出；`confirmed` 必须由老人主动确认按键发出，并同步确认当前用药清单（source=elder_confirmed）。可直接主动确认而未播报，此时 playedAt 保持 null，绝不伪造播放事实。
- 回执时间和身份由服务端生成，不接受客户端时间/actor 字段。重复回执不追加日志、history 或 SSE，状态不回退；confirmed 后迟到的 played 仅补齐真实 playedAt，不降低状态。未知/跨户药品 404，未发送或过期 broadcastId 为 `409 BROADCAST_STALE`；非法字段 400，缺 Token 401，家属代写 403。
- 每次新发送/真实回执变化仍复用家属专属 `todo.updated`（`resource: "meds"`），读取 `/api/today` 获取权威回执；不增加业务事件 type，不向老人推送此增量。旧的 `/api/todos/:id/receipt` 保持原有待办语义，不用于用药卡回执；老人旧式 POST /api/meds 不带播报版本，不标记播报回执。
- 播报记录持久化且随 demo/reset 清空；家属修改后生成新 id，旧回执不能误确认新用法。播放完成仅记 `clock` 固定事实文本，主动确认记 `press`，发送记 `fill`，不新增第五类日志，不拼接药名或用法。

### `POST /api/checkin`

老人主动按键：`{ "type": "ok" }`，`type` 仅 `ok | help | emergency | arrived | lost`；`at` 缺省当前时刻，可传不晚于当前时刻的带时区 ISO 时间。创建 201，`data: { checkin: { id, type, at, ackAt: null, ackBy: null } }`。家属不能伪造老人按键。

家属确认：`{ "id": "chk_x", "ackAt": "ISO（可选，缺省当前时刻）", "ackBy": "当前成员 ID（可选）" }`，响应 200，`data: { checkin }`。仅家属可确认，同户限制；`ackAt` 不得早于事件或晚于当前时刻，`ackBy` 由认证身份决定。重复确认返回首次回执，不能重置两小时观察窗口；确认不生成新的老人按键，不刷新最近打卡时间。

### `GET /api/elder/me`（老人安全投影）

鉴权：老人 Token（`Authorization: Bearer`、`?t=` 或 `?token=`），仅返回当前家庭的无焦虑只读视图。响应 `200` 在第 4.4 节字段基础上补充：

- `activeCall`：`{ id, status, deadlineAt, timeoutSec, booking } | null`，仅在存在 `ringing` 或 `answered` 来电时返回；`booking` 为 `{ hospitalName, dept, floor, note, appointmentAt, isDemo, source } | null`。
- `secondContact`：`{ name, phone, relation } | null`，当 `emergencyContacts` 不少于 2 人时返回第二位联系人，否则为 `null`。
- 严禁透传库存、推算状态/天数、断药倒计时或家庭成员 Token。

### 双向模拟呼叫与模拟代挂号（`feat/call-flow-v2`）

呼叫超时默认 `Number(process.env.CALL_TIMEOUT_SEC || 5)`（限制合法正整数，演示默认 5 秒）。所有接口均强制同户隔离与角色鉴权，响应使用第 2.3 节统一信封（`{ ok, data, requestId }` / `{ ok, error, requestId }`）。

呼叫状态机：`ringing` → `answered`（家属接听）→ `ended`（任一方挂断）；或 `ringing` → `missed_escalated`（服务端超时或家属拒接）→ `ackAt`（家属确认处理）；或 `ringing` → `cancelled`（老人主动取消）。

- `POST /api/calls`（仅老人端，`201` 新建 / `200` 幂等返回现有 `ringing` 呼叫）：
  - 创建记录 `{ id, familyId, elderId, status: "ringing", createdAt, timeoutSec, deadlineAt, answeredAt: null, answeredBy: null, endedAt: null, escalatedAt: null, ackAt: null, ackBy: null, booking: null }`。
  - 写 `press` 事实日志（`按住 3 秒发起通话`），向同家庭家属推送 `voice.incoming`（`audience: "family"`），并启动 `timeoutSec` 秒服务端定时器。
  - 服务端超时回调：若仍为 `ringing`，状态改 `missed_escalated`、写 `escalatedAt`、写 `clock` 日志（`来电 <timeoutSec> 秒未接，已提示拨打 120`），向老人与家属两端推送 `voice.answered`（含 `callId`、`status: "missed_escalated"`、`escalatedAt`），同时向家属推送 `todo.updated`（`resource: "checkin"`, `snapshotRequired: true`）。
- `POST /api/calls/:id/answer`（仅家属，`200`）：清除定时器，状态改 `answered`，记录 `answeredAt` / `answeredBy`，写 `fill` 日志（`接听了老人来电`），向两端推送 `voice.answered`（`status: "answered"`）并向家属推 `todo.updated`。
- `POST /api/calls/:id/decline`（仅家属，`200`）：清除定时器，状态改 `missed_escalated`，记录 `escalatedAt`，写 `fill` 日志（`未接听老人来电`），向两端推送 `voice.answered`（`status: "missed_escalated"`）并向家属推 `todo.updated`。
- `POST /api/calls/:id/cancel`（老人或家属，`200`）：清除定时器；`ringing` 中仅老人可取消（`status: "cancelled"`，写 `press` 日志 `取消了当前通话`）；`answered` 状态双方均可结束通话（`status: "ended"`，写 `press` 或 `fill` 日志 `结束了当前通话`）；向两端推送 `voice.answered` 并向家属推 `todo.updated`。
- `POST /api/calls/:id/ack`（仅家属，`200`）：确认处理 `missed_escalated` 来电告警，记录 `ackAt` / `ackBy`，写 `fill` 日志（`确认处理了未接来电`），向家属推 `todo.updated`（`resource: "checkin"`, `action: "confirmed"`, `snapshotRequired: true`）。
- `POST /api/calls/:id/register`（仅家属，`201`）：站内模拟代挂号单，接收 `{ hospitalName, dept, floor, note, appointmentAt }`（校验 `hospitalName`、`dept`、`appointmentAt` 必填；拒绝未知字段；拒绝禁用医疗判断词）。服务端强制打标 `isDemo: true`、`source: "family_demo_booking"`，同步写入 `nextVisit`（含 `isDemo: true`、`source`、`hospitalName`）与 `visits` 列表；写 `fill` 日志（`登记了模拟代挂号`）；向老人推送 `reminder.banner`（`audience: "elder"`，如 `家属正在帮你挂 心内科，3 楼`）；向家属推 `todo.updated`（`resource: "profile"`, `snapshotRequired: true`）。

### `GET /api/today`

仅家属可读，是家属首屏唯一聚合数据源。响应 200 的 `data`：

- `elder: { name, age }`，未建档字段为 `null`；兼容已有 `birthYear` 推导年龄。
- `level: "green" | "yellow" | "red"`（`1A` 新规则），严格按以下次序，任一命中即可（已移除连续未打卡天数对颜色的强制触发，`noCheckinDays` 仅保留作参考）：
  - 红：存在未 `ackAt` 的 `emergency`；或存在未 `ackAt` 的 `missed_escalated` 来电；或任意药 `state === "depleted"`。
  - 黄：存在 `ringing` 来电；或存在未确认 `help` / `lost`；或 `help` 确认后不足 2 小时（恰好 2 小时不命中）；或存在 `pending` 药；或 `active && daysLeft <= 7`；或 `nextVisit` 距今 ≤ 2 天（含已到期但尚未完成的安排）。
  - 绿：其余。`unknown` 药绝不触发红/黄。旧求助或检查内容不参与颜色计算。
- `headline`：red=`妈那边有事，需要你现在看`；yellow=`妈今天有点情况，不着急但要留意`；green=`妈今天挺好`（若有今日互动则追加 ` · 最近互动 <HH:mm>`，按北京时间格式化）。
- `evidence: [{ kind, text, at, ref }]`，只呈现按键、填写、时钟、推算的可追溯事实，kind 同四类事实日志；无医疗判断。
- `meds: [med]`，四态与公式如上；`checkins: [checkin]`、`lastCheckinAt: ISO | null`、`lastInteractionAt: ISO | null`、`noCheckinDays`（参考值，不触发黄/红）。五种真实老人按键均算打卡；家属确认不计打卡。
- `activeCall`（当前 `ringing` 或 `answered` 来电，无则为 `null`）与 `missedCalls`（未 `ackAt` 的 `missed_escalated` 来电数组）。
- `todos: [{ id, title, dueAt, source }]`（仅未完成待办，保留已有授权脱敏）；`nextVisit: { at, dept, floor, note, hospitalName?, isDemo?, source? } | null`（优先显式建档值，否则取尚未结束就医中最近的预约；缺少科室/楼层/说明为 null）。
- `members: [{ id, name, role, status, joinedAt }]`，同户多家属只读列表，不含 Token/私密权限数据；`emergencyContacts: [{ name, phone, relation }]`，未填为 `[]`；`homeAddress: string | null`，未填为 null。

### `POST /api/family/profile`

仅家属用于渐进建档，200，`data: { elder: { name, age }, emergencyContacts, homeAddress, nextVisit }`。请求为非空部分更新：`{ "elder": { "name": "妈妈", "age": 68 }, "emergencyContacts": [{ "name": "小李", "phone": "13900000001", "relation": "家属" }], "homeAddress": "演示住址", "nextVisit": { "at": "ISO", "dept": "心内科", "floor": "3楼", "note": "在大厅等家人陪你上楼" } }`。

字段可分次提交，不必一次填齐，但 `elder: {}` / `nextVisit: {}` 不是有效更新；年龄可为 null 或 0–130 整数；联系人最多 10 位、电话号码仅允许数字/空格/括号/加号/连字符，relation 可省略。联系人数组整体替换；`homeAddress` 为 1–240 字或 null，`nextVisit.note` 为 1–240 字或 null，均拒绝控制字符。`nextVisit` 非空对象部分合并当前安排（包含 visits 回退值），支持仅补 note，首次创建必须有 at；`nextVisit: null` 显式清空且不回退。未提交字段保留，非法更新整体拒绝。不允许借此修改成员、Token、角色或家庭 ID。

### `GET /api/logs`

仅家属可读，200，`data: { items: [{ id, kind, text, at, ref }] }`，按时间倒序返回当前家庭的事实日志，与旧 `eventLog` / Agent trace 分离，绝不把医疗原文透传进日志。

| kind（严格且仅此四种） | 含义 | 写入时机 |
| --- | --- | --- |
| `press` | 她按了 | 老人主动按键、老人确认清单/播报、老人发起/取消/挂断呼叫 |
| `fill` | 家属填了 | 家属填写/修改/复刻/确认清单、发送用药播报、确认打卡、补充建档、接听/拒接/挂断/确认未接来电、登记模拟代挂号 |
| `clock` | 时间到了 | 跨北京时间日界、help 确认满两小时、预约进入两天窗口、收到播报完成回传、来电超时未接升级 |
| `calc` | 算出来了 | 清单状态/天数、连续未打卡天数变化 |

文本只用服务端固定事实模板，不拼接药名、联系人名、科室或任何客户端自由文本；不得输出违禁医疗判断或调药措辞（见 `src/core/security.js` 的 Unicode 转义正则）。时钟/计算日志由 GET today/logs 或现有 scheduler tick 同步清扫产生，状态未变不重复刷日志；不会向老人推送断药倒计时。

### 静态短路径与复位

- `/pair` 与 `/pair/` 精确映射 `PUBLIC_ROOT/pair/index.html`；D1 只预留路由，页面尚不存在时返回 404，不回退旧根目录页面、不开放通配或扩大根白名单。沿用 Step 4 `safeResolve` 前缀边界与根文件白名单。
- `POST /api/demo/reset` 同步重置 meds、修改历史、checkins、calls（并 `clearTimeout` 清空所有在途呼叫定时器）、事实日志、建档字段和派生缓存；种子含已确认 active 和可修改的 pending 清单、当天打卡、多家属、紧急联系人。原有关闭 SSE、取消异步任务行为不变。

---

## 4B. Radar V3：6 天慢病复诊雷达（最终冲奖版）

本节为 Pass 1 的增量契约；第 4A 节继续有效。真实路由为 `src/routes/index.js`，旧 stub 不参与运行。所有演示姓名、电话、住址、医院与预约均为合成数据；默认住址为 `无锡市新吴区演示社区88号3栋2单元502室`，院区为 `演示医院（无锡新吴示范院区）`。地理围栏沿用既有合成坐标，不代表真实新吴位置。

### 4B.1 统一来源与防串台

- `POST /api/calls` 仅接受可选 `triggerButton:"call_3tap"`；`triggerLabel` 由服务端生成，客户端不可伪造。新建呼叫及 `voice.incoming` / `voice.answered` 均含：
  - `source:"elder_emergency_call"`、`refType:"call"`；
  - `triggerButton:"call_3tap"`；
  - `triggerLabel:"老人端「打电话（连点 3 次）」"`。
- `POST /api/checkin` 的 `lost` 自动得到 `triggerButton:"lost"` 与 `triggerLabel:"老人端「问路」"`；新增 `listen` 类型得到 `triggerButton:"listen"` 与 `triggerLabel:"老人端「听一遍」"`。其他旧按键仍保持原响应形状。
- `/api/logs` 与 `/api/today.evidence` 的 `kind` 严格只有 `press | fill | clock | calc`；文本仍为固定事实模板，不拼接药名、科室、地址或自由文本。V3 可附 `refType/source/triggerButton/triggerLabel`，不得借此传医疗原文。
- AI 外呼使用独立 `voiceCalls` 资源，事件含 `source:"agent_voice"`、`templateId`、可选 `todoId`；不得覆盖或回填老人急救呼叫。家属端只把无 `templateId` 且来源为老人呼叫的事件放入急救来电卡。
- `resource:"call"` 用于呼叫增量；旧 `resource:"checkin"` 保留兼容，但呼叫记录自身 `refType:"call"`。它与 `resource:"meds"`、`todo.updated`、用药 `broadcastId` 是不同来源，禁止按“最新药”或“最新待办”补默认值。

### 4B.2 首/复诊上下文与挂号

`GET /api/calls/booking-context`（仅家属）返回：

```json
{
  "visitType": "follow_up",
  "visitCount": 1,
  "firstVisitMeds": [{ "drugName": "氨氯地平片", "form": "片剂", "perDose": 1, "freqPerDay": 1, "timing": "饭后" }],
  "doctorFollowUpAt": "2026-12-28T02:00:00.000Z",
  "currentMeds": [{ "id": "med_demo_001", "drugName": "氨氯地平片", "status": "active" }]
}
```

- 只统计 `status:"finished"` 的就诊；无历史为 `first`，否则 `follow_up`，`visitCount` 为已完成就诊数。
- `firstVisitMeds` 优先取历史首诊 `prescriptionMeds`，兼容 `prescriptions` 字符串快照；清空全部历史就诊后即为 `first / 0 / []`。
- `currentMeds` 只含未停止的 active 药；pending 草稿不计入正在吃的药。

`POST /api/bookings`（仅家属，独立复诊/首诊入口，`201`）与 `POST /api/calls/:id/register`（仅家属，来电后挂号）共用校验和落盘。请求在原有 `{ hospitalName, dept, floor, note, appointmentAt }` 上增加：

```json
{
  "visitType": "follow_up",
  "medEdits": [
    { "action": "upsert", "id": "med_demo_001", "perDose": 1 },
    { "action": "upsert", "drugName": "二甲双胍片", "perDose": 1, "freqPerDay": 1 },
    { "action": "remove", "id": "med_demo_003" }
  ]
}
```

- `visitType` 可省略；若提供必须与当前历史一致，否则 `409 VISIT_TYPE_CHANGED`。
- `upsert` 复用 `/api/meds` 字段、数字边界和 history 留痕；新增长期用药未给 `status` 时可为 `active`，但必须有合法用法/数量及确认时间语义。`remove` 只把状态改为 `stopped` 并保留历史，不物理删除。
- 一次请求内的编辑先全部校验，任一失败整体回滚药品、日志和事件；成功后统一更新 `nextVisit`、`visits`、`booking.visitType`、`isDemo:true`，写 `agent.trace`，并仅向老人端推 `reminder.banner`。家属端只收 `todo.updated`。
- 另提供 `POST /api/meds/edits`（仅家属），body `{ medEdits:[...] }`，用于不创建挂号记录的原地增改删；返回 `{ meds, count }`。

### 4B.3 拍照 / 相册识别用药清单

`POST /api/meds/recognize`（仅家属，`201`）：

```json
{ "captureMode": "camera", "imageBase64": "<png/jpeg base64>" }
```

或 `{ "captureMode":"album", "sampleId":"sample_amlodipine" }`；演示样张另支持 `sample_metformin`。`captureMode` 仅 `camera | album`，图片与样张二选一。图片必须通过严格 PNG/JPEG 文件头校验，伪造返回 `415 INVALID_IMAGE`。

响应 `data` 含 `drafts[]`、`engine`、`traceId`、`guardrailPassed`、`summary`。每张草稿均为 `status:"pending"`，`perDose/freqPerDay/boxCount/perBox/startDate/confirmedAt` 为 null（无法辨认的药名使用“待核对药品”），`daysLeft:null`，绝不猜天数；`recognition` 记录 `captureMode/sampleId/engine/verified:false`。同时写 `fill` 固定日志、`agent.trace`、家属 `todo.updated`，只向老人端推安全 `reminder.banner`，不向家属端推用药语音。

### 4B.4 医院演示双推送

- `POST /api/hospital/demo-exam`：demo 模式可用，写入结构化 `items`（兼容 `metrics`），经参考范围计算和禁诊护栏后复用 `exam.result_ready` 管线，推 `hospital.exam_reported` + `todo.updated` + `agent.trace`。默认三项为白细胞高、血红蛋白低、血小板正常。每项含 `name/value/unit/referenceRange/flag/abnormal/analysisNote`；`flag` 仅 `high | low | normal`，固定文案如 `↑ 偏高 · 请告知医生`。
- `POST /api/hospital/demo-followup`：demo 模式可用，接收医生填写的 `{ hospitalName, dept, floor, note, appointmentAt, visitId? }`，复用 `visit.finished` 管线，推 `hospital.visit_finished` + `todo.updated` + `agent.trace`，同步 `nextVisit` 与 `visits`；`nextVisit.source` 为 `hospital_doctor_demo`，并向家属和老人提供同一复诊时间、科室、楼层与走法。均为模拟，不代表真实挂号、HIS 或调度。

### 4B.5 `/api/today` 增强（已下线旧版静态提问单接口）

旧版静态提问单接口已在 V4 Pass 1 中正式下线（返回 `404 NOT_FOUND`），检查单客观标注（`↑ 偏高 / ↓ 偏低 / 正常`）与医生复诊时间双向同步保持保留。

`GET /api/today` 在原字段上新增：

- `radar: { dueMeds, doctorFollowUp, bannerText }`：`dueMeds` 仅 active 且 `daysLeft <= 7`；`doctorFollowUp` 含 `at/dept/floor/hospitalName/note/daysUntil`。
- `recentElderAction: { source, action, at, ref, triggerButton, triggerLabel } | null`。
- `latestExam: { id, examId, title, reportedAt, items, metrics, abnormal } | null`，`items` 为标注后的检验项。
- `aiEngine: { mode:"live_llm"|"local_fallback", circuitOpen:boolean }`，不含 Key、base URL 或模型密钥信息。
- `agentTraces`：最近 20 条轨迹（新到旧）。轨迹含 `trigger`、`engine`、`tool`、`guardrailPassed:true`、`summary`、`at`，并保留旧 `mode` 字段。

### 4B.6 外部模型接入与熔断

根目录 `.env` 可选且不存在不报错；不覆盖已有进程环境变量。支持 `LLM_API_KEY`、`LLM_BASE_URL`、`LLM_MODEL`、`LLM_VISION_MODEL`、`LLM_TIMEOUT_MS`（默认 2500ms）。未配置 `LLM_BASE_URL` 时使用兼容 chat-completions 接口地址；旧 `LLM_API_BASE` 继续兼容。无 Key、断网、超时、非法 JSON、非法候选或护栏拦截均返回本地兜底，不阻断业务。`GET /api/today.aiEngine` 与识图/对话响应只暴露引擎状态，不泄露 Key。

---

## 4C. V4 Pass 1：双端向后兼容问答、实时定位推荐、独立挂号与同源路线

本节为 V4 Pass 1 升级契约；若与第 4B 节有字段冲突，以本节为准。所有演示坐标、社区医院、预约、住址均为合成数据。

### 4C.1 双端统一问答兼容接口：`POST /api/agent/chat`

- 鉴权：老人或家属 Token（`Authorization: Bearer`、`?t=` 或 `?token=`），按登录态严格绑定 `role: "elder" | "family"`；入参若显式传 `role` 且与登录态不一致，返回 `403 NOT_AUTHORIZED`。
- 入参：`{ message: string(1..500), role?: "elder"|"family", context?: { lat: number, lng: number } }`，拒绝未知字段；严格按当前家庭做租户隔离。
- 能力与上下文注入：调用 `src/adapters/llm.js` 兼容大模型接口（读取 `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL`），保留 **硬超时熔断 + 非法 JSON 自动回落本地确定性策略**；自动注入最新定位、附近推荐社区医院、当前用药与临期天数（老人端严格隐藏剩余天数/库存/倒计时）、复诊时间、检查单客观标注与双端同源路线；同时覆盖「客观健康科普与就诊辅助」和「本产品使用向导」两类意图。
- 硬护栏：输出前统一经过 `src/core/security.js` 禁诊正则过滤；老人端额外拦截任何天数倒计时或库存数字。若真实模型输出触发护栏，丢弃模型内容并回落本地安全策略，轨迹写入 `guardrailBlocked: true`。
- 响应 `200`（统一信封内 `data`）：

```json
{
  "replyText": "正文回复",
  "ttsText": "适合语音自动播报的精简口语文本",
  "engineMode": "llm | local_fallback",
  "disclaimer": "仅作健康科普与就医参考，不替代医生面诊",
  "recommendedHospitals": [],
  "actions": [
    { "type": "open_booking | open_meds_ocr | open_exams | open_route", "label": "按钮文案", "payload": {} }
  ]
}
```

- 双端策略：老人端回复自动精简为短句口语，便于 0.85x 自动播报；家属端在涉及看病、挂号、识药、检查单、路线时主动附带可执行 `actions` 与 `recommendedHospitals`。
- 轨迹与事件：复用既有 SSE 事件类型 `agent.trace` 向同户推送完整轨迹（含 `engineMode`、`role`、`intent`、`toolChain`、`guardrailPassed`、`guardrailBlocked`），不新增第十类 SSE 事件。

### 4C.2 实时定位与附近社区医院推荐（`src/services/location.js`）

- `POST /api/location/report`（老人或家属 Token）：入参 `{ lat, lng, accuracy?, source: "gps"|"demo_fallback", label? }`（拒绝未知字段；`label` 经禁诊护栏校验）。单点覆盖保存至 `family.latestLocation`，不记录历史轨迹数组。
- `GET /api/location/latest`（老人或家属 Token）：返回 `{ location, recommendedHospitals }`。
- 距离与排序：内置无锡新吴多所示范社区卫生服务中心与院区清单（含经纬度、地址、慢病适配标签、科室提示、路线步骤），使用 Haversine 真实计算距离（`distanceKm`），结合社区/慢病优先度排序返回 `recommendedHospitals: [{ id, name, distanceKm, address, tag, departmentHint, routeSteps }]`。
- 隐私边界与 SSE：
  - `source === "gps"` 的定位自动附带 15 分钟 TTL（`expiresAt`），到期后在清扫或读取时自动回落至无锡新吴示范社区坐标。
  - `POST /api/location/report` 复用 `location.updated`（`audience: "family"`）实时推送给同户家属，严禁跨户泄露；同时立即脱敏 `store.state.eventLog` 中 `location.updated` 记录，剥离 `lat`/`lng`，防止重放日志变为历史轨迹。
  - 既有急救围栏窗口 `GET /api/location` 与 `POST /api/location/share`（15 分钟 TTL 自动清空 `last`）保持独立兼容。

### 4C.3 独立挂号增强、手动首/复诊与自定义医院

- 挂号完全解耦通话状态：`POST /api/bookings` 不需要来电即可独立提交；`POST /api/calls/:id/register` 不再限制呼叫状态（挂断或取消通话不影响提交挂号）。
- `GET /api/calls/booking-context` 与挂号接口 `visitType` 统一使用 `'first' | 'followup'`（服务端兼容旧 `'follow_up'` 别名并归一化为 `'followup'`）。
- 手动覆盖：挂号接口支持家属显式传入 `visitType: 'first' | 'followup'` 覆盖自动推算结果，不再抛出 `409 VISIT_TYPE_CHANGED`；返回与轨迹中额外记录 `visitTypeSource: "auto" | "manual"`。
- 自定义医院持久化：
  - `GET /api/profile/hospitals`（仅家属）：返回 `{ customHospitals }`。
  - `POST /api/profile/hospitals`（仅家属）：支持 `{ action: "add", name, note?, address?, departmentHint? }`（名称查重，重复返回 `409 DUPLICATE_HOSPITAL`，最多 20 条，创建返回 `201`）、`{ action: "remove", id }`（`200`）、`{ action: "clear" }`（`200`）；文本经过禁诊护栏校验，变化同步写 `fill` 事实日志并发家属端 `todo.updated`（`resource: "profile"`）。
  - 家庭快照 `GET /api/state/snapshot`（家属视角）与 `GET /api/today` 同步返回 `customHospitals`；`POST /api/demo/reset` 自动清空并还原为空数组。

### 4C.4 双端统一路线源 `routeGuide`（`src/services/route.js`）

- 统一输出结构：

```json
{
  "hospital": "演示医院（无锡新吴示范院区）",
  "department": "全科医学",
  "floor": "1楼",
  "routeText": "供老人端播报的完整分步口语路线",
  "arWaypoints": [
    { "step": 1, "direction": "straight | left | right | elevator | arrive", "distanceM": 30, "instruction": "单步指令" }
  ]
}
```

- 在老人端 `GET /api/elder/me`、双端 `GET /api/state/snapshot`、家属端 `GET /api/today` 以及挂号响应中同源只读返回，确保老人端问路只念 `routeText`、模拟 AR 步进与家属端可视化路线图 100% 一致。

### 4C.5 语音播报权限边界

- 家属端允许在「挂对科 · 指令台」内默认自动播报行动回执文字（必须提供静音开关）。
- 其余所有被动推送语音（用药播报、代挂号通知、医院复诊/检查提醒等 `reminder.banner`）仍由老人端独占，不得向家属端自动播放。

---

## 4D. V5.1 《挂对科》双端协同中枢契约

本节为 V5.1 合并升级契约；保留 `POST /api/agent/chat` 与全部既有接口 100% 向后兼容。核心架构由 `src/agent/nlu.js` 与 `src/agent/anban.js` 承载：内置**免外部 API Key 的零依赖适老中文 NLU 引擎**（动态家庭词典 + 无锡新吴医院别名与同音/模糊纠偏 + 复合句多意图与否定改口解析 + 急症高优拦截）与确定性 4 节点单向流水线；可选外部模型仅作语义槽位抽取与温和润色。

### 4D.1 四节点单向流水线与 `decisionTrace`

每次指令与主动提案严格按 `SenseNode -> IntentNode -> PlanNode -> GuardNode` 单向执行一次，输出 4 步 `decisionTrace` 数组，每步固定结构：

```json
{
  "step": 1,
  "node": "sense | intent | plan | guard",
  "label": "家庭记忆与状态感知 | 受限语义槽位抽取 | 确定性规划与提案装配 | 终审合规与防焦虑护栏",
  "status": "ok | fallback | sanitized",
  "detail": "节点执行摘要（含本地中文 NLU 命中依据与毫秒耗时；老人端严禁出现剩余天数、库存片数或倒计时数字）",
  "durationMs": 0.42
}
```

1. `SenseNode`：只读聚合 5 维家庭快照（定位与就近社区医院、当前用药与临期状态、最近已出检查单客观标注、下次复诊与双端路线、最近一次老人托付或按键记录）。历史求助仅读取授权脱敏后的 `state.requests(family)`，绝不泄漏过期授权。
2. `IntentNode`：先调用零依赖 `src/agent/nlu.js` 解析口语清洗、`timeHint`、动态家庭词典、同音/编辑距离纠偏、否定改口（`excludedDepartments` / `excludedHospitals`）与复合意图。若配置可用兼容模型，仅将自然语言抽成固定 7 字段 JSON 槽位；无 Key/超时/离线/非法 JSON 自动回落本地中文 NLU（保持 `engineMode: "local_fallback"` 并附只读字段 `nluMode: "domain_nlu"`）。急症口语、显式 `intentHint` 与否定改口约束由确定性代码硬保障优先。
3. `PlanNode`：纯代码规则决定目标医院（尊重排除项）、科室与对应楼层（改挂科室时按目标科室重算楼层）、首/复诊判断与 `targetKey`，无 Key 时按槽位动态生成语境化口语回执，绝不让模型直接决定数据库写操作。
4. `GuardNode`：流水线终审硬拦截。统一调用 `src/core/security.js` 的 `PROHIBITED_MEDICAL_RE` 扫描所有输出文案、提案字段、动作卡与轨迹文本，命中即重写为中性模板并在第 4 步标记 `status: "sanitized"`；发往老人端的任何字段（`receiptText`、`ttsText`、批准回执与轨迹）同时拦截剩余天数、库存片数、余药数字、盒数与倒计时措辞。

### 4D.2 统一共享提案仓 `proposals[]` 与去重合并

家庭数据结构新增 `proposals[]`，单条提案固定 15 字段：

`id, householdId, kind ('booking_sync' | 'med_check' | 'route_sync' | 'care_checkin'), origin ('proactive_care' | 'elder_request' | 'family_command'), status ('pending_approval' | 'approved' | 'dismissed' | 'expired'), targetKey, title, summary, elderTriggerText, payload ({ hospital, department, floor, visitType, distanceKm, drugName, note }), decisionTrace, createdAt, updatedAt, resolvedAt, resolvedBy`。

- 排序规则：`pending_approval` 置顶；同状态按 `elder_request > family_command > proactive_care` 排序；再按 `updatedAt` 倒序。
- 业务去重合并：按 `(householdId, kind, targetKey)` 查找未终结的 `pending_approval` 提案；若老人托付或家属指令命中同一目标，原地合并字段并升级 `origin`（例如 `proactive_care` 原地升级为 `elder_request`，绝不降级、绝不重复堆叠同类卡片）。
- 主动感知防打扰：`syncProactiveProposals(householdId)` 检测到临期用药或 7 天内复诊时确定性合成 `origin: "proactive_care"` 提案（不调 LLM、不发 SSE、不写 `factLogs`）；已批准或已忽略的同一状态不会在同状态下反复弹出。
- 复位清理：`POST /api/demo/reset` 清空 `proposals[]`、防打扰记录与执行幂等缓存，还原干净种子态。

### 4D.3 安伴中枢 4 个专属接口

#### `GET /api/anban/proposals`

- 鉴权：仅已鉴权**家属端**（`member` / `admin`）；老人端返回 `403 NOT_AUTHORIZED`，未鉴权返回 `401 SESSION_REQUIRED`。
- 行为：触发 `syncProactiveProposals(family.id)` 后返回排序后的提案列表、5 维感知摘要 `memorySummary`、双端同源 `routeGuide` 与 `engineStatus`。
- 响应 `200`（统一信封内 `data`）：`{ householdId, proposals, memorySummary, routeGuide, engineStatus }`。

#### `POST /api/anban/command`

- 鉴权：已鉴权老人端或家属端；请求体**仅允许** `text, role, intentHint, context`，未知字段返回 `400 VALIDATION_ERROR`；传入 `role` 与 token 身份不符返回 `403 NOT_AUTHORIZED`。
- `intentHint` 可选枚举：`booking_sync | med_check | route_sync | care_checkin | emergency | product_guide | general_care`。
- `context` 可选对象，仅允许 `lat, lng, hospitalHint, departmentHint, drugName`。
- 老人端约束：物理上**无权直接写挂号表或用药表**；若意图涉及挂号/核对用药/照护托付/急症，仅创建或原地合并 `origin: "elder_request", status: "pending_approval"` 提案并向同户家属广播 SSE。
  - 老人端响应 `200`：`{ receiptText, ttsText, directAction ('open_route' | 'open_call' | 'none'), recommendedHospitals, engineMode ('llm' | 'local_fallback'), nluMode ('domain_nlu' | 'llm_enhanced'), timeHint, disclaimer, proposalId, decisionTrace }`。
- 家属端响应 `200`：`{ receiptText, ttsText, engineMode ('llm' | 'local_fallback'), nluMode ('domain_nlu' | 'llm_enhanced'), timeHint, disclaimer, proposal, actions, recommendedHospitals, decisionTrace }`。

#### `POST /api/anban/proposals/:id/approve`

- 鉴权：仅已鉴权**家属端**（老人端返回 `403 NOT_AUTHORIZED`，跨家庭或不存在 ID 返回 `404 NOT_FOUND`）。
- 可选覆盖参数：仅允许 `hospital, department, floor, visitType ('first' | 'followup' | 'follow_up'), appointmentAt, note, drugName`，文本经 `src/core/security.js` 禁用词校验，未知字段返回 `400 VALIDATION_ERROR`。
- 幂等与状态约束：对已 `approved` 提案重复提交安全返回首次执行结果（`replayed: true`），不重复写入挂号/日志/SSE；对已 `dismissed` 或 `expired` 提案返回 `409 PROPOSAL_STATE_CONFLICT`。
- 原子执行：`booking_sync` 复用既有 `calls.createBooking` 落盘并生成同源 `routeGuide`（由挂对科统一发送脱敏确认回执）；其余类型写固定 `fill` 事实日志并计算最新 `routeGuide`。
- 响应 `200`：`{ proposal, booking, visit, nextVisit, routeGuide, elderReceiptText, replayed }`。`elderReceiptText` 经 `GuardNode` 终审，不含剩余天数、库存或倒计时。

#### `POST /api/anban/proposals/:id/dismiss`

- 鉴权：仅已鉴权**家属端**（老人端 `403 NOT_AUTHORIZED`，跨家庭或不存在 ID `404 NOT_FOUND`）。
- 可选请求体：仅允许 `reason`（≤200 字，经禁诊护栏校验）。
- 幂等与状态约束：重复忽略返回 `replayed: true`；对已 `approved` 提案返回 `409 PROPOSAL_STATE_CONFLICT`。
- 响应 `200`：`{ proposal, replayed }`。

### 4D.4 快照与今日聚合增量挂载

- `GET /api/state/snapshot`（仅家属视角，老人端快照绝不包含）与 `GET /api/today` 同步增量挂载 `anbanProposals` 与 `anbanMemorySummary`，确保家属首屏零额外请求即可渲染主动协同中枢。

### 4D.5 红线约束

- 老人端零直写权限：任何老人端请求均不能直接写入 `visits`、`nextVisit` 或改写用药计划表。
- 老人端防焦虑隔离：老人端无权读取 `GET /api/anban/proposals`、无权批准/忽略提案，一切下发给老人端的回执、播报与轨迹严禁出现剩余天数、库存片数或倒计时数字。
- 禁用词零容忍：所有对外输出与文档均遵守 `src/core/security.js` `PROHIBITED_MEDICAL_RE`。

---

## 4E. V5.3 双端提醒防漏与确认回执闭环

本节为 V5.3 增量契约：零第三方依赖、零新增第 10 类 SSE 事件，覆盖「一键批复复诊」「用药核对确认」「手动提醒吃药」三大场景的双端防漏与双向确认回执。

### 4E.1 在线感知与持久化未读队列 `elderNotices[]`

- `src/core/sse.js` 导出只读方法 `isRoleOnline(householdId, role)`，实时判断同家庭是否存在活跃的对应角色 SSE 连接（如 `elder`）。
- 家庭数据仓新增 `elderNotices[]`（兼容旧数据加载并在 `POST /api/demo/reset` 时清空），单条字段：
  `id, householdId, kind ('booking_sync' | 'med_confirmed' | 'med_remind'), targetId, title, text, ttsText, routeGuide, status ('pending' | 'acked'), elderOnlineAtSend, createdAt, ackedAt, ackLabel`。
- 所有发往老人端的 `title`、`text`、`ttsText` 与系统通知文案均经过 `GuardNode` 过滤：0 医疗违禁词、0 剩余天数与库存数字泄漏。
- 老人端 `Last-Event-ID` 补发时自动跳过已 `acked` 的 `reminder.banner`（按 `data.noticeId` 核对）。

### 4E.2 三大触发源与新增接口

- **触发源 A（一键批复复诊）**：`POST /api/anban/proposals/:id/approve` 原子落盘后自动创建 `kind: 'booking_sync'` 的 `elderNotice`，在既有 `reminder.banner`（`source: "anban_proposal_approved"`，不发第二条）上附带 `noticeId, kind, targetId, ttsText`，并增量返回 `elderDelivery: { noticeId, elderOnline, status, suggestCall }`。重复批复仍幂等返回 `replayed: true` 与当前 `elderDelivery` 状态。
- **触发源 B（用药核对确认）**：保持既有 `POST /api/meds` 响应与事件数量严格不变；家属在前端完成新增、确认或 2 步拍药盒核对保存后，调用 `POST /api/anban/notices/remind`（`kind: "med_confirmed"`）向老人端发送脱敏核对回执（不带剩余天数）。
- **触发源 C（手动提醒吃药）**：新增 3 个精简接口：

#### `POST /api/anban/notices/remind`

- 鉴权：仅家属端（`member` / `admin`），老人端返回 `403 NOT_AUTHORIZED`，未鉴权返回 `401 SESSION_REQUIRED`。
- 请求体严格白名单：`{ kind: "med_remind" | "med_confirmed", drugName?, targetId?, note? }`，未知字段返回 `400 VALIDATION_ERROR`。
- 行为：经 `GuardNode` 脱敏（含 `note` 剔除违禁词与剩余天数），持久化创建 `elderNotice`，写固定 `fill` 事实日志，向同户老人推送 `reminder.banner`（`audience: "elder"`，不带 `broadcastId`），向同户家属推送 `todo.updated`（`resource: "elder_notice", action: "created"`）。
- 响应 `201`：`{ notice, elderOnline, suggestCall }`（老人离线时 `suggestCall: true`）。

#### `GET /api/anban/notices/pending`

- 鉴权：已鉴权老人端或家属端，按角色返回。
- 老人端响应 `200`：`{ items }`（仅未确认 `pending` 条目，且仅含脱敏字段 `id, kind, targetId, title, text, ttsText, routeGuide, status, createdAt, ackedAt, ackLabel`）。
- 家属端响应 `200`：`{ items, recent, elderOnline }`。

#### `POST /api/anban/notices/:id/ack`

- 鉴权：仅老人端（家属端 `403 NOT_AUTHORIZED`，跨家庭或不存在 ID `404 NOT_FOUND`）。
- 请求体可选白名单：`{ ackLabel? }`（≤40 字，经脱敏处理），未知字段返回 `400 VALIDATION_ERROR`。
- 幂等：重复确认安全返回 `200 { notice, replayed: true }`，不重复写日志或 SSE。
- 首次确认将状态置为 `acked`，写固定 `press` 事实日志，并通过同户 `todo.updated`（`audience: "family", resource: "elder_notice", action: "acked", noticeId, kind, targetId, ackedAt, ackLabel, snapshotRequired: true`）实时通知家属。

### 4E.3 快照与今日聚合增量字段

- `GET /api/state/snapshot`：老人端增量挂载 `pendingElderNotices`；家属端增量挂载 `recentElderNotices` 与 `elderOnline`。
- `GET /api/today`（家属端）：增量挂载 `recentElderNotices` 与 `elderOnline`。
- `GET /api/elder/me` 字段结构保持严格不变，确保既有契约测试零破坏。

---

## 5. SSE 事件协议

连接：`GET /api/stream` 或同源别名 `GET /event-stream`，两者使用同一鉴权/补发/处理器。事件线格式 `id: <seq>\nevent: <type>\ndata: <json>\n\n`；`id` 单调递增，用于 `Last-Event-ID` 补发。

每个事件 JSON 统一含：`id`、`seq`、`familyId`、`type`、`occurredAt`、`data`。

| type | 触发 | data 关键字段 |
| --- | --- | --- |
| `hello` | 连接建立 | `{ memberId, role, lastEventId }` |
| `todo.updated` | 待办创建/置顶/完成/超时 | `{ todoId, title, action, status, pinned }` |
| `reminder.banner` | 提醒命中 | `{ bannerId?, todoId, title, at, channel, audioFile, audioUrl }` |
| `voice.incoming` | 外呼来电 / 老人发起双向呼叫 | `{ callId, elderId, status:"ringing", timeoutSec?, deadlineAt?, audioFile:"ringtone.wav", audioUrl }` |
| `voice.answered` | 来电接听 / 超时 / 拒接 / 取消 / 挂断 | `{ callId, status, answeredAt?, escalatedAt?, endedAt?, by }` |
| `hospital.exam_reported` | 医院回填检查结果 | `{ examId, title, result, audioFile:"exam_report.wav", audioUrl }` |
| `hospital.visit_finished` | 就医结束 | `{ visitId, diagnosis, prescriptions, nextVisit }` |
| `location.updated` | 位置窗口变化 | `{ active, expiresAt, last }` |
| `member.revoked` | 成员被移除 | `{ memberId, name, revokedAt, by }` |
| `agent.trace` | Agent 工具执行 | `{ traceId, tool, status, input, output, error, events, familyId }` |

登记总数保持 **九类业务事件 + `hello` 握手**，不得新增 `meds.updated`、`checkin`、`proposal.updated` 或任何第十类业务 type。V5.1 挂对科提案协同继续严格复用既有九类事件：

- 提案创建/合并/批复/忽略复用 `todo.updated`（`audience: "family"`），`data` 为 `{ resource: "proposal", action: "created" | "merged" | "updated" | "approved" | "dismissed", ref: proposalId, proposalId, kind, origin, status, bookingId?, snapshotRequired: true }`；严禁推送给老人端或其他家庭。
- 双端提醒防漏与确认回执继续复用既有九类事件：创建与确认回执复用 `todo.updated`（`audience: "family"`，`resource: "elder_notice"`, `action: "created" | "acked"`, `noticeId, kind, targetId?, ackedAt?, ackLabel?, elderOnline?, suggestCall?, snapshotRequired: true`）；老人端实时提醒复用 `reminder.banner`（`audience: "elder"`，不带 `broadcastId`，附 `noticeId, kind, targetId, ttsText`）。
- 家属批复提案后发往老人端的语音确认回执复用 `reminder.banner`（`audience: "elder"`，不带 `broadcastId`），`data` 含 `proposalId, bookingId, title, text, elderReceiptText, hospitalName, dept, floor, appointmentAt, routeGuide, isDemo: true, source: "anban_proposal_approved"`；文案经 `GuardNode` 终审，不含剩余天数、库存片数或倒计时数字。
- 安伴指令轨迹复用 `agent.trace`（`audience: "family"`，含 4 步 `decisionTrace` 与 `engineMode`），严格遵守同户隔离。

D1 复用 `todo.updated`，`data` 为 `{ resource: "meds" | "checkin" | "profile", action: "created" | "updated" | "confirmed" | "copied", ref, snapshotRequired: true, checkin? }`；checkin 更新附完整 checkin，meds 更新仅附 ref，家属收到后重新读取 `/api/today`，不伪造 todoId、不带药品天数或倒计时。

D1 这些增量仅面向家属（事件信封 `audience: "family"`），实时推送和 Last-Event-ID 补发均排除 elder。D4 用药播报复用 `reminder.banner`，以信封 `broadcastId` 区别于旧待办提醒，data 采用上节安全白名单且 `audience: "elder"`；实时和重放均仅限本户老人，不推给家属或其他家庭。播报回执的 `todo.updated` action 使用 `sent | played | confirmed`；原药品修改仍用 `created | updated | confirmed | copied`。双向模拟呼叫复用 `voice.incoming`（老人发起时 `audience: "family"`）、`voice.answered`（接听/超时/拒接/取消/挂断时向本户老人与家属两端推送）、`todo.updated`（`resource: "checkin" | "profile"`, `snapshotRequired: true`, `audience: "family"`）及 `reminder.banner`（模拟代挂号向本户老人推送安全播报，不带 `broadcastId`，`audience: "elder"`）。其他原事件保持现有租户隔离行为。时间推算只写事实日志，绝不广播老人断药倒计时提醒。

**音频字段约定**：所有音频引用统一为 `public/shared/audio/manifest.json` 中登记的真实文件名：

| 场景 | 文件名 | 完整 URL |
| --- | --- | --- |
| 复诊提醒 | `followup_remind.wav` | `/public/shared/audio/followup_remind.wav` |
| 吃药提醒 | `med_remind.wav` | `/public/shared/audio/med_remind.wav` |
| 报告解读 | `exam_report.wav` | `/public/shared/audio/exam_report.wav` |
| 来电提示音 | `ringtone.wav` | `/public/shared/audio/ringtone.wav` |

---

## 6. 验收用例

| 编号 | 场景 | 预期 |
| --- | --- | --- |
| S1 | 服务启动，快照返回演示家庭 | 200，`familyId=fam_demo_001`，`audio.manifestUrl` 正确 |
| S2 | 双租户 SSE 隔离 | A 户事件不推给 B 户连接 |
| S3 | 解绑成员后旧 Token 调 API | 401 `TOKEN_REVOKED`，且该成员 SSE 立刻断开 |
| S4 | 错签 HMAC | 401 `SIGNATURE_INVALID` |
| S5 | 重复幂等键（同体/异体） | 同体 200 `replayed`；异体 409 |
| S6 | 定位 TTL 到期 | `active=false`、`last=null` |
| S7 | 伪造图片文件头 | 415 `INVALID_IMAGE`；合法 PNG 201 |
| S8 | 无 Token 访问受保护接口 | 401 `SESSION_REQUIRED` |
