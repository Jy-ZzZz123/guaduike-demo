'use strict';

/**
 * src/core/geofence.js
 * 院区楼层围栏匹配 + 位置共享窗口 TTL。
 *
 * 隐私红线：
 *  - 位置共享默认关闭。
 *  - 开启后强控 15 分钟 TTL，到期自动清空。
 *  - 数据结构上只保留 `last`（最后一次坐标），物理上不设历史轨迹字段。
 */

const LOCATION_TTL_MS = 15 * 60 * 1000; // 15 分钟

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

/** 两点球面距离（米），Haversine。 */
function haversineM(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** 判断坐标落在哪个楼层围栏 / 是否在院区附近。 */
function matchFloor(hospital, lat, lng) {
  if (!hospital || typeof lat !== 'number' || typeof lng !== 'number') {
    return { zone: 'unknown', floor: null };
  }
  let best = null;
  for (const f of hospital.floors || []) {
    const d = haversineM(lat, lng, f.lat, f.lng);
    if (d <= f.radiusM && (!best || d < best.distanceM)) {
      best = { floor: f, distanceM: d };
    }
  }
  if (best) return { zone: 'in_hospital', floor: best.floor, distanceM: best.distanceM };

  if (hospital.boundary) {
    const d = haversineM(lat, lng, hospital.boundary.lat, hospital.boundary.lng);
    if (d <= hospital.boundary.radiusM) return { zone: 'nearby', floor: null, distanceM: d };
  }
  return { zone: 'unknown', floor: null };
}

/** 打开位置共享窗口（写入 15 分钟过期时间）。 */
function openLocationShare(family, now = Date.now()) {
  if (!family.locationShare) family.locationShare = { active: false, expiresAt: null, last: null };
  const ls = family.locationShare;
  ls.active = true;
  ls.expiresAt = new Date(now + LOCATION_TTL_MS).toISOString();
  return ls;
}

/** 上报最后一次坐标（只保留 last，不保留轨迹）。 */
function reportLocation(family, hospital, lat, lng, accuracy, now = Date.now()) {
  const ls = family.locationShare || { active: false, expiresAt: null, last: null };
  if (!ls.active) return { allowed: false, reason: 'not_active' };
  if (ls.expiresAt && now >= Date.parse(ls.expiresAt)) {
    ls.active = false;
    ls.expiresAt = null;
    ls.last = null;
    return { allowed: false, reason: 'expired' };
  }
  const matched = matchFloor(hospital, lat, lng);
  ls.last = {
    lat,
    lng,
    accuracy: accuracy == null ? null : accuracy,
    at: new Date(now).toISOString(),
    geofence: matched.zone,
    floor: matched.floor ? matched.floor.name : null,
  };
  return { allowed: true, matched };
}

/** 清扫全库过期位置窗口，返回清除数量。 */
function sweepExpiredLocations(state, now = Date.now()) {
  let swept = 0;
  for (const f of state.families || []) {
    const ls = f.locationShare;
    if (ls && ls.active) {
      const exp = ls.expiresAt ? Date.parse(ls.expiresAt) : 0;
      if (!exp || now >= exp) {
        ls.active = false;
        ls.expiresAt = null;
        ls.last = null;
        swept += 1;
      }
    }
  }
  return swept;
}

module.exports = {
  LOCATION_TTL_MS,
  haversineM,
  matchFloor,
  openLocationShare,
  reportLocation,
  sweepExpiredLocations,
};
