'use strict';

/**
 * src/services/route.js
 * 双端统一路线源：老人端 /api/elder/me、家属端快照与 /api/today 返回完全同源的 routeGuide。
 * 纯函数只读计算，绝不修改 family 或 store.state。
 */

const security = require('../core/security');
const { XINWU_HOSPITALS } = require('./location');

function inferFloor(department) {
  if (typeof department !== 'string') return '1楼';
  if (/心内科|内分泌科|神经内科/.test(department)) return '3楼';
  if (/检验科|影像科/.test(department)) return '2楼';
  return '1楼';
}

function matchCatalog(hospitalName) {
  if (typeof hospitalName !== 'string' || !hospitalName.trim()) return null;
  const trimmed = hospitalName.trim();
  return XINWU_HOSPITALS.find(item => item.name === trimmed || trimmed.includes(item.name) || item.name.includes(trimmed)) || null;
}

function isFirstFloorLabel(floor) {
  if (typeof floor !== 'string') return true;
  const trimmed = floor.trim();
  return !trimmed || /^(?:1|一)\s*(?:楼|层|F|f)?$/.test(trimmed);
}

function createRouteService({ store, location }) {
  function resolveActiveVisit(family) {
    if (Object.hasOwn(family, 'nextVisit')) return family.nextVisit || null;
    const visits = (family.visits || [])
      .filter(visit => visit.status !== 'finished' && visit.appointmentAt)
      .sort((a, b) => Date.parse(a.appointmentAt) - Date.parse(b.appointmentAt));
    return visits[0] || null;
  }

  function buildRouteGuide(family, options = {}) {
    const visit = resolveActiveVisit(family);
    const defaultHospitalName = store.state.hospital?.name || '演示医院（无锡新吴示范院区）';
    let hospital;
    let department;
    let floor;
    let note = null;

    if (visit) {
      hospital = visit.hospitalName || defaultHospitalName;
      department = visit.dept || '全科医学';
      floor = visit.floor || inferFloor(department);
      note = typeof visit.note === 'string' && visit.note.trim() ? visit.note.trim() : null;
    } else {
      const latest = location ? location.getLatest(family, { readOnly: options.readOnly !== false }) : null;
      const nearest = latest?.recommendedHospitals?.[0] || null;
      hospital = nearest?.name || defaultHospitalName;
      const matched = matchCatalog(hospital);
      department = matched?.department || '全科医学';
      floor = matched?.floor || '1楼';
    }

    // 对历史或外部传入的自由文本做禁诊护栏脱敏，确保只读接口绝不返回 400 或违禁词。
    hospital = security.PROHIBITED_MEDICAL_RE.test(hospital) ? defaultHospitalName : hospital;
    department = security.PROHIBITED_MEDICAL_RE.test(department) ? '目标科室' : department;
    floor = security.PROHIBITED_MEDICAL_RE.test(floor) ? '导医台确认楼层' : floor;

    const firstFloor = isFirstFloorLabel(floor);
    const arWaypoints = [
      {
        step: 1,
        direction: 'straight',
        distanceM: 30,
        instruction: `从${hospital}门诊主入口直行约 30 米，到达一楼导医台核对挂号信息`,
      },
      firstFloor
        ? {
            step: 2,
            direction: 'left',
            distanceM: 20,
            instruction: `过导医台左转沿绿色地面标线直行 20 米，进入 ${floor} 诊区走廊`,
          }
        : {
            step: 2,
            direction: 'elevator',
            distanceM: 20,
            instruction: `沿导医台右侧指示牌步行 20 米，乘 1 号直梯前往 ${floor}`,
          },
      {
        step: 3,
        direction: 'right',
        distanceM: 25,
        instruction: `出${firstFloor ? '走廊通道' : '电梯'}右转直行约 25 米，留意墙面「${department}」指示牌`,
      },
      {
        step: 4,
        direction: 'arrive',
        distanceM: 10,
        instruction: `前方 10 米到达${floor}${department}分诊台报到候诊，不清楚时随时询问穿工作服的导医`,
      },
    ];

    const rawNote = note && !security.PROHIBITED_MEDICAL_RE.test(note) ? note : null;
    const safeNote = rawNote ? rawNote.replace(/[。．.!！?？;；，,、\s]+$/u, '') : '';
    const routeText = `本次前往${hospital}${department}，在${floor}。第一步，${arWaypoints[0].instruction}；第二步，${arWaypoints[1].instruction}；第三步，${arWaypoints[2].instruction}；第四步，${arWaypoints[3].instruction}。${safeNote ? `家人备注：${safeNote}。` : ''}`
      .replace(/[。．.]{2,}/gu, '。');
    security.assertMedicalSafe(routeText);

    return {
      hospital,
      department,
      floor,
      routeText,
      arWaypoints,
    };
  }

  return { buildRouteGuide };
}

module.exports = { createRouteService };
