#!/usr/bin/env node
/**
 * scripts/demo_hospital_trigger.mjs
 * 跨平台演示触发脚本：以「模拟医院」身份，带真实 HMAC-SHA256 签名，
 * 向本地 elder-link 服务推送「检查报告已出」与「复诊完成」两条事件。
 *
 * 用法（零依赖，Node >= 18 自带 fetch）：
 *   node scripts/demo_hospital_trigger.mjs
 *   node scripts/demo_hospital_trigger.mjs --url http://127.0.0.1:8951
 *   SERVER_URL=http://192.168.1.8:8951 node scripts/demo_hospital_trigger.mjs
 *
 * 环境变量 / 参数（均可选，默认值为演示种子）：
 *   SERVER_URL     服务地址，默认 http://127.0.0.1:8951
 *   HOSPITAL_SECRET 医院 HMAC 密钥，默认 demo-hospital-secret
 *   FAMILY_ID      家庭 ID，默认 fam_demo_001
 *   VISIT_ID       就医 ID，默认 vis_demo_001
 *   EXAM_ID        检查单 ID，默认 exam_demo_001
 */

import crypto from 'node:crypto';

function argValue(name, fallback, envName) {
  const env = process.env[envName];
  if (env) return env;
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const SERVER_URL = argValue('url', 'http://127.0.0.1:8951', 'SERVER_URL').replace(/\/+$/, '');
const HOSPITAL_SECRET = argValue('secret', 'demo-hospital-secret', 'HOSPITAL_SECRET');
const FAMILY_ID = argValue('family', 'fam_demo_001', 'FAMILY_ID');
const VISIT_ID = argValue('visit', 'vis_demo_001', 'VISIT_ID');
const EXAM_ID = argValue('exam', 'exam_demo_001', 'EXAM_ID');

function sign(body) {
  return crypto.createHmac('sha256', HOSPITAL_SECRET).update(body).digest('hex');
}

function idempotencyKey(tag) {
  return `${tag}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
}

async function sendEvent(payload) {
  const body = JSON.stringify(payload);
  const signature = sign(body);
  const key = idempotencyKey(payload.type.replace(/\./g, '-'));
  const res = await fetch(`${SERVER_URL}/api/hospital/events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-gmk-signature': signature,
      'idempotency-key': key,
    },
    body,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, payload, signature, idempotencyKey: key, response: json };
}

async function main() {
  console.log(`\n模拟医院 → 目标服务：${SERVER_URL}`);
  console.log(`HMAC 密钥：${HOSPITAL_SECRET}（演示值）`);
  console.log(`家庭 ${FAMILY_ID} / 就医 ${VISIT_ID} / 检查单 ${EXAM_ID}\n`);

  const exam = {
    type: 'exam.result_ready',
    familyId: FAMILY_ID,
    visitId: VISIT_ID,
    examId: EXAM_ID,
    occurredAt: new Date().toISOString(),
    data: {
      examId: EXAM_ID,
      title: '血常规',
      summary: '检查结果已出，血常规各项指标基本正常，请结合症状由医生判断。',
      abnormal: [],
    },
  };

  const finish = {
    type: 'visit.finished',
    familyId: FAMILY_ID,
    visitId: VISIT_ID,
    occurredAt: new Date().toISOString(),
    data: {
      diagnosis: null,
      prescriptions: ['请按医生已确认的用药交代核对'],
      nextVisit: '两周后上午复诊',
      nextVisitAt: null,
    },
  };

  const r1 = await sendEvent(exam);
  console.log(`[1] exam.result_ready  -> HTTP ${r1.status}`);
  console.log(`    signature: ${r1.signature}`);
  console.log(`    idempotency: ${r1.idempotencyKey}`);
  console.log(`    response: ${JSON.stringify(r1.response)}\n`);

  const r2 = await sendEvent(finish);
  console.log(`[2] visit.finished      -> HTTP ${r2.status}`);
  console.log(`    signature: ${r2.signature}`);
  console.log(`    idempotency: ${r2.idempotencyKey}`);
  console.log(`    response: ${JSON.stringify(r2.response)}\n`);

  const ok = r1.status >= 200 && r1.status < 300 && r2.status >= 200 && r2.status < 300;
  console.log(ok ? '✅ 两条医院事件已成功推送到家属端（SSE 应已秒亮）。' : '❌ 有事件未成功，请确认服务已启动、密钥一致。');
  console.log('');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error('发送失败：', e.message);
  process.exit(1);
});
