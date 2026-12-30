# Agent E2E evaluation

Execution date (UTC): 2026-12-30T09:30:09.002Z
Completed (UTC): 2026-12-30T09:30:22.893Z
Command: `"C:\\Program Files\\nodejs\\node.exe" --test "C:\\Users\\22104\\Desktop\\1480ef68\\elder-link\\tests\\agent_e2e.test.mjs"`
Runtime: Node v26.14.0; win32/x64; OS Windows_NT 10.0.26300; test runner node:test.
Suite elapsedMs (actual performance.now): 13891.011700000001
Result: 18/18 passed (100%); 0 failed.

## Scope and integration boundary
- Backend only: server.js, src/core/, public/ and existing pages are unchanged. No browser/UI validation is claimed.
- The frozen server dispatches only /api/* into this router. The /hospital page and elder button wiring remain the frontend/entry owner's work, not completed by these tests.
- Natural completion: POST /api/hospital/natural (elder token, kind exam/visit, resource IDs) schedules the shared hospital pipeline after 2000ms; HMAC POST /api/hospital/events is shared by the manual hospital client and existing trigger script.
- Receipts: POST /api/todos/:id/receipt and POST /api/voice/:id/answer require the elder token. The 800ms compatibility answer is explicitly simulated, never a human receipt.
- Mock voice delivery is persisted to Outbox; no real telephone carrier or HIS connection is claimed. Prerecorded WAVs are demo-only and dynamic safe text takes precedence.
- LLM live protocol is verified with a local standard chat-completions HTTP fixture, not an external paid model. Invalid output/offline/timeout paths execute local policies.
- Demo reminder acknowledgement defaults to 10000ms (AGENT_ACK_TIMEOUT_MS); production is fixed at 900000ms. Missing-report checks default to 86400000ms (demo override AGENT_REPORT_TIMEOUT_MS).

## Observed contract endpoint coverage
Successful endpoints: 21/21.
- [x] GET /api/health
- [x] POST /api/demo/reset
- [x] GET /api/stream
- [x] GET /api/elder/me
- [x] POST /api/requests
- [x] GET /api/requests
- [x] GET /api/state/snapshot
- [x] GET /api/family/members
- [x] POST /api/family/members/:id/remove
- [x] POST /api/family/members/:id/restore
- [x] GET /api/todos
- [x] POST /api/todos/:id/pin
- [x] POST /api/todos/:id/remind
- [x] POST /api/todos/:id/ack
- [x] GET /api/exams
- [x] POST /api/exams
- [x] GET /api/visits
- [x] GET /api/location
- [x] POST /api/location/share
- [x] POST /api/hospital/events
- [x] POST /api/agent/run

## Method
- All scenarios use real createServer/routerSource=real, ephemeral loopback HTTP ports and isolated temporary data. No external LLM calls.
- SSE is parsed from actual Node HTTP response chunks. Every sample records performance.now arrival and the server event occurredAt.
- latencyMs = performance.timeOrigin + arrival performance.now - Date.parse(occurredAt). This is occurrence-to-client latency, including server queue/serialization and local transport; not a claim of isolated TCP latency.
- Hospital occurredAt can be a business occurrence timestamp; replay ages and hello samples are classified separately. No negative sample is clamped or removed.
- Mean/p95/max use all observed samples in each stated class; p95 is nearest-rank. Repeated deliveries to multiple clients remain separate samples.
- Time fast-forward changes only explicit fixture timestamps; no fake Date/performance clock, duration, pass rate, or 24h/15min wall-clock claim.
- Error details, requests, health fields, tokens, HMAC values and child stdout/stderr are deliberately excluded. Failed section names are test labels only.

## Scenarios

| Scenario | Status | Real elapsedMs | Failed sections |
| --- | --- | ---: | --- |
| T01 | passed | 106.4604 | - |
| T02 | passed | 51.67580000000001 | - |
| T03 | passed | 199.47930000000002 | - |
| T04 | passed | 2208.2112 | - |
| T05 | passed | 270.3827000000001 | - |
| T06 | passed | 840.7674000000002 | - |
| T07 | passed | 98.20260000000007 | - |
| T08 | passed | 53.34750000000031 | - |
| T09 | passed | 2530.9543 | - |
| T10 | passed | 2234.487 | - |
| T11 | passed | 2547.2728000000006 | - |
| T12 | passed | 32.832900000001246 | - |
| T13 | passed | 34.338199999998324 | - |
| T14 | passed | 2544.9426999999996 | - |
| T15 | passed | 35.75699999999961 | - |
| T16 | passed | 30.60740000000078 | - |
| T17 | passed | 39.38370000000032 | - |
| T18 | passed | 24.776299999999537 | - |

## Measurements and fast-forward declarations
```json
[
  {
    "id": "T01",
    "measurements": {
      "arrivalActionToSseMs": 16.857100000000003
    },
    "fastForward": []
  },
  {
    "id": "T02",
    "measurements": {},
    "fastForward": [
      "Read sweep: only persisted location.expiresAt is moved to Date.now()-1; no 15-minute wall-clock claim.",
      "Scheduler sweep: location.expiresAt=Date.now()-1 before a real tickNow()."
    ]
  },
  {
    "id": "T03",
    "measurements": {
      "hospitalChildElapsedMs": 142.97629999999998
    },
    "fastForward": []
  },
  {
    "id": "T04",
    "measurements": {
      "naturalEventElapsedMs": 2023.3069
    },
    "fastForward": []
  },
  {
    "id": "T05",
    "measurements": {
      "bannerToVoiceElapsedMs": 80.2473
    },
    "fastForward": []
  },
  {
    "id": "T06",
    "measurements": {
      "simulatedAnswerElapsedMs": 817.3264000000004
    },
    "fastForward": []
  },
  {
    "id": "T07",
    "measurements": {},
    "fastForward": [
      "visit.finishedAt=Date.now()-86400001 before tickNow(); elapsedMs remains actual wall duration."
    ]
  },
  {
    "id": "T08",
    "measurements": {},
    "fastForward": []
  },
  {
    "id": "T09",
    "measurements": {
      "blackholeElapsedMs": 2507.2901,
      "circuitOpenElapsedMs": 0.02570000000014261,
      "noKeyElapsedMs": 0.018100000000231375,
      "invalid_jsonElapsedMs": 2.227100000000064,
      "invalid_candidateElapsedMs": 1.2875000000003638,
      "validElapsedMs": 0.465900000000147
    },
    "fastForward": []
  },
  {
    "id": "T10",
    "measurements": {
      "revocationToSseClosedMs": 1.9648999999999432,
      "resetObservationElapsedMs": 2205.1934
    },
    "fastForward": []
  },
  {
    "id": "T11",
    "measurements": {
      "chatBlackholeElapsedMs": 2507.5283
    },
    "fastForward": []
  },
  {
    "id": "T12",
    "measurements": {},
    "fastForward": []
  },
  {
    "id": "T13",
    "measurements": {},
    "fastForward": []
  },
  {
    "id": "T14",
    "measurements": {
      "anbanBlackholeElapsedMs": 2511.142600000001
    },
    "fastForward": []
  },
  {
    "id": "T15",
    "measurements": {},
    "fastForward": []
  },
  {
    "id": "T16",
    "measurements": {},
    "fastForward": []
  },
  {
    "id": "T17",
    "measurements": {},
    "fastForward": []
  },
  {
    "id": "T18",
    "measurements": {},
    "fastForward": []
  }
]
```

## SSE latency statistics (ms)
```json
{
  "all": {
    "count": 301,
    "meanMs": 5.269218166009137,
    "p95Ms": 14.488525390625,
    "maxMs": 50.8359375
  },
  "live": {
    "count": 257,
    "meanMs": 5.589567310615273,
    "p95Ms": 14.4111328125,
    "maxMs": 50.8359375
  },
  "hello": {
    "count": 38,
    "meanMs": 0.7372982627467105,
    "p95Ms": 1.1875,
    "maxMs": 1.3369140625
  },
  "replay": {
    "count": 6,
    "meanMs": 20.249755859375,
    "p95Ms": 30.561279296875,
    "maxMs": 30.561279296875
  },
  "perScenario": {
    "T01": {
      "count": 7,
      "meanMs": 4.664376395089286,
      "p95Ms": 9.6728515625,
      "maxMs": 9.6728515625
    },
    "T02": {
      "count": 14,
      "meanMs": 12.559587751116071,
      "p95Ms": 30.561279296875,
      "maxMs": 30.561279296875
    },
    "T03": {
      "count": 21,
      "meanMs": 11.391857328869047,
      "p95Ms": 35.934814453125,
      "maxMs": 50.8359375
    },
    "T04": {
      "count": 67,
      "meanMs": 6.835150419776119,
      "p95Ms": 14.42919921875,
      "maxMs": 47.1015625
    },
    "T05": {
      "count": 48,
      "meanMs": 3.3192647298177085,
      "p95Ms": 7.518310546875,
      "maxMs": 8.275390625
    },
    "T06": {
      "count": 10,
      "meanMs": 2.673828125,
      "p95Ms": 4.6630859375,
      "maxMs": 4.6630859375
    },
    "T07": {
      "count": 41,
      "meanMs": 7.642179163490853,
      "p95Ms": 15.119384765625,
      "maxMs": 17.1103515625
    },
    "T08": {
      "count": 2,
      "meanMs": 1.67431640625,
      "p95Ms": 2.837890625,
      "maxMs": 2.837890625
    },
    "T09": {
      "count": 6,
      "meanMs": 4.710123697916667,
      "p95Ms": 6.735107421875,
      "maxMs": 6.735107421875
    },
    "T10": {
      "count": 17,
      "meanMs": 1.908447265625,
      "p95Ms": 3.03076171875,
      "maxMs": 3.03076171875
    },
    "T11": {
      "count": 7,
      "meanMs": 2.097621372767857,
      "p95Ms": 2.964111328125,
      "maxMs": 2.964111328125
    },
    "T12": {
      "count": 7,
      "meanMs": 1.6517857142857142,
      "p95Ms": 3.1640625,
      "maxMs": 3.1640625
    },
    "T13": {
      "count": 11,
      "meanMs": 2.078835227272727,
      "p95Ms": 4.522216796875,
      "maxMs": 4.522216796875
    },
    "T14": {
      "count": 0,
      "meanMs": null,
      "p95Ms": null,
      "maxMs": null
    },
    "T15": {
      "count": 3,
      "meanMs": 2.2150065104166665,
      "p95Ms": 4.464111328125,
      "maxMs": 4.464111328125
    },
    "T16": {
      "count": 12,
      "meanMs": 1.3240966796875,
      "p95Ms": 3.893310546875,
      "maxMs": 3.893310546875
    },
    "T17": {
      "count": 20,
      "meanMs": 1.76402587890625,
      "p95Ms": 5.83837890625,
      "maxMs": 5.874267578125
    },
    "T18": {
      "count": 8,
      "meanMs": 1.24908447265625,
      "p95Ms": 2.801513671875,
      "maxMs": 2.801513671875
    }
  }
}
```

## All SSE network arrival samples
```json
[
  {
    "scenario": "T01",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:09.052Z",
    "receivedPerformanceMs": 85.614,
    "receivedEpochMs": 1798623009053.337,
    "latencyMs": 1.3369140625,
    "classification": "hello"
  },
  {
    "scenario": "T01",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:09.054Z",
    "receivedPerformanceMs": 86.9681,
    "receivedEpochMs": 1798623009054.691,
    "latencyMs": 0.69091796875,
    "classification": "hello"
  },
  {
    "scenario": "T01",
    "eventType": "location.updated",
    "occurredAt": "2026-12-30T09:30:09.062Z",
    "receivedPerformanceMs": 103.95,
    "receivedEpochMs": 1798623009071.6729,
    "latencyMs": 9.6728515625,
    "classification": "live"
  },
  {
    "scenario": "T01",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.065Z",
    "receivedPerformanceMs": 104.0057,
    "receivedEpochMs": 1798623009071.7285,
    "latencyMs": 6.728515625,
    "classification": "live"
  },
  {
    "scenario": "T01",
    "eventType": "location.updated",
    "occurredAt": "2026-12-30T09:30:09.079Z",
    "receivedPerformanceMs": 117.6519,
    "receivedEpochMs": 1798623009085.3748,
    "latencyMs": 6.374755859375,
    "classification": "live"
  },
  {
    "scenario": "T01",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.081Z",
    "receivedPerformanceMs": 117.6792,
    "receivedEpochMs": 1798623009085.402,
    "latencyMs": 4.402099609375,
    "classification": "live"
  },
  {
    "scenario": "T01",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.093Z",
    "receivedPerformanceMs": 128.7218,
    "receivedEpochMs": 1798623009096.4446,
    "latencyMs": 3.444580078125,
    "classification": "live"
  },
  {
    "scenario": "T02",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:09.120Z",
    "receivedPerformanceMs": 153.3332,
    "receivedEpochMs": 1798623009121.0562,
    "latencyMs": 1.05615234375,
    "classification": "hello"
  },
  {
    "scenario": "T02",
    "eventType": "location.updated",
    "occurredAt": "2026-12-30T09:30:09.122Z",
    "receivedPerformanceMs": 162.5856,
    "receivedEpochMs": 1798623009130.3086,
    "latencyMs": 8.30859375,
    "classification": "live"
  },
  {
    "scenario": "T02",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.124Z",
    "receivedPerformanceMs": 162.6214,
    "receivedEpochMs": 1798623009130.3442,
    "latencyMs": 6.34423828125,
    "classification": "live"
  },
  {
    "scenario": "T02",
    "eventType": "location.updated",
    "occurredAt": "2026-12-30T09:30:09.130Z",
    "receivedPerformanceMs": 164.7592,
    "receivedEpochMs": 1798623009132.4822,
    "latencyMs": 2.482177734375,
    "classification": "live"
  },
  {
    "scenario": "T02",
    "eventType": "location.updated",
    "occurredAt": "2026-12-30T09:30:09.136Z",
    "receivedPerformanceMs": 183.4466,
    "receivedEpochMs": 1798623009151.1694,
    "latencyMs": 15.16943359375,
    "classification": "live"
  },
  {
    "scenario": "T02",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.138Z",
    "receivedPerformanceMs": 183.4873,
    "receivedEpochMs": 1798623009151.2102,
    "latencyMs": 13.210205078125,
    "classification": "live"
  },
  {
    "scenario": "T02",
    "eventType": "location.updated",
    "occurredAt": "2026-12-30T09:30:09.144Z",
    "receivedPerformanceMs": 183.4909,
    "receivedEpochMs": 1798623009151.2139,
    "latencyMs": 7.2138671875,
    "classification": "live"
  },
  {
    "scenario": "T02",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:09.152Z",
    "receivedPerformanceMs": 184.8281,
    "receivedEpochMs": 1798623009152.551,
    "latencyMs": 0.551025390625,
    "classification": "hello"
  },
  {
    "scenario": "T02",
    "eventType": "location.updated",
    "occurredAt": "2026-12-30T09:30:09.122Z",
    "receivedPerformanceMs": 184.8383,
    "receivedEpochMs": 1798623009152.5613,
    "latencyMs": 30.561279296875,
    "classification": "replay"
  },
  {
    "scenario": "T02",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.124Z",
    "receivedPerformanceMs": 184.856,
    "receivedEpochMs": 1798623009152.5789,
    "latencyMs": 28.578857421875,
    "classification": "replay"
  },
  {
    "scenario": "T02",
    "eventType": "location.updated",
    "occurredAt": "2026-12-30T09:30:09.130Z",
    "receivedPerformanceMs": 184.8594,
    "receivedEpochMs": 1798623009152.5823,
    "latencyMs": 22.582275390625,
    "classification": "replay"
  },
  {
    "scenario": "T02",
    "eventType": "location.updated",
    "occurredAt": "2026-12-30T09:30:09.136Z",
    "receivedPerformanceMs": 184.8626,
    "receivedEpochMs": 1798623009152.5854,
    "latencyMs": 16.58544921875,
    "classification": "replay"
  },
  {
    "scenario": "T02",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.138Z",
    "receivedPerformanceMs": 184.8712,
    "receivedEpochMs": 1798623009152.594,
    "latencyMs": 14.593994140625,
    "classification": "replay"
  },
  {
    "scenario": "T02",
    "eventType": "location.updated",
    "occurredAt": "2026-12-30T09:30:09.144Z",
    "receivedPerformanceMs": 184.8739,
    "receivedEpochMs": 1798623009152.5967,
    "latencyMs": 8.5966796875,
    "classification": "replay"
  },
  {
    "scenario": "T03",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:09.172Z",
    "receivedPerformanceMs": 204.6233,
    "receivedEpochMs": 1798623009172.3462,
    "latencyMs": 0.34619140625,
    "classification": "hello"
  },
  {
    "scenario": "T03",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:09.172Z",
    "receivedPerformanceMs": 205.4646,
    "receivedEpochMs": 1798623009173.1875,
    "latencyMs": 1.1875,
    "classification": "hello"
  },
  {
    "scenario": "T03",
    "eventType": "hospital.exam_reported",
    "occurredAt": "2026-12-30T09:30:09.181Z",
    "receivedPerformanceMs": 229.558,
    "receivedEpochMs": 1798623009197.281,
    "latencyMs": 16.281005859375,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.186Z",
    "receivedPerformanceMs": 229.5661,
    "receivedEpochMs": 1798623009197.289,
    "latencyMs": 11.2890625,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.187Z",
    "receivedPerformanceMs": 229.588,
    "receivedEpochMs": 1798623009197.3108,
    "latencyMs": 10.310791015625,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.188Z",
    "receivedPerformanceMs": 229.5911,
    "receivedEpochMs": 1798623009197.314,
    "latencyMs": 9.31396484375,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.188Z",
    "receivedPerformanceMs": 229.5985,
    "receivedEpochMs": 1798623009197.3213,
    "latencyMs": 9.3212890625,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.203Z",
    "receivedPerformanceMs": 237.7619,
    "receivedEpochMs": 1798623009205.4849,
    "latencyMs": 2.48486328125,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "hospital.exam_reported",
    "occurredAt": "2026-12-30T09:30:09.270Z",
    "receivedPerformanceMs": 338.2118,
    "receivedEpochMs": 1798623009305.9348,
    "latencyMs": 35.934814453125,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.296Z",
    "receivedPerformanceMs": 338.2231,
    "receivedEpochMs": 1798623009305.946,
    "latencyMs": 9.946044921875,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.296Z",
    "receivedPerformanceMs": 338.2427,
    "receivedEpochMs": 1798623009305.9656,
    "latencyMs": 9.965576171875,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.298Z",
    "receivedPerformanceMs": 338.2458,
    "receivedEpochMs": 1798623009305.9688,
    "latencyMs": 7.96875,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.298Z",
    "receivedPerformanceMs": 338.2536,
    "receivedEpochMs": 1798623009305.9766,
    "latencyMs": 7.9765625,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "hospital.visit_finished",
    "occurredAt": "2026-12-30T09:30:09.272Z",
    "receivedPerformanceMs": 355.1131,
    "receivedEpochMs": 1798623009322.836,
    "latencyMs": 50.8359375,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.312Z",
    "receivedPerformanceMs": 355.1238,
    "receivedEpochMs": 1798623009322.8467,
    "latencyMs": 10.8466796875,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.312Z",
    "receivedPerformanceMs": 355.1418,
    "receivedEpochMs": 1798623009322.8647,
    "latencyMs": 10.86474609375,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.314Z",
    "receivedPerformanceMs": 355.1447,
    "receivedEpochMs": 1798623009322.8677,
    "latencyMs": 8.86767578125,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.314Z",
    "receivedPerformanceMs": 355.1528,
    "receivedEpochMs": 1798623009322.8757,
    "latencyMs": 8.875732421875,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.316Z",
    "receivedPerformanceMs": 355.1549,
    "receivedEpochMs": 1798623009322.8777,
    "latencyMs": 6.877685546875,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.316Z",
    "receivedPerformanceMs": 355.1608,
    "receivedEpochMs": 1798623009322.8838,
    "latencyMs": 6.8837890625,
    "classification": "live"
  },
  {
    "scenario": "T03",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.353Z",
    "receivedPerformanceMs": 388.1275,
    "receivedEpochMs": 1798623009355.8503,
    "latencyMs": 2.850341796875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:09.371Z",
    "receivedPerformanceMs": 403.9129,
    "receivedEpochMs": 1798623009371.6357,
    "latencyMs": 0.6357421875,
    "classification": "hello"
  },
  {
    "scenario": "T04",
    "eventType": "hospital.exam_reported",
    "occurredAt": "2026-12-30T09:30:09.371Z",
    "receivedPerformanceMs": 417.9949,
    "receivedEpochMs": 1798623009385.7178,
    "latencyMs": 14.7177734375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.375Z",
    "receivedPerformanceMs": 418.0169,
    "receivedEpochMs": 1798623009385.7397,
    "latencyMs": 10.73974609375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.376Z",
    "receivedPerformanceMs": 418.0214,
    "receivedEpochMs": 1798623009385.7444,
    "latencyMs": 9.744384765625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.376Z",
    "receivedPerformanceMs": 418.0379,
    "receivedEpochMs": 1798623009385.7607,
    "latencyMs": 9.7607421875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.378Z",
    "receivedPerformanceMs": 418.0408,
    "receivedEpochMs": 1798623009385.7637,
    "latencyMs": 7.763671875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.378Z",
    "receivedPerformanceMs": 418.048,
    "receivedEpochMs": 1798623009385.771,
    "latencyMs": 7.77099609375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.394Z",
    "receivedPerformanceMs": 428.9327,
    "receivedEpochMs": 1798623009396.6555,
    "latencyMs": 2.655517578125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.394Z",
    "receivedPerformanceMs": 428.9691,
    "receivedEpochMs": 1798623009396.692,
    "latencyMs": 2.69189453125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.397Z",
    "receivedPerformanceMs": 431.7031,
    "receivedEpochMs": 1798623009399.426,
    "latencyMs": 2.426025390625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.397Z",
    "receivedPerformanceMs": 431.7225,
    "receivedEpochMs": 1798623009399.4453,
    "latencyMs": 2.4453125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.401Z",
    "receivedPerformanceMs": 435.9156,
    "receivedEpochMs": 1798623009403.6384,
    "latencyMs": 2.638427734375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.404Z",
    "receivedPerformanceMs": 439.0271,
    "receivedEpochMs": 1798623009406.75,
    "latencyMs": 2.75,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.404Z",
    "receivedPerformanceMs": 439.0488,
    "receivedEpochMs": 1798623009406.7717,
    "latencyMs": 2.771728515625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "hospital.exam_reported",
    "occurredAt": "2026-12-30T09:30:09.371Z",
    "receivedPerformanceMs": 450.3786,
    "receivedEpochMs": 1798623009418.1016,
    "latencyMs": 47.1015625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.408Z",
    "receivedPerformanceMs": 450.3867,
    "receivedEpochMs": 1798623009418.1096,
    "latencyMs": 10.109619140625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.409Z",
    "receivedPerformanceMs": 450.405,
    "receivedEpochMs": 1798623009418.128,
    "latencyMs": 9.1279296875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.410Z",
    "receivedPerformanceMs": 450.4086,
    "receivedEpochMs": 1798623009418.1316,
    "latencyMs": 8.131591796875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.411Z",
    "receivedPerformanceMs": 450.4164,
    "receivedEpochMs": 1798623009418.1394,
    "latencyMs": 7.139404296875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.418Z",
    "receivedPerformanceMs": 453.1677,
    "receivedEpochMs": 1798623009420.8906,
    "latencyMs": 2.890625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.418Z",
    "receivedPerformanceMs": 453.1851,
    "receivedEpochMs": 1798623009420.908,
    "latencyMs": 2.907958984375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.421Z",
    "receivedPerformanceMs": 456.1228,
    "receivedEpochMs": 1798623009423.8457,
    "latencyMs": 2.845703125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "hospital.visit_finished",
    "occurredAt": "2026-12-30T09:30:09.423Z",
    "receivedPerformanceMs": 472.6791,
    "receivedEpochMs": 1798623009440.402,
    "latencyMs": 17.402099609375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.426Z",
    "receivedPerformanceMs": 472.6883,
    "receivedEpochMs": 1798623009440.4111,
    "latencyMs": 14.4111328125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.426Z",
    "receivedPerformanceMs": 472.7063,
    "receivedEpochMs": 1798623009440.4292,
    "latencyMs": 14.42919921875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.428Z",
    "receivedPerformanceMs": 472.7098,
    "receivedEpochMs": 1798623009440.4326,
    "latencyMs": 12.4326171875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.428Z",
    "receivedPerformanceMs": 472.7181,
    "receivedEpochMs": 1798623009440.441,
    "latencyMs": 12.44091796875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.429Z",
    "receivedPerformanceMs": 472.7207,
    "receivedEpochMs": 1798623009440.4436,
    "latencyMs": 11.443603515625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.429Z",
    "receivedPerformanceMs": 472.7264,
    "receivedEpochMs": 1798623009440.4492,
    "latencyMs": 11.44921875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "hospital.visit_finished",
    "occurredAt": "2026-12-30T09:30:09.444Z",
    "receivedPerformanceMs": 490.664,
    "receivedEpochMs": 1798623009458.387,
    "latencyMs": 14.386962890625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.447Z",
    "receivedPerformanceMs": 490.6735,
    "receivedEpochMs": 1798623009458.3965,
    "latencyMs": 11.396484375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.447Z",
    "receivedPerformanceMs": 490.6919,
    "receivedEpochMs": 1798623009458.4148,
    "latencyMs": 11.414794921875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.450Z",
    "receivedPerformanceMs": 490.6948,
    "receivedEpochMs": 1798623009458.4177,
    "latencyMs": 8.417724609375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.450Z",
    "receivedPerformanceMs": 490.7026,
    "receivedEpochMs": 1798623009458.4255,
    "latencyMs": 8.425537109375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:09.458Z",
    "receivedPerformanceMs": 494.2199,
    "receivedEpochMs": 1798623009461.9429,
    "latencyMs": 3.94287109375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.458Z",
    "receivedPerformanceMs": 494.2278,
    "receivedEpochMs": 1798623009461.9507,
    "latencyMs": 3.95068359375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.458Z",
    "receivedPerformanceMs": 494.2411,
    "receivedEpochMs": 1798623009461.964,
    "latencyMs": 3.964111328125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.462Z",
    "receivedPerformanceMs": 498.1754,
    "receivedEpochMs": 1798623009465.8982,
    "latencyMs": 3.898193359375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.466Z",
    "receivedPerformanceMs": 501.4848,
    "receivedEpochMs": 1798623009469.2078,
    "latencyMs": 3.207763671875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "voice.incoming",
    "occurredAt": "2026-12-30T09:30:09.469Z",
    "receivedPerformanceMs": 508.1881,
    "receivedEpochMs": 1798623009475.911,
    "latencyMs": 6.910888671875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.472Z",
    "receivedPerformanceMs": 508.2042,
    "receivedEpochMs": 1798623009475.927,
    "latencyMs": 3.927001953125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.476Z",
    "receivedPerformanceMs": 511.8169,
    "receivedEpochMs": 1798623009479.5398,
    "latencyMs": 3.539794921875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.479Z",
    "receivedPerformanceMs": 515.1797,
    "receivedEpochMs": 1798623009482.9026,
    "latencyMs": 3.902587890625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.483Z",
    "receivedPerformanceMs": 518.7209,
    "receivedEpochMs": 1798623009486.4438,
    "latencyMs": 3.44384765625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.483Z",
    "receivedPerformanceMs": 518.7398,
    "receivedEpochMs": 1798623009486.4626,
    "latencyMs": 3.462646484375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.486Z",
    "receivedPerformanceMs": 522.0511,
    "receivedEpochMs": 1798623009489.774,
    "latencyMs": 3.77392578125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.490Z",
    "receivedPerformanceMs": 525.2037,
    "receivedEpochMs": 1798623009492.9265,
    "latencyMs": 2.926513671875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.493Z",
    "receivedPerformanceMs": 529.2406,
    "receivedEpochMs": 1798623009496.9634,
    "latencyMs": 3.96337890625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.493Z",
    "receivedPerformanceMs": 529.2579,
    "receivedEpochMs": 1798623009496.9807,
    "latencyMs": 3.980712890625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.497Z",
    "receivedPerformanceMs": 532.5891,
    "receivedEpochMs": 1798623009500.312,
    "latencyMs": 3.31201171875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.500Z",
    "receivedPerformanceMs": 536.0511,
    "receivedEpochMs": 1798623009503.774,
    "latencyMs": 3.77392578125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.504Z",
    "receivedPerformanceMs": 539.6168,
    "receivedEpochMs": 1798623009507.3396,
    "latencyMs": 3.339599609375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.507Z",
    "receivedPerformanceMs": 542.9698,
    "receivedEpochMs": 1798623009510.6926,
    "latencyMs": 3.692626953125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.510Z",
    "receivedPerformanceMs": 546.4585,
    "receivedEpochMs": 1798623009514.1814,
    "latencyMs": 4.181396484375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:09.514Z",
    "receivedPerformanceMs": 550.3312,
    "receivedEpochMs": 1798623009518.0542,
    "latencyMs": 4.05419921875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.514Z",
    "receivedPerformanceMs": 550.3473,
    "receivedEpochMs": 1798623009518.0703,
    "latencyMs": 4.0703125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.518Z",
    "receivedPerformanceMs": 553.8155,
    "receivedEpochMs": 1798623009521.5383,
    "latencyMs": 3.538330078125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.521Z",
    "receivedPerformanceMs": 557.1946,
    "receivedEpochMs": 1798623009524.9175,
    "latencyMs": 3.91748046875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:09.525Z",
    "receivedPerformanceMs": 560.6582,
    "receivedEpochMs": 1798623009528.381,
    "latencyMs": 3.381103515625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:09.539Z",
    "receivedPerformanceMs": 571.7797,
    "receivedEpochMs": 1798623009539.5027,
    "latencyMs": 0.502685546875,
    "classification": "hello"
  },
  {
    "scenario": "T04",
    "eventType": "voice.answered",
    "occurredAt": "2026-12-30T09:30:10.279Z",
    "receivedPerformanceMs": 1316.7675,
    "receivedEpochMs": 1798623010284.4905,
    "latencyMs": 5.490478515625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:10.279Z",
    "receivedPerformanceMs": 1316.7922,
    "receivedEpochMs": 1798623010284.5151,
    "latencyMs": 5.51513671875,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "hospital.exam_reported",
    "occurredAt": "2026-12-30T09:30:11.556Z",
    "receivedPerformanceMs": 2596.3389,
    "receivedEpochMs": 1798623011564.0618,
    "latencyMs": 8.061767578125,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.557Z",
    "receivedPerformanceMs": 2596.3748,
    "receivedEpochMs": 1798623011564.0977,
    "latencyMs": 7.09765625,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.557Z",
    "receivedPerformanceMs": 2596.3934,
    "receivedEpochMs": 1798623011564.1162,
    "latencyMs": 7.1162109375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.559Z",
    "receivedPerformanceMs": 2596.396,
    "receivedEpochMs": 1798623011564.119,
    "latencyMs": 5.118896484375,
    "classification": "live"
  },
  {
    "scenario": "T04",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.559Z",
    "receivedPerformanceMs": 2596.4569,
    "receivedEpochMs": 1798623011564.1797,
    "latencyMs": 5.1796875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:11.579Z",
    "receivedPerformanceMs": 2612.1876,
    "receivedEpochMs": 1798623011579.9104,
    "latencyMs": 0.910400390625,
    "classification": "hello"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.580Z",
    "receivedPerformanceMs": 2615.4481,
    "receivedEpochMs": 1798623011583.171,
    "latencyMs": 3.1708984375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.583Z",
    "receivedPerformanceMs": 2622.7955,
    "receivedEpochMs": 1798623011590.5183,
    "latencyMs": 7.518310546875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:11.588Z",
    "receivedPerformanceMs": 2622.8062,
    "receivedEpochMs": 1798623011590.529,
    "latencyMs": 2.529052734375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.588Z",
    "receivedPerformanceMs": 2622.8308,
    "receivedEpochMs": 1798623011590.5537,
    "latencyMs": 2.5537109375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.588Z",
    "receivedPerformanceMs": 2622.8465,
    "receivedEpochMs": 1798623011590.5693,
    "latencyMs": 2.5693359375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "voice.incoming",
    "occurredAt": "2026-12-30T09:30:11.667Z",
    "receivedPerformanceMs": 2703.0535,
    "receivedEpochMs": 1798623011670.7764,
    "latencyMs": 3.7763671875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.668Z",
    "receivedPerformanceMs": 2703.0804,
    "receivedEpochMs": 1798623011670.8032,
    "latencyMs": 2.80322265625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.672Z",
    "receivedPerformanceMs": 2706.3355,
    "receivedEpochMs": 1798623011674.0583,
    "latencyMs": 2.058349609375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.674Z",
    "receivedPerformanceMs": 2708.487,
    "receivedEpochMs": 1798623011676.21,
    "latencyMs": 2.2099609375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.674Z",
    "receivedPerformanceMs": 2708.4984,
    "receivedEpochMs": 1798623011676.2212,
    "latencyMs": 2.22119140625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.676Z",
    "receivedPerformanceMs": 2714.7771,
    "receivedEpochMs": 1798623011682.5,
    "latencyMs": 6.5,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:11.679Z",
    "receivedPerformanceMs": 2714.7873,
    "receivedEpochMs": 1798623011682.5103,
    "latencyMs": 3.51025390625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.679Z",
    "receivedPerformanceMs": 2714.794,
    "receivedEpochMs": 1798623011682.5168,
    "latencyMs": 3.516845703125,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.679Z",
    "receivedPerformanceMs": 2714.8079,
    "receivedEpochMs": 1798623011682.5308,
    "latencyMs": 3.53076171875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.682Z",
    "receivedPerformanceMs": 2716.9914,
    "receivedEpochMs": 1798623011684.7144,
    "latencyMs": 2.71435546875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.682Z",
    "receivedPerformanceMs": 2717.0034,
    "receivedEpochMs": 1798623011684.7263,
    "latencyMs": 2.726318359375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.684Z",
    "receivedPerformanceMs": 2722.2623,
    "receivedEpochMs": 1798623011689.985,
    "latencyMs": 5.985107421875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:11.687Z",
    "receivedPerformanceMs": 2722.2736,
    "receivedEpochMs": 1798623011689.9966,
    "latencyMs": 2.99658203125,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.687Z",
    "receivedPerformanceMs": 2722.2794,
    "receivedEpochMs": 1798623011690.0022,
    "latencyMs": 3.002197265625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.687Z",
    "receivedPerformanceMs": 2722.291,
    "receivedEpochMs": 1798623011690.014,
    "latencyMs": 3.013916015625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.690Z",
    "receivedPerformanceMs": 2724.259,
    "receivedEpochMs": 1798623011691.982,
    "latencyMs": 1.98193359375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.690Z",
    "receivedPerformanceMs": 2724.2706,
    "receivedEpochMs": 1798623011691.9934,
    "latencyMs": 1.993408203125,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.692Z",
    "receivedPerformanceMs": 2730.023,
    "receivedEpochMs": 1798623011697.7458,
    "latencyMs": 5.745849609375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:11.695Z",
    "receivedPerformanceMs": 2730.0324,
    "receivedEpochMs": 1798623011697.7554,
    "latencyMs": 2.75537109375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.695Z",
    "receivedPerformanceMs": 2730.0462,
    "receivedEpochMs": 1798623011697.769,
    "latencyMs": 2.76904296875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.695Z",
    "receivedPerformanceMs": 2730.0609,
    "receivedEpochMs": 1798623011697.7837,
    "latencyMs": 2.78369140625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.698Z",
    "receivedPerformanceMs": 2732.5121,
    "receivedEpochMs": 1798623011700.235,
    "latencyMs": 2.235107421875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.698Z",
    "receivedPerformanceMs": 2732.524,
    "receivedEpochMs": 1798623011700.2468,
    "latencyMs": 2.246826171875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.700Z",
    "receivedPerformanceMs": 2738.0679,
    "receivedEpochMs": 1798623011705.7908,
    "latencyMs": 5.790771484375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:11.703Z",
    "receivedPerformanceMs": 2738.0763,
    "receivedEpochMs": 1798623011705.7993,
    "latencyMs": 2.79931640625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.703Z",
    "receivedPerformanceMs": 2738.0825,
    "receivedEpochMs": 1798623011705.8054,
    "latencyMs": 2.805419921875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.703Z",
    "receivedPerformanceMs": 2738.0945,
    "receivedEpochMs": 1798623011705.8174,
    "latencyMs": 2.8173828125,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.706Z",
    "receivedPerformanceMs": 2741.6948,
    "receivedEpochMs": 1798623011709.4177,
    "latencyMs": 3.417724609375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.706Z",
    "receivedPerformanceMs": 2741.7118,
    "receivedEpochMs": 1798623011709.4348,
    "latencyMs": 3.434814453125,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.710Z",
    "receivedPerformanceMs": 2745.7348,
    "receivedEpochMs": 1798623011713.4578,
    "latencyMs": 3.457763671875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.713Z",
    "receivedPerformanceMs": 2747.6074,
    "receivedEpochMs": 1798623011715.3303,
    "latencyMs": 2.330322265625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.808Z",
    "receivedPerformanceMs": 2842.2861,
    "receivedEpochMs": 1798623011810.009,
    "latencyMs": 2.009033203125,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:11.814Z",
    "receivedPerformanceMs": 2847.4295,
    "receivedEpochMs": 1798623011815.1523,
    "latencyMs": 1.15234375,
    "classification": "hello"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.815Z",
    "receivedPerformanceMs": 2855.4453,
    "receivedEpochMs": 1798623011823.1682,
    "latencyMs": 8.168212890625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:11.820Z",
    "receivedPerformanceMs": 2855.4549,
    "receivedEpochMs": 1798623011823.1777,
    "latencyMs": 3.177734375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.820Z",
    "receivedPerformanceMs": 2855.4688,
    "receivedEpochMs": 1798623011823.1917,
    "latencyMs": 3.191650390625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.820Z",
    "receivedPerformanceMs": 2855.4832,
    "receivedEpochMs": 1798623011823.206,
    "latencyMs": 3.2060546875,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:11.827Z",
    "receivedPerformanceMs": 2860.3579,
    "receivedEpochMs": 1798623011828.0808,
    "latencyMs": 1.080810546875,
    "classification": "hello"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.828Z",
    "receivedPerformanceMs": 2868.5524,
    "receivedEpochMs": 1798623011836.2754,
    "latencyMs": 8.275390625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:11.833Z",
    "receivedPerformanceMs": 2868.5622,
    "receivedEpochMs": 1798623011836.2852,
    "latencyMs": 3.28515625,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:11.833Z",
    "receivedPerformanceMs": 2868.5679,
    "receivedEpochMs": 1798623011836.2908,
    "latencyMs": 3.290771484375,
    "classification": "live"
  },
  {
    "scenario": "T05",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.833Z",
    "receivedPerformanceMs": 2868.5828,
    "receivedEpochMs": 1798623011836.3057,
    "latencyMs": 3.3056640625,
    "classification": "live"
  },
  {
    "scenario": "T06",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:11.850Z",
    "receivedPerformanceMs": 2882.7289,
    "receivedEpochMs": 1798623011850.452,
    "latencyMs": 0.451904296875,
    "classification": "hello"
  },
  {
    "scenario": "T06",
    "eventType": "voice.incoming",
    "occurredAt": "2026-12-30T09:30:11.851Z",
    "receivedPerformanceMs": 2886.5408,
    "receivedEpochMs": 1798623011854.2637,
    "latencyMs": 3.263671875,
    "classification": "live"
  },
  {
    "scenario": "T06",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.852Z",
    "receivedPerformanceMs": 2886.569,
    "receivedEpochMs": 1798623011854.292,
    "latencyMs": 2.2919921875,
    "classification": "live"
  },
  {
    "scenario": "T06",
    "eventType": "voice.answered",
    "occurredAt": "2026-12-30T09:30:11.856Z",
    "receivedPerformanceMs": 2890.6772,
    "receivedEpochMs": 1798623011858.4001,
    "latencyMs": 2.400146484375,
    "classification": "live"
  },
  {
    "scenario": "T06",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.856Z",
    "receivedPerformanceMs": 2890.6936,
    "receivedEpochMs": 1798623011858.4165,
    "latencyMs": 2.41650390625,
    "classification": "live"
  },
  {
    "scenario": "T06",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.862Z",
    "receivedPerformanceMs": 2896.5184,
    "receivedEpochMs": 1798623011864.2412,
    "latencyMs": 2.2412109375,
    "classification": "live"
  },
  {
    "scenario": "T06",
    "eventType": "voice.incoming",
    "occurredAt": "2026-12-30T09:30:11.864Z",
    "receivedPerformanceMs": 2899.4278,
    "receivedEpochMs": 1798623011867.1506,
    "latencyMs": 3.150634765625,
    "classification": "live"
  },
  {
    "scenario": "T06",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:11.865Z",
    "receivedPerformanceMs": 2899.4378,
    "receivedEpochMs": 1798623011867.1606,
    "latencyMs": 2.16064453125,
    "classification": "live"
  },
  {
    "scenario": "T06",
    "eventType": "voice.answered",
    "occurredAt": "2026-12-30T09:30:12.677Z",
    "receivedPerformanceMs": 3713.9403,
    "receivedEpochMs": 1798623012681.663,
    "latencyMs": 4.6630859375,
    "classification": "live"
  },
  {
    "scenario": "T06",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.678Z",
    "receivedPerformanceMs": 3713.9756,
    "receivedEpochMs": 1798623012681.6985,
    "latencyMs": 3.698486328125,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:12.689Z",
    "receivedPerformanceMs": 3722.4079,
    "receivedEpochMs": 1798623012690.1309,
    "latencyMs": 1.130859375,
    "classification": "hello"
  },
  {
    "scenario": "T07",
    "eventType": "hospital.visit_finished",
    "occurredAt": "2026-12-30T09:30:12.690Z",
    "receivedPerformanceMs": 3735.1617,
    "receivedEpochMs": 1798623012702.8845,
    "latencyMs": 12.884521484375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.692Z",
    "receivedPerformanceMs": 3735.1689,
    "receivedEpochMs": 1798623012702.8918,
    "latencyMs": 10.891845703125,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.692Z",
    "receivedPerformanceMs": 3735.1886,
    "receivedEpochMs": 1798623012702.9116,
    "latencyMs": 10.91162109375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.693Z",
    "receivedPerformanceMs": 3735.2043,
    "receivedEpochMs": 1798623012702.9272,
    "latencyMs": 9.92724609375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.693Z",
    "receivedPerformanceMs": 3735.2121,
    "receivedEpochMs": 1798623012702.935,
    "latencyMs": 9.93505859375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.703Z",
    "receivedPerformanceMs": 3737.2155,
    "receivedEpochMs": 1798623012704.9385,
    "latencyMs": 1.9384765625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.707Z",
    "receivedPerformanceMs": 3743.2849,
    "receivedEpochMs": 1798623012711.0078,
    "latencyMs": 4.0078125,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.707Z",
    "receivedPerformanceMs": 3743.3067,
    "receivedEpochMs": 1798623012711.0295,
    "latencyMs": 4.029541015625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:12.708Z",
    "receivedPerformanceMs": 3743.3176,
    "receivedEpochMs": 1798623012711.0405,
    "latencyMs": 3.04052734375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.708Z",
    "receivedPerformanceMs": 3743.3304,
    "receivedEpochMs": 1798623012711.0532,
    "latencyMs": 3.05322265625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.708Z",
    "receivedPerformanceMs": 3743.3395,
    "receivedEpochMs": 1798623012711.0625,
    "latencyMs": 3.0625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.712Z",
    "receivedPerformanceMs": 3746.9294,
    "receivedEpochMs": 1798623012714.6523,
    "latencyMs": 2.65234375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:12.718Z",
    "receivedPerformanceMs": 3750.8978,
    "receivedEpochMs": 1798623012718.6206,
    "latencyMs": 0.62060546875,
    "classification": "hello"
  },
  {
    "scenario": "T07",
    "eventType": "hospital.exam_reported",
    "occurredAt": "2026-12-30T09:30:12.718Z",
    "receivedPerformanceMs": 3761.4274,
    "receivedEpochMs": 1798623012729.1504,
    "latencyMs": 11.150390625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.721Z",
    "receivedPerformanceMs": 3761.4359,
    "receivedEpochMs": 1798623012729.1587,
    "latencyMs": 8.15869140625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.721Z",
    "receivedPerformanceMs": 3761.4545,
    "receivedEpochMs": 1798623012729.1775,
    "latencyMs": 8.177490234375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.722Z",
    "receivedPerformanceMs": 3761.4571,
    "receivedEpochMs": 1798623012729.18,
    "latencyMs": 7.179931640625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.722Z",
    "receivedPerformanceMs": 3761.4636,
    "receivedEpochMs": 1798623012729.1865,
    "latencyMs": 7.1865234375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "hospital.visit_finished",
    "occurredAt": "2026-12-30T09:30:12.728Z",
    "receivedPerformanceMs": 3774.7656,
    "receivedEpochMs": 1798623012742.4885,
    "latencyMs": 14.488525390625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.730Z",
    "receivedPerformanceMs": 3774.7732,
    "receivedEpochMs": 1798623012742.496,
    "latencyMs": 12.49609375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.730Z",
    "receivedPerformanceMs": 3774.7906,
    "receivedEpochMs": 1798623012742.5134,
    "latencyMs": 12.513427734375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.731Z",
    "receivedPerformanceMs": 3774.7936,
    "receivedEpochMs": 1798623012742.5166,
    "latencyMs": 11.5166015625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.732Z",
    "receivedPerformanceMs": 3774.8008,
    "receivedEpochMs": 1798623012742.5237,
    "latencyMs": 10.523681640625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.742Z",
    "receivedPerformanceMs": 3776.7143,
    "receivedEpochMs": 1798623012744.4373,
    "latencyMs": 2.437255859375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:12.748Z",
    "receivedPerformanceMs": 3781.1431,
    "receivedEpochMs": 1798623012748.866,
    "latencyMs": 0.865966796875,
    "classification": "hello"
  },
  {
    "scenario": "T07",
    "eventType": "hospital.exam_reported",
    "occurredAt": "2026-12-30T09:30:12.748Z",
    "receivedPerformanceMs": 3789.2733,
    "receivedEpochMs": 1798623012756.996,
    "latencyMs": 8.99609375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.750Z",
    "receivedPerformanceMs": 3789.2817,
    "receivedEpochMs": 1798623012757.0046,
    "latencyMs": 7.004638671875,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.750Z",
    "receivedPerformanceMs": 3789.2993,
    "receivedEpochMs": 1798623012757.0222,
    "latencyMs": 7.022216796875,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.751Z",
    "receivedPerformanceMs": 3789.3018,
    "receivedEpochMs": 1798623012757.0247,
    "latencyMs": 6.024658203125,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.751Z",
    "receivedPerformanceMs": 3789.3086,
    "receivedEpochMs": 1798623012757.0315,
    "latencyMs": 6.031494140625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "hospital.visit_finished",
    "occurredAt": "2026-12-30T09:30:12.756Z",
    "receivedPerformanceMs": 3805.3875,
    "receivedEpochMs": 1798623012773.1104,
    "latencyMs": 17.1103515625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.758Z",
    "receivedPerformanceMs": 3805.3964,
    "receivedEpochMs": 1798623012773.1194,
    "latencyMs": 15.119384765625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.758Z",
    "receivedPerformanceMs": 3805.414,
    "receivedEpochMs": 1798623012773.137,
    "latencyMs": 15.136962890625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.759Z",
    "receivedPerformanceMs": 3805.4193,
    "receivedEpochMs": 1798623012773.142,
    "latencyMs": 14.14208984375,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.759Z",
    "receivedPerformanceMs": 3805.4263,
    "receivedEpochMs": 1798623012773.1492,
    "latencyMs": 14.149169921875,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.769Z",
    "receivedPerformanceMs": 3805.4283,
    "receivedEpochMs": 1798623012773.1511,
    "latencyMs": 4.151123046875,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.769Z",
    "receivedPerformanceMs": 3805.4336,
    "receivedEpochMs": 1798623012773.1565,
    "latencyMs": 4.156494140625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:12.770Z",
    "receivedPerformanceMs": 3805.4413,
    "receivedEpochMs": 1798623012773.1643,
    "latencyMs": 3.164306640625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.770Z",
    "receivedPerformanceMs": 3805.4433,
    "receivedEpochMs": 1798623012773.1663,
    "latencyMs": 3.166259765625,
    "classification": "live"
  },
  {
    "scenario": "T07",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:12.770Z",
    "receivedPerformanceMs": 3805.4504,
    "receivedEpochMs": 1798623012773.1733,
    "latencyMs": 3.17333984375,
    "classification": "live"
  },
  {
    "scenario": "T08",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:12.788Z",
    "receivedPerformanceMs": 3820.7879,
    "receivedEpochMs": 1798623012788.5107,
    "latencyMs": 0.5107421875,
    "classification": "hello"
  },
  {
    "scenario": "T08",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:12.790Z",
    "receivedPerformanceMs": 3825.1151,
    "receivedEpochMs": 1798623012792.838,
    "latencyMs": 2.837890625,
    "classification": "live"
  },
  {
    "scenario": "T09",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:15.355Z",
    "receivedPerformanceMs": 6387.6258,
    "receivedEpochMs": 1798623015355.3486,
    "latencyMs": 0.3486328125,
    "classification": "hello"
  },
  {
    "scenario": "T09",
    "eventType": "hospital.exam_reported",
    "occurredAt": "2026-12-30T09:30:15.355Z",
    "receivedPerformanceMs": 6390.2204,
    "receivedEpochMs": 1798623015357.9434,
    "latencyMs": 2.943359375,
    "classification": "live"
  },
  {
    "scenario": "T09",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:15.358Z",
    "receivedPerformanceMs": 6396.9766,
    "receivedEpochMs": 1798623015364.6995,
    "latencyMs": 6.699462890625,
    "classification": "live"
  },
  {
    "scenario": "T09",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:15.358Z",
    "receivedPerformanceMs": 6397.0121,
    "receivedEpochMs": 1798623015364.735,
    "latencyMs": 6.735107421875,
    "classification": "live"
  },
  {
    "scenario": "T09",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:15.359Z",
    "receivedPerformanceMs": 6397.0401,
    "receivedEpochMs": 1798623015364.763,
    "latencyMs": 5.762939453125,
    "classification": "live"
  },
  {
    "scenario": "T09",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:15.359Z",
    "receivedPerformanceMs": 6397.0483,
    "receivedEpochMs": 1798623015364.7712,
    "latencyMs": 5.771240234375,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:15.373Z",
    "receivedPerformanceMs": 6405.7687,
    "receivedEpochMs": 1798623015373.4917,
    "latencyMs": 0.49169921875,
    "classification": "hello"
  },
  {
    "scenario": "T10",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:15.373Z",
    "receivedPerformanceMs": 6406.2774,
    "receivedEpochMs": 1798623015374.0002,
    "latencyMs": 1.000244140625,
    "classification": "hello"
  },
  {
    "scenario": "T10",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:15.374Z",
    "receivedPerformanceMs": 6406.7414,
    "receivedEpochMs": 1798623015374.4644,
    "latencyMs": 0.46435546875,
    "classification": "hello"
  },
  {
    "scenario": "T10",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:15.374Z",
    "receivedPerformanceMs": 6407.2695,
    "receivedEpochMs": 1798623015374.9924,
    "latencyMs": 0.992431640625,
    "classification": "hello"
  },
  {
    "scenario": "T10",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:15.375Z",
    "receivedPerformanceMs": 6410.1166,
    "receivedEpochMs": 1798623015377.8396,
    "latencyMs": 2.839599609375,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:15.375Z",
    "receivedPerformanceMs": 6410.1567,
    "receivedEpochMs": 1798623015377.8796,
    "latencyMs": 2.879638671875,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:15.375Z",
    "receivedPerformanceMs": 6410.1903,
    "receivedEpochMs": 1798623015377.913,
    "latencyMs": 2.9130859375,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "member.revoked",
    "occurredAt": "2026-12-30T09:30:15.379Z",
    "receivedPerformanceMs": 6413.0024,
    "receivedEpochMs": 1798623015380.7253,
    "latencyMs": 1.725341796875,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "member.revoked",
    "occurredAt": "2026-12-30T09:30:15.379Z",
    "receivedPerformanceMs": 6413.0579,
    "receivedEpochMs": 1798623015380.7808,
    "latencyMs": 1.78076171875,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "member.revoked",
    "occurredAt": "2026-12-30T09:30:15.379Z",
    "receivedPerformanceMs": 6413.0678,
    "receivedEpochMs": 1798623015380.7908,
    "latencyMs": 1.790771484375,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:15.386Z",
    "receivedPerformanceMs": 6418.7552,
    "receivedEpochMs": 1798623015386.478,
    "latencyMs": 0.47802734375,
    "classification": "hello"
  },
  {
    "scenario": "T10",
    "eventType": "voice.incoming",
    "occurredAt": "2026-12-30T09:30:15.387Z",
    "receivedPerformanceMs": 6422.2645,
    "receivedEpochMs": 1798623015389.9873,
    "latencyMs": 2.9873046875,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:15.388Z",
    "receivedPerformanceMs": 6422.2762,
    "receivedEpochMs": 1798623015389.999,
    "latencyMs": 1.9990234375,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "voice.incoming",
    "occurredAt": "2026-12-30T09:30:15.387Z",
    "receivedPerformanceMs": 6422.2922,
    "receivedEpochMs": 1798623015390.0151,
    "latencyMs": 3.01513671875,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:15.388Z",
    "receivedPerformanceMs": 6422.2974,
    "receivedEpochMs": 1798623015390.0203,
    "latencyMs": 2.020263671875,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "voice.incoming",
    "occurredAt": "2026-12-30T09:30:15.387Z",
    "receivedPerformanceMs": 6422.3078,
    "receivedEpochMs": 1798623015390.0308,
    "latencyMs": 3.03076171875,
    "classification": "live"
  },
  {
    "scenario": "T10",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:15.388Z",
    "receivedPerformanceMs": 6422.3122,
    "receivedEpochMs": 1798623015390.0352,
    "latencyMs": 2.03515625,
    "classification": "live"
  },
  {
    "scenario": "T11",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:17.607Z",
    "receivedPerformanceMs": 8640.2827,
    "receivedEpochMs": 1798623017608.0056,
    "latencyMs": 1.005615234375,
    "classification": "hello"
  },
  {
    "scenario": "T11",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:17.608Z",
    "receivedPerformanceMs": 8640.7701,
    "receivedEpochMs": 1798623017608.493,
    "latencyMs": 0.492919921875,
    "classification": "hello"
  },
  {
    "scenario": "T11",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:17.611Z",
    "receivedPerformanceMs": 8646.2413,
    "receivedEpochMs": 1798623017613.964,
    "latencyMs": 2.964111328125,
    "classification": "live"
  },
  {
    "scenario": "T11",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:17.615Z",
    "receivedPerformanceMs": 8649.7382,
    "receivedEpochMs": 1798623017617.4612,
    "latencyMs": 2.461181640625,
    "classification": "live"
  },
  {
    "scenario": "T11",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:17.618Z",
    "receivedPerformanceMs": 8652.8452,
    "receivedEpochMs": 1798623017620.568,
    "latencyMs": 2.568115234375,
    "classification": "live"
  },
  {
    "scenario": "T11",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:17.621Z",
    "receivedPerformanceMs": 8655.5839,
    "receivedEpochMs": 1798623017623.307,
    "latencyMs": 2.306884765625,
    "classification": "live"
  },
  {
    "scenario": "T11",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:17.627Z",
    "receivedPerformanceMs": 8662.1616,
    "receivedEpochMs": 1798623017629.8845,
    "latencyMs": 2.884521484375,
    "classification": "live"
  },
  {
    "scenario": "T12",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:20.154Z",
    "receivedPerformanceMs": 11187.3336,
    "receivedEpochMs": 1798623020155.0564,
    "latencyMs": 1.056396484375,
    "classification": "hello"
  },
  {
    "scenario": "T12",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:20.155Z",
    "receivedPerformanceMs": 11187.9372,
    "receivedEpochMs": 1798623020155.6602,
    "latencyMs": 0.66015625,
    "classification": "hello"
  },
  {
    "scenario": "T12",
    "eventType": "location.updated",
    "occurredAt": "2026-12-30T09:30:20.158Z",
    "receivedPerformanceMs": 11191.1934,
    "receivedEpochMs": 1798623020158.9163,
    "latencyMs": 0.916259765625,
    "classification": "live"
  },
  {
    "scenario": "T12",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:20.162Z",
    "receivedPerformanceMs": 11196.7251,
    "receivedEpochMs": 1798623020164.448,
    "latencyMs": 2.447998046875,
    "classification": "live"
  },
  {
    "scenario": "T12",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:20.165Z",
    "receivedPerformanceMs": 11200.4412,
    "receivedEpochMs": 1798623020168.164,
    "latencyMs": 3.1640625,
    "classification": "live"
  },
  {
    "scenario": "T12",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:20.167Z",
    "receivedPerformanceMs": 11200.4502,
    "receivedEpochMs": 1798623020168.173,
    "latencyMs": 1.173095703125,
    "classification": "live"
  },
  {
    "scenario": "T12",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:20.168Z",
    "receivedPerformanceMs": 11202.4217,
    "receivedEpochMs": 1798623020170.1445,
    "latencyMs": 2.14453125,
    "classification": "live"
  },
  {
    "scenario": "T13",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:20.187Z",
    "receivedPerformanceMs": 11220.0493,
    "receivedEpochMs": 1798623020187.7722,
    "latencyMs": 0.772216796875,
    "classification": "hello"
  },
  {
    "scenario": "T13",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:20.188Z",
    "receivedPerformanceMs": 11220.5693,
    "receivedEpochMs": 1798623020188.2922,
    "latencyMs": 0.292236328125,
    "classification": "hello"
  },
  {
    "scenario": "T13",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:20.188Z",
    "receivedPerformanceMs": 11221.032,
    "receivedEpochMs": 1798623020188.755,
    "latencyMs": 0.7548828125,
    "classification": "hello"
  },
  {
    "scenario": "T13",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:20.196Z",
    "receivedPerformanceMs": 11230.3063,
    "receivedEpochMs": 1798623020198.0293,
    "latencyMs": 2.029296875,
    "classification": "live"
  },
  {
    "scenario": "T13",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:20.196Z",
    "receivedPerformanceMs": 11230.3613,
    "receivedEpochMs": 1798623020198.0842,
    "latencyMs": 2.084228515625,
    "classification": "live"
  },
  {
    "scenario": "T13",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:20.199Z",
    "receivedPerformanceMs": 11235.7662,
    "receivedEpochMs": 1798623020203.489,
    "latencyMs": 4.489013671875,
    "classification": "live"
  },
  {
    "scenario": "T13",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:20.201Z",
    "receivedPerformanceMs": 11235.7722,
    "receivedEpochMs": 1798623020203.495,
    "latencyMs": 2.4951171875,
    "classification": "live"
  },
  {
    "scenario": "T13",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:20.202Z",
    "receivedPerformanceMs": 11235.775,
    "receivedEpochMs": 1798623020203.4978,
    "latencyMs": 1.497802734375,
    "classification": "live"
  },
  {
    "scenario": "T13",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:20.199Z",
    "receivedPerformanceMs": 11235.7993,
    "receivedEpochMs": 1798623020203.5222,
    "latencyMs": 4.522216796875,
    "classification": "live"
  },
  {
    "scenario": "T13",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:20.202Z",
    "receivedPerformanceMs": 11235.8118,
    "receivedEpochMs": 1798623020203.5347,
    "latencyMs": 1.53466796875,
    "classification": "live"
  },
  {
    "scenario": "T13",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:20.210Z",
    "receivedPerformanceMs": 11244.6725,
    "receivedEpochMs": 1798623020212.3955,
    "latencyMs": 2.3955078125,
    "classification": "live"
  },
  {
    "scenario": "T15",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:22.767Z",
    "receivedPerformanceMs": 13799.982,
    "receivedEpochMs": 1798623022767.7048,
    "latencyMs": 0.704833984375,
    "classification": "hello"
  },
  {
    "scenario": "T15",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:22.791Z",
    "receivedPerformanceMs": 13827.7412,
    "receivedEpochMs": 1798623022795.464,
    "latencyMs": 4.464111328125,
    "classification": "live"
  },
  {
    "scenario": "T15",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:22.794Z",
    "receivedPerformanceMs": 13827.7532,
    "receivedEpochMs": 1798623022795.476,
    "latencyMs": 1.47607421875,
    "classification": "live"
  },
  {
    "scenario": "T16",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:22.802Z",
    "receivedPerformanceMs": 13834.9945,
    "receivedEpochMs": 1798623022802.7173,
    "latencyMs": 0.71728515625,
    "classification": "hello"
  },
  {
    "scenario": "T16",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:22.803Z",
    "receivedPerformanceMs": 13835.4883,
    "receivedEpochMs": 1798623022803.2112,
    "latencyMs": 0.211181640625,
    "classification": "hello"
  },
  {
    "scenario": "T16",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:22.806Z",
    "receivedPerformanceMs": 13842.1703,
    "receivedEpochMs": 1798623022809.8933,
    "latencyMs": 3.893310546875,
    "classification": "live"
  },
  {
    "scenario": "T16",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.807Z",
    "receivedPerformanceMs": 13842.1774,
    "receivedEpochMs": 1798623022809.9004,
    "latencyMs": 2.900390625,
    "classification": "live"
  },
  {
    "scenario": "T16",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.809Z",
    "receivedPerformanceMs": 13842.1811,
    "receivedEpochMs": 1798623022809.904,
    "latencyMs": 0.904052734375,
    "classification": "live"
  },
  {
    "scenario": "T16",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.811Z",
    "receivedPerformanceMs": 13844.6925,
    "receivedEpochMs": 1798623022812.4153,
    "latencyMs": 1.415283203125,
    "classification": "live"
  },
  {
    "scenario": "T16",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:22.812Z",
    "receivedPerformanceMs": 13845.1566,
    "receivedEpochMs": 1798623022812.8794,
    "latencyMs": 0.87939453125,
    "classification": "hello"
  },
  {
    "scenario": "T16",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.814Z",
    "receivedPerformanceMs": 13847.0085,
    "receivedEpochMs": 1798623022814.7314,
    "latencyMs": 0.7314453125,
    "classification": "live"
  },
  {
    "scenario": "T16",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.816Z",
    "receivedPerformanceMs": 13848.9481,
    "receivedEpochMs": 1798623022816.671,
    "latencyMs": 0.6708984375,
    "classification": "live"
  },
  {
    "scenario": "T16",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:22.820Z",
    "receivedPerformanceMs": 13854.3723,
    "receivedEpochMs": 1798623022822.0952,
    "latencyMs": 2.09521484375,
    "classification": "live"
  },
  {
    "scenario": "T16",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:22.824Z",
    "receivedPerformanceMs": 13857.0034,
    "receivedEpochMs": 1798623022824.7263,
    "latencyMs": 0.726318359375,
    "classification": "live"
  },
  {
    "scenario": "T16",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.824Z",
    "receivedPerformanceMs": 13857.0216,
    "receivedEpochMs": 1798623022824.7444,
    "latencyMs": 0.744384765625,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:22.833Z",
    "receivedPerformanceMs": 13866.2872,
    "receivedEpochMs": 1798623022834.01,
    "latencyMs": 1.010009765625,
    "classification": "hello"
  },
  {
    "scenario": "T17",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.838Z",
    "receivedPerformanceMs": 13871.9064,
    "receivedEpochMs": 1798623022839.6294,
    "latencyMs": 1.62939453125,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:22.838Z",
    "receivedPerformanceMs": 13872.0442,
    "receivedEpochMs": 1798623022839.767,
    "latencyMs": 1.76708984375,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.843Z",
    "receivedPerformanceMs": 13876.4473,
    "receivedEpochMs": 1798623022844.1702,
    "latencyMs": 1.170166015625,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:22.844Z",
    "receivedPerformanceMs": 13876.8681,
    "receivedEpochMs": 1798623022844.591,
    "latencyMs": 0.591064453125,
    "classification": "hello"
  },
  {
    "scenario": "T17",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.845Z",
    "receivedPerformanceMs": 13878.4084,
    "receivedEpochMs": 1798623022846.1313,
    "latencyMs": 1.13134765625,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.847Z",
    "receivedPerformanceMs": 13880.3273,
    "receivedEpochMs": 1798623022848.0503,
    "latencyMs": 1.05029296875,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.849Z",
    "receivedPerformanceMs": 13882.0009,
    "receivedEpochMs": 1798623022849.7239,
    "latencyMs": 0.723876953125,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "voice.incoming",
    "occurredAt": "2026-12-30T09:30:22.851Z",
    "receivedPerformanceMs": 13884.3533,
    "receivedEpochMs": 1798623022852.0762,
    "latencyMs": 1.076171875,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "voice.answered",
    "occurredAt": "2026-12-30T09:30:22.854Z",
    "receivedPerformanceMs": 13887.0974,
    "receivedEpochMs": 1798623022854.8203,
    "latencyMs": 0.8203125,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.854Z",
    "receivedPerformanceMs": 13887.1036,
    "receivedEpochMs": 1798623022854.8264,
    "latencyMs": 0.826416015625,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "voice.answered",
    "occurredAt": "2026-12-30T09:30:22.854Z",
    "receivedPerformanceMs": 13887.1176,
    "receivedEpochMs": 1798623022854.8406,
    "latencyMs": 0.840576171875,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "voice.answered",
    "occurredAt": "2026-12-30T09:30:22.856Z",
    "receivedPerformanceMs": 13889.7182,
    "receivedEpochMs": 1798623022857.4412,
    "latencyMs": 1.441162109375,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.856Z",
    "receivedPerformanceMs": 13889.7242,
    "receivedEpochMs": 1798623022857.447,
    "latencyMs": 1.447021484375,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "voice.answered",
    "occurredAt": "2026-12-30T09:30:22.856Z",
    "receivedPerformanceMs": 13889.7393,
    "receivedEpochMs": 1798623022857.4622,
    "latencyMs": 1.462158203125,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:22.859Z",
    "receivedPerformanceMs": 13897.1154,
    "receivedEpochMs": 1798623022864.8384,
    "latencyMs": 5.83837890625,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.862Z",
    "receivedPerformanceMs": 13897.1218,
    "receivedEpochMs": 1798623022864.8447,
    "latencyMs": 2.8447265625,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.863Z",
    "receivedPerformanceMs": 13897.1255,
    "receivedEpochMs": 1798623022864.8484,
    "latencyMs": 1.848388671875,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:22.859Z",
    "receivedPerformanceMs": 13897.1513,
    "receivedEpochMs": 1798623022864.8743,
    "latencyMs": 5.874267578125,
    "classification": "live"
  },
  {
    "scenario": "T17",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:22.863Z",
    "receivedPerformanceMs": 13897.1649,
    "receivedEpochMs": 1798623022864.8877,
    "latencyMs": 1.8876953125,
    "classification": "live"
  },
  {
    "scenario": "T18",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:22.873Z",
    "receivedPerformanceMs": 13905.7942,
    "receivedEpochMs": 1798623022873.517,
    "latencyMs": 0.51708984375,
    "classification": "hello"
  },
  {
    "scenario": "T18",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:22.873Z",
    "receivedPerformanceMs": 13906.3211,
    "receivedEpochMs": 1798623022874.044,
    "latencyMs": 1.0439453125,
    "classification": "hello"
  },
  {
    "scenario": "T18",
    "eventType": "hello",
    "occurredAt": "2026-12-30T09:30:22.874Z",
    "receivedPerformanceMs": 13906.7791,
    "receivedEpochMs": 1798623022874.502,
    "latencyMs": 0.501953125,
    "classification": "hello"
  },
  {
    "scenario": "T18",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.875Z",
    "receivedPerformanceMs": 13910.0785,
    "receivedEpochMs": 1798623022877.8015,
    "latencyMs": 2.801513671875,
    "classification": "live"
  },
  {
    "scenario": "T18",
    "eventType": "reminder.banner",
    "occurredAt": "2026-12-30T09:30:22.880Z",
    "receivedPerformanceMs": 13913.1889,
    "receivedEpochMs": 1798623022880.9119,
    "latencyMs": 0.911865234375,
    "classification": "live"
  },
  {
    "scenario": "T18",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.880Z",
    "receivedPerformanceMs": 13913.2343,
    "receivedEpochMs": 1798623022880.9573,
    "latencyMs": 0.957275390625,
    "classification": "live"
  },
  {
    "scenario": "T18",
    "eventType": "todo.updated",
    "occurredAt": "2026-12-30T09:30:22.882Z",
    "receivedPerformanceMs": 13915.4243,
    "receivedEpochMs": 1798623022883.1472,
    "latencyMs": 1.147216796875,
    "classification": "live"
  },
  {
    "scenario": "T18",
    "eventType": "agent.trace",
    "occurredAt": "2026-12-30T09:30:22.888Z",
    "receivedPerformanceMs": 13922.3889,
    "receivedEpochMs": 1798623022890.1118,
    "latencyMs": 2.11181640625,
    "classification": "live"
  }
]
```
