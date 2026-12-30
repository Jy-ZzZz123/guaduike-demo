'use strict';

/**
 * src/services/location.js
 * 老人实时定位上报、15 分钟 GPS 隐私 TTL 清扫与无锡新吴示范社区医院距离推荐。
 * 隐私边界：
 *  - latestLocation 仅保存最新单点，不设历史轨迹数组。
 *  - source === 'gps' 时自动附带 15 分钟 TTL，到期自动回落至示范社区坐标。
 *  - SSE 广播仅推送给同户家属；eventLog 中剥离 lat/lng，避免重放日志成为历史轨迹。
 */

const v = require('./validation');
const security = require('../core/security');

const XINWU_HOSPITALS = Object.freeze([
  Object.freeze({
    id: 'hosp_xw_wangzhuang',
    name: '无锡新吴区旺庄街道社区卫生服务中心（示范）',
    lat: 31.5512,
    lng: 120.3745,
    address: '无锡市新吴区旺庄东路示范66号',
    tag: '社区首选 · 慢病续方绿色通道',
    priority: 10,
    departmentHint: '全科医学 / 慢病复诊门诊（1楼）',
    department: '全科医学',
    floor: '1楼',
    routeSteps: Object.freeze([
      '从社区南门出发沿旺庄东路向东步行约 400 米',
      '路口右转进入社区卫生服务中心主入口',
      '一楼大厅自助机或导医台取全科复诊号',
      '沿绿色地标直行 20 米到达 1 楼全科慢病诊区',
    ]),
  }),
  Object.freeze({
    id: 'hosp_xw_demo_main',
    name: '演示医院（无锡新吴示范院区）',
    lat: 31.5435,
    lng: 120.3632,
    address: '无锡市新吴区长江北路示范108号',
    tag: '慢病多学科复诊 · 检验互认',
    priority: 9,
    departmentHint: '全科医学 / 心内科（门诊1-3楼）',
    department: '全科医学',
    floor: '1楼',
    routeSteps: Object.freeze([
      '从小区门口沿长江北路向南前行约 750 米',
      '由门诊东门进入一楼导医大厅',
      '前往导医台核对预约信息并乘坐 1 号电梯',
      '到达目标楼层后按科室指示牌前往候诊区',
    ]),
  }),
  Object.freeze({
    id: 'hosp_xw_jiangxi',
    name: '无锡新吴区江溪街道社区卫生服务中心（示范）',
    lat: 31.5648,
    lng: 120.3880,
    address: '无锡市新吴区叙康路示范28号',
    tag: '社区便民 · 长者优先窗口',
    priority: 8,
    departmentHint: '全科门诊 / 血压血糖随访室（1楼）',
    department: '全科医学',
    floor: '1楼',
    routeSteps: Object.freeze([
      '沿长江北路向东北方向前行约 2 公里至叙康路',
      '进入江溪社区卫生服务中心无障碍主入口',
      '一楼右侧长者优先窗口登记复诊',
      '左转直行 15 米进入全科诊室候诊',
    ]),
  }),
  Object.freeze({
    id: 'hosp_xw_xinrui',
    name: '无锡新吴区示范综合院区（心脑血管专科）',
    lat: 31.5290,
    lng: 120.3985,
    address: '无锡市新吴区至贤路示范88号',
    tag: '专科复查 · 检查检验齐全',
    priority: 6,
    departmentHint: '心内科 / 内分泌科（门诊3楼）',
    department: '心内科',
    floor: '3楼',
    routeSteps: Object.freeze([
      '从示范社区出发前往至贤路示范88号门诊楼',
      '一楼大厅导医台核对挂号条码',
      '乘门诊大厅中央扶梯或直梯上 3 楼',
      '出电梯左转沿指示牌步行 25 米到心内科候诊区',
    ]),
  }),
  Object.freeze({
    id: 'hosp_xw_shuofang',
    name: '无锡新吴区硕放街道社区卫生服务中心（示范）',
    lat: 31.5038,
    lng: 120.4310,
    address: '无锡市新吴区通祥路示范19号',
    tag: '社区卫生 · 家庭医生签约点',
    priority: 7,
    departmentHint: '全科医学 / 检验科（1楼）',
    department: '全科医学',
    floor: '1楼',
    routeSteps: Object.freeze([
      '乘公交或家人驾车沿机场路至通祥路示范19号',
      '由门诊主入口进入一楼导医台',
      '出示医保卡与用药清单取全科号',
      '沿走廊右侧指示牌前往全科诊室',
    ]),
  }),
]);

function rejectUnknownFields(input, allowed) {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) v.fail(400, 'VALIDATION_ERROR', `不支持字段 ${key}。`);
  }
}

function defaultCommunityLocation(family, now = Date.now()) {
  const isSecond = family && family.id === 'fam_demo_002';
  return {
    lat: isSecond ? 31.5632 : 31.5486,
    lng: isSecond ? 120.3915 : 120.3698,
    accuracy: isSecond ? 30 : 25,
    source: 'demo_fallback',
    label: isSecond ? '无锡市新吴区江溪示范社区' : '无锡市新吴区旺庄示范社区',
    updatedAt: new Date(now).toISOString(),
    updatedBy: 'seed',
    expiresAt: null,
  };
}

