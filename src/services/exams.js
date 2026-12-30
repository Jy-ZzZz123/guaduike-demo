'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const v = require('./validation');

function createExamService({ store, security, state, sse }) {
  function upload(family, ctx, body, raw, idempotencyKey) {
    const image = v.object(body.image, 'image');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(image.mimeType)) v.fail(415, 'UNSUPPORTED_MEDIA_TYPE', '仅支持 image/jpeg、image/png、image/webp。');
    if (typeof image.base64 !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(image.base64)) v.fail(400, 'VALIDATION_ERROR', '图片 Base64 格式非法。');
    const bytes = Buffer.from(image.base64, 'base64');
    const magic = security.detectImageMagic(bytes);
    if (!magic || magic.mime !== image.mimeType) v.fail(415, 'INVALID_IMAGE', '图片文件头与声明类型不符，已拒绝。');
    const title = v.text(body.title, 'title', 120, '检查单');
    const visitId = body.visitId == null ? null : v.find(family.visits, body.visitId, '就医记录').id;
    const bodyHash = security.sha256Hex(raw);
    const key = idempotencyKey ? `image:${family.id}:${security.sha256Hex(idempotencyKey)}` : null;
    if (key) {
      const check = security.checkIdempotency(store, key, family.id, bodyHash);
      if (check.conflict) v.fail(409, 'IDEMPOTENCY_CONFLICT', '相同幂等键但请求体不同。');
      if (check.hit) return { status: 200, data: { ...check.entry.response, replayed: true } };
    }
    const hash = security.sha256Hex(bytes);
    const duplicate = family.exams.find(e => e.visitId === visitId && e.images.some(img => img.sha256 === hash));
    if (duplicate) {
      const data = { examId: duplicate.id, image: duplicate.images.find(img => img.sha256 === hash) };
      record(key, bodyHash, data);
      store.persist();
      return { status: 200, data: { ...data, replayed: true } };
    }
    const folder = crypto.randomBytes(12).toString('hex');
    const file = `${hash.slice(0, 16)}.${magic.ext}`;
    const directory = path.join(store.dataDir, 'uploads', folder);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, file), bytes, { flag: 'wx' });
    const now = new Date().toISOString();
    const metadata = { file: `${folder}/${file}`, sha256: hash, bytes: bytes.length, mime: magic.mime, uploadedBy: ctx.kind, uploadedAt: now, uploadedById: ctx.memberId || ctx.elderId, uploadedByName: ctx.name };
    const exam = { id: store.makeId('exam'), visitId, title, hospitalName: store.state.hospital.name, examItems: [], images: [metadata], result: { status: 'waiting', summary: null, abnormal: [], reportedAt: null, source: null }, createdAt: now };
    family.exams.unshift(exam);
    const data = { examId: exam.id, image: metadata };
    record(key, bodyHash, data);
    state.audit(family, ctx, 'exam.upload', exam.id);
    sse.publish(family.id, 'todo.updated', { kind: 'exam', examId: exam.id, title, action: 'created' });
    store.persist();
    return { status: 201, data };
    function record(key, hash, data) {
      if (key) {
        security.recordIdempotency(store, key, family.id, hash, data.examId);
        store.state.idempotency[key].response = data;
      }
    }
  }
  function readImage(family, examId, index) {
    const exam = v.find(family.exams, examId, '检查单');
    if (!/^\d+$/.test(index)) v.fail(400, 'VALIDATION_ERROR', '图片序号非法。');
    const image = exam.images[Number(index)];
    if (!image || !/^[a-f0-9]{24}\/[a-f0-9]{16}\.(png|jpg|webp)$/.test(image.file)) v.fail(404, 'NOT_FOUND', '图片不存在。');
    return { bytes: fs.readFileSync(path.join(store.dataDir, 'uploads', ...image.file.split('/'))), mime: image.mime };
  }
  return { upload, readImage };
}
module.exports = { createExamService };
