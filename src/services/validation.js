'use strict';

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code });
}
function object(value, name = 'input') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'VALIDATION_ERROR', `${name} 必须是对象。`);
  return value;
}
function text(value, name, max = 120, fallback, allowEmpty = false) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || /[\x00-\x1f\x7f-\x9f]/.test(value)) fail(400, 'VALIDATION_ERROR', `${name} 必须是无控制字符的文本。`);
  const result = value.trim();
  if ((!allowEmpty && !result) || result.length > max) fail(400, 'VALIDATION_ERROR', `${name} 长度必须为 1–${max}。`);
  return result;
}
function id(value, name = 'id') {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) fail(400, 'VALIDATION_ERROR', `${name} 格式非法。`);
  return value;
}
function choice(value, values, name, fallback) {
  const result = value === undefined ? fallback : value;
  if (!values.includes(result)) fail(400, 'VALIDATION_ERROR', `${name} 不在允许范围内。`);
  return result;
}
function date(value, name) {
  if (value == null) return null;
  const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) fail(400, 'VALIDATION_ERROR', `${name} 必须是带时区的 ISO 时间。`);
  const [, year, month, day, hour, minute, second, zone] = match;
  const leap = +year % 4 === 0 && (+year % 100 !== 0 || +year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (+month < 1 || +month > 12 || +day < 1 || +day > days[+month - 1] || +hour > 23 || +minute > 59 || +second > 59 || (zone !== 'Z' && (+zone.slice(1, 3) > 23 || +zone.slice(4) > 59))) fail(400, 'VALIDATION_ERROR', `${name} 时间值非法。`);
  return new Date(value).toISOString();
}
function find(items, value, name = '资源') {
  const item = items.find(item => item.id === id(value));
  if (!item) fail(404, 'NOT_FOUND', `${name}不存在。`);
  return item;
}
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
module.exports = { fail, object, text, id, choice, date, find, stable };