function createLocationService({ store, sse, geofence }) {
  function recommendHospitals(lat, lng) {
    const safeLat = Number.isFinite(lat) ? lat : 31.5486;
    const safeLng = Number.isFinite(lng) ? lng : 120.3698;
    const ranked = XINWU_HOSPITALS.map(hospital => {
      const distanceM = geofence.haversineM(safeLat, safeLng, hospital.lat, hospital.lng);
      const distanceKm = Number((distanceM / 1000).toFixed(2));
      const score = distanceKm - (hospital.priority - 6) * 0.15;
      return {
        score,
        item: {
          id: hospital.id,
          name: hospital.name,
          distanceKm,
          address: hospital.address,
          tag: hospital.tag,
          departmentHint: hospital.departmentHint,
          routeSteps: [...hospital.routeSteps],
        },
      };
    });
    ranked.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      if (a.item.distanceKm !== b.item.distanceKm) return a.item.distanceKm - b.item.distanceKm;
      return a.item.id.localeCompare(b.item.id);
    });
    return ranked.map(entry => entry.item);
  }

  function sweepFamilyRealtimeLocation(family, now = Date.now(), { readOnly = false } = {}) {
    const current = family.latestLocation;
    const expired = current && current.source === 'gps' && current.expiresAt && now >= Date.parse(current.expiresAt);
    if (!current || expired) {
      const fallback = defaultCommunityLocation(family, now);
      if (readOnly) return { changed: false, location: fallback };
      family.latestLocation = fallback;
      return { changed: !!expired, location: fallback };
    }
    return { changed: false, location: current };
  }

  function sweepExpiredRealtimeLocations(now = Date.now()) {
    let anyChanged = false;
    for (const family of store.state.families || []) {
      const res = sweepFamilyRealtimeLocation(family, now, { readOnly: false });
      if (res.changed) anyChanged = true;
    }
    if (anyChanged) store.persist();
    return anyChanged;
  }

  function getLatest(family, { now = Date.now(), readOnly = false } = {}) {
    const { changed, location } = sweepFamilyRealtimeLocation(family, now, { readOnly });
    if (changed && !readOnly) store.persist();
    const recommendedHospitals = recommendHospitals(location.lat, location.lng);
    return {
      location: structuredClone(location),
      recommendedHospitals,
    };
  }

  function scrubEventLogLocations() {
    for (const event of store.state.eventLog || []) {
      if (event.type === 'location.updated') {
        event.data = {
          active: !!event.data?.active,
          expiresAt: event.data?.expiresAt ?? null,
          last: null,
          snapshotRequired: true,
        };
      }
    }
  }

  function report(family, ctx, input = {}) {
    const payload = v.object(input, 'body');
    rejectUnknownFields(payload, ['lat', 'lng', 'accuracy', 'source', 'label']);
    if (!Number.isFinite(payload.lat) || !Number.isFinite(payload.lng) ||
        Math.abs(payload.lat) > 90 || Math.abs(payload.lng) > 180) {
      v.fail(400, 'VALIDATION_ERROR', '经纬度非法。');
    }
    if (payload.accuracy !== undefined && payload.accuracy !== null &&
        (!Number.isFinite(payload.accuracy) || payload.accuracy < 0 || payload.accuracy > 100000)) {
      v.fail(400, 'VALIDATION_ERROR', '定位精度非法。');
    }
    const source = v.choice(payload.source, ['gps', 'demo_fallback'], 'source', 'gps');
    let label;
    if (payload.label === undefined || payload.label === null) {
      label = source === 'demo_fallback' ? '无锡新吴示范定位点' : '老人实时定位';
    } else {
      label = v.text(payload.label, 'label', 120);
      security.assertMedicalSafe(label);
    }

    const now = Date.now();
    const latestLocation = {
      lat: payload.lat,
      lng: payload.lng,
      accuracy: payload.accuracy == null ? null : payload.accuracy,
      source,
      label,
      updatedAt: new Date(now).toISOString(),
      updatedBy: ctx.kind,
      expiresAt: source === 'gps' ? new Date(now + geofence.LOCATION_TTL_MS).toISOString() : null,
    };
    family.latestLocation = latestLocation;
    const recommendedHospitals = recommendHospitals(latestLocation.lat, latestLocation.lng);
    store.persist();

    // 实时仅广播给同户家属；eventLog 立即脱敏，确保重放日志不含 lat/lng。
    sse.publish(family.id, 'location.updated', {
      kind: 'realtime_report',
      active: !!family.locationShare?.active,
      expiresAt: latestLocation.expiresAt,
      last: null,
      location: structuredClone(latestLocation),
      recommendedHospitals,
    }, { audience: 'family' });
    scrubEventLogLocations();

    return {
      location: structuredClone(latestLocation),
      recommendedHospitals,
    };
  }

  return {
    recommendHospitals,
    sweepFamilyRealtimeLocation,
    sweepExpiredRealtimeLocations,
    getLatest,
    report,
  };
}

module.exports = { createLocationService, XINWU_HOSPITALS, defaultCommunityLocation };
