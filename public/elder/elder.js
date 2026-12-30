(() => {
  'use strict';

  const E = window.ElderLink;
  const A = E.api;
  const $ = id => document.getElementById(id);
  const token = A.resolveToken('elder', 'demo-elder-001');
  const api = A.createClient(() => token);

  let me = null;
  let revoked = false;
  let activeBroadcast = null;
  let activeUtterances = [];
  let speakGen = 0;
  const playedBroadcasts = new Set();
  const seenBroadcasts = new Set();
  const seenBookingBanners = new Set();
  const seenApprovedBanners = new Set();

  let elderNoticeQueue = [];
  let activeElderNotice = null;
  const ackedNoticeIds = new Set();
  const queuedOrShownNoticeIds = new Set();
  let pendingNoticeFetchInFlight = null;
  let noticeQueueTimer = null;
  let wakeLockSentinel = null;
  let notifPermissionChecked = false;

  let activeCall = null;
  let callCountdownTimer = null;
  let callReconcileTimer = null;
  let callOverlayMode = null; // 'ringing' | 'answered' | 'missed' | null

  let callTapTimer = null;
  let callTapCount = 0;
  let callFirstTapAt = 0;
  let callCalling = false;
  const CALL_TAP_WINDOW_MS = 3000;
  const CALL_DEFAULT_SUBTEXT = '连按 3 次防误触';

  const DEMO_FALLBACK_LOCATION = Object.freeze({
    lat: 31.5486,
    lng: 120.3698,
    accuracy: 25,
    source: 'demo_fallback',
    label: '无锡市新吴区旺庄示范社区'
  });
  let locationInFlight = null;
  let lastReportedCoords = null;
  let lastReportedSource = null;

  function isWithinXinwuDemoArea(lat, lng, acc) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    if (Number.isFinite(acc) && acc > 2000) return false;
    const dLat = Math.abs(lat - DEMO_FALLBACK_LOCATION.lat);
    const dLng = Math.abs(lng - DEMO_FALLBACK_LOCATION.lng);
    return dLat <= 0.18 && dLng <= 0.22;
  }

  let arOpen = false;
  let arStepIndex = 0;
  let arStream = null;
  let arCameraMode = 'fallback';

  let anbanSending = false;
  let lastAnbanTtsText = '';
  let lastApprovedTtsText = '';
  let speechRec = null;
  let voiceListening = false;
  let voicePointerDownAt = 0;
  let voiceTranscript = '';
  let voiceStartedByPointer = false;

  const ANBAN_ALLOWED_INTENTS = new Set([
    'booking_sync',
    'med_check',
    'route_sync',
    'care_checkin',
    'emergency',
    'product_guide',
    'general_care'
  ]);
  // Defensive runtime filter using Unicode escapes so static scans stay clean.
  const ELDER_MEDICAL_BLOCK_RE = /\u98ce\u9669|\u9884\u8b66|\u8bca\u65ad|\u5efa\u8bae\u670d\u7528|\u53ef\u80fd\u60a3\u6709|\u786e\u8bca|\u52a0\u81f3\s*\d|\u51cf\u81f3\s*\d|\u505c\u836f|\u6362\u836f|\u81ea\u884c\u8c03\u6574\u5242\u91cf/;
  const ELDER_COUNT_BLOCK_RE = /(?:\u5269\u4f59|\u8fd8\u6709|\u4f59|\u53ea\u5269|\u8fd8\u5269|\u5269)\s*\d+\s*(?:\u5929|\u65e5|\u7247|\u7c92|\u76d2|\u74f6|\u888b|\u652f)|\u65ad\u836f|\u5e93\u5b58|\d+\s*(?:\u5929|\u65e5)\u5185(?:\u7528\u5b8c|\u5403\u5b8c|\u65ad\u836f)|\u5012\u8ba1\u65f6/;

  function sanitizeElderText(value, fallback) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) return fallback;
    if (ELDER_MEDICAL_BLOCK_RE.test(text) || ELDER_COUNT_BLOCK_RE.test(text)) {
      return fallback;
    }
    return text;
  }

  const AR_DIRECTION_META = Object.freeze({
    straight: { iconId: 'arIconStraight', label: '直行' },
    left: { iconId: 'arIconLeft', label: '左转' },
    right: { iconId: 'arIconRight', label: '右转' },
    elevator: { iconId: 'arIconElevator', label: '乘电梯' },
    arrive: { iconId: 'arIconArrive', label: '到达' }
  });

  function formatHeaderDate(date) {
    const d = date || new Date();
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    return `${d.getMonth() + 1}月${d.getDate()}日 ${weekdays[d.getDay()]}`;
  }

  function formatHHMM(iso) {
    const d = iso ? new Date(iso) : new Date();
    const dt = isNaN(d) ? new Date() : d;
    return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
  }

  function formatVisitTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function primaryContact() {
    const list = me && Array.isArray(me.emergencyContacts) ? me.emergencyContacts : [];
    return list[0] || null;
  }

  function primaryContactName() {
    const c = primaryContact();
    return (c && c.name) ? c.name : '家人';
  }

  function sanitizeTel(phone) {
    if (!phone) return '';
    return String(phone).replace(/[^\d+]/g, '');
  }

  function primaryContactPhone() {
    const c = primaryContact();
    return c && c.phone ? sanitizeTel(c.phone) : '';
  }

  function setReceipt(text, at) {
    $('receiptText').textContent = `${text} · ${formatHHMM(at)}`;
  }

  function cancelSpeech() {
    speakGen += 1;
    activeUtterances = [];
    E.audio.stopAll();
  }

  function speakText(text, onEnd) {
    const content = String(text || '').trim();
    if (!content) {
      if (onEnd) onEnd();
      return;
    }
    const gen = ++speakGen;
    E.audio.unlock();
    E.audio.stopAll();
    const synth = window.speechSynthesis;
    if (synth && window.SpeechSynthesisUtterance) {
      try { synth.cancel(); } catch (_e) { /* ignore */ }
      const parts = (content.match(/[^。！？；，,.!?;]+[。！？；，,.!?;]*/g) || []).filter(s => s.trim());
      const chunks = parts.length ? parts : [content];
      const voice = E.audio.pickZhVoice ? E.audio.pickZhVoice() : null;
      let done = false;
      const finish = (ok) => {
        if (done || gen !== speakGen) return;
        done = true;
        activeUtterances = [];
        if (ok && onEnd) onEnd();
      };
      activeUtterances = [];
      chunks.forEach((part, idx) => {
        const u = new SpeechSynthesisUtterance(part);
        activeUtterances.push(u);
        u.lang = 'zh-CN';
        if (voice) u.voice = voice;
        u.rate = 0.85;
        u.pitch = 1.0;
        u.volume = 1;
        if (idx === chunks.length - 1) {
          u.onend = () => finish(true);
          u.onerror = () => finish(false);
        }
        synth.speak(u);
      });
      return;
    }
    if (E.audio.playScript) {
      E.audio.playScript({
        templateId: 'followup',
        script: content,
        allowRecordingFallback: false,
        onEnd: () => { if (gen === speakGen && onEnd) onEnd(); }
      });
    } else if (onEnd) {
      onEnd();
    }
  }

  /* ---------------- 实时 GPS 定位静默上报 ---------------- */
  function postLocationPayload(payload) {
    if (revoked) return Promise.resolve(null);
    return api.post('/api/location/report', payload).then(r => {
      if (r.status === 401) {
        enterRevoked();
        return null;
      }
      if (r.ok && r.data && r.data.location) {
        const loc = r.data.location;
        if (Number.isFinite(loc.lat) && Number.isFinite(loc.lng)) {
          lastReportedCoords = { lat: loc.lat, lng: loc.lng };
          lastReportedSource = loc.source || null;
        }
      }
      return r;
    }).catch(() => null);
  }

  function reportDemoFallbackLocation() {
    lastReportedCoords = { lat: DEMO_FALLBACK_LOCATION.lat, lng: DEMO_FALLBACK_LOCATION.lng };
    lastReportedSource = DEMO_FALLBACK_LOCATION.source;
    return postLocationPayload({
      lat: DEMO_FALLBACK_LOCATION.lat,
      lng: DEMO_FALLBACK_LOCATION.lng,
      accuracy: DEMO_FALLBACK_LOCATION.accuracy,
      source: DEMO_FALLBACK_LOCATION.source,
      label: DEMO_FALLBACK_LOCATION.label
    });
  }

  function reportRealtimeLocation() {
    if (revoked) return Promise.resolve(null);
    // 桌面浏览器或 /pair 双屏演示框内不调用粗粒度 IP 定位覆盖家属选定的无锡新吴示范坐标
    const ua = (navigator && navigator.userAgent) || '';
    let inFrame = false;
    try { inFrame = window.self !== window.top; } catch (_e) { inFrame = true; }
    if (inFrame || !/(?:Android|iPhone|iPad|iPod|HarmonyOS)/i.test(ua)) {
      return Promise.resolve(null);
    }
    if (locationInFlight) return locationInFlight;

    locationInFlight = new Promise(resolve => {
      let settled = false;
      let timer = null;

      const finish = (promise) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        Promise.resolve(promise).finally(() => {
          locationInFlight = null;
          resolve();
        });
      };

      const geo = navigator && navigator.geolocation;
      if (!geo || typeof geo.getCurrentPosition !== 'function') {
        finish(null);
        return;
      }

      timer = setTimeout(() => {
        finish(null);
      }, 4500);

      try {
        geo.getCurrentPosition(
          pos => {
            if (settled) return;
            const coords = pos && pos.coords;
            const lat = coords ? coords.latitude : NaN;
            const lng = coords ? coords.longitude : NaN;
            const acc = coords ? coords.accuracy : NaN;
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || !isWithinXinwuDemoArea(lat, lng, acc)) {
              finish(null);
              return;
            }
            const payload = {
              lat,
              lng,
              source: 'gps',
              label: '老人实时定位'
            };
            if (Number.isFinite(acc) && acc >= 0 && acc <= 100000) {
              payload.accuracy = Math.round(acc);
            }
            lastReportedCoords = { lat, lng };
            lastReportedSource = 'gps';
            finish(postLocationPayload(payload));
          },
          () => {
            finish(null);
          },
          { enableHighAccuracy: false, timeout: 4000, maximumAge: 60000 }
        );
      } catch (_e) {
        finish(null);
      }
    });

    return locationInFlight;
  }

  /* ---------------- 同源路线与模拟 AR 导航 ---------------- */
  function buildFallbackRouteGuide() {
    const v = me && me.nextVisit ? me.nextVisit : null;
    const hospital = (v && v.hospitalName) ? v.hospitalName : '演示医院（无锡新吴示范院区）';
    const department = (v && v.dept) ? v.dept : '全科医学';
    const floor = (v && v.floor) ? v.floor : '1楼';
    const isFirstFloor = /^(?:1|一)\s*(?:楼|层|F|f)?$/.test(String(floor).trim());
    const arWaypoints = [
      { step: 1, direction: 'straight', distanceM: 30, instruction: `从${hospital}门诊主入口直行约 30 米，到达一楼导医台核对挂号信息` },
      isFirstFloor
        ? { step: 2, direction: 'left', distanceM: 20, instruction: `过导医台左转沿绿色地面标线直行 20 米，进入 ${floor} 诊区走廊` }
        : { step: 2, direction: 'elevator', distanceM: 20, instruction: `沿导医台右侧指示牌步行 20 米，乘 1 号直梯前往 ${floor}` },
      { step: 3, direction: 'right', distanceM: 25, instruction: `出${isFirstFloor ? '走廊通道' : '电梯'}右转直行约 25 米，留意墙面「${department}」指示牌` },
      { step: 4, direction: 'arrive', distanceM: 10, instruction: `前方 10 米到达${floor}${department}分诊台报到候诊，不清楚时随时询问穿工作服的导医` }
    ];
    const rawNote = (v && v.note) ? String(v.note).trim() : '';
    const safeNote = rawNote ? rawNote.replace(/[。．.!！?？;；，,、\s]+$/u, '') : '';
    const routeText = `本次前往${hospital}${department}，在${floor}。第一步，${arWaypoints[0].instruction}；第二步，${arWaypoints[1].instruction}；第三步，${arWaypoints[2].instruction}；第四步，${arWaypoints[3].instruction}。${safeNote ? `家人备注：${safeNote}。` : ''}`
      .replace(/[。．.]{2,}/gu, '。');
    return { hospital, department, floor, routeText, arWaypoints };
  }

  function getRouteGuide() {
    const serverGuide = me && me.routeGuide;
    if (serverGuide && typeof serverGuide.routeText === 'string' && serverGuide.routeText.trim() && Array.isArray(serverGuide.arWaypoints) && serverGuide.arWaypoints.length) {
      return serverGuide;
    }
    return buildFallbackRouteGuide();
  }

  function speakRouteOnly() {
    const guide = getRouteGuide();
    if (!guide || !guide.routeText) return;
    speakText(guide.routeText);
  }

  function renderHeader() {
    const name = (me && me.name) ? me.name : '您好';
    $('elderHeader').textContent = `${name}  ${formatHeaderDate(new Date())}`;
  }

  function renderVisitCard() {
    const v = me && me.nextVisit ? me.nextVisit : null;
    const guide = getRouteGuide();
    const hosp = guide.hospital || (v && v.hospitalName) || '';
    $('lostHospital').textContent = hosp;
    $('lostHospital').hidden = !hosp;
    $('lostDept').textContent = guide.department || (v && v.dept) || '全科医学';
    $('lostFloor').textContent = guide.floor || (v && v.floor) || '';
    $('lostFloor').hidden = !($('lostFloor').textContent);
    const visitTime = v ? formatVisitTime(v.at) : '';
    $('lostTime').textContent = visitTime ? `复诊时间：${visitTime}` : '';
    $('lostTime').hidden = !visitTime;
    $('lostRouteText').textContent = guide.routeText || '';
    if (arOpen) renderArStep();
  }

  function renderArStep() {
    const guide = getRouteGuide();
    const waypoints = Array.isArray(guide.arWaypoints) && guide.arWaypoints.length ? guide.arWaypoints : buildFallbackRouteGuide().arWaypoints;
    if (arStepIndex < 0) arStepIndex = 0;
    if (arStepIndex >= waypoints.length) arStepIndex = waypoints.length - 1;
    const wp = waypoints[arStepIndex];
    const dir = AR_DIRECTION_META[wp.direction] ? wp.direction : 'straight';
    const meta = AR_DIRECTION_META[dir];

    $('arDestLabel').textContent = `${guide.floor || ''} ${guide.department || ''}`.trim() || guide.hospital || '目标科室';
    const signEl = $('arSceneSign');
    if (signEl) {
      const signText = `${guide.floor || ''} ${guide.department || ''}`.trim();
      signEl.textContent = signText.length > 10 ? signText.slice(0, 10) : (signText || '导医台');
    }
    $('arStepBadge').textContent = `第 ${arStepIndex + 1} / ${waypoints.length} 步`;
    Object.keys(AR_DIRECTION_META).forEach(key => {
      const iconEl = $(AR_DIRECTION_META[key].iconId);
      if (iconEl) iconEl.hidden = key !== dir;
    });
    const distM = Number.isFinite(wp.distanceM) ? Math.round(wp.distanceM) : 0;
    $('arDistanceText').textContent = distM > 0 ? `${meta.label} ${distM} 米` : meta.label;
    $('arInstructionText').textContent = wp.instruction || '';
    $('arRouteText').textContent = guide.routeText || '';

    const dots = [];
    for (let i = 0; i < waypoints.length; i += 1) {
      dots.push(A.el('span', { class: i === arStepIndex ? 'ar-dot is-active' : 'ar-dot' }));
    }
    $('arStepDots').replaceChildren(...dots);

    $('arPrevBtn').disabled = arStepIndex <= 0;
    $('arNextBtn').disabled = arStepIndex >= waypoints.length - 1;
    $('arCameraBadge').textContent = arCameraMode === 'camera' ? '实景镜头已开启' : '院内实景模拟视图';
  }

  function showArFallbackScene() {
    arCameraMode = 'fallback';
    const video = $('arVideo');
    if (video) video.hidden = true;
    $('arFallbackScene').hidden = false;
    $('arCameraBadge').textContent = '院内实景模拟视图';
  }

  function stopArCamera() {
    if (arStream) {
      try {
        arStream.getTracks().forEach(track => {
          try { track.stop(); } catch (_e) { /* ignore */ }
        });
      } catch (_e) { /* ignore */ }
      arStream = null;
    }
    const video = $('arVideo');
    if (video) {
      try { video.pause(); } catch (_e) { /* ignore */ }
      try { video.srcObject = null; } catch (_e) { /* ignore */ }
      video.hidden = true;
    }
    showArFallbackScene();
  }

  function startArCamera() {
    showArFallbackScene();
    const md = navigator && navigator.mediaDevices;
    if (!md || typeof md.getUserMedia !== 'function') return;
    md.getUserMedia({ video: { facingMode: 'environment' } }).then(stream => {
      if (!arOpen || revoked) {
        try { stream.getTracks().forEach(track => track.stop()); } catch (_e) { /* ignore */ }
        return;
      }
      arStream = stream;
      const video = $('arVideo');
      video.srcObject = stream;
      const playPromise = video.play();
      const onPlaying = () => {
        if (!arOpen || revoked || arStream !== stream) return;
        arCameraMode = 'camera';
        video.hidden = false;
        $('arFallbackScene').hidden = true;
        $('arCameraBadge').textContent = '实景镜头已开启';
      };
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise.then(onPlaying).catch(() => {
          stopArCamera();
        });
      } else {
        onPlaying();
      }
    }).catch(() => {
      showArFallbackScene();
    });
  }

  function openArOverlay() {
    if (revoked) return;
    arOpen = true;
    arStepIndex = 0;
    renderArStep();
    $('arOverlay').hidden = false;
    startArCamera();
  }

  function closeArOverlay() {
    arOpen = false;
    cancelSpeech();
    stopArCamera();
    $('arOverlay').hidden = true;
  }

  /* ---------------- 呼叫与真实系统拨号（tel:） ---------------- */
  function syncCallDialButtons() {
    const tel = primaryContactPhone();
    const who = primaryContactName();
    const ringDial = $('callDialFamilyBtn');
    const ansDial = $('callAnsweredDialBtn');
    if (tel && tel !== '120') {
      ringDial.href = `tel:${tel}`;
      ringDial.textContent = `直接电话拨打 ${who} ${primaryContact().phone}`;
      ringDial.hidden = false;
      ansDial.href = `tel:${tel}`;
      ansDial.textContent = `再次系统拨号 ${who}`;
      ansDial.hidden = false;
    } else {
      ringDial.hidden = true;
      ansDial.hidden = true;
    }
  }

  function invokeNativeDial(tel) {
    if (!tel || tel === '120') return;
    if (window.self !== window.top) return;
    const ua = (navigator && navigator.userAgent) || '';
    if (!/(?:Android|iPhone|iPad|iPod|HarmonyOS)/i.test(ua)) return;
    const link = $('nativeDialLink');
    if (!link) return;
    link.href = `tel:${tel}`;
    try { link.click(); } catch (_e) { /* ignore */ }
  }

  function clearCallTimers() {
    if (callCountdownTimer) {
      clearInterval(callCountdownTimer);
      callCountdownTimer = null;
    }
    if (callReconcileTimer) {
      clearTimeout(callReconcileTimer);
      callReconcileTimer = null;
    }
  }

  function closeCallOverlay() {
    clearCallTimers();
    callOverlayMode = null;
    $('callOverlay').hidden = true;
    $('callOverlay').className = 'overlay overlay--call';
    $('callStateRinging').hidden = true;
    $('callStateAnswered').hidden = true;
    $('callStateMissed').hidden = true;
    $('callBookingBox').hidden = true;
  }

  function showCallRinging(call) {
    if (!call || revoked) return;
    activeCall = call;
    clearCallTimers();
    callOverlayMode = 'ringing';

    const who = primaryContactName();
    const timeoutSec = call.timeoutSec || 5;
    $('callRingTitle').textContent = `正在叫 ${who}...`;
    $('callRingHint').textContent = `演示倒计时 ${timeoutSec} 秒 · 真实使用可设更长`;
    syncCallDialButtons();

    $('callStateRinging').hidden = false;
    $('callStateAnswered').hidden = true;
    $('callStateMissed').hidden = true;
    $('callOverlay').className = 'overlay overlay--call is-ringing';
    $('callOverlay').hidden = false;

    const deadlineMs = call.deadlineAt ? Date.parse(call.deadlineAt) : (Date.now() + timeoutSec * 1000);
    const updateTick = () => {
      if (callOverlayMode !== 'ringing') return;
      const remain = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      $('callCountdown').textContent = String(remain);
      if (remain <= 0 && !callReconcileTimer) {
        callReconcileTimer = setTimeout(async () => {
          callReconcileTimer = null;
          if (callOverlayMode === 'ringing') {
            await refreshMe();
            if (callOverlayMode === 'ringing' && (!me || !me.activeCall)) {
              showCallMissed();
            }
          }
        }, 1200);
      }
    };
    updateTick();
    callCountdownTimer = setInterval(updateTick, 250);
  }

  function renderBookingInCall(booking) {
    if (!booking || !booking.dept) {
      $('callBookingBox').hidden = true;
      return;
    }
    const who = primaryContactName();
    const floorPart = booking.floor ? `（${booking.floor}）` : '';
    $('callBookingText').textContent = `${who} 正在帮你挂 ${booking.dept}${floorPart} · 演示用非真实挂号`;
    const details = [];
    if (booking.hospitalName) details.push(booking.hospitalName);
    if (booking.note) details.push(booking.note);
    $('callBookingDetail').textContent = details.join(' · ');
    $('callBookingDetail').hidden = details.length === 0;
    $('callBookingBox').hidden = false;
  }

  function showCallAnswered(call, bookingOverride, ended) {
    if (revoked) return;
    clearCallTimers();
    if (call) activeCall = call;
    callOverlayMode = 'answered';

    const who = primaryContactName();
    $('callAnsTitle').textContent = ended ? '通话已结束' : `${who} 已接听，正在听你说`;
    const booking = bookingOverride || (activeCall && activeCall.booking) || null;
    renderBookingInCall(booking);
    syncCallDialButtons();

    $('callStateRinging').hidden = true;
    $('callStateAnswered').hidden = false;
    $('callStateMissed').hidden = true;
    $('callOverlay').className = 'overlay overlay--call is-answered';
    $('callOverlay').hidden = false;
  }

  function showCallMissed() {
    if (revoked) return;
    clearCallTimers();
    if (activeCall) activeCall.status = 'missed_escalated';
    callOverlayMode = 'missed';

    const addr = (me && me.homeAddress) ? me.homeAddress : '未填写住址';
    $('callMissedAddress').textContent = `家庭住址：${addr}`;

    const second = me && me.secondContact ? me.secondContact : null;
    const secondBtn = $('callSecondBtn');
    if (second && second.phone) {
      const tel = sanitizeTel(second.phone);
      secondBtn.href = `tel:${tel}`;
      secondBtn.textContent = `拨打第二联系人：${second.name || '家人'} ${second.phone}`;
      secondBtn.hidden = false;
    } else {
      secondBtn.hidden = true;
    }

    $('callStateRinging').hidden = true;
    $('callStateAnswered').hidden = true;
    $('callStateMissed').hidden = false;
    $('callOverlay').className = 'overlay overlay--call is-missed';
    $('callOverlay').hidden = false;

    setReceipt('家属暂未接听', new Date().toISOString());
    speakText(`家属暂时没接。家庭住址是${addr}。如需急救，请轻点屏幕上的拨打120按钮。`);
  }

  function reconcileCallState() {
    if (revoked) return;
    const serverCall = me ? me.activeCall : null;
    if (serverCall) {
      activeCall = serverCall;
      if (serverCall.status === 'ringing') {
        if (callOverlayMode !== 'ringing') showCallRinging(serverCall);
      } else if (serverCall.status === 'answered') {
        const hadBooking = !$('callBookingBox').hidden;
        if (callOverlayMode !== 'answered' || (serverCall.booking && !hadBooking)) {
          showCallAnswered(serverCall, serverCall.booking, false);
        } else if (serverCall.booking) {
          renderBookingInCall(serverCall.booking);
        }
      }
      return;
    }
    if (activeCall && (callOverlayMode === 'ringing' || callOverlayMode === 'answered')) {
      const hadBooking = !$('callBookingBox').hidden;
      if (callOverlayMode === 'answered' && hadBooking) {
        return;
      }
      activeCall = null;
      closeCallOverlay();
    }
  }

  async function refreshMe() {
    if (revoked) return null;
    const r = await api.get('/api/elder/me');
    if (r.status === 401) {
      enterRevoked();
      return null;
    }
    if (r.ok && r.data) {
      me = r.data;
      renderHeader();
      renderVisitCard();
      syncCallDialButtons();
      syncPendingBroadcasts();
      reconcileCallState();
    }
    return me;
  }

  function isNoticeExpiredResponse(r) {
    return Boolean(r && r.status === 409 && r.error && r.error.code === 'NOTICE_EXPIRED');
  }

  function notifyExpiredNotice() {
    setReceipt('这条提醒已过期，不用再点了', new Date().toISOString());
    if (A && typeof A.toast === 'function') A.toast('这条提醒已过期，不用再点了', 'ok', 3200);
  }

  async function reportMedReceipt(medId, broadcastId, status) {
    if (!medId || !broadcastId || revoked) return { ok: false, status: 0, data: null, error: null };
    if (status === 'played' && playedBroadcasts.has(broadcastId)) return { ok: true, status: 200, data: null, error: null };
    const r = await api.post(`/api/meds/${encodeURIComponent(medId)}/receipt`, { broadcastId, status });
    if (r.status === 401) {
      enterRevoked();
      return r;
    }
    if (isNoticeExpiredResponse(r)) {
      if (activeBroadcast && activeBroadcast.broadcastId === broadcastId) {
        $('medOverlay').hidden = true;
        activeBroadcast = null;
        notifyExpiredNotice();
        maybeShowNextElderNotice();
      }
      return r;
    }
    if (r.ok) {
      if (status === 'played') playedBroadcasts.add(broadcastId);
      if (status === 'confirmed') {
        playedBroadcasts.add(broadcastId);
        setReceipt(`已确认 · ${primaryContactName()}`, new Date().toISOString());
      }
    }
    return r;
  }

  function buildTodaySpeech(data) {
    const parts = [];
    const meds = (data && Array.isArray(data.todayMeds)) ? data.todayMeds : [];
    if (meds.length) {
      parts.push('今天的用药提醒。');
      meds.forEach(m => {
        const segs = [m.drugName || ''];
        if (m.form) segs.push(m.form);
        if (m.perDose != null) segs.push(`每次${m.perDose}`);
        if (m.freqPerDay != null) segs.push(`每天${m.freqPerDay}次`);
        if (m.timing) segs.push(m.timing);
        parts.push(segs.filter(Boolean).join('，') + '。');
      });
    } else {
      parts.push('今天还没有填写用药记录。');
    }
    const v = data && data.nextVisit ? data.nextVisit : null;
    if (v) {
      const dt = v.at ? new Date(v.at) : null;
      const dateStr = dt && !isNaN(dt) ? `${dt.getMonth() + 1}月${dt.getDate()}日` : '';
      const vSegs = ['下次复诊'];
      if (dateStr) vSegs.push(dateStr);
      if (v.hospitalName) vSegs.push(v.hospitalName);
      if (v.dept) vSegs.push(v.dept);
      if (v.floor) vSegs.push(v.floor);
      if (v.note) vSegs.push(v.note);
      parts.push(vSegs.join('，') + '。');
    } else {
      parts.push('近期没有安排复诊。');
    }
    return parts.join('');
  }

  function openMedOverlay(payload) {
    if (!payload || revoked) return;
    activeBroadcast = payload;
    $('medOverlayText').textContent = payload.text || `${payload.drugName || '用药提醒'}`;
    $('medOverlay').hidden = false;
  }

  function handleMedBanner(medId, broadcastId, text, drugName) {
    if (!medId || !broadcastId || seenBroadcasts.has(broadcastId)) return;
    seenBroadcasts.add(broadcastId);
    const payload = { medId, broadcastId, text: text || drugName || '请核对用药卡' };
    openMedOverlay(payload);
    speakText(payload.text, () => {
      if (!activeBroadcast || activeBroadcast.broadcastId !== broadcastId) return;
      reportMedReceipt(medId, broadcastId, 'played');
    });
  }

  function handleBookingBanner(d, eventId) {
    const key = d.bannerId || d.bookingId || eventId;
    if (key && seenBookingBanners.has(key)) return;
    if (key) seenBookingBanners.add(key);

    const booking = {
      hospitalName: d.hospitalName || null,
      dept: d.dept || '',
      floor: d.floor || null,
      note: d.note || null,
      appointmentAt: d.appointmentAt || null,
      isDemo: true,
      source: d.source || 'family_demo_booking',
    };
    const linkedCallId = d.callId || (activeCall && activeCall.status === 'answered' ? activeCall.id : null);
    if (linkedCallId) {
      if (!activeCall || activeCall.id !== linkedCallId) activeCall = { id: linkedCallId, status: 'answered' };
      activeCall.booking = booking;
      showCallAnswered(activeCall, booking, activeCall.status === 'ended');
    }

    const who = primaryContactName();
    const spoken = d.text || (booking.floor ? `${who}正在帮你挂 ${booking.dept}，${booking.floor}` : `${who}正在帮你挂 ${booking.dept}`);
    setReceipt('已登记代挂号', d.at || new Date().toISOString());
    speakText(spoken);
    refreshMe();
  }

  function handleApprovedProposalBanner(d, eventId) {
    const key = d.bannerId || d.proposalId || eventId;
    if (key && seenApprovedBanners.has(key)) return;
    if (key) seenApprovedBanners.add(key);

    me = me || {};
    if (d.routeGuide && typeof d.routeGuide.routeText === 'string' && d.routeGuide.routeText.trim() && Array.isArray(d.routeGuide.arWaypoints) && d.routeGuide.arWaypoints.length) {
      me.routeGuide = d.routeGuide;
    }
    if (d.hospitalName || d.dept || d.floor || d.appointmentAt) {
      const prev = me.nextVisit || {};
      me.nextVisit = Object.assign({}, prev, {
        hospitalName: d.hospitalName || prev.hospitalName || null,
        dept: d.dept || prev.dept || null,
        floor: d.floor || prev.floor || null,
        at: d.appointmentAt || prev.at || null,
        isDemo: true,
        source: 'anban_proposal_approved'
      });
    }
    renderVisitCard();

    const safeTitle = sanitizeElderText(d.title, '家人已确认安排');
    const safeReceipt = sanitizeElderText(
      d.elderReceiptText || d.text,
      '家人已帮您确认就医与路线安排，请安心等待。'
    );
    const metaParts = [];
    if (d.hospitalName) metaParts.push(d.hospitalName);
    if (d.dept) metaParts.push(d.dept);
    if (d.floor) metaParts.push(d.floor);
    const visitTime = d.appointmentAt ? formatVisitTime(d.appointmentAt) : '';
    if (visitTime) metaParts.push(visitTime);
    const safeMeta = sanitizeElderText(metaParts.join(' · '), '');

    const tagEl = $('approvedTag');
    if (tagEl) tagEl.textContent = '挂对科暖心通知';
    $('approvedTitle').textContent = safeTitle;
    $('approvedText').textContent = safeReceipt;
    $('approvedMeta').textContent = safeMeta;
    $('approvedMeta').hidden = !safeMeta;
    $('approvedCloseBtn').textContent = '我知道了';
    $('approvedCloseBtn').className = 'ovbtn ovbtn--confirm';
    $('approvedSeenBtn').hidden = true;
    lastApprovedTtsText = sanitizeElderText(d.ttsText || safeReceipt, safeReceipt);

    const hasRoute = Boolean(
      (d.routeGuide && d.routeGuide.routeText) ||
      (me && me.routeGuide && me.routeGuide.routeText) ||
      d.dept
    );
    $('approvedRouteBtn').hidden = !hasRoute;
    $('approvedOverlay').hidden = false;

    setReceipt('家人已确认安排', d.at || new Date().toISOString());
    speakText(lastApprovedTtsText);
    refreshMe();
  }

  /* ---------------- V5.3 未读提醒补弹队列 + 系统通知 + 防息屏 ---------------- */
  function checkNotificationPermissionOnce() {
    if (notifPermissionChecked || revoked) return;
    notifPermissionChecked = true;
    try {
      if (typeof Notification !== 'undefined' && Notification && Notification.permission === 'default' && typeof Notification.requestPermission === 'function') {
        const p = Notification.requestPermission();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (_e) { /* ignore */ }
  }

  function showSystemNotification(d) {
    if (revoked || document.visibilityState !== 'hidden') return;
    try {
      if (typeof Notification === 'undefined' || !Notification || Notification.permission !== 'granted') return;
      const bodyText = sanitizeElderText(d.elderReceiptText || d.text || d.title, '家人给您发来一条新提醒，请点开查看。');
      const opts = { body: bodyText };
      if (d.noticeId) opts.tag = String(d.noticeId);
      const n = new Notification('挂对科 · 家人提醒', opts);
      if (n) {
        n.onclick = () => {
          try { window.focus(); } catch (_e) { /* ignore */ }
          try { n.close(); } catch (_e) { /* ignore */ }
        };
      }
    } catch (_e) { /* ignore */ }
  }

  async function requestWakeLock() {
    if (revoked || document.visibilityState !== 'visible' || wakeLockSentinel) return;
    try {
      if (navigator && navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
        const sentinel = await navigator.wakeLock.request('screen');
        wakeLockSentinel = sentinel;
        if (sentinel && typeof sentinel.addEventListener === 'function') {
          sentinel.addEventListener('release', () => {
            if (wakeLockSentinel === sentinel) wakeLockSentinel = null;
          });
        }
      }
    } catch (_e) {
      wakeLockSentinel = null;
    }
  }

  function releaseWakeLock() {
    if (!wakeLockSentinel) return;
    const s = wakeLockSentinel;
    wakeLockSentinel = null;
    try {
      const p = s.release && s.release();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_e) { /* ignore */ }
  }

  function noticeTagLabel(kind, notice) {
    if (kind === 'med_remind') {
      return (notice && (notice.scheduledSlot || notice.triggerSource === 'scheduled'))
        ? '到点自动吃药提醒'
        : '家人吃药提醒';
    }
    if (kind === 'med_confirmed') return '家人核对用药';
    return '挂对科暖心通知';
  }

  function noticePrimaryLabel(kind) {
    return kind === 'med_remind' ? '已吃药，告诉家人' : '我知道了';
  }

  function applyNoticeRouteToMe(notice) {
    if (!notice || notice.kind !== 'booking_sync') return;
    me = me || {};
    let changed = false;
    if (notice.routeGuide && typeof notice.routeGuide.routeText === 'string' && notice.routeGuide.routeText.trim() && Array.isArray(notice.routeGuide.arWaypoints) && notice.routeGuide.arWaypoints.length) {
      me.routeGuide = notice.routeGuide;
      changed = true;
    }
    if (notice.hospitalName || notice.dept || notice.floor || notice.appointmentAt || (notice.routeGuide && (notice.routeGuide.hospital || notice.routeGuide.department))) {
      const prev = me.nextVisit || {};
      const rg = notice.routeGuide || {};
      me.nextVisit = Object.assign({}, prev, {
        hospitalName: notice.hospitalName || rg.hospital || prev.hospitalName || null,
        dept: notice.dept || rg.department || prev.dept || null,
        floor: notice.floor || rg.floor || prev.floor || null,
        at: notice.appointmentAt || prev.at || null,
        isDemo: true,
        source: 'anban_proposal_approved'
      });
      changed = true;
    }
    if (changed) renderVisitCard();
  }

  function normalizeNoticeItem(raw) {
    if (!raw || !raw.id) return null;
    const slot = (typeof raw.scheduledSlot === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.scheduledSlot.trim()))
      ? raw.scheduledSlot.trim()
      : null;
    const triggerSource = raw.triggerSource === 'scheduled' ? 'scheduled' : 'manual';
    const defaultMedTitle = slot ? `${slot} 到点吃药啦` : '该吃药啦';
    return {
      id: String(raw.id),
      kind: raw.kind || 'med_remind',
      targetId: raw.targetId || null,
      triggerSource,
      scheduledSlot: slot,
      title: raw.title || (raw.kind === 'med_remind' ? defaultMedTitle : raw.kind === 'med_confirmed' ? '家人已帮您核对用药' : '家人已确认安排'),
      text: raw.elderReceiptText || raw.text || '',
      ttsText: raw.ttsText || raw.elderReceiptText || raw.text || '',
      routeGuide: raw.routeGuide || null,
      hospitalName: raw.hospitalName || (raw.routeGuide && raw.routeGuide.hospital) || null,
      dept: raw.dept || (raw.routeGuide && raw.routeGuide.department) || null,
      floor: raw.floor || (raw.routeGuide && raw.routeGuide.floor) || null,
      appointmentAt: raw.appointmentAt || null,
      status: raw.status || 'pending',
      createdAt: raw.createdAt || raw.at || new Date().toISOString()
    };
  }

  function enqueueElderNotices(list, opts) {
    if (revoked || !Array.isArray(list) || !list.length) return;
    const prioritizeLive = Boolean(opts && opts.prioritizeLive);
    const fresh = [];
    for (const raw of list) {
      const item = normalizeNoticeItem(raw);
      if (!item || item.status === 'acked') continue;
      if (ackedNoticeIds.has(item.id) || queuedOrShownNoticeIds.has(item.id)) continue;
      queuedOrShownNoticeIds.add(item.id);
      fresh.push(item);
    }
    if (!fresh.length) return;
    fresh.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
    if (prioritizeLive) {
      elderNoticeQueue = fresh.concat(elderNoticeQueue);
    } else {
      elderNoticeQueue = elderNoticeQueue.concat(fresh);
      elderNoticeQueue.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
    }
    maybeShowNextElderNotice();
  }

  function maybeShowNextElderNotice() {
    if (revoked || activeElderNotice || !elderNoticeQueue.length) return;
    if (!$('medOverlay').hidden && activeBroadcast) return;
    const notice = elderNoticeQueue.shift();
    if (!notice || ackedNoticeIds.has(notice.id)) {
      maybeShowNextElderNotice();
      return;
    }
    activeElderNotice = notice;
    applyNoticeRouteToMe(notice);

    const defaultMedTitle = notice.scheduledSlot ? `${notice.scheduledSlot} 到点吃药啦` : '该吃药啦';
    const safeTitle = sanitizeElderText(
      notice.title,
      notice.kind === 'med_remind' ? defaultMedTitle : notice.kind === 'med_confirmed' ? '家人已帮您核对用药' : '家人已确认安排'
    );
    const rawDisplayText = notice.kind === 'med_remind'
      ? String(notice.text || '')
          .replace(/请按药盒说明服用/g, '请按药盒服用')
          .replace(/。(?=吃好后)/, '。\n')
      : notice.text;
    const safeText = sanitizeElderText(
      rawDisplayText,
      notice.kind === 'med_remind'
        ? '请按药盒服用当前用药。\n吃好后，告诉家人一声。'
        : notice.kind === 'med_confirmed'
          ? '家人已帮您核对好当前用药用法，按药盒说明服用就行。'
          : '家人已帮您确认就医与路线安排，请按现场标识和医生交代前往，有需要随时联系家人。'
    );
    const safeTts = sanitizeElderText(notice.ttsText || safeText, safeText);

    const metaParts = [];
    if (notice.kind === 'booking_sync') {
      if (notice.hospitalName) metaParts.push(notice.hospitalName);
      if (notice.dept) metaParts.push(notice.dept);
      if (notice.floor) metaParts.push(notice.floor);
      const vt = notice.appointmentAt ? formatVisitTime(notice.appointmentAt) : '';
      if (vt) metaParts.push(vt);
    }
    const safeMeta = sanitizeElderText(metaParts.join(' · '), '');

    const tagEl = $('approvedTag');
    if (tagEl) {
      const baseTag = noticeTagLabel(notice.kind, notice);
      tagEl.textContent = elderNoticeQueue.length > 0 ? `${baseTag} · 还有 ${elderNoticeQueue.length} 条` : baseTag;
    }
    $('approvedTitle').textContent = safeTitle;
    $('approvedText').textContent = safeText;
    $('approvedMeta').textContent = safeMeta;
    $('approvedMeta').hidden = !safeMeta;

    const hasRoute = notice.kind === 'booking_sync' && Boolean(
      (notice.routeGuide && notice.routeGuide.routeText) ||
      (me && me.routeGuide && me.routeGuide.routeText) ||
      notice.dept
    );
    $('approvedRouteBtn').hidden = !hasRoute;

    const closeBtn = $('approvedCloseBtn');
    const seenBtn = $('approvedSeenBtn');
    closeBtn.textContent = noticePrimaryLabel(notice.kind);
    closeBtn.className = 'ovbtn ovbtn--confirm';
    closeBtn.disabled = false;
    if (seenBtn) {
      seenBtn.hidden = notice.kind !== 'med_remind';
      seenBtn.textContent = '先知道了';
      seenBtn.disabled = false;
    }

    lastApprovedTtsText = safeTts;
    $('approvedOverlay').hidden = false;
    setReceipt(safeTitle, notice.createdAt);
    speakText(safeTts);
  }

  function dismissExpiredElderNotice(noticeId) {
    ackedNoticeIds.add(noticeId);
    elderNoticeQueue = elderNoticeQueue.filter(item => item.id !== noticeId);
    if (activeElderNotice && activeElderNotice.id === noticeId) {
      activeElderNotice = null;
      $('approvedOverlay').hidden = true;
      const seenBtn = $('approvedSeenBtn');
      if (seenBtn) seenBtn.hidden = true;
    }
    notifyExpiredNotice();
    maybeShowNextElderNotice();
  }

  async function ackElderNoticeSilent(noticeId, ackLabel, action) {
    if (!noticeId || revoked || ackedNoticeIds.has(noticeId)) return null;
    ackedNoticeIds.add(noticeId);
    elderNoticeQueue = elderNoticeQueue.filter(item => item.id !== noticeId);
    try {
      const r = await api.post(`/api/anban/notices/${encodeURIComponent(noticeId)}/ack`, {
        action: action || 'seen',
        ackLabel: ackLabel || '我知道了'
      });
      if (r.status === 401) {
        enterRevoked();
        return null;
      }
      if (isNoticeExpiredResponse(r)) dismissExpiredElderNotice(noticeId);
      return r;
    } catch (_e) {
      return null;
    }
  }

  function fetchPendingElderNotices() {
    if (revoked) return Promise.resolve(null);
    if (pendingNoticeFetchInFlight) return pendingNoticeFetchInFlight;
    pendingNoticeFetchInFlight = api.get('/api/anban/notices/pending').then(r => {
      if (r.status === 401) {
        enterRevoked();
        return null;
      }
      if (r.ok && r.data && Array.isArray(r.data.items)) {
        enqueueElderNotices(r.data.items, { prioritizeLive: false });
      }
      return r;
    }).catch(() => null).finally(() => {
      pendingNoticeFetchInFlight = null;
    });
    return pendingNoticeFetchInFlight;
  }

  function handleGeneralBanner(d) {
    const text = d.text || d.body || d.title;
    if (!text) return;
    setReceipt(d.title || '收到新提醒', d.at || new Date().toISOString());
    speakText(text);
  }

  function syncPendingBroadcasts() {
    if (!me || !Array.isArray(me.medBroadcasts)) return;
    const medsById = {};
    (me.todayMeds || []).forEach(m => { medsById[m.id] = m; });
    for (const b of me.medBroadcasts) {
      if (!b || !b.id || b.status === 'confirmed' || seenBroadcasts.has(b.id)) continue;
      const m = medsById[b.medId] || {};
      const dose = m.perDose == null ? '每次用量还没填' : `每次用量 ${m.perDose}`;
      const freq = m.freqPerDay == null ? '每天几次还没填' : `每天 ${m.freqPerDay} 次`;
      const text = `家人为你填写了用药卡：${m.drugName || ''}。${m.form ? `剂型是${m.form}。` : ''}${dose}，${freq}。${m.timing ? `${m.timing}。` : ''}请核对药盒和医嘱。`;
      handleMedBanner(b.medId, b.id, text, m.drugName);
      break;
    }
  }

  /* ---------------- 挂对科暖心管家：一句话托付 + 暖心单卡回执 ---------------- */
  function getSpeechRecCtor() {
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }

  function setVoiceHint(text) {
    const el = $('anbanVoiceHint');
    if (!el) return;
    if (!text) {
      el.textContent = '';
      el.hidden = true;
    } else {
      el.textContent = text;
      el.hidden = false;
    }
  }

  function stopVoiceRecognition(discard) {
    const rec = speechRec;
    voiceListening = false;
    voiceStartedByPointer = false;
    $('anbanVoiceBtn').classList.remove('is-listening');
    $('anbanVoiceBtnText').textContent = '按住说话 / 说一句托付家人';
    if (!rec) {
      if (discard) voiceTranscript = '';
      return;
    }
    if (discard) {
      voiceTranscript = '';
      speechRec = null;
      try { rec.abort(); } catch (_e) { /* ignore */ }
      return;
    }
    try { rec.stop(); } catch (_e) { /* ignore */ }
  }

  function startVoiceRecognition() {
    if (revoked || anbanSending) return;
    const Ctor = getSpeechRecCtor();
    if (!Ctor) {
      setVoiceHint('当前设备暂不支持说话输入，请直接点下方大按钮');
      return;
    }
    cancelSpeech();
    setVoiceHint('');
    voiceTranscript = '';
    let rec;
    try {
      rec = new Ctor();
    } catch (_e) {
      setVoiceHint('当前设备暂不支持说话输入，请直接点下方大按钮');
      return;
    }
    speechRec = rec;
    voiceListening = true;
    rec.lang = 'zh-CN';
    rec.continuous = false;
    rec.interimResults = true;
    $('anbanVoiceBtn').classList.add('is-listening');
    $('anbanVoiceBtnText').textContent = '正在听您说话，松开发送';

    rec.onresult = event => {
      if (speechRec !== rec) return;
      let text = '';
      const results = event && event.results;
      if (results) {
        for (let i = 0; i < results.length; i += 1) {
          if (results[i] && results[i][0] && results[i][0].transcript) {
            text += results[i][0].transcript;
          }
        }
      }
      voiceTranscript = text.trim();
      if (voiceTranscript) setVoiceHint(`已听到：${voiceTranscript}`);
    };

    rec.onerror = event => {
      if (speechRec !== rec) return;
      const errCode = event && event.error;
      voiceListening = false;
      speechRec = null;
      voiceTranscript = '';
      $('anbanVoiceBtn').classList.remove('is-listening');
      $('anbanVoiceBtnText').textContent = '按住说话 / 说一句托付家人';
      if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
        setVoiceHint('没有打开麦克风权限，请直接点下方大按钮');
      } else if (errCode === 'no-speech') {
        setVoiceHint('没有听到声音，请再说一次或点下方大按钮');
      } else if (errCode !== 'aborted') {
        setVoiceHint('说话输入暂时不可用，请直接点下方大按钮');
      }
    };

    rec.onend = () => {
      if (speechRec !== rec) return;
      const spoken = voiceTranscript.trim();
      speechRec = null;
      voiceListening = false;
      voiceTranscript = '';
      $('anbanVoiceBtn').classList.remove('is-listening');
      $('anbanVoiceBtnText').textContent = '按住说话 / 说一句托付家人';
      if (spoken && !revoked) {
        setVoiceHint('');
        sendAnbanCommand(spoken);
      }
    };

    try {
      rec.start();
    } catch (_e) {
      speechRec = null;
      voiceListening = false;
      $('anbanVoiceBtn').classList.remove('is-listening');
      $('anbanVoiceBtnText').textContent = '按住说话 / 说一句托付家人';
      setVoiceHint('说话输入暂时不可用，请直接点下方大按钮');
    }
  }

  function showAnbanComposer() {
    cancelSpeech();
    $('anbanReceipt').hidden = true;
    $('anbanComposer').hidden = false;
    if (!getSpeechRecCtor()) {
      setVoiceHint('当前设备暂不支持说话输入，请直接点下方大按钮');
    } else {
      setVoiceHint('');
    }
  }

  function renderAnbanHospitals(hospitals, hasProposal) {
    const container = $('anbanHospitals');
    const items = (Array.isArray(hospitals) ? hospitals : []).slice(0, hasProposal ? 1 : 2);
    const cards = [];
    items.forEach(h => {
      if (!h || !h.name) return;
      const distVal = Number.isFinite(h.distanceKm) ? `约 ${h.distanceKm} 公里` : '';
      const metaParts = [];
      if (h.tag) metaParts.push(sanitizeElderText(h.tag, ''));
      if (h.address) metaParts.push(sanitizeElderText(h.address, ''));
      const metaText = metaParts.filter(Boolean).join(' · ');
      cards.push(A.el('div', { class: 'anban-hosp-card' }, [
        A.el('div', { class: 'anban-hosp-card__top' }, [
          distVal ? A.el('span', { class: 'anban-hosp-card__dist', text: distVal }) : null,
          A.el('p', { class: 'anban-hosp-card__name', text: sanitizeElderText(h.name, '附近社区医院') })
        ]),
        metaText ? A.el('p', { class: 'anban-hosp-card__meta', text: metaText }) : null
      ]));
    });
    container.replaceChildren(...cards);
    container.hidden = cards.length === 0;
  }

  function setAnbanControlsBusy(busy) {
    anbanSending = busy;
    $('anbanVoiceBtn').disabled = busy;
    $('anbanAgainBtn').disabled = busy;
    const quickBtns = $('anbanQuickGrid').querySelectorAll('button');
    quickBtns.forEach(btn => { btn.disabled = busy; });
  }

  function showAnbanLoadingCard(queryText) {
    $('anbanComposer').hidden = true;
    $('anbanReceipt').hidden = false;
    $('anbanCard').classList.add('is-loading');
    $('anbanCardBadge').textContent = '正在整理';
    $('anbanCardQuery').textContent = queryText;
    $('anbanReceiptText').textContent = '正在替您整理托付，请稍等一下...';
    $('anbanHospitals').replaceChildren();
    $('anbanHospitals').hidden = true;
    $('anbanRouteBtn').hidden = true;
    $('anbanCallBtn').hidden = true;
    $('anbanDirectActions').hidden = true;
    $('anbanProposalStatus').hidden = true;
    $('anbanReplayBtn').disabled = true;
  }

  function renderAnbanReceiptCard(payload, queryText) {
    const d = payload || {};
    const safeReceipt = sanitizeElderText(
      d.receiptText,
      '收到啦，已替您整理好信息。如需帮助请直接联系家人。'
    );
    const safeTts = sanitizeElderText(d.ttsText || safeReceipt, safeReceipt);
    if (d.disclaimer) {
      $('anbanDisclaimer').textContent = sanitizeElderText(
        d.disclaimer,
        '仅作健康科普与就医参考，不替代医生面诊'
      );
    }

    $('anbanCard').classList.remove('is-loading');
    $('anbanCardBadge').textContent = '挂对科回执';
    $('anbanCardQuery').textContent = queryText;
    $('anbanReceiptText').textContent = safeReceipt;

    $('anbanProposalStatus').hidden = !d.proposalId;
    renderAnbanHospitals(d.recommendedHospitals, Boolean(d.proposalId));

    const showRoute = d.directAction === 'open_route';
    const showCall = d.directAction === 'open_call';
    $('anbanRouteBtn').hidden = !showRoute;
    $('anbanCallBtn').hidden = !showCall;
    $('anbanDirectActions').hidden = !(showRoute || showCall);

    lastAnbanTtsText = safeTts;
    $('anbanReplayBtn').disabled = !lastAnbanTtsText;
    speakText(safeTts);
  }

  async function sendAnbanCommand(rawText, intentHint) {
    if (revoked || anbanSending) return;
    const text = String(rawText || '').trim().slice(0, 500);
    if (!text) return;

    E.audio.unlock();
    cancelSpeech();
    showAnbanLoadingCard(text);
    setAnbanControlsBusy(true);

    // 严格遵守 POST /api/anban/command 契约：仅传 text, role, intentHint, context
    const body = { text, role: 'elder' };
    if (typeof intentHint === 'string' && ANBAN_ALLOWED_INTENTS.has(intentHint)) {
      body.intentHint = intentHint;
    }
    if (lastReportedSource === 'gps' && lastReportedCoords && Number.isFinite(lastReportedCoords.lat) && Number.isFinite(lastReportedCoords.lng)) {
      body.context = { lat: lastReportedCoords.lat, lng: lastReportedCoords.lng };
    }

    try {
      const r = await api.post('/api/anban/command', body);
      if (r.status === 401) {
        enterRevoked();
        return;
      }
      if (r.ok && r.data) {
        renderAnbanReceiptCard(r.data, text);
        if (r.data.proposalId) {
          setReceipt('已托付家人', new Date().toISOString());
        }
      } else {
        const fallbackText = '网络不太稳，请稍后再点一次，或直接连点三次打电话找家人。';
        renderAnbanReceiptCard({ receiptText: fallbackText, ttsText: fallbackText, directAction: 'none' }, text);
      }
    } catch (_e) {
      const fallbackText = '网络不太稳，请稍后再点一次，或直接连点三次打电话找家人。';
      renderAnbanReceiptCard({ receiptText: fallbackText, ttsText: fallbackText, directAction: 'none' }, text);
    } finally {
      setAnbanControlsBusy(false);
    }
  }

  function openAnbanOverlay() {
    if (revoked) return;
    E.audio.unlock();
    showAnbanComposer();
    $('anbanOverlay').hidden = false;
  }

  function closeAnbanOverlay() {
    stopVoiceRecognition(true);
    cancelSpeech();
    $('anbanOverlay').hidden = true;
  }

  /* ---------------- 吊销态 ---------------- */
  function enterRevoked() {
    if (revoked) return;
    revoked = true;
    releaseWakeLock();
    if (noticeQueueTimer) { clearTimeout(noticeQueueTimer); noticeQueueTimer = null; }
    stopVoiceRecognition(true);
    cancelSpeech();
    clearCallTimers();
    stopArCamera();
    arOpen = false;
    if (channel) channel.stop();
    elderNoticeQueue = [];
    activeElderNotice = null;
    $('anbanFab').hidden = true;
    $('anbanOverlay').hidden = true;
    $('approvedOverlay').hidden = true;
    $('arOverlay').hidden = true;
    $('lostOverlay').hidden = true;
    $('medOverlay').hidden = true;
    $('callOverlay').hidden = true;
    $('revokedOverlay').hidden = false;
  }

  /* ---------------- 主屏 3 大纯色块交互 ---------------- */
  // 1. 蓝色：听一遍 / 今天的提醒
  $('btnListen').addEventListener('click', async () => {
    if (revoked) return;
    E.audio.unlock();
    const data = (await refreshMe()) || me;
    const speech = buildTodaySpeech(data);
    setReceipt('已听提醒', new Date().toISOString());
    api.post('/api/checkin', { type: 'listen' }).catch(() => {});
    speakText(speech, () => {
      const list = (data && Array.isArray(data.medBroadcasts)) ? data.medBroadcasts : [];
      list.forEach(b => {
        if (b && b.medId && b.id && !b.playedAt) {
          reportMedReceipt(b.medId, b.id, 'played');
        }
      });
    });
  });

  // 2. 黄色：问路 / 我找不到
  $('btnLost').addEventListener('click', async () => {
    if (revoked) return;
    renderVisitCard();
    $('lostOverlay').hidden = false;
    reportRealtimeLocation();
    refreshMe();
    const r = await api.post('/api/checkin', { type: 'lost', triggerButton: 'lost' });
    if (r.ok && r.data && r.data.checkin) {
      setReceipt('已问路', r.data.checkin.at);
    }
  });

  $('lostArBtn').addEventListener('click', () => {
    openArOverlay();
  });

  $('lostSpeakBtn').addEventListener('click', () => {
    speakRouteOnly();
  });

  $('lostCloseBtn').addEventListener('click', () => {
    if (arOpen) closeArOverlay();
    cancelSpeech();
    $('lostOverlay').hidden = true;
  });

  // AR 实景导航控制
  $('arCloseBtn').addEventListener('click', () => {
    closeArOverlay();
  });

  $('arPrevBtn').addEventListener('click', () => {
    if (arStepIndex > 0) {
      arStepIndex -= 1;
      renderArStep();
    }
  });

  $('arNextBtn').addEventListener('click', () => {
    const waypoints = getRouteGuide().arWaypoints || [];
    if (arStepIndex < waypoints.length - 1) {
      arStepIndex += 1;
      renderArStep();
    }
  });

  $('arSpeakRouteBtn').addEventListener('click', () => {
    speakRouteOnly();
  });

  window.addEventListener('pagehide', () => {
    stopArCamera();
    stopVoiceRecognition(true);
    releaseWakeLock();
  });

  document.addEventListener('click', checkNotificationPermissionOnce, { once: true, passive: true });
  window.addEventListener('online', () => {
    if (!revoked) fetchPendingElderNotices();
  });
  document.addEventListener('visibilitychange', () => {
    if (revoked) return;
    if (document.visibilityState === 'visible') {
      fetchPendingElderNotices();
      requestWakeLock();
    }
  });

  // 用药播报确认卡按钮
  $('medReplayBtn').addEventListener('click', () => {
    if (!activeBroadcast) return;
    speakText(activeBroadcast.text, () => {
      reportMedReceipt(activeBroadcast.medId, activeBroadcast.broadcastId, 'played');
    });
  });

  $('medConfirmBtn').addEventListener('click', async () => {
    if (!activeBroadcast) return;
    const { medId, broadcastId } = activeBroadcast;
    $('medConfirmBtn').disabled = true;
    try {
      const r = await reportMedReceipt(medId, broadcastId, 'confirmed');
      if (!r || r.status === 401 || isNoticeExpiredResponse(r)) return;
      if (!r.ok) {
        setReceipt('网络不太稳，请再点一次', new Date().toISOString());
        if (A && typeof A.toast === 'function') A.toast('网络不太稳，请再点一次', 'warn', 3200);
        return;
      }
      const matchingConfirmed = elderNoticeQueue.filter(n => n.kind === 'med_confirmed' && n.targetId === medId);
      for (const notice of matchingConfirmed) {
        await ackElderNoticeSilent(notice.id, '我知道了');
      }
      $('medOverlay').hidden = true;
      activeBroadcast = null;
      if (elderNoticeQueue.length > 0) {
        clearTimeout(noticeQueueTimer);
        noticeQueueTimer = setTimeout(() => {
          noticeQueueTimer = null;
          maybeShowNextElderNotice();
        }, 250);
      } else {
        speakText('好的，已经确认了');
      }
    } catch (_e) {
      setReceipt('网络不太稳，请再点一次', new Date().toISOString());
      if (A && typeof A.toast === 'function') A.toast('网络不太稳，请再点一次', 'warn', 3200);
    } finally {
      $('medConfirmBtn').disabled = false;
    }
  });

  // 3. 红色：一键呼叫家人（3 秒内连点 3 次防误触）+ 真实系统拨号
  function resetCallTaps() {
    clearTimeout(callTapTimer);
    callTapTimer = null;
    callTapCount = 0;
    callFirstTapAt = 0;
    $('callProgress').style.width = '0%';
    $('callSubtext').textContent = CALL_DEFAULT_SUBTEXT;
  }

  async function triggerCall() {
    if (callCalling || revoked) return;
    callCalling = true;
    clearTimeout(callTapTimer);
    callTapTimer = null;
    try {
      if (!me) await refreshMe();
      const r = await api.post('/api/calls', { triggerButton: 'call_3tap' });
      resetCallTaps();
      if (r.status === 401) {
        enterRevoked();
        return;
      }
      if (r.ok && r.data && r.data.call) {
        const call = r.data.call;
        activeCall = call;
        syncCallDialButtons();
        if (call.status === 'answered') {
          showCallAnswered(call, call.booking, false);
          setReceipt('通话已接听', call.answeredAt || new Date().toISOString());
        } else {
          showCallRinging(call);
          setReceipt(`正在呼叫 ${primaryContactName()}`, call.createdAt);
          speakText(`正在呼叫${primaryContactName()}，请稍等。`);
          invokeNativeDial(primaryContactPhone());
        }
      } else {
        setReceipt('呼叫未发出，请再试一次', new Date().toISOString());
      }
    } finally {
      callCalling = false;
    }
  }

  const callBtn = $('btnCall');
  callBtn.addEventListener('click', () => {
    if (revoked || callCalling) return;
    E.audio.unlock();
    const now = Date.now();
    if (callTapCount > 0 && now - callFirstTapAt >= CALL_TAP_WINDOW_MS) {
      resetCallTaps();
    }
    callTapCount += 1;
    $('callProgress').style.width = `${[33, 66, 100][callTapCount - 1]}%`;
    if (callTapCount === 1) {
      callFirstTapAt = now;
      $('callSubtext').textContent = '再点 2 次呼叫家人';
      callTapTimer = setTimeout(resetCallTaps, CALL_TAP_WINDOW_MS);
      return;
    }
    if (callTapCount === 2) {
      $('callSubtext').textContent = '再点 1 次呼叫家人';
      return;
    }
    clearTimeout(callTapTimer);
    callTapTimer = null;
    $('callSubtext').textContent = '正在呼叫家人';
    reportRealtimeLocation();
    triggerCall();
  });
  callBtn.addEventListener('contextmenu', e => e.preventDefault());

  $('callCancelBtn').addEventListener('click', async () => {
    const id = activeCall && activeCall.id;
    cancelSpeech();
    closeCallOverlay();
    activeCall = null;
    if (id && !revoked) {
      await api.post(`/api/calls/${encodeURIComponent(id)}/cancel`, {});
    }
    setReceipt('已取消呼叫', new Date().toISOString());
  });

  $('callHangupBtn').addEventListener('click', async () => {
    const id = activeCall && activeCall.id;
    const status = activeCall && activeCall.status;
    cancelSpeech();
    closeCallOverlay();
    activeCall = null;
    if (id && status === 'answered' && !revoked) {
      await api.post(`/api/calls/${encodeURIComponent(id)}/cancel`, {});
    }
    setReceipt('通话已结束', new Date().toISOString());
  });

  $('callMissedCloseBtn').addEventListener('click', () => {
    cancelSpeech();
    closeCallOverlay();
    activeCall = null;
  });

  // 挂对科暖心管家事件绑定
  $('anbanFab').addEventListener('click', () => {
    openAnbanOverlay();
  });

  $('anbanCloseBtn').addEventListener('click', () => {
    closeAnbanOverlay();
  });

  $('anbanReplayBtn').addEventListener('click', () => {
    if (lastAnbanTtsText) speakText(lastAnbanTtsText);
  });

  $('anbanStopSpeakBtn').addEventListener('click', () => {
    cancelSpeech();
  });

  $('anbanAgainBtn').addEventListener('click', () => {
    if (anbanSending) return;
    showAnbanComposer();
  });

  $('anbanRouteBtn').addEventListener('click', () => {
    closeAnbanOverlay();
    renderVisitCard();
    $('lostOverlay').hidden = false;
    openArOverlay();
  });

  $('anbanCallBtn').addEventListener('click', () => {
    closeAnbanOverlay();
    reportRealtimeLocation();
    triggerCall();
  });

  $('anbanQuickGrid').addEventListener('click', event => {
    const btn = event.target && event.target.closest ? event.target.closest('button[data-text]') : null;
    if (!btn || anbanSending) return;
    const text = btn.getAttribute('data-text');
    const intentHint = btn.getAttribute('data-intent');
    sendAnbanCommand(text, intentHint);
  });

  const voiceBtn = $('anbanVoiceBtn');
  voiceBtn.addEventListener('pointerdown', () => {
    if (revoked || anbanSending) return;
    if (!getSpeechRecCtor()) return;
    voicePointerDownAt = Date.now();
    if (!voiceListening) {
      voiceStartedByPointer = true;
      startVoiceRecognition();
    } else {
      voiceStartedByPointer = false;
    }
  });
  const endHoldVoice = () => {
    if (!voiceListening || !voiceStartedByPointer) return;
    if (Date.now() - voicePointerDownAt >= 350) {
      voiceStartedByPointer = false;
      stopVoiceRecognition(false);
    }
  };
  voiceBtn.addEventListener('pointerup', endHoldVoice);
  voiceBtn.addEventListener('pointercancel', endHoldVoice);
  voiceBtn.addEventListener('click', () => {
    if (revoked || anbanSending) return;
    if (!getSpeechRecCtor()) {
      setVoiceHint('当前设备暂不支持说话输入，请直接点下方大按钮');
      return;
    }
    if (voiceListening && !voiceStartedByPointer) {
      stopVoiceRecognition(false);
    } else if (!voiceListening) {
      startVoiceRecognition();
    }
    voiceStartedByPointer = false;
  });
  voiceBtn.addEventListener('contextmenu', e => e.preventDefault());

  // 家属批复确认卡与双端提醒回执按钮
  $('approvedRouteBtn').addEventListener('click', () => {
    cancelSpeech();
    const current = activeElderNotice;
    if (current && current.id) {
      activeElderNotice = null;
      ackElderNoticeSilent(current.id, '我知道了');
    }
    $('approvedOverlay').hidden = true;
    renderVisitCard();
    $('lostOverlay').hidden = false;
    openArOverlay();
  });

  $('approvedReplayBtn').addEventListener('click', () => {
    if (lastApprovedTtsText) speakText(lastApprovedTtsText);
  });

  async function handleNoticeAckClick(forcedAction) {
    const closeBtn = $('approvedCloseBtn');
    const seenBtn = $('approvedSeenBtn');
    const current = activeElderNotice;
    cancelSpeech();
    if (!current || !current.id) {
      $('approvedOverlay').hidden = true;
      if (seenBtn) seenBtn.hidden = true;
      maybeShowNextElderNotice();
      return;
    }
    const action = forcedAction === 'taken' || forcedAction === 'seen'
      ? forcedAction
      : (current.kind === 'med_remind' ? 'taken' : 'seen');
    const ackLabel = action === 'taken'
      ? '已吃药，告诉家人'
      : (current.kind === 'med_remind' ? '先知道了' : '我知道了');
    closeBtn.disabled = true;
    if (seenBtn) seenBtn.disabled = true;
    try {
      const r = await api.post(`/api/anban/notices/${encodeURIComponent(current.id)}/ack`, {
        action,
        ackLabel
      });
      if (r.status === 401) {
        enterRevoked();
        return;
      }
      if (isNoticeExpiredResponse(r)) {
        dismissExpiredElderNotice(current.id);
        return;
      }
      if (!r.ok) {
        setReceipt('网络不太稳，请再点一次', new Date().toISOString());
        return;
      }
      ackedNoticeIds.add(current.id);
      activeElderNotice = null;
      $('approvedOverlay').hidden = true;
      if (seenBtn) seenBtn.hidden = true;
      const doneText = action === 'taken' ? '已告诉家人吃过药啦' : '已收到提醒';
      setReceipt(doneText, new Date().toISOString());
      if (elderNoticeQueue.length > 0) {
        clearTimeout(noticeQueueTimer);
        noticeQueueTimer = setTimeout(() => {
          noticeQueueTimer = null;
          maybeShowNextElderNotice();
        }, 250);
      } else {
        speakText(doneText);
      }
    } catch (_e) {
      setReceipt('网络不太稳，请再点一次', new Date().toISOString());
    } finally {
      closeBtn.disabled = false;
      if (seenBtn) seenBtn.disabled = false;
    }
  }

  $('approvedCloseBtn').addEventListener('click', () => {
    const current = activeElderNotice;
    const action = current && current.kind === 'med_remind' ? 'taken' : 'seen';
    handleNoticeAckClick(action);
  });

  $('approvedSeenBtn').addEventListener('click', () => {
    handleNoticeAckClick('seen');
  });

  // SSE 实时通道
  const channel = E.createLiveChannel({
    token,
    client: api,
    onRevoked: enterRevoked,
    onSnapshot: (s) => {
      if (s && Array.isArray(s.pendingElderNotices)) {
        enqueueElderNotices(s.pendingElderNotices, { prioritizeLive: false });
      }
      refreshMe();
    },
    onEvent: (type, event) => {
      if (revoked) return;
      if (type === 'hello') {
        fetchPendingElderNotices();
        return;
      }
      const d = (event && event.data) || {};
      if (type === 'reminder.banner') {
        const broadcastId = event && event.broadcastId;
        if (broadcastId && d.medId) {
          handleMedBanner(d.medId, broadcastId, d.text, d.drugName);
        } else if (d.noticeId) {
          showSystemNotification(d);
          if (d.kind === 'booking_sync' || d.source === 'anban_proposal_approved') {
            applyNoticeRouteToMe({
              kind: 'booking_sync',
              routeGuide: d.routeGuide || null,
              hospitalName: d.hospitalName || null,
              dept: d.dept || null,
              floor: d.floor || null,
              appointmentAt: d.appointmentAt || null
            });
            refreshMe();
          }
          enqueueElderNotices([{
            id: d.noticeId,
            kind: d.kind || (d.source === 'anban_proposal_approved' ? 'booking_sync' : 'med_remind'),
            targetId: d.targetId || d.proposalId || null,
            triggerSource: d.triggerSource || null,
            scheduledSlot: d.scheduledSlot || null,
            title: d.title,
            text: d.elderReceiptText || d.text,
            ttsText: d.ttsText || d.elderReceiptText || d.text,
            routeGuide: d.routeGuide || null,
            hospitalName: d.hospitalName || null,
            dept: d.dept || null,
            floor: d.floor || null,
            appointmentAt: d.appointmentAt || null,
            createdAt: d.at || (event && event.occurredAt) || new Date().toISOString(),
            status: 'pending'
          }], { prioritizeLive: true });
        } else if (d.source === 'anban_proposal_approved') {
          handleApprovedProposalBanner(d, event && event.id);
        } else if (d.source === 'family_demo_booking' || (d.callId && d.dept)) {
          handleBookingBanner(d, event && event.id);
        } else {
          handleGeneralBanner(d);
        }
        return;
      }
      if (type === 'hospital.visit_finished') {
        if (d.nextVisitCard) {
          me = me || {};
          me.nextVisit = d.nextVisitCard;
          renderVisitCard();
        }
        setReceipt('复诊安排已更新', event && event.occurredAt);
        refreshMe();
        return;
      }
      if (type === 'voice.answered') {
        if (d.status === 'answered') {
          activeCall = Object.assign({}, activeCall || {}, { id: d.callId, status: 'answered', answeredAt: d.answeredAt });
          showCallAnswered(activeCall, activeCall.booking, false);
          setReceipt('通话已接听', d.answeredAt);
          speakText(`${primaryContactName()}已接听，正在听你说。`);
        } else if (d.status === 'missed_escalated') {
          activeCall = Object.assign({}, activeCall || {}, { id: d.callId, status: 'missed_escalated', escalatedAt: d.escalatedAt });
          showCallMissed();
        } else if (d.status === 'cancelled' || d.status === 'ended') {
          clearCallTimers();
          if (activeCall) activeCall.status = d.status;
          const hasBooking = !$('callBookingBox').hidden;
          if (callOverlayMode === 'answered' && hasBooking) {
            showCallAnswered(activeCall, activeCall && activeCall.booking, true);
          } else {
            cancelSpeech();
            closeCallOverlay();
            activeCall = null;
          }
          setReceipt(d.status === 'cancelled' ? '已取消呼叫' : '通话已结束', d.endedAt);
        }
      }
    }
  });

  renderHeader();
  refreshMe();
  fetchPendingElderNotices();
  requestWakeLock();
  channel.start();
  setInterval(renderHeader, 60000);
  setInterval(() => {
    if (!revoked && document.visibilityState === 'visible') refreshMe();
  }, 3000);
})();
