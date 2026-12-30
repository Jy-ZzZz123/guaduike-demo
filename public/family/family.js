/*
 * public/family/family.js — 挂对科 家属端 PWA 主链（Step B1 / D2–D5）
 * 数据源：GET /api/today（首屏唯一聚合）、GET /api/logs（四类事实）、POST /api/meds、POST /api/checkin、
 *         POST /api/family/profile、POST /api/todos/:id/remind|ack，SSE todo.updated 触发重读。
 * 铁律：相对路径；只用 textContent 渲染；unknown / pending 两态不出现任何天数；不做医疗判断。
 */
(function () {
  'use strict';

  var E = window.ElderLink, A = E.api, el = A.el, D = window.ElderLinkDrugs;
  var $ = function (id) { return document.getElementById(id); };
  var token = A.resolveToken('family', 'demo-member-admin');
  var api = A.createClient(function () { return token; });
  var CACHE_KEY = 'elderlink.family.today.v1';
  var A4_KEY = 'elderlink.family.a4notes.v1';
  var TZ = 'Asia/Shanghai';

  var S = {
    today: null, todayAt: null, fromCache: false, online: true,
    logs: [], logsLoaded: false, logFilter: 'all',
    todos: [], visits: [], exams: [],
    latestLocation: null, recommendedHospitals: [], customHospitals: [], routeGuide: null,
    anbanProposals: [], anbanMemorySummary: null,
    recentElderNotices: [], latestMedNotices: {}, elderOnline: false, remindThrottleUntil: {},
    globalEmergency: null,
    unreadElderProposal: false, highlightProposalIds: {},
    sse: 'idle', revoked: false, tab: 'today', tabScrollY: {}, evidenceOpen: false,
    onboardOpen: null, onboardDraft: { name: '', phone: '', drugName: '' },
    examDraft: null,
    call: null, bookingDone: null,
    meLogsExpanded: false
  };
  var sosTimer = null, examRetryTimer = null, callTickTimer = null, noticeTimeoutTimer = null, emergTickTimer = null;
  var flippedWarnIds = {};
  var highlightTimers = {};
  var NOTICE_STATE_RANK = { sent: 0, delivered: 1, seen: 2, taken: 3 };
  var CAMPUSES = ['演示医院（无锡新吴示范院区）', '演示医院（东院区）', '新吴区社区卫生服务中心（演示）'];
  var DEPT_REF = [
    { dept: '心内科', floor: '3楼', note: '坐 3 号电梯上 3 楼，出电梯右转到心内科分诊台' },
    { dept: '内分泌科', floor: '4楼', note: '坐 3 号电梯上 4 楼，内分泌科在走廊左侧' },
    { dept: '神经内科', floor: '4楼', note: '坐 2 号电梯上 4 楼，出电梯直走 20 米' },
    { dept: '呼吸内科', floor: '2楼', note: '门诊大厅扶梯上 2 楼，呼吸内科分诊台' },
    { dept: '骨科', floor: '2楼', note: '一楼取号后乘无障碍电梯到 2 楼骨科' },
    { dept: '消化内科', floor: '3楼', note: '坐 2 号电梯上 3 楼，消化内科在西侧' },
    { dept: '全科医学', floor: '1楼', note: '门诊大厅一层东侧全科医学门诊，无需上楼' },
    { dept: '眼科', floor: '5楼', note: '坐 1 号电梯上 5 楼，出电梯左转到眼科' }
  ];

  /* ---------- 常量 ---------- */
  var LEVEL = {
    green: { label: '绿色', word: '挺好', mark: '●' },
    yellow: { label: '黄色', word: '要留意', mark: '▲' },
    red: { label: '红色', word: '现在看', mark: '■' }
  };
  var KIND = {
    press: { label: '她按了' }, fill: { label: '家属填了' },
    clock: { label: '时间到了' }, calc: { label: '算出来了' }
  };
  var PRESS = { ok: '报平安', help: '帮帮我', emergency: '紧急联系', arrived: '到了', lost: '找不到路' };
  var RECEIPT = { sent: '已发送', played: '已播报', confirmed: '老人已确认' };
  var SOURCE = { family: '家属填写', elder_confirmed: '老人已确认', hospital: '医院推送' };
  var TODO_SOURCE = { elder: '她发起的', hospital: '医院同步', system: '系统安排', family: '家人添加', agent: '系统安排' };
  var VISIT_STATUS = { planned: '已预约，待就诊', checked_in: '已到院签到', in_exam: '正在检查', finished: '本次就诊已结束' };
  var FIELD = {
    drugName: '药名', form: '剂型', perDose: '每次用量', freqPerDay: '一天几次', timing: '服用时点',
    boxCount: '盒数', perBox: '每盒数量', startDate: '开始日期', source: '来源', status: '状态',
    confirmedAt: '确认时间', copiedFromId: '复刻来源'
  };
  var COMMON = ['氨氯地平片', '二甲双胍片', '阿托伐他汀钙片', '阿司匹林肠溶片', '厄贝沙坦片', '硝苯地平控释片', '瑞舒伐他汀钙片', '美托洛尔缓释片'];

  /* ---------- 工具 ---------- */
  var arr = function (v) { return Array.isArray(v) ? v : []; };
  var fmtParts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var fmtWeek = new Intl.DateTimeFormat('zh-CN', { timeZone: TZ, weekday: 'short' });
  function parts(iso) {
    var d = new Date(iso);
    if (!iso || isNaN(d)) return null;
    var o = {};
    fmtParts.formatToParts(d).forEach(function (p) { o[p.type] = p.value; });
    if (o.hour === '24') o.hour = '00';
    return o;
  }
  function ymdOf(iso) { var p = parts(iso); return p ? p.year + '-' + p.month + '-' + p.day : ''; }
  function todayYmd() { return ymdOf(new Date().toISOString()); }
  function ymdUTC(ymd) { var a = ymd.split('-'); return Date.UTC(+a[0], +a[1] - 1, +a[2]); }
  function dayDiff(a, b) { return Math.round((ymdUTC(a) - ymdUTC(b)) / 86400000); }
  function addDays(ymd, n) { return new Date(ymdUTC(ymd) + n * 86400000).toISOString().slice(0, 10); }
  function md(ymd) { if (!ymd) return ''; var a = ymd.split('-'); return (+a[1]) + '月' + (+a[2]) + '日'; }
  function when(iso) {
    var p = parts(iso);
    if (!p) return '';
    var diff = dayDiff(p.year + '-' + p.month + '-' + p.day, todayYmd());
    var label = diff === 0 ? '今天' : diff === -1 ? '昨天' : diff === 1 ? '明天' : diff === 2 ? '后天' : (+p.month) + '月' + (+p.day) + '日';
    return label + ' ' + p.hour + ':' + p.minute;
  }
  function whenLong(iso) {
    var p = parts(iso);
    if (!p) return '';
    return (+p.month) + '月' + (+p.day) + '日 ' + fmtWeek.format(new Date(iso)) + ' ' + p.hour + ':' + p.minute;
  }
  function hhmm(iso) {
    var p = parts(iso || new Date().toISOString());
    return p ? p.hour + ':' + p.minute : '';
  }
  function isSyncDown() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    return !S.online || S.sse === 'offline' || S.sse === 'reconnecting';
  }
  function dayLabel(iso) {
    var y = ymdOf(iso), diff = dayDiff(y, todayYmd());
    return diff === 0 ? '今天' : diff === -1 ? '昨天' : md(y);
  }
  function headlineText(h) {
    return String(h || '').replace(/\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})/g, function (iso) { return when(iso); });
  }
  function unitOf(form) {
    if (!form) return '';
    if (/粒|胶囊|丸/.test(form)) return '粒';
    if (/片/.test(form)) return '片';
    if (/袋/.test(form)) return '袋';
    if (/支/.test(form)) return '支';
    if (/ml|毫升/i.test(form)) return 'ml';
    return '';
  }
  function doseText(n) { return n === 0.5 ? '半' : String(n); }
  function humanUse(m) {
    var u = unitOf(m.form);
    return [
      m.perDose != null ? '每次 ' + doseText(m.perDose) + (u ? ' ' + u : '') : '每次用量未填',
      m.freqPerDay != null ? '一天 ' + m.freqPerDay + ' 次' : '一天几次未填',
      m.timing || '时点未填'
    ].join(' · ');
  }
  function sayCard(m) {
    if (m.perDose == null || m.freqPerDay == null || !m.timing) return humanUse(m);
    var u = unitOf(m.form) || '份';
    return '一天 ' + m.freqPerDay + ' 次，每次 ' + doseText(m.perDose) + ' ' + u + '，' + m.timing + '吃。';
  }
  function stockText(m) {
    var u = unitOf(m.form) || '片';
    return m.boxCount != null && m.perBox != null ? m.boxCount + ' 盒，每盒 ' + m.perBox + ' ' + u : '数量未填';
  }
  function drugInfo(name) {
    if (!name || !D) return null;
    var exact = D.find(name);
    if (exact) return exact;
    for (var i = 0; i < D.list.length; i++) if (name.indexOf(D.list[i].name.replace(/片|胶囊|丸$/, '')) === 0) return D.list[i];
    return null;
  }
  function memberName(id) {
    if (!id) return '家人';
    if (/^eld/.test(id)) return '她（老人端）';
    var m = arr(S.today && S.today.members).filter(function (x) { return x.id === id; })[0];
    return m ? m.name : '家人';
  }
  function same(a, b) { return a === b; }
  function isElderCall(c) { return !!(c && !c.templateId && c.source !== 'agent_voice'); }

  /* ---------- DOM 小件 ---------- */
  function act(label, fn, cls, attrs) {
    var b = el('button', Object.assign({ type: 'button', class: 'btn ' + (cls || '') }, attrs || {}), label);
    b.addEventListener('click', function () {
      if (b.disabled || S.revoked) return;
      b.disabled = true;
      Promise.resolve().then(function () { return fn(b); }).catch(function (e) {
        A.toast((e && e.message) || '操作没有完成，请再试一次', 'error');
      }).then(function () { b.disabled = false; });
    });
    return b;
  }
  function kindBadge(kind) {
    var k = KIND[kind] || { label: '记录' };
    return el('span', { class: 'kind kind--' + kind, text: k.label });
  }
  function empty(text) { return el('p', { class: 'empty', text: text }); }
  var ICON_GO = function () { return el('span', { class: 'chev', 'aria-hidden': 'true', text: '›' }); };
  var ICON_TEL = function () { return el('span', { 'aria-hidden': 'true', text: '☎' }); };

  /* ---------- 网络 ---------- */
  function setOnline(ok) {
    S.online = ok;
    renderBar();
    if (window.FamilyRadarPanels && window.FamilyRadarPanels.renderAnbanHub) {
      window.FamilyRadarPanels.renderAnbanHub();
    }
  }
  function readCache() {
    try { var c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); return c && c.data ? c : null; } catch (_e) { return null; }
  }
  function writeCache() {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: S.todayAt, data: S.today })); } catch (_e) { /* 存储满或隐私模式忽略 */ }
  }
  async function post(path, body) {
    var r = await api.post(path, body);
    if (r.status === 401) { revoke(r.error); return r; }
    if (!r.ok) {
      if (r.status === 0) setOnline(false);
      A.toast(r.status === 0 ? '数据暂时没连上，稍后再试' : (r.error && r.error.message) || '没有保存成功，请再试一次', 'error');
    }
    return r;
  }
  async function patch(path, body) {
    var r = await api.patch(path, body);
    if (r.status === 401) { revoke(r.error); return r; }
    if (!r.ok) {
      if (r.status === 0) setOnline(false);
      A.toast(r.status === 0 ? '数据暂时没连上，稍后再试' : (r.error && r.error.message) || '没有保存成功，请再试一次', 'error');
    }
    return r;
  }
  async function loadToday() {
    if (S.revoked) return;
    var r = await api.get('/api/today');
    if (r.ok) {
      S.today = r.data; S.todayAt = new Date().toISOString(); S.fromCache = false;
      if (r.data.latestLocation) S.latestLocation = r.data.latestLocation;
      if (Array.isArray(r.data.recommendedHospitals)) S.recommendedHospitals = r.data.recommendedHospitals;
      if (Array.isArray(r.data.customHospitals)) S.customHospitals = r.data.customHospitals;
      if (r.data.routeGuide) S.routeGuide = r.data.routeGuide;
      if (Array.isArray(r.data.anbanProposals)) S.anbanProposals = r.data.anbanProposals;
      if (r.data.anbanMemorySummary) S.anbanMemorySummary = r.data.anbanMemorySummary;
      if (Array.isArray(r.data.recentElderNotices)) S.recentElderNotices = r.data.recentElderNotices;
      if (r.data.latestMedNotices && typeof r.data.latestMedNotices === 'object') S.latestMedNotices = r.data.latestMedNotices;
      if (Object.prototype.hasOwnProperty.call(r.data, 'globalEmergency')) S.globalEmergency = r.data.globalEmergency || null;
      if (typeof r.data.elderOnline === 'boolean') S.elderOnline = r.data.elderOnline;
      syncCallFromToday();
      if (window.FamilyAgentDrawer) {
        window.FamilyAgentDrawer.onToday(S.today);
        window.FamilyAgentDrawer.onProposals(S.anbanProposals);
      }
      if (window.FamilyAiAssistant) window.FamilyAiAssistant.onToday(S.today);
      writeCache(); setOnline(true);
    } else if (r.status === 401) {
      revoke(r.error); return;
    } else {
      if (!S.today) {
        var c = readCache();
        if (c) { S.today = c.data; S.todayAt = c.at; S.fromCache = true; }
      } else S.fromCache = true;
      setOnline(false);
    }
    render();
  }
  async function loadProposals() {
    if (S.revoked) return;
    var r = await api.get('/api/anban/proposals');
    if (r.status === 401) { revoke(r.error); return; }
    if (!r.ok || !r.data) return;
    if (Array.isArray(r.data.proposals)) {
      S.anbanProposals = r.data.proposals;
      if (S.today) S.today.anbanProposals = r.data.proposals;
    }
    if (r.data.memorySummary) {
      S.anbanMemorySummary = r.data.memorySummary;
      if (S.today) S.today.anbanMemorySummary = r.data.memorySummary;
    }
    if (r.data.routeGuide) {
      S.routeGuide = r.data.routeGuide;
      if (S.today) S.today.routeGuide = r.data.routeGuide;
    }
    if (r.data.engineStatus && S.today) {
      S.today.aiEngine = r.data.engineStatus;
      if (window.FamilyAgentDrawer) window.FamilyAgentDrawer.onToday(S.today);
      if (window.FamilyAiAssistant) window.FamilyAiAssistant.onToday(S.today);
    }
    if (window.FamilyAgentDrawer) window.FamilyAgentDrawer.onProposals(S.anbanProposals);
    if (window.FamilyRadarPanels && window.FamilyRadarPanels.renderAnbanHub) {
      window.FamilyRadarPanels.renderAnbanHub();
    }
  }
  function renderTabBadges() {
    var dot = $('tabTodayDot');
    if (dot) dot.hidden = !S.unreadElderProposal;
  }
  function markProposalHighlight(proposalId) {
    if (!proposalId) return;
    S.highlightProposalIds[proposalId] = true;
    if (highlightTimers[proposalId]) clearTimeout(highlightTimers[proposalId]);
    highlightTimers[proposalId] = setTimeout(function () {
      delete S.highlightProposalIds[proposalId];
      delete highlightTimers[proposalId];
      if (window.FamilyRadarPanels && window.FamilyRadarPanels.renderAnbanHub) {
        window.FamilyRadarPanels.renderAnbanHub();
      }
    }, 4500);
  }
  async function loadLogs() {
    if (S.revoked) return;
    var r = await api.get('/api/logs');
    if (r.ok) { S.logs = arr(r.data && r.data.items); S.logsLoaded = true; }
    if (window.FamilyAgentDrawer) window.FamilyAgentDrawer.onLogs(S.logs, S.logsLoaded);
    if ($('meSyncLogBox')) renderMeSyncLogs();
  }
  var refreshTimer = null;
  function refreshSoon() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () { loadToday(); loadLogs(); channel.refresh(); }, 180);
  }
  function applyMed(med) {
    if (!S.today || !med) return;
    var list = arr(S.today.meds).slice(), i = -1;
    list.forEach(function (m, k) { if (m.id === med.id) i = k; });
    if (i >= 0) list[i] = med; else list.push(med);
    S.today.meds = list;
    writeCache(); render();
  }
  function noticeRank(n) {
    if (!n) return -1;
    if (n.receiptState && NOTICE_STATE_RANK[n.receiptState] != null) return NOTICE_STATE_RANK[n.receiptState];
    if (n.status === 'acked') return n.ackAction === 'seen' ? 2 : 3;
    if (n.deliveredAt) return 1;
    return 0;
  }
  function mergeNoticeMonotonic(prev, next) {
    if (!prev) return Object.assign({}, next);
    var pRank = noticeRank(prev);
    var nRank = noticeRank(next);
    var merged = Object.assign({}, prev, next);
    if (pRank > nRank) {
      merged.status = prev.status;
      merged.receiptState = prev.receiptState;
      merged.ackAction = prev.ackAction;
      merged.ackedAt = prev.ackedAt;
      merged.ackLabel = prev.ackLabel;
    }
    merged.deliveredAt = prev.deliveredAt || next.deliveredAt || null;
    merged.seenAt = prev.seenAt || next.seenAt || null;
    merged.takenAt = prev.takenAt || next.takenAt || null;
    merged.createdAt = prev.createdAt || next.createdAt;
    return merged;
  }
  function rebuildLatestMedNotices() {
    var map = {};
    arr(S.recentElderNotices).forEach(function (n) {
      if (!n || n.kind !== 'med_remind') return;
      var k = n.targetId || (n.drugName ? 'drug:' + n.drugName : n.id);
      var prev = map[k];
      if (!prev) { map[k] = n; return; }
      var pc = Date.parse(prev.createdAt || 0);
      var cc = Date.parse(n.createdAt || 0);
      if (cc > pc || (cc === pc && noticeRank(n) > noticeRank(prev))) {
        map[k] = n;
      }
    });
    S.latestMedNotices = map;
    if (S.today) S.today.latestMedNotices = map;
  }
  function upsertElderNotice(notice, elderOnline) {
    if (typeof elderOnline === 'boolean') {
      S.elderOnline = elderOnline;
      if (S.today) S.today.elderOnline = elderOnline;
    }
    if (notice && notice.id) {
      var list = arr(S.recentElderNotices).slice();
      var idx = -1;
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === notice.id) { idx = i; break; }
      }
      if (idx >= 0) list[idx] = mergeNoticeMonotonic(list[idx], notice);
      else list.unshift(notice);
      list.sort(function (a, b) { return Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0); });
      S.recentElderNotices = list.slice(0, 40);
      if (S.today) S.today.recentElderNotices = S.recentElderNotices;
      rebuildLatestMedNotices();
    }
    if (window.FamilyRadarPanels) {
      if (window.FamilyRadarPanels.renderAnbanHub) window.FamilyRadarPanels.renderAnbanHub();
      if (window.FamilyRadarPanels.renderMedListsOnly) window.FamilyRadarPanels.renderMedListsOnly();
    }
  }
  async function sendMedNotice(kind, med, options) {
    options = options || {};
    if (!med || !med.id || S.revoked) return null;
    if (kind === 'med_remind') {
      if ((S.remindThrottleUntil[med.id] || 0) > Date.now()) return null;
      S.remindThrottleUntil[med.id] = Date.now() + 3000;
      if (window.FamilyRadarPanels && window.FamilyRadarPanels.renderMedListsOnly) {
        window.FamilyRadarPanels.renderMedListsOnly();
      }
      setTimeout(function () {
        if (!S.revoked && window.FamilyRadarPanels && window.FamilyRadarPanels.renderMedListsOnly) {
          window.FamilyRadarPanels.renderMedListsOnly();
        }
      }, 3050);
    }
    var payload = { kind: kind, drugName: med.drugName || '常用药', targetId: med.id };
    var r = options.silent
      ? await api.post('/api/anban/notices/remind', payload)
      : await post('/api/anban/notices/remind', payload);
    if (r.status === 401) { revoke(r.error); return r; }
    if (r.ok && r.data) {
      upsertElderNotice(r.data.notice, r.data.elderOnline);
      if (!options.silent && kind === 'med_remind') {
        if (r.data.suggestCall) {
          A.toast('已发送，等待送达；妈妈当前不在线，建议直接打电话', 'warn', 4200);
        } else {
          A.toast('已送达，等待妈妈反馈', 'ok', 3200);
        }
      }
    }
    return r;
  }

  /* ---------- 渲染：顶部（单行不换行 + 单点离线状态 + 跨 Tab 全局紧急呼叫条） ---------- */
  function renderBar() {
    var t = S.today, rawName = (t && t.elder && t.elder.name) || '妈妈';
    var displayName = rawName === '王秀兰' ? '王秀兰（妈妈）' : rawName;
    $('elderName').textContent = displayName;
    $('elderInitial').textContent = rawName.slice(0, 1);
    var c = $('conn');
    var down = isSyncDown();
    var text = '';
    var cls = '';
    if (down) {
      text = S.todayAt ? '暂时无法同步 · 上次 ' + hhmm(S.todayAt) : '暂时无法同步';
      cls = 'is-down';
    } else if ((S.sse === 'connecting' || S.sse === 'idle') && !S.todayAt) {
      text = '正在同步…';
      cls = '';
    } else if (S.elderOnline) {
      text = '设备在线 · 刚刚同步 ' + hhmm(S.todayAt || new Date().toISOString());
      cls = 'is-live';
    } else {
      text = '数据已同步 · ' + hhmm(S.todayAt || new Date().toISOString());
      cls = 'is-synced';
    }
    c.textContent = text;
    c.className = cls;
    var msgBadge = $('msgSyncChannelBadge');
    var msgInfo = $('msgSyncChannelInfo');
    if (msgBadge) {
      msgBadge.className = 'chip ' + (down ? 'chip--warn' : 'chip--ok');
      msgBadge.textContent = down ? '离线保留' : '已连接';
    }
    if (msgInfo) {
      msgInfo.textContent = down
        ? ('暂时无法同步，保留上次数据' + (S.todayAt ? '（' + hhmm(S.todayAt) + '）' : ''))
        : (S.elderOnline ? '设备在线，实时消息与状态回执正常' : '守护连接正常，提醒将在妈妈上线后立即送达');
    }
  }
  function resolveActiveEmergency() {
    if (S.call && (S.call.status === 'ringing' || S.call.status === 'answered')) {
      return {
        callId: S.call.id,
        kind: 'call',
        status: S.call.status,
        title: S.call.status === 'ringing' ? '妈妈正在呼叫你' : '已接听 · 妈妈在线上',
        at: S.call.createdAt,
        deadlineAt: S.call.deadlineAt,
        timeoutSec: S.call.timeoutSec || 5,
        triggerLabel: S.call.triggerLabel || null
      };
    }
    if (S.globalEmergency) return S.globalEmergency;
    var t = S.today;
    if (!t) return null;
    if (t.globalEmergency) return t.globalEmergency;
    var missed = arr(t.missedCalls).filter(isElderCall)[0];
    if (missed) {
      return { callId: missed.id, kind: 'missed_call', status: 'missed_escalated', title: '妈妈正在呼叫你', at: missed.escalatedAt || missed.createdAt, timeoutSec: missed.timeoutSec };
    }
    var sos = arr(t.checkins).filter(function (c) { return c.type === 'emergency' && !c.ackAt; })[0];
    if (sos) {
      return { callId: sos.id, kind: 'emergency_checkin', status: 'pending', title: '妈妈正在呼叫你', at: sos.at, triggerLabel: sos.triggerLabel || '紧急求助' };
    }
    return null;
  }
  function syncEmergencyTimer() {
    var em = resolveActiveEmergency();
    if (em && em.kind === 'call' && em.status === 'ringing' && !emergTickTimer) {
      emergTickTimer = setInterval(function () {
        var cur = resolveActiveEmergency();
        if (!cur || cur.kind !== 'call' || cur.status !== 'ringing') {
          clearInterval(emergTickTimer); emergTickTimer = null;
          loadToday();
          return;
        }
        renderGlobalEmergency();
      }, 1000);
    } else if ((!em || em.kind !== 'call' || em.status !== 'ringing') && emergTickTimer) {
      clearInterval(emergTickTimer); emergTickTimer = null;
    }
  }
  async function handleEmergencyDismiss(em) {
    if (!em || !em.callId) return;
    stopRingtone();
    var ok = false;
    if (em.kind === 'call') {
      if (em.status === 'ringing') {
        var ra = await post('/api/calls/' + encodeURIComponent(em.callId) + '/answer', {});
        if (ra.ok) {
          var rc = await post('/api/calls/' + encodeURIComponent(em.callId) + '/cancel', {});
          ok = rc.ok;
        }
      } else {
        var rc2 = await post('/api/calls/' + encodeURIComponent(em.callId) + '/cancel', {});
        ok = rc2.ok;
      }
      if (ok) { S.call = null; S.globalEmergency = null; }
    } else if (em.kind === 'missed_call') {
      var rm = await post('/api/calls/' + encodeURIComponent(em.callId) + '/ack', {});
      ok = rm.ok;
      if (ok) S.globalEmergency = null;
    } else if (em.kind === 'emergency_checkin') {
      var rk = await post('/api/checkin', { id: em.callId });
      ok = rk.ok;
      if (ok) S.globalEmergency = null;
    } else if (em.kind === 'urgent_proposal') {
      var rp = await post('/api/anban/proposals/' + encodeURIComponent(em.callId) + '/approve', {});
      ok = rp.ok;
      if (ok) S.globalEmergency = null;
    }
    if (ok) {
      A.toast('已处理紧急呼叫，已回到当前页面', 'ok', 2800);
      renderGlobalEmergency();
      refreshSoon();
    }
  }
  function renderGlobalEmergency() {
    var box = $('globalEmergencyBar');
    if (!box) return;
    var em = resolveActiveEmergency();
    if (!em || S.revoked) {
      box.hidden = true;
      box.className = 'global-emergency';
      box.replaceChildren();
      return;
    }
    var isAnswered = em.kind === 'call' && em.status === 'answered';
    var timeTxt = em.at ? hhmm(em.at) : '';
    var subText = '';
    if (em.kind === 'call' && em.status === 'ringing') {
      var deadlineMs = em.deadlineAt ? Date.parse(em.deadlineAt) : (Date.now() + (em.timeoutSec || 5) * 1000);
      var left = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      subText = (timeTxt ? timeTxt + ' · ' : '') + '响铃中（' + left + ' 秒）';
    } else if (isAnswered) {
      subText = (timeTxt ? timeTxt + ' · ' : '') + '通话进行中，处理完毕后点完成';
    } else if (em.kind === 'missed_call') {
      subText = (timeTxt ? timeTxt + ' · ' : '') + '未接来电，请尽快回电确认';
    } else if (em.kind === 'urgent_proposal') {
      subText = (timeTxt ? timeTxt + ' · ' : '') + (em.text || '妈妈发起急症求助，请立即联系');
    } else {
      subText = (timeTxt ? timeTxt + ' · ' : '') + '妈妈发起了紧急求助';
    }

    var btns = [];
    if (em.kind === 'call' && em.status === 'ringing') {
      btns.push(act('接听', async function () {
        stopRingtone();
        var r = await post('/api/calls/' + encodeURIComponent(em.callId) + '/answer', {});
        if (r.ok && r.data && r.data.call) {
          S.call = r.data.call;
          S.globalEmergency = null;
          renderGlobalEmergency();
          refreshSoon();
        }
      }, 'global-em__btn global-em__btn--primary'));
      btns.push(act('已知晓处理', function () { return handleEmergencyDismiss(em); }, 'global-em__btn global-em__btn--ghost'));
    } else if (isAnswered) {
      btns.push(el('a', { class: 'global-em__btn global-em__btn--primary', href: realDialHref() }, '拨打电话'));
      btns.push(act('处理完成', function () { return handleEmergencyDismiss(em); }, 'global-em__btn global-em__btn--ghost'));
    } else {
      btns.push(el('a', { class: 'global-em__btn global-em__btn--primary', href: realDialHref() }, '回拨电话'));
      btns.push(act('已知晓处理', function () { return handleEmergencyDismiss(em); }, 'global-em__btn global-em__btn--ghost'));
    }

    box.className = 'global-emergency' + (isAnswered ? ' is-answered' : '');
    box.replaceChildren(
      el('div', { class: 'global-em__info' }, [
        el('b', { class: 'global-em__title', text: isAnswered ? '已接听 · 妈妈在线上' : '妈妈正在呼叫你' }),
        el('small', { class: 'global-em__sub', text: subText })
      ]),
      el('div', { class: 'global-em__acts' }, btns)
    );
    box.hidden = false;
  }
  function syncSosTimer() {
    var hasSos = !!(S.today && !S.revoked && arr(S.today.checkins).some(function (c) { return c.type === 'emergency' && !c.ackAt; }));
    if (hasSos && !sosTimer) {
      sosTimer = setInterval(function () {
        renderGlobalEmergency();
        renderAlarm();
      }, 1000);
    } else if (!hasSos && sosTimer) {
      clearInterval(sosTimer); sosTimer = null;
    }
  }
  function renderAlarm() {
    var t = S.today, box = $('alarm');
    if (!t) { box.hidden = true; box.className = 'strip strip--red'; return; }
    // 紧急呼叫与急症求助统一由顶部 #globalEmergencyBar 承担，此处仅提示药品已用完
    var gone = arr(t.meds).filter(function (m) { return m.state === 'depleted'; });
    if (!gone.length || resolveActiveEmergency()) {
      box.hidden = true;
      box.className = 'strip strip--red';
      box.replaceChildren();
      return;
    }
    box.className = 'strip strip--red';
    box.replaceChildren(
      el('span', { class: 'strip__msg', text: '「' + gone.map(function (m) { return m.drugName; }).join('、') + '」预计已用完，请尽快安排配药' }),
      el('button', { type: 'button', onclick: function () { switchTab('meds'); } }, '去看')
    );
    box.hidden = false;
  }

  /* ---------- ① 老人按键与未接来电确认 ---------- */
  async function ackCheckin(c) {
    var r = await post('/api/checkin', { id: c.id });
    if (r.ok) { A.toast('已记下：你知道了这次按键', 'ok'); refreshSoon(); }
  }
  async function ackMissedCall(call) {
    var r = await post('/api/calls/' + encodeURIComponent(call.id) + '/ack', {});
    if (r.ok) { A.toast('已确认联系，红灯已解除', 'ok'); refreshSoon(); }
  }

  /* ---------- ② 断药倒计时 ---------- */
  function goneDays(m) {
    var perDay = m.perDose * m.freqPerDay;
    if (!(perDay > 0) || !m.startDate) return 0;
    var supply = Math.floor((m.boxCount * m.perBox) / perDay);
    return Math.max(0, Math.max(0, dayDiff(todayYmd(), m.startDate)) - supply);
  }
  function cdView(m) {
    if (m.state === 'unknown') return { tone: 'unknown', big: '用量未确认', sub: '数量或开始日期没填齐', days: false, plain: '用量没填齐，系统不推算 · 以药盒为准', action: ['去核对', function () { openEdit(m); }, 'btn--warn'] };
    if (m.state === 'pending') return { tone: 'pending', big: '待确认', sub: '确认后才开始推算', days: false, plain: '待确认，暂不推算 · 以药盒为准', action: ['确认无误', function () { return confirmMed(m); }, ''] };
    if (m.state === 'depleted') {
      var x = goneDays(m);
      return { tone: 'red', big: x > 0 ? '已断 ' + x + ' 天' : '今天断了', sub: '联系她', days: true, fill: 0 };
    }
    var n = m.daysLeft;
    if (typeof n !== 'number') return { tone: 'pending', big: '待确认', sub: '确认后才开始推算', days: false, plain: '暂不推算 · 以药盒为准' };
    if (n <= 1) return { tone: 'red', big: '还有 ' + n + ' 天', sub: '今天最后一天，明天就断了', days: true, fill: n };
    if (n <= 7) return { tone: 'yellow', big: '还有 ' + n + ' 天', sub: '该去开药了', days: true, fill: n };
    return { tone: 'ok', big: '还有 ' + n + ' 天', sub: '够吃', days: true, fill: 7 };
  }
  function cdRank(m) {
    if (m.state === 'depleted') return 0;
    if (m.state === 'active') return m.daysLeft <= 1 ? 1 : m.daysLeft <= 7 ? 2 : 5;
    return m.state === 'pending' ? 3 : 4;
  }
  function miniReceipt(b) {
    if (!b) return null;
    return el('span', { class: 'mini-receipt is-' + b.status, title: '老人端播报回执' }, RECEIPT[b.status] || '已发送');
  }
  function srcLine(m) {
    var b = el('button', { class: 'src', type: 'button', 'aria-label': '查看推算依据并修改用量' }, [
      el('span', { class: 'src__text', text: (m.sourceLabel || '按清单推算') + ' · ' + (m.note || '以药盒为准') }),
      el('span', { class: 'src__go' }, ['改用量', ICON_GO()])
    ]);
    b.addEventListener('click', function () { openEdit(m); });
    return b;
  }
  function blister(v) {
    var cells = [];
    for (var i = 0; i < 7; i++) cells.push(el('i', { class: v.days && i < v.fill ? 'on' : '' }));
    return el('div', { class: 'blister', 'aria-hidden': 'true' }, cells);
  }
  function cdCard(m) {
    var v = cdView(m);
    var state = [el('div', {}, [el('p', { class: 'cd__big', text: v.big }), el('p', { class: 'cd__sub', text: v.sub })])];
    if (v.action) state.push(el('div', { class: 'cd__act' }, act(v.action[0], v.action[1], v.action[2])));
    return el('article', { class: 'cd cd--' + v.tone, dataset: { med: m.id } }, [
      el('div', { class: 'cd__top' }, [
        el('div', {}, [el('h3', { class: 'cd__name', text: m.drugName }), el('p', { class: 'cd__use', text: humanUse(m) })]),
        miniReceipt(m.broadcast)
      ]),
      el('div', { class: 'cd__state' }, state),
      blister(v),
      v.days ? srcLine(m) : el('p', { class: 'src src--plain' }, el('span', { class: 'src__text', text: v.plain }))
    ]);
  }
  async function confirmMed(m) {
    var r = await post('/api/meds', { id: m.id, status: 'active' });
    if (r.ok) {
      if (window.FamilyRadarPanels) window.FamilyRadarPanels.markMedExpanded(m.id);
      applyMed(r.data.med);
      sendMedNotice('med_confirmed', r.data.med, { silent: true });
      A.toast('已确认「' + m.drugName + '」，开始推算', 'ok');
      refreshSoon();
    }
    return r;
  }

  /* ---------- 用药 Tab ---------- */
  function lastList(meds) {
    var map = {}, order = [];
    meds.forEach(function (m) {
      var k = m.drugName;
      if (!map[k]) order.push(k);
      if (!map[k] || Date.parse(m.filledAt || 0) >= Date.parse(map[k].filledAt || 0)) map[k] = m;
    });
    return order.map(function (k) { return map[k]; });
  }
  function stateChip(m) {
    if (m.state === 'unknown') return el('span', { class: 'chip chip--dash', text: '用量未确认' });
    if (m.state === 'pending') return el('span', { class: 'chip chip--warn', text: '待确认' });
    if (m.state === 'depleted') return el('span', { class: 'chip chip--bad', text: '已断' });
    var n = m.daysLeft;
    return el('span', { class: 'chip ' + (n <= 1 ? 'chip--bad' : n <= 7 ? 'chip--warn' : 'chip--ok'), text: '还有 ' + n + ' 天' });
  }
  function noteLine(name) {
    var d = drugInfo(name);
    return d && d.note ? el('p', { class: 'med__note', text: name + ' · ' + d.tag + ' · ' + d.note }) : null;
  }
  function receiptTrack(b) {
    if (!b) return el('p', { class: 'track-note', text: '还没发到老人端。保存或确认后会自动播报一次。' });
    var cur = { sent: 0, played: 1, confirmed: 2 }[b.status];
    var steps = [['已发送', b.sentAt], ['已播报', b.playedAt], ['老人已确认', b.confirmedAt]];
    var note = b.status === 'confirmed' ? '她在老人端按了确认。这不代表已经吃了药。'
      : b.status === 'played' ? '老人端回传了播报完成，她还没按确认。'
        : '已发送只代表服务器发出，不代表她已经听到。';
    return el('div', { class: 'stack' }, [
      el('ol', { class: 'track', 'aria-label': '用药播报回执' }, steps.map(function (s, i) {
        var done = !!s[1];
        var small = done ? when(s[1]) : (i === 1 && b.confirmedAt ? '没有回传' : '等待中');
        return el('li', { class: (done ? 'done' : '') + (i === cur ? ' now' : '') }, [el('b', { text: s[0] }), el('small', { text: small })]);
      })),
      el('p', { class: 'track-note', text: note })
    ]);
  }
  function buildMedCardBody(m) {
    var edits = historyGroups(m).filter(function (g) { return !g.items.every(function (h) { return h.from === null; }); }).length;
    var throttled = (S.remindThrottleUntil[m.id] || 0) > Date.now();
    var verifyText = m.state === 'pending'
      ? '用药卡待核对（核对后开始推算余量）'
      : (m.state === 'unknown'
          ? '用药卡信息未填齐（暂不推算余量）'
          : ('用药卡已核对 · ' + (SOURCE[m.source] || '家属填写') + (m.confirmedAt ? ' · ' + when(m.confirmedAt) : '')));
    var acts = [];
    acts.push(el('button', {
      type: 'button',
      class: 'btn btn--sm btn--remind',
      disabled: throttled,
      onclick: function () { sendMedNotice('med_remind', m); }
    }, throttled ? '已发送' : '提醒吃药'));
    if (m.state === 'pending') acts.push(act('确认无误', function () { return confirmMed(m); }, 'btn--sm'));
    acts.push(act(m.state === 'unknown' ? '去核对' : '改用量', function () { openEdit(m); }, 'btn--sm btn--ghost'));
    var kids = [
      el('p', { class: 'med__say', text: sayCard(m) }),
      noteLine(m.drugName),
      el('p', { class: 'cd__use', text: stockText(m) + '，' + (m.startDate ? md(m.startDate) + '开始吃' : '开始日期未填') + (edits ? '，改过 ' + edits + ' 次' : '') }),
      el('p', { class: 'med__verify-info', text: verifyText })
    ];
    if (m.state === 'active' || m.state === 'depleted') kids.push(srcLine(m));
    kids.push(el('div', { class: 'med__acts' }, acts));
    return el('div', { class: 'med' }, kids);
  }
  function medCard(m) {
    var head = el('div', { class: 'med__top' }, [el('h3', { class: 'med__name', text: m.drugName }), stateChip(m)]);
    var body = buildMedCardBody(m);
    body.insertBefore(head, body.firstChild);
    body.dataset.med = m.id;
    return body;
  }
  function renderMeds() {
    var hero = $('medsHero'), list = $('medList'), t = S.today;
    if (window.FamilyRadarPanels) window.FamilyRadarPanels.renderRecognizeBox();
    if (!t) { hero.replaceChildren(); list.replaceChildren(empty('正在读取用药清单…')); return; }
    var meds = arr(t.meds).filter(function (m) { return m && m.status !== 'stopped'; });
    if (!meds.length) {
      hero.replaceChildren(el('div', { class: 'start' }, [
        el('h2', { text: '先添加第一种药' }),
        el('p', { text: '用上方拍照 / 相册识药生成草稿并 2 步核对，或点下面手动录入。' }),
        act('手动录入一种药', function () { openFlow(); }, 'btn--xl btn--wide')
      ]));
      if (window.FamilyRadarPanels) window.FamilyRadarPanels.renderMedListsOnly();
      else list.replaceChildren(empty('还没有用药卡。'));
      return;
    }
    hero.replaceChildren();
    if (window.FamilyRadarPanels) window.FamilyRadarPanels.renderMedListsOnly();
    else {
      var sorted = meds.slice().sort(function (a, b) { return Date.parse(b.filledAt || 0) - Date.parse(a.filledAt || 0); });
      list.replaceChildren.apply(list, sorted.map(medCard));
    }
  }

  /* ---------- 弹层 ---------- */
  var sheetBackFn = null;
  function openSheet(title) {
    $('sheetTitle').textContent = title;
    $('sheetBody').replaceChildren(); $('sheetFoot').replaceChildren();
    $('sheet').hidden = false;
    requestAnimationFrame(function () { $('sheet').classList.add('is-in'); });
    document.body.style.overflow = 'hidden';
  }
  function closeSheet() {
    $('sheet').classList.remove('is-in');
    document.body.style.overflow = '';
    F = null; EDIT = null; setBack(null);
    setTimeout(function () { if (!$('sheet').classList.contains('is-in')) { $('sheet').hidden = true; $('sheetBody').replaceChildren(); $('sheetFoot').replaceChildren(); } }, 260);
  }
  function setBack(fn) { sheetBackFn = fn; $('sheetBack').hidden = !fn; }
  function fill(node, kids) { node.replaceChildren.apply(node, kids.filter(Boolean)); }
  function pick(options, current, onPick, cols, small) {
    return el('div', { class: 'pick' + (small ? ' pick--sm' : ''), style: '--cols:' + cols, role: 'group' }, options.map(function (o) {
      var on = same(o.value, current);
      return el('button', { type: 'button', class: on ? 'is-on' : '', 'aria-pressed': String(on), onclick: function () { onPick(o.value); } }, [o.label, o.small ? el('small', { text: o.small }) : null]);
    }));
  }
  function stepper(label, sub, value, fmt, onChange, min, max, dflt) {
    var minus = el('button', { type: 'button', 'aria-label': '减少' + label, onclick: function () { onChange(value == null ? dflt : Math.max(min, value - 1)); } }, '−');
    var plus = el('button', { type: 'button', 'aria-label': '增加' + label, onclick: function () { onChange(value == null ? dflt : Math.min(max, value + 1)); } }, '＋');
    return el('div', { class: 'stepper' }, [
      el('div', { class: 'stepper__label' }, [label, sub ? el('small', { text: sub }) : null]),
      el('div', { class: 'stepper__ctl' }, [minus, el('output', { 'aria-live': 'polite', text: value == null ? '未填' : fmt(value) }), plus])
    ]);
  }
  function doseOptions(unit) {
    return [0.5, 1, 1.5, 2, 3, 4].map(function (v) { return { value: v, label: doseText(v), small: unit || '片' }; });
  }
  var FREQ_OPTS = [1, 2, 3, 4].map(function (v) { return { value: v, label: String(v), small: '次' }; });
  var TIMING_OPTS = ['饭前', '饭后', '睡前'].map(function (v) { return { value: v, label: v }; });
  var PERBOX_CHIPS = [7, 10, 12, 14, 20, 24, 28, 30, 36, 48, 60, 100];

  /* ---------- 六步点选录入（支持本地药库预填 + 自定义吃药时间 + 第1步重复药前置拦截） ---------- */
  var F = null;
  var FLOW_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  var FLOW_PRESET_SLOTS = [{ label: '早 08:00', value: '08:00' }, { label: '午 12:30', value: '12:30' }, { label: '晚 20:00', value: '20:00' }];
  var DRUG_DUP_SUFFIX_RE = /(?:缓释|控释|肠溶|分散|咀嚼)?(?:软胶囊|胶囊|片|颗粒|口服液|散|丸|剂)$/;
  function normalizeDrugKey(name) {
    var compact = String(name || '')
      .toLowerCase()
      .replace(/[\s\u3000\-_.,，。；;、()（）\[\]'"“”‘’]+/g, '')
      .trim();
    if (!compact) return '';
    return compact.replace(DRUG_DUP_SUFFIX_RE, '').trim() || compact;
  }
  function findDuplicateActiveMed(name) {
    var key = normalizeDrugKey(name);
    if (!key) return null;
    var meds = arr(S.today && S.today.meds);
    for (var i = 0; i < meds.length; i++) {
      var m = meds[i];
      if (!m || m.status === 'stopped') continue;
      if (normalizeDrugKey(m.drugName) === key) return m;
    }
    return null;
  }
  function buildDupAlertNode(dupMed, customMsg) {
    if (!dupMed && !customMsg) return null;
    var msg = customMsg || ('「' + dupMed.drugName + '」已在用药卡中，无需重复新增，可直接编辑现有卡片。');
    return el('div', { class: 'dup-med-alert', role: 'alert' }, [
      el('p', { class: 'dup-med-alert__text', text: msg }),
      dupMed ? el('button', {
        type: 'button',
        class: 'btn btn--sm dup-med-alert__btn',
        onclick: function () { openEdit(dupMed); }
      }, '去编辑现有卡片') : null
    ].filter(Boolean));
  }
  function openFlow(preset) {
    preset = preset && typeof preset === 'object' ? preset : null;
    var preName = preset && preset.drugName ? String(preset.drugName).trim() : '';
    var info = preName ? drugInfo(preName) : null;
    var dup = preName ? findDuplicateActiveMed(preName) : null;
    F = {
      step: 1,
      q: preName,
      drugName: preName || null,
      form: (preset && preset.form) || (info && info.form) || '片',
      copyFrom: null,
      perDose: null,
      freq: null,
      timing: null,
      boxCount: 2,
      perBox: 30,
      reminderTimes: [],
      autoRemindEnabled: true,
      customTimeInput: '08:00',
      prefilled: Boolean(preName),
      dupMed: dup,
      error: dup ? ('「' + dup.drugName + '」已在用药卡中，请直接编辑现有卡片') : ''
    };
    openSheet(preName ? '加入用药卡' : '录入一种药');
    renderFlow();
  }
  function addFlowReminderTime(rawTime) {
    if (!F) return;
    var t = String(rawTime || '').trim();
    if (!FLOW_TIME_RE.test(t)) { A.toast('请选择有效的 HH:MM 时间', 'warn'); return; }
    if (F.reminderTimes.indexOf(t) >= 0) return;
    if (F.reminderTimes.length >= 4) { A.toast('每种药最多设置 4 个提醒时段', 'warn'); return; }
    F.reminderTimes = F.reminderTimes.concat([t]).sort();
    F.autoRemindEnabled = true;
    renderFlow();
  }
  function removeFlowReminderTime(target) {
    if (!F) return;
    F.reminderTimes = F.reminderTimes.filter(function (t) { return t !== target; });
    renderFlow();
  }
  function buildFlowScheduleSection() {
    var timeInput = el('input', {
      type: 'time',
      class: 'med-sched-time-input',
      value: F.customTimeInput || '08:00',
      'aria-label': '自定义吃药时间'
    });
    timeInput.addEventListener('change', function () { if (F) F.customTimeInput = timeInput.value; });
    timeInput.addEventListener('input', function () { if (F) F.customTimeInput = timeInput.value; });

    var chosen = F.reminderTimes.length
      ? el('div', { class: 'med-sched-chips' }, F.reminderTimes.map(function (tm) {
          return el('span', { class: 'med-sched-chip' }, [
            el('span', { class: 'num', text: tm }),
            el('button', {
              type: 'button',
              'aria-label': '删除提醒时间 ' + tm,
              onclick: function () { removeFlowReminderTime(tm); }
            }, '×')
          ]);
        }))
      : el('p', { class: 'med-sched-empty', text: '暂未设置自动提醒时间（可选）' });

    var freqWarnText = (F && Number.isInteger(F.freq) && F.freq >= 1 && F.reminderTimes.length > F.freq)
      ? '已设 ' + F.reminderTimes.length + ' 个提醒，超过一天 ' + F.freq + ' 次，请按药盒核对'
      : '';

    return el('div', { class: 'med-sched-box med-sched-box--flow' }, [
      el('div', { class: 'med-sched-head' }, [
        el('b', { text: '自定义吃药提醒时间' }),
        el('span', { class: 'med-sched-count', text: F.reminderTimes.length + '/4 个时段' })
      ]),
      el('p', { class: 'med-sched-hint', text: '请按实物药盒说明书或医嘱设定提醒时间' }),
      chosen,
      el('div', { class: 'med-sched-presets' }, FLOW_PRESET_SLOTS.map(function (slot) {
        var on = F.reminderTimes.indexOf(slot.value) >= 0;
        return el('button', {
          type: 'button',
          class: 'med-sched-preset' + (on ? ' is-on' : ''),
          'aria-pressed': String(on),
          onclick: function () {
            if (on) removeFlowReminderTime(slot.value);
            else addFlowReminderTime(slot.value);
          }
        }, slot.label);
      })),
      el('div', { class: 'med-sched-custom' }, [
        timeInput,
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--soft',
          onclick: function () { addFlowReminderTime(timeInput.value || F.customTimeInput); }
        }, '+ 添加')
      ]),
      freqWarnText ? el('p', { class: 'med-sched-warn', role: 'status', text: freqWarnText }) : null
    ].filter(Boolean));
  }
  function flowGo(step) { F.error = ''; F.step = step; renderFlow(); $('sheetBody').scrollTop = 0; }
  function blockDuplicateOnStep1(dup, enteredName) {
    F.q = enteredName || dup.drugName;
    F.drugName = F.q;
    F.dupMed = dup;
    F.error = '「' + dup.drugName + '」已在用药卡中，请直接编辑现有卡片';
    renderFlow();
  }
  function chooseDrug(d) {
    var dup = findDuplicateActiveMed(d && d.name);
    if (dup) {
      blockDuplicateOnStep1(dup, d && d.name);
      return;
    }
    Object.assign(F, { drugName: d.name, q: d.name, form: d.form || '片', copyFrom: null, prefilled: false, dupMed: null, error: '' });
    flowGo(2);
  }
  function chooseFromMed(m) {
    if (m.status !== 'stopped') {
      openEdit(m);
      return;
    }
    Object.assign(F, {
      drugName: m.drugName, form: m.form || '片', copyFrom: m.id,
      perDose: m.perDose, freq: m.freqPerDay, timing: m.timing,
      boxCount: m.boxCount == null ? 2 : m.boxCount, perBox: m.perBox == null ? 30 : m.perBox,
      reminderTimes: arr(m.reminderTimes).filter(function (t) { return FLOW_TIME_RE.test(t); }).sort().slice(0, 4),
      autoRemindEnabled: Boolean(m.autoRemindEnabled !== false && arr(m.reminderTimes).length),
      prefilled: false
    });
    flowGo(2);
  }
  function suggList(q) {
    var ul = el('ul', { class: 'sugg', 'aria-live': 'polite' });
    var hits = D ? D.suggest(q, 8) : [];
    hits.forEach(function (d) {
      var i = d.name.indexOf(q);
      var nameNode = el('b', {}, i >= 0 ? [d.name.slice(0, i), el('mark', { text: q }), d.name.slice(i + q.length)] : [d.name]);
      ul.appendChild(el('li', {}, el('button', { type: 'button', onclick: function () { chooseDrug(d); } }, [
        nameNode,
        d.note ? el('small', { class: 'is-note', text: d.name + ' · ' + d.tag + ' · ' + d.note }) : el('small', { text: d.tag + ' · 按' + d.form + '计' })
      ])));
    });
    if (q.length >= 2 && !hits.some(function (d) { return d.name === q; })) {
      ul.appendChild(el('li', {}, el('button', { type: 'button', onclick: function () { chooseDrug({ name: q, form: '片' }); } }, [
        el('b', { text: '就用「' + q + '」' }), el('small', { text: '不在常用药里，按你输入的名字记' })
      ])));
    }
    return ul;
  }
  function renderFlow() {
    if (!F) return;
    var body = $('sheetBody'), foot = $('sheetFoot');
    var bar = el('div', { class: 'steps', 'aria-label': '第 ' + F.step + ' 步，共 6 步' }, [1, 2, 3, 4, 5, 6].map(function (i) { return el('i', { class: i <= F.step ? 'on' : '' }); }));
    var unit = unitOf(F.form) || '片';
    setBack(F.step > 1 ? function () { flowGo(F.step - 1); } : null);
    $('sheetTitle').textContent = '第 ' + F.step + ' / 6 步';
    foot.replaceChildren();
    if (F.step === 1) {
      var input = el('input', { type: 'search', inputmode: 'text', enterkeyhint: 'next', autocomplete: 'off', placeholder: '输入药名前两个字，例如：氨氯', 'aria-label': '药名', value: F.q });
      var dupSlot = el('div', { id: 'flowDupSlot' }, F.dupMed ? [buildDupAlertNode(F.dupMed, F.error)] : []);
      var holder = el('div', {}, F.prefilled ? null : suggList(F.q));
      function advanceFromStep1() {
        var nm = String(input.value || F.q || '').trim();
        if (!nm) { A.toast('请填写或选择药名', 'warn'); return; }
        var dup = findDuplicateActiveMed(nm);
        if (dup) {
          blockDuplicateOnStep1(dup, nm);
          return;
        }
        var info = drugInfo(nm);
        F.drugName = nm;
        F.q = nm;
        F.dupMed = null;
        if (!F.prefilled && info && info.form) F.form = info.form;
        flowGo(2);
      }
      input.addEventListener('input', function () {
        F.q = input.value.trim();
        F.drugName = F.q || null;
        var dup = findDuplicateActiveMed(F.q);
        F.dupMed = dup;
        F.error = dup ? ('「' + dup.drugName + '」已在用药卡中，请直接编辑现有卡片') : '';
        dupSlot.replaceChildren.apply(dupSlot, dup ? [buildDupAlertNode(dup, F.error)] : []);
        if (!F.prefilled) holder.replaceChildren(suggList(F.q));
      });
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          advanceFromStep1();
        }
      });
      var past = lastList(arr(S.today && S.today.meds));
      fill(body, [
        bar,
        el('p', { class: 'step-q', text: F.prefilled ? '确认通用名与提醒时间' : '什么药？' }),
        el('p', { class: 'step-hint', text: F.prefilled ? '已为你预填药名，剂量与频次请在下一步对照实物药盒核对。' : '输入前两个字就会出来，点一下选中或点下一步。' }),
        el('label', { class: 'search' }, [input]),
        dupSlot,
        F.prefilled ? buildFlowScheduleSection() : holder,
        !F.prefilled && past.length ? el('div', { class: 'quick' }, [el('h3', { text: '上次用过（带上次用法）' }), el('div', { class: 'chips' }, past.map(function (m) {
          return el('button', { type: 'button', onclick: function () { chooseFromMed(m); } }, m.drugName);
        }))]) : null,
        !F.prefilled ? el('div', { class: 'quick' }, [el('h3', { text: '常用药' }), el('div', { class: 'chips' }, COMMON.map(function (n) {
          var d = D && D.find(n);
          return d ? el('button', { type: 'button', onclick: function () { chooseDrug(d); } }, d.name) : null;
        }))]) : null
      ]);
      foot.appendChild(act(F.prefilled ? '下一步：核对剂量与频次' : '下一步', advanceFromStep1, 'btn--xl btn--wide'));
    } else if (F.step === 2) {
      fill(body, [bar, el('p', { class: 'step-q', text: '每次吃几' + unit + '？' }), el('p', { class: 'step-hint', text: F.drugName }),
        pick(doseOptions(unit), F.perDose, function (v) { F.perDose = v; flowGo(3); }, 3)]);
    } else if (F.step === 3) {
      fill(body, [bar, el('p', { class: 'step-q', text: '一天吃几次？' }), el('p', { class: 'step-hint', text: F.drugName + '，每次 ' + doseText(F.perDose) + ' ' + unit }),
        pick(FREQ_OPTS, F.freq, function (v) { F.freq = v; flowGo(4); }, 4)]);
    } else if (F.step === 4) {
      fill(body, [
        bar,
        el('p', { class: 'step-q', text: '什么时候吃？' }),
        el('p', { class: 'step-hint', text: '照药盒或医生说的选，也可设定到点自动提醒时间' }),
        pick(TIMING_OPTS, F.timing, function (v) { F.timing = v; renderFlow(); }, 3),
        buildFlowScheduleSection()
      ]);
      foot.appendChild(act('下一步', function () {
        if (!F.timing) { A.toast('请选择饭前、饭后或睡前', 'warn'); return; }
        flowGo(5);
      }, 'btn--xl btn--wide'));
    } else if (F.step === 5) {
      fill(body, [bar, el('p', { class: 'step-q', text: '家里有几盒？每盒多少' + unit + '？' }), el('p', { class: 'step-hint', text: '看药盒侧面的规格，点加减就行' }),
        el('div', { class: 'stack' }, [
          stepper('盒数', '家里现有的', F.boxCount, function (v) { return v + ' 盒'; }, function (v) { F.boxCount = v; renderFlow(); }, 0, 99, 1),
          stepper('每盒', '一盒里的数量', F.perBox, function (v) { return v + ' ' + unit; }, function (v) { F.perBox = v; renderFlow(); }, 1, 999, 30),
          el('div', { class: 'chips', role: 'group', 'aria-label': '常见每盒数量' }, PERBOX_CHIPS.map(function (n) {
            return el('button', { type: 'button', 'aria-pressed': String(F.perBox === n), style: F.perBox === n ? 'border-color:#1FA667;background:#E8F7EF;color:#15804E' : null, onclick: function () { F.perBox = n; renderFlow(); } }, n + ' ' + unit);
          }))
        ])]);
      foot.appendChild(act('下一步', function () { flowGo(6); }, 'btn--xl btn--wide'));
    } else {
      var m = { drugName: F.drugName, form: F.form, perDose: F.perDose, freqPerDay: F.freq, timing: F.timing, boxCount: F.boxCount, perBox: F.perBox };
      fill(body, [bar, el('p', { class: 'step-q', text: '核对一下，没问题就确认' }),
        el('div', { class: 'preview' }, [
          el('h3', { text: F.drugName }),
          el('p', { text: sayCard(m) }),
          noteLine(F.drugName),
          el('dl', {}, [
            el('dt', { text: '数量' }), el('dd', { text: stockText(m) }),
            el('dt', { text: '提醒' }), el('dd', { text: F.reminderTimes.length ? F.reminderTimes.join('、') + '（到点自动提醒）' : '未设自动提醒（可稍后添加）' }),
            el('dt', { text: '开始' }), el('dd', { text: '今天，' + md(todayYmd()) }),
            el('dt', { text: '来源' }), el('dd', { text: F.copyFrom ? '照上次的卡复刻，家属填写' : '家属填写' })
          ])
        ]),
        F.error ? (F.dupMed ? buildDupAlertNode(F.dupMed, F.error) : el('p', { class: 'med-sched-error', role: 'alert', text: F.error })) : null,
        el('p', { class: 'fine', text: '确认后先记为「待确认」，并马上发到老人端播报一次。她或你核对无误后，才开始推算还够吃多久。' })
      ].filter(Boolean));
      foot.appendChild(act('确认', submitFlow, 'btn--xl btn--wide'));
    }
  }
  async function submitFlow() {
    if (!F) return;
    var body = {
      drugName: F.drugName, form: F.form, perDose: F.perDose, freqPerDay: F.freq, timing: F.timing,
      boxCount: F.boxCount, perBox: F.perBox,
      reminderTimes: F.reminderTimes.slice(),
      autoRemindEnabled: F.reminderTimes.length > 0 ? Boolean(F.autoRemindEnabled) : false
    };
    if (F.copyFrom) body.copyFromId = F.copyFrom;
    else { body.startDate = todayYmd(); body.source = 'family'; body.status = 'pending'; }
    var name = F.drugName;
    var r = await post('/api/meds', body);
    if (!r.ok) {
      if (r.status === 409 || (r.error && r.error.code === 'DUPLICATE_MED')) {
        F.dupMed = findDuplicateActiveMed(F.drugName);
        F.error = (r.error && r.error.message) || '该药品已在用药卡中，请直接编辑现有卡片';
        renderFlow();
      }
      return;
    }
    F.error = '';
    applyMed(r.data.med);
    sendMedNotice('med_confirmed', r.data.med, { silent: true });
    closeSheet();
    switchTab('meds');
    A.toast('已保存「' + name + '」，已发到老人端播报', 'ok');
    refreshSoon();
  }

  /* ---------- 修改用量 + 修改历史 ---------- */
  var EDIT = null;
  function openEdit(m) {
    EDIT = { med: m, perDose: m.perDose, freq: m.freqPerDay, timing: m.timing, boxCount: m.boxCount, perBox: m.perBox, startDate: m.startDate, result: null };
    openSheet('改用量 · ' + m.drugName);
    renderEdit();
  }
  function historyGroups(m) {
    var groups = [], key = null;
    arr(m.history).forEach(function (h) {
      var k = h.at + '|' + h.by;
      if (k !== key) { groups.push({ at: h.at, by: h.by, items: [] }); key = k; }
      groups[groups.length - 1].items.push(h);
    });
    return groups.reverse();
  }
  function fmtVal(field, v, m) {
    if (v === null || v === undefined || v === '') return '空';
    var u = unitOf(m.form) || '片';
    switch (field) {
      case 'perDose': return doseText(v) + ' ' + u;
      case 'freqPerDay': return v + ' 次';
      case 'boxCount': return v + ' 盒';
      case 'perBox': return v + ' ' + u;
      case 'startDate': return md(v);
      case 'status': return v === 'active' ? '已确认' : '待确认';
      case 'source': return SOURCE[v] || v;
      case 'confirmedAt': return when(v);
      case 'copiedFromId': return '上一张卡';
      default: return String(v);
    }
  }
  function historyList(m) {
    var groups = historyGroups(m);
    if (!groups.length) return empty('还没有修改记录。');
    return el('ol', { class: 'history' }, groups.map(function (g) {
      var created = g.items.every(function (h) { return h.from === null; });
      var copied = g.items.some(function (h) { return h.field === 'copiedFromId'; });
      var text;
      if (created) text = memberName(g.by) + (copied ? ' 照上一张卡复刻了这张卡' : ' 新建了这张卡');
      else {
        text = memberName(g.by) + ' 改了：' + g.items.filter(function (h) { return FIELD[h.field]; }).map(function (h) {
          return FIELD[h.field] + ' ' + fmtVal(h.field, h.from, m) + ' → ' + fmtVal(h.field, h.to, m);
        }).join('；');
      }
      return el('li', {}, [el('time', { text: when(g.at) }), text]);
    }));
  }
  function editChanges() {
    var m = EDIT.med, out = {};
    [['perDose', 'perDose'], ['freqPerDay', 'freq'], ['timing', 'timing'], ['boxCount', 'boxCount'], ['perBox', 'perBox'], ['startDate', 'startDate']].forEach(function (p) {
      var now = EDIT[p[1]], was = m[p[0]];
      if ((now == null ? null : now) !== (was == null ? null : was)) out[p[0]] = now == null ? null : now;
    });
    return out;
  }
  function resultNode(med) {
    if (!med) return null;
    if (med.state === 'active') return el('p', { class: 'result', role: 'status', text: '重算好了：还有 ' + med.daysLeft + ' 天。' + (med.sourceLabel || '') + ' · ' + (med.note || '以药盒为准') });
    if (med.state === 'depleted') return el('p', { class: 'result', role: 'status', style: 'background:#FDE6E2;color:#9C1B12', text: '重算好了：已经断了，联系她。' + (med.sourceLabel || '') + ' · ' + (med.note || '以药盒为准') });
    if (med.state === 'pending') return el('p', { class: 'result result--plain', role: 'status', text: '已保存。清单待确认，确认后才开始推算。' });
    return el('p', { class: 'result result--plain', role: 'status', text: '已保存。用量还没填齐，暂不推算。' });
  }
  function renderEdit() {
    if (!EDIT) return;
    var m = EDIT.med, unit = unitOf(m.form) || '片', body = $('sheetBody'), foot = $('sheetFoot');
    var head = [el('div', { class: 'med__top' }, [el('div', {}, [el('h3', { class: 'med__name', text: m.drugName }), el('p', { class: 'cd__use', text: humanUse(m) })]), stateChip(m)])];
    if (m.state === 'active' || m.state === 'depleted') head.push(el('p', { class: 'src src--plain', style: 'margin:0;width:auto;border:0;padding:8px 0 0;background:none' }, el('span', { class: 'src__text', text: (m.sourceLabel || '') + ' · ' + (m.note || '以药盒为准') })));
    var today = todayYmd();
    fill(body, [
      el('div', { class: 'med', style: 'margin-bottom:6px' }, head),
      resultNode(EDIT.result),
      el('h3', { class: 'group-title', text: '每次几' + unit }),
      pick(doseOptions(unit), EDIT.perDose, function (v) { EDIT.perDose = v; renderEdit(); }, 6, true),
      el('h3', { class: 'group-title', text: '一天几次' }),
      pick(FREQ_OPTS, EDIT.freq, function (v) { EDIT.freq = v; renderEdit(); }, 4, true),
      (Number.isInteger(EDIT.freq) && EDIT.freq >= 1 && arr(m.reminderTimes).length > EDIT.freq)
        ? el('p', { class: 'med-sched-warn', role: 'status', text: '当前已设 ' + arr(m.reminderTimes).length + ' 个提醒，超过一天 ' + EDIT.freq + ' 次，请按药盒核对' })
        : null,
      el('h3', { class: 'group-title', text: '什么时候吃' }),
      pick(TIMING_OPTS, EDIT.timing, function (v) { EDIT.timing = v; renderEdit(); }, 3, true),
      el('h3', { class: 'group-title', text: '数量' }),
      el('div', { class: 'stack' }, [
        stepper('盒数', null, EDIT.boxCount, function (v) { return v + ' 盒'; }, function (v) { EDIT.boxCount = v; renderEdit(); }, 0, 99, 1),
        stepper('每盒', null, EDIT.perBox, function (v) { return v + ' ' + unit; }, function (v) { EDIT.perBox = v; renderEdit(); }, 1, 999, 30)
      ]),
      el('h3', { class: 'group-title', text: '开始吃的日子' }),
      el('div', { class: 'stepper' }, [
        el('div', { class: 'stepper__label' }, ['开始日期', el('small', { text: '按北京时间' })]),
        el('div', { class: 'stepper__ctl' }, [
          el('button', { type: 'button', 'aria-label': '往前一天', onclick: function () { EDIT.startDate = addDays(EDIT.startDate || today, -1); renderEdit(); } }, '‹'),
          el('output', { text: EDIT.startDate ? md(EDIT.startDate) : '未填', style: 'min-width:96px;font-size:20px' }),
          el('button', { type: 'button', 'aria-label': '往后一天', disabled: !!EDIT.startDate && EDIT.startDate >= today, onclick: function () { EDIT.startDate = EDIT.startDate ? (EDIT.startDate < today ? addDays(EDIT.startDate, 1) : today) : today; renderEdit(); } }, '›')
        ])
      ]),
      el('div', { class: 'chips', style: 'margin-top:8px' }, [el('button', { type: 'button', onclick: function () { EDIT.startDate = today; renderEdit(); } }, '设为今天')]),
      el('h3', { class: 'group-title', text: '修改记录' }),
      historyList(m)
    ]);
    var btns = [act('保存，重新算', function () { return saveEdit(false); }, 'btn--xl btn--wide')];
    if (m.status === 'pending') {
      var canComplete = EDIT.perDose > 0 && EDIT.freq >= 1 && EDIT.boxCount != null && EDIT.perBox >= 1 && EDIT.startDate;
      if (canComplete) {
        btns.push(act('保存并确认无误', function () { return saveEdit(true); }, 'btn--ghost btn--wide'));
      } else if (m.state === 'pending') {
        btns.push(act('确认无误', async function () {
          var r = await confirmMed(m);
          if (r && r.ok && EDIT) { EDIT.med = r.data.med; EDIT.result = r.data.med; renderEdit(); }
        }, 'btn--ghost btn--wide'));
      }
    }
    fill(foot, [el('div', { class: 'stack' }, btns)]);
  }
  async function saveEdit(andConfirm) {
    if (!EDIT) return;
    var changes = editChanges();
    if (andConfirm && EDIT.med.status === 'pending') changes.status = 'active';
    if (!Object.keys(changes).length) { A.toast('没有改动', 'warn'); return; }
    changes.id = EDIT.med.id;
    var r = await post('/api/meds', changes);
    if (!r.ok || !EDIT) return;
    var med = r.data.med;
    if (window.FamilyRadarPanels) window.FamilyRadarPanels.markMedExpanded(med.id);
    applyMed(med);
    if (andConfirm) sendMedNotice('med_confirmed', med, { silent: true });
    Object.assign(EDIT, { med: med, perDose: med.perDose, freq: med.freqPerDay, timing: med.timing, boxCount: med.boxCount, perBox: med.perBox, startDate: med.startDate, result: med });
    renderEdit();
    $('sheetBody').scrollTop = 0;
    A.toast(andConfirm ? '已保存并确认无误，已发到老人端播报' : '已保存，并已重新发到老人端播报', 'ok');
    refreshSoon();
  }

  /* ---------- 检查单拍照与上传（自动重试 3 次 + 巨大「再试一次」） ---------- */
  async function uploadExam(draft) {
    clearTimeout(examRetryTimer);
    if (!draft || S.examDraft !== draft || S.revoked) return;
    draft.status = draft.attempt > 0 ? 'retrying' : 'uploading';
    renderExamUpload();
    var payload = {
      title: (draft.title || '').trim() || '检查单',
      image: { mimeType: draft.mimeType, base64: draft.base64 }
    };
    var activeVisit = S.visits.filter(function (v) { return v.status !== 'finished'; })[0];
    if (activeVisit && activeVisit.id) payload.visitId = activeVisit.id;
    var r = await api.post('/api/exams', payload, { idempotencyKey: draft.idempotencyKey });
    if (S.examDraft !== draft || S.revoked) return;
    if (r.ok) {
      draft.status = 'done';
      draft.errorMsg = '';
      renderExamUpload();
      A.toast('检查单已上传，原件请交医生看', 'ok');
      refreshSoon();
      return;
    }
    if (r.status === 401) { revoke(r.error); return; }
    var retryable = r.status === 0 || r.status >= 500 || (r.error && r.error.retryable);
    if (retryable && draft.attempt < draft.maxRetries) {
      draft.attempt++;
      draft.status = 'retrying';
      draft.errorMsg = (r.error && r.error.message) || '上传中断';
      renderExamUpload();
      examRetryTimer = setTimeout(function () {
        if (S.examDraft === draft && !S.revoked) uploadExam(draft);
      }, 1200 * draft.attempt);
      return;
    }
    if (r.status === 0) setOnline(false);
    draft.status = 'failed';
    draft.errorMsg = (r.error && r.error.message) || '上传没有成功，请检查网络后再试';
    renderExamUpload();
  }
  function handleExamFile(file, titleVal) {
    if (!file) return;
    var okTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (okTypes.indexOf(file.type) < 0) {
      A.toast('只支持 JPG、PNG 或 WebP 图片', 'warn');
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var dataUrl = String(reader.result || '');
      var idx = dataUrl.indexOf(',');
      if (idx < 0) { A.toast('图片读取失败，请重选', 'error'); return; }
      clearTimeout(examRetryTimer);
      S.examDraft = {
        title: titleVal || '检查单',
        mimeType: file.type,
        base64: dataUrl.slice(idx + 1),
        dataUrl: dataUrl,
        idempotencyKey: A.uid('exam'),
        status: 'uploading',
        attempt: 0,
        maxRetries: 3,
        errorMsg: ''
      };
      uploadExam(S.examDraft);
    };
    reader.onerror = function () { A.toast('图片读取失败，请重选', 'error'); };
    reader.readAsDataURL(file);
  }
  function renderExamUpload() {
    var box = $('examUploadBox');
    if (!box) return;
    var draft = S.examDraft;
    var titleInput = el('input', {
      type: 'text', maxlength: 120,
      value: draft ? draft.title : '',
      placeholder: '检查单名称，例如：血常规（选填）',
      'aria-label': '检查单名称'
    });
    titleInput.addEventListener('input', function () {
      if (S.examDraft) S.examDraft.title = titleInput.value;
    });
    var fileInput = el('input', {
      type: 'file', accept: 'image/jpeg,image/png,image/webp', capture: 'environment', hidden: true
    });
    fileInput.addEventListener('change', function () {
      if (fileInput.files && fileInput.files[0]) handleExamFile(fileInput.files[0], titleInput.value);
    });
    var kids = [
      el('label', { class: 'field' }, [el('span', { text: '检查名称' }), titleInput]),
      fileInput,
      el('button', {
        type: 'button',
        class: draft ? 'btn btn--ghost btn--wide' : 'btn btn--wide',
        onclick: function () { fileInput.click(); }
      }, draft ? '重拍 / 换一张检查单' : '拍照或选检查单上传')
    ];
    if (draft) {
      kids.push(el('img', { class: 'exam-thumb', src: draft.dataUrl, alt: '已选检查单缩略图' }));
      if (draft.status === 'uploading') {
        kids.push(el('p', { class: 'exam-status', role: 'status', text: '正在上传检查单…' }));
      } else if (draft.status === 'retrying') {
        kids.push(el('p', { class: 'exam-status', role: 'status', text: '上传中断，正在自动重试（第 ' + draft.attempt + ' / ' + draft.maxRetries + ' 次）…' }));
      } else if (draft.status === 'failed') {
        kids.push(el('div', { class: 'exam-fail', role: 'alert' }, [
          el('p', { text: '上传失败：' + (draft.errorMsg || '网络暂时中断') + '（已保留本地缩略图）' }),
          act('再试一次', function () {
            draft.attempt = 0;
            return uploadExam(draft);
          }, 'btn--xl btn--wide btn--bad')
        ]));
      } else if (draft.status === 'done') {
        kids.push(el('p', { class: 'exam-status exam-status--ok', role: 'status', text: '已上传检查单，原件请交医生看。' }));
      }
    }
    box.replaceChildren(el('div', { class: 'exam-box' }, kids));
  }

  /* ---------- A4 随身就诊卡（预览 + 单页打印） ---------- */
  function readA4Notes() {
    try {
      var v = JSON.parse(localStorage.getItem(A4_KEY) || 'null');
      return { chronic: (v && v.chronic) || '', allergy: (v && v.allergy) || '' };
    } catch (_e) { return { chronic: '', allergy: '' }; }
  }
  function writeA4Notes(notes) {
    try { localStorage.setItem(A4_KEY, JSON.stringify({ chronic: notes.chronic || '', allergy: notes.allergy || '' })); } catch (_e) { /* ignore */ }
  }
  function buildA4Card(isPrint) {
    var t = S.today || {}, e = t.elder || {}, nv = t.nextVisit, notes = readA4Notes();
    var meds = arr(t.meds), contacts = arr(t.emergencyContacts);
    var medSecKids = [el('h4', { text: '当前在吃药清单' })];
    if (meds.length) {
      medSecKids.push(el('table', { class: 'a4-card__table' }, [
        el('thead', {}, el('tr', {}, [el('th', { text: '药名' }), el('th', { text: '用法' }), el('th', { text: '来源' })])),
        el('tbody', {}, meds.map(function (m) {
          return el('tr', {}, [
            el('td', { text: m.drugName || '未填' }),
            el('td', { text: sayCard(m) }),
            el('td', { text: SOURCE[m.source] || '家属填写' })
          ]);
        }))
      ]));
    } else {
      medSecKids.push(el('p', { text: '暂未填写用药清单。' }));
    }
    medSecKids.push(el('p', { class: 'a4-card__foot', text: '以上为当前在吃药清单，就诊时请告知医生。' }));

    var nvHead = isPrint ? el('h4', { text: '下次复诊' }) : el('div', { class: 'a4-card__sec-head' }, [
      el('h4', { text: '下次复诊' }),
      el('button', { type: 'button', class: 'link', onclick: function () { openFlowEdit(); } }, '编辑复诊')
    ]);
    var noteHead = isPrint ? el('h4', { text: '慢病与过敏记录' }) : el('div', { class: 'a4-card__sec-head' }, [
      el('h4', { text: '慢病与过敏记录' }),
      el('button', { type: 'button', class: 'link', onclick: function () { openA4NotesEdit(); } }, '补充/修改')
    ]);

    return el('div', { class: 'a4-card' }, [
      el('div', { class: 'a4-card__head' }, [
        el('h3', { text: '挂对科 · ' + (e.name || '未填') + ' 随身就诊卡' }),
        el('span', { text: '整理日期：' + md(todayYmd()) })
      ]),
      el('section', { class: 'a4-card__sec' }, [
        el('h4', { text: '基本信息' }),
        el('p', { text: '称呼：' + (e.name || '未填') + ' ｜ 年龄：' + (e.age != null ? e.age + ' 岁' : '未填') }),
        el('p', { text: '家庭住址：' + (t.homeAddress || '未填') })
      ]),
      el('section', { class: 'a4-card__sec' }, [
        noteHead,
        el('p', { text: '慢病记录：' + (notes.chronic || '未填（可在卡上补充）') }),
        el('p', { text: '过敏记录：' + (notes.allergy || '未填（可在卡上补充）') })
      ]),
      el('section', { class: 'a4-card__sec' }, medSecKids),
      el('section', { class: 'a4-card__sec' }, nv ? [
        nvHead,
        nv.hospitalName ? el('p', { text: '医院：' + nv.hospitalName + (nv.isDemo ? '（演示用 · 非真实挂号）' : '') }) : null,
        el('p', { text: '时间：' + (nv.at ? whenLong(nv.at) : '未填') + ' ｜ 科室：' + (nv.dept || '未填') + ' ｜ 楼层：' + (nv.floor || '未填') }),
        el('p', { text: '指引说明：' + (nv.note || '未填') })
      ].filter(Boolean) : [
        nvHead,
        el('p', { text: '暂未填写下次复诊安排。' })
      ]),
      el('section', { class: 'a4-card__sec' }, [
        el('h4', { text: '紧急联系人' }),
        contacts.length ? el('p', { text: contacts.map(function (c, i) { return (i + 1) + '. ' + c.name + '（' + (c.relation || '家属') + '）' + c.phone; }).join(' ； ') }) : el('p', { text: '暂未填写紧急联系人。' })
      ])
    ].filter(Boolean));
  }
  function syncA4Print() {
    var box = $('a4Print');
    if (box) box.replaceChildren(buildA4Card(true));
  }
  function openA4NotesEdit() {
    var notes = readA4Notes();
    var cInput = el('textarea', { maxlength: 200, placeholder: '例如：高血压、2型糖尿病（本机保存，打印同步带上）' });
    cInput.value = notes.chronic;
    var aInput = el('textarea', { maxlength: 200, placeholder: '例如：青霉素过敏，或填写暂未发现过敏' });
    aInput.value = notes.allergy;
    openSheet('补充慢病与过敏记录');
    setBack(openA4Preview);
    fill($('sheetBody'), [
      el('div', { class: 'stack' }, [
        el('label', { class: 'field' }, [el('span', { text: '慢病记录' }), cInput]),
        el('label', { class: 'field' }, [el('span', { text: '过敏记录' }), aInput])
      ]),
      el('p', { class: 'fine', text: '补充后仅保存在本机随身卡中，方便打印带去医院给医生参考。' })
    ]);
    fill($('sheetFoot'), [act('保存并返回随身卡', function () {
      writeA4Notes({ chronic: cInput.value.trim(), allergy: aInput.value.trim() });
      syncA4Print();
      A.toast('慢病与过敏记录已更新', 'ok');
      openA4Preview();
    }, 'btn--xl btn--wide')]);
  }
  function openA4Preview() {
    syncA4Print();
    openSheet('A4 随身就诊卡');
    fill($('sheetBody'), [
      buildA4Card(false),
      el('p', { class: 'fine', text: '点击下方按钮会隐藏手机界面，仅打印单页 A4 随身卡。' })
    ]);
    fill($('sheetFoot'), [act('打印 A4 随身卡', function () {
      syncA4Print();
      window.print();
    }, 'btn--xl btn--wide')]);
  }

  /* ---------- 就诊 Tab ---------- */
  function renderVisit() {
    var t = S.today, box = $('flowCard');
    renderExamUpload();
    var nv = t && t.nextVisit;
    if (!t) box.replaceChildren(empty('正在读取…'));
    else if (!nv) {
      box.replaceChildren(el('div', { class: 'start' }, [
        el('h2', { text: '还没填下次就诊' }),
        el('p', { text: '填好科室、楼层和一句话说明，老人端问路卡就能举给别人看。' }),
        act('填写流程卡', openFlowEdit, 'btn--wide')
      ]));
    } else {
      box.replaceChildren(el('article', { class: 'flow' }, [
        nv.isDemo ? el('span', { class: 'demo-badge', style: 'margin-bottom:8px', text: '演示用 · 非真实挂号' }) : null,
        el('p', { class: 'flow__when', text: whenLong(nv.at) + (nv.hospitalName ? ' · ' + nv.hospitalName : '') }),
        el('p', { class: 'flow__where', text: (nv.dept || '科室未填') + ' 在 ' + (nv.floor || '楼层未填') }),
        nv.note ? el('p', { class: 'flow__note', text: nv.note }) : el('p', { class: 'flow__note', text: '还没写说明，可以补一句怎么走。' })
      ].filter(Boolean)));
    }
    var items = [];
    if (nv && nv.at) items.push({ at: nv.at, title: '下次就诊：' + (nv.dept || '科室未填') + (nv.isDemo ? '（演示代挂号）' : ''), sub: [nv.hospitalName, nv.floor, nv.note].filter(Boolean).join('，') || '流程卡已填', cls: Date.parse(nv.at) > Date.now() ? 'is-future' : '' });
    var undated = [];
    S.visits.forEach(function (v) {
      var at = v.appointmentAt || v.finishedAt;
      if (!at) { if (v.status !== 'finished') undated.push(v); return; }
      if (nv && nv.at === v.appointmentAt) return;
      items.push({ at: at, title: (v.dept || '就诊') + (v.isDemo ? '（演示代挂号）' : ''), sub: [v.hospitalName, VISIT_STATUS[v.status] || '状态待确认'].filter(Boolean).join(' · '), cls: v.status === 'finished' ? 'is-done' : Date.parse(at) > Date.now() ? 'is-future' : '' });
    });
    S.exams.forEach(function (x) {
      if (!x.createdAt) return;
      var ready = x.result && x.result.status === 'ready';
      items.push({ at: (ready && x.result.reportedAt) || x.createdAt, title: '检查：' + (x.title || '检查单'), sub: ready ? '结果已出，原件请交医生看' : '等结果', cls: ready ? 'is-done' : '' });
    });
    arr(t && t.checkins).forEach(function (c) {
      if (c.type === 'arrived') items.push({ at: c.at, title: '她按了「到了」', sub: '到院打卡', cls: 'is-done' });
      if (c.type === 'lost') items.push({ at: c.at, title: '她按了「找不到路」', sub: c.ackAt ? '家属已确认' : '家属还没确认', cls: '' });
    });
    items.sort(function (a, b) { return Date.parse(b.at) - Date.parse(a.at); });
    var tl = $('timeline');
    var nodes = undated.map(function (v) {
      return el('li', { class: 'is-future' }, [el('time', { text: '进行中，时间未填' }), el('b', { text: v.dept || '就诊' }), el('span', { text: VISIT_STATUS[v.status] || '状态待确认' })]);
    });
    if (!items.length && !nodes.length) { tl.replaceChildren(el('li', { class: 'is-future' }, [el('b', { text: '还没有就医记录' }), el('span', { text: '到院打卡、检查和复诊会按时间排在这里。' })])); return; }
    nodes = nodes.concat(items.slice(0, 30).map(function (i) {
      return el('li', { class: i.cls }, [el('time', { text: whenLong(i.at) }), el('b', { text: i.title }), el('span', { text: i.sub })]);
    }));
    tl.replaceChildren.apply(tl, nodes);
  }
  function openFlowEdit() {
    var nv = (S.today && S.today.nextVisit) || {};
    var p = nv.at ? parts(nv.at) : null;
    var V = {
      date: p ? p.year + '-' + p.month + '-' + p.day : addDays(todayYmd(), 1),
      time: p ? p.hour + ':' + p.minute : '09:00',
      dept: nv.dept || '', floor: nv.floor || '', note: nv.note || ''
    };
    openSheet('编辑流程卡');
    function chipRow(list, key, input) {
      return el('div', { class: 'chips' }, list.map(function (v) {
        return el('button', { type: 'button', onclick: function () { V[key] = v; input.value = v; } }, v);
      }));
    }
    var date = el('input', { type: 'date', value: V.date, min: todayYmd(), 'aria-label': '就诊日期' });
    var time = el('input', { type: 'time', value: V.time, step: 300, 'aria-label': '就诊时间' });
    var dept = el('input', { type: 'text', value: V.dept, maxlength: 120, placeholder: '例如：心内科' });
    var floor = el('input', { type: 'text', value: V.floor, maxlength: 40, placeholder: '例如：3楼' });
    var note = el('textarea', { maxlength: 240, placeholder: '一句话说明怎么走，例如：坐 3 号电梯上楼' });
    note.value = V.note;
    date.addEventListener('change', function () { V.date = date.value; });
    time.addEventListener('change', function () { V.time = time.value; });
    dept.addEventListener('input', function () { V.dept = dept.value; });
    floor.addEventListener('input', function () { V.floor = floor.value; });
    note.addEventListener('input', function () { V.note = note.value; });
    fill($('sheetBody'), [
      el('h3', { class: 'group-title', text: '哪天几点' }),
      el('div', { class: 'stack' }, [
        el('label', { class: 'field' }, [el('span', { text: '日期' }), date]),
        el('label', { class: 'field' }, [el('span', { text: '时间' }), time]),
        chipRow(['08:00', '08:30', '09:00', '10:00', '13:30', '14:30'], 'time', time)
      ]),
      el('h3', { class: 'group-title', text: '去哪个科' }),
      el('div', { class: 'stack' }, [chipRow(['心内科', '内分泌科', '神经内科', '呼吸内科', '消化内科', '老年医学科', '骨科', '眼科'], 'dept', dept), el('label', { class: 'field' }, [el('span', { text: '科室' }), dept])]),
      el('h3', { class: 'group-title', text: '在几楼' }),
      el('div', { class: 'stack' }, [chipRow(['1楼', '2楼', '3楼', '4楼', '5楼', '6楼'], 'floor', floor), el('label', { class: 'field' }, [el('span', { text: '楼层' }), floor])]),
      el('h3', { class: 'group-title', text: '一句话说明' }),
      el('div', { class: 'stack' }, [chipRow(['到大厅后联系家人陪你上楼', '坐电梯上楼，出电梯看指示牌', '先到一楼窗口取号'], 'note', note), el('label', { class: 'field' }, [el('span', { text: '说明' }), note])])
    ]);
    var btns = [act('保存流程卡', async function () {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(V.date) || !/^\d{2}:\d{2}$/.test(V.time)) { A.toast('请选好日期和时间', 'warn'); return; }
      var at = new Date(V.date + 'T' + V.time + ':00+08:00');
      if (isNaN(at)) { A.toast('日期或时间不对，请重选', 'warn'); return; }
      var clean = function (s) { s = String(s || '').trim(); return s ? s : null; };
      var r = await post('/api/family/profile', { nextVisit: { at: at.toISOString(), dept: clean(V.dept), floor: clean(V.floor), note: clean(V.note) } });
      if (r.ok) { closeSheet(); A.toast('流程卡已保存，老人端问路卡同步更新', 'ok'); refreshSoon(); }
    }, 'btn--xl btn--wide')];
    if (nv.at) btns.push(act('清空下次就诊', async function () {
      var r = await post('/api/family/profile', { nextVisit: null });
      if (r.ok) { closeSheet(); A.toast('已清空下次就诊', 'ok'); refreshSoon(); }
    }, 'btn--ghost btn--wide'));
    fill($('sheetFoot'), [el('div', { class: 'stack' }, btns)]);
  }

  /* ---------- 我的 Tab ---------- */
  function row(kids) { return el('div', { class: 'row' }, kids); }
  function renderOnboard() {
    var box = $('onboardBlock'), t = S.today;
    if (!box || !t) return;
    var e = t.elder || {};
    var hasName = !!(e.name && String(e.name).trim());
    var hasPhone = arr(t.emergencyContacts).length > 0;
    var hasMed = arr(t.meds).length > 0;
    var doneCount = (hasName ? 1 : 0) + (hasPhone ? 1 : 0) + (hasMed ? 1 : 0);
    if (S.onboardOpen === null) S.onboardOpen = doneCount < 3;

    if (!S.onboardOpen) {
      var bar = el('button', {
        type: 'button', class: 'onboard__done',
        onclick: function () { S.onboardOpen = true; renderOnboard(); }
      }, [
        el('span', { text: '首次极简建档（已完成 ' + doneCount + ' / 3 项）' }),
        el('small', { text: '展开补录' })
      ]);
      box.replaceChildren(bar);
      return;
    }

    var nameInput = el('input', {
      type: 'text', maxlength: 40,
      value: S.onboardDraft.name,
      placeholder: hasName ? '已填：' + e.name + '（留空保持不变）' : '例如：妈妈 / 王秀兰'
    });
    var phoneInput = el('input', {
      type: 'tel', inputmode: 'tel', maxlength: 32,
      value: S.onboardDraft.phone,
      placeholder: hasPhone ? '已填 ' + arr(t.emergencyContacts).length + ' 位（留空保持不变）' : '例如：13900000001'
    });
    var drugInput = el('input', {
      type: 'text', maxlength: 120,
      value: S.onboardDraft.drugName,
      placeholder: hasMed ? '已填 ' + arr(t.meds).length + ' 种药（可再加一种）' : '例如：氨氯地平片'
    });
    nameInput.addEventListener('input', function () { S.onboardDraft.name = nameInput.value; });
    phoneInput.addEventListener('input', function () { S.onboardDraft.phone = phoneInput.value; });
    drugInput.addEventListener('input', function () { S.onboardDraft.drugName = drugInput.value; });

    var quickDrugs = ['氨氯地平片', '二甲双胍片', '阿托伐他汀钙片'];
    var card = el('div', { class: 'onboard' }, [
      el('div', { class: 'onboard__head' }, [
        el('h2', { id: 'onboardTitle', text: '首次极简建档（只需 3 样）' }),
        el('button', { type: 'button', class: 'link', onclick: function () { S.onboardOpen = false; renderOnboard(); } }, '收起')
      ]),
      el('div', { class: 'onboard__step' }, [
        el('label', { class: 'field' }, [el('span', { text: '1. 老人称呼' + (hasName ? '（已填）' : '') }), nameInput]),
        el('label', { class: 'field' }, [el('span', { text: '2. 紧急联系人电话' + (hasPhone ? '（已填）' : '') }), phoneInput]),
        el('label', { class: 'field' }, [el('span', { text: '3. 第一种药' + (hasMed ? '（已填）' : '') }), drugInput]),
        el('div', { class: 'chips' }, quickDrugs.map(function (dn) {
          return el('button', { type: 'button', onclick: function () { S.onboardDraft.drugName = dn; drugInput.value = dn; } }, dn);
        }))
      ]),
      act('保存建档', async function () {
        var nm = S.onboardDraft.name.trim();
        var ph = S.onboardDraft.phone.trim();
        var dn = S.onboardDraft.drugName.trim();
        if (!nm && !ph && !dn) { A.toast('请至少填写 1 项后再保存', 'warn'); return; }
        if (ph && !/^[+\d][\d ()+\-]{2,31}$/.test(ph)) { A.toast('紧急联系人电话格式不正确', 'warn'); return; }

        if (nm || ph) {
          var profileBody = {};
          if (nm) profileBody.elder = { name: nm };
          if (ph) {
            var cur = arr(t.emergencyContacts).map(function (c) {
              var item = { name: c.name || '家属', phone: c.phone };
              if (c.relation) item.relation = c.relation;
              return item;
            });
            var exists = cur.some(function (c) { return c.phone === ph; });
            if (!exists) {
              if (cur.length >= 10) { A.toast('紧急联系人最多 10 位', 'warn'); return; }
              cur.push({ name: '紧急联系人', phone: ph, relation: '家属' });
            }
            profileBody.emergencyContacts = cur;
          }
          var pr = await post('/api/family/profile', profileBody);
          if (!pr.ok) return;
        }
        if (dn) {
          var d = drugInfo(dn);
          var mr = await post('/api/meds', {
            drugName: dn,
            form: (d && d.form) || '片',
            startDate: todayYmd(),
            source: 'family',
            status: 'pending'
          });
          if (!mr.ok) return;
          applyMed(mr.data.med);
        }
        S.onboardDraft = { name: '', phone: '', drugName: '' };
        A.toast('建档信息已保存', 'ok');
        refreshSoon();
      }, 'btn--wide')
    ]);
    box.replaceChildren(card);
  }
  function renderMeSyncLogs() {
    var box = $('meSyncLogBox');
    if (!box) return;
    var logs = arr(S.logs);
    var countEl = $('meSyncLogCount');
    var todayStr = todayYmd();
    var todayLogs = logs.filter(function (l) { return ymdOf(l.at) === todayStr; });
    if (countEl) countEl.textContent = (todayLogs.length ? '今日 ' + todayLogs.length + ' 条' : '共 ' + logs.length + ' 条') + '记录';

    var ns = 'http://www.w3.org/2000/svg';
    var ico = document.createElementNS(ns, 'svg');
    ico.setAttribute('viewBox', '0 0 24 24');
    ico.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M5 6h14M5 11h14M5 16h9');
    ico.appendChild(p);

    var head = el('button', {
      type: 'button',
      class: 'sync-log-head' + (S.meLogsExpanded ? ' is-open' : ''),
      'aria-expanded': String(S.meLogsExpanded),
      onclick: function () {
        S.meLogsExpanded = !S.meLogsExpanded;
        var fw = box.querySelector('.fold-wrap');
        var hd = box.querySelector('.sync-log-head');
        var tg = box.querySelector('.sync-log-toggle span');
        if (fw && hd) {
          hd.classList.toggle('is-open', S.meLogsExpanded);
          hd.setAttribute('aria-expanded', String(S.meLogsExpanded));
          fw.classList.toggle('is-open', S.meLogsExpanded);
          if (tg) tg.textContent = S.meLogsExpanded ? '收起' : '展开查看';
        } else {
          renderMeSyncLogs();
        }
        if (S.meLogsExpanded && !S.logsLoaded) loadLogs().then(renderMeSyncLogs);
      }
    }, [
      el('div', { class: 'sync-log-head__left' }, [
        el('span', { class: 'sync-log-ico' }, [ico]),
        el('div', { class: 'sync-log-copy' }, [
          el('b', { text: '操作记录与同步日志' }),
          el('small', { text: logs.length ? ('最近：' + logs[0].text.slice(0, 20) + (logs[0].text.length > 20 ? '…' : '')) : '查看设备同步与家人操作记录' })
        ])
      ]),
      el('span', { class: 'sync-log-toggle' }, [
        el('span', { text: S.meLogsExpanded ? '收起' : '展开查看' }),
        el('span', { class: 'chev', 'aria-hidden': 'true', text: '▾' })
      ])
    ]);

    var previewItems = logs.slice(0, 4).map(function (l) {
      return el('li', {}, [
        el('span', { text: l.text }),
        el('time', { class: 'num', text: hhmm(l.at) })
      ]);
    });
    var inner = el('div', { class: 'sync-log-body' }, [
      previewItems.length
        ? el('ul', { class: 'sync-log-preview' }, previewItems)
        : el('p', { class: 'fine', text: S.logsLoaded ? '暂无同步记录。' : '正在读取同步日志…' }),
      el('div', { class: 'sync-log-more' }, [
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--soft btn--wide',
          onclick: function () { openLogs('logs'); }
        }, '完整同步日志'),
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--ghost btn--wide',
          onclick: function () { openLogs('traces'); }
        }, '操作轨迹')
      ])
    ]);
    var fold = el('div', { class: 'fold-wrap' + (S.meLogsExpanded ? ' is-open' : '') }, [
      el('div', { class: 'fold-inner' }, [inner])
    ]);
    box.replaceChildren(head, fold);
  }
  function renderVoiceToggleState() {
    var btn = $('toggleVoiceReply');
    var sw = $('toggleVoiceSwitch');
    if (!btn || !sw) return;
    var on = window.FamilyAiAssistant && window.FamilyAiAssistant.isVoiceEnabled ? window.FamilyAiAssistant.isVoiceEnabled() : true;
    btn.setAttribute('aria-pressed', String(on));
    sw.classList.toggle('is-on', on);
  }
  function renderMe() {
    var t = S.today;
    if (!t) return;
    renderOnboard();
    renderMeSyncLogs();
    renderVoiceToggleState();
    var e = t.elder || {};
    fill($('elderPanel'), [
      row([el('div', { class: 'row__main' }, [el('span', { text: '称呼' }), el('b', { text: e.name || '未填' })])]),
      row([el('div', { class: 'row__main' }, [el('span', { text: '年龄' }), el('b', { text: e.age != null ? e.age + ' 岁' : '未填' })])]),
      row([el('div', { class: 'row__main' }, [el('span', { text: '家庭住址（急救时老人端会念出来）' }), el('b', { text: t.homeAddress || '未填' })])])
    ]);
    var contacts = arr(t.emergencyContacts);
    fill($('contactPanel'), contacts.length ? contacts.map(function (c) {
      return row([
        el('span', { class: 'avatar', text: (c.name || '?').slice(0, 1) }),
        el('div', { class: 'row__main' }, [el('b', { text: c.name }), el('span', { text: (c.relation || '家属') + '，' + c.phone })]),
        el('a', { class: 'row__tel', href: 'tel:' + String(c.phone).replace(/[^\d+]/g, ''), 'aria-label': '拨打 ' + c.name }, [ICON_TEL(), '打电话'])
      ]);
    }) : [row([el('div', { class: 'row__main' }, [el('b', { text: '还没填紧急联系人' }), el('span', { text: '她连点 3 次打电话时，会优先呼叫这里排第一的家人。' })])])]);
    var me = channel.me && channel.me.memberId;
    fill($('memberPanel'), arr(t.members).map(function (m) {
      return row([
        el('span', { class: 'avatar', text: (m.name || '?').slice(0, 1) }),
        el('div', { class: 'row__main' }, [
          el('b', { text: m.name + (m.id === me ? '（我）' : '') }),
          el('span', { text: (m.role === 'admin' ? '管理员' : '家人') + '，' + (m.status === 'removed' ? '已退出' : m.joinedAt ? md(ymdOf(m.joinedAt)) + '加入' : '已加入') })
        ])
      ]);
    }));
  }
  function renderInvite() {
    var box = $('invitePanel'), qr = el('div', { class: 'invite__qr', 'aria-hidden': 'true' });
    var url = location.origin + '/family';
    try { qr.innerHTML = E.qrSvg(url, { ecl: 'M', size: 100 }); } catch (_e) { qr.textContent = '二维码'; }
    var copyBtn = el('button', {
      type: 'button', class: 'btn btn--sm btn--soft',
      onclick: function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(function () {
            A.toast('已复制家庭访问地址', 'ok');
          }).catch(function () { window.prompt('复制下面的家庭访问地址：', url); });
        } else {
          window.prompt('复制下面的家庭访问地址：', url);
        }
      }
    }, '复制访问地址');
    fill(box, [qr, el('div', {}, [
      el('b', { text: '邀请家人一起看' }),
      el('p', { text: '家人扫码即可打开本家庭页面查看，成员列表为只读展示，不带任何登录凭证。' }),
      el('p', { class: 'invite__url', text: url }),
      el('div', { class: 'invite__acts' }, [copyBtn])
    ])]);
  }
  function openProfileEdit() {
    var t = S.today || {}, e = t.elder || {};
    var P = { name: e.name || '', age: e.age == null ? null : e.age, home: t.homeAddress || '' };
    openSheet('修改老人资料');
    function draw() {
      var name = el('input', { type: 'text', value: P.name, maxlength: 40, placeholder: '例如：妈妈 / 王秀兰' });
      name.addEventListener('input', function () { P.name = name.value; });
      var home = el('textarea', { maxlength: 240, placeholder: '急救时老人端会念出这个地址' });
      home.value = P.home;
      home.addEventListener('input', function () { P.home = home.value; });
      fill($('sheetBody'), [
        el('label', { class: 'field' }, [el('span', { text: '称呼' }), name]),
        el('h3', { class: 'group-title', text: '年龄' }),
        stepper('年龄', null, P.age, function (v) { return v + ' 岁'; }, function (v) { P.age = v; draw(); }, 0, 130, 70),
        el('h3', { class: 'group-title', text: '家庭住址' }),
        el('label', { class: 'field' }, [el('span', { text: '住址' }), home])
      ]);
    }
    draw();
    fill($('sheetFoot'), [act('保存', async function () {
      var body = {}, elder = {};
      var nm = P.name.trim();
      if (nm && nm !== (e.name || '')) elder.name = nm;
      if (P.age !== (e.age == null ? null : e.age)) elder.age = P.age;
      if (Object.keys(elder).length) body.elder = elder;
      var hm = P.home.trim() || null;
      if (hm !== (t.homeAddress || null)) body.homeAddress = hm;
      if (!Object.keys(body).length) { A.toast('没有改动', 'warn'); return; }
      var r = await post('/api/family/profile', body);
      if (r.ok) { closeSheet(); A.toast('资料已保存', 'ok'); refreshSoon(); }
    }, 'btn--xl btn--wide')]);
  }
  function openContactEdit() {
    var list = arr(S.today && S.today.emergencyContacts).map(function (c) { return { name: c.name || '', phone: c.phone || '', relation: c.relation || '' }; });
    if (!list.length) list.push({ name: '', phone: '', relation: '' });
    openSheet('紧急联系人');
    function draw() {
      var kids = list.map(function (c, i) {
        var n = el('input', { type: 'text', value: c.name, maxlength: 40, placeholder: '名字' });
        var p = el('input', { type: 'tel', inputmode: 'tel', value: c.phone, maxlength: 32, placeholder: '电话' });
        var r = el('input', { type: 'text', value: c.relation, maxlength: 40, placeholder: '关系，例如：女儿' });
        n.addEventListener('input', function () { c.name = n.value; });
        p.addEventListener('input', function () { c.phone = p.value; });
        r.addEventListener('input', function () { c.relation = r.value; });
        return el('div', { class: 'med' }, [
          el('div', { class: 'med__top' }, [el('b', { text: '第 ' + (i + 1) + ' 位' }), el('button', { type: 'button', class: 'link', onclick: function () { list.splice(i, 1); draw(); } }, '删除')]),
          el('label', { class: 'field' }, [el('span', { text: '名字' }), n]),
          el('label', { class: 'field' }, [el('span', { text: '电话' }), p]),
          el('label', { class: 'field' }, [el('span', { text: '关系' }), r])
        ]);
      });
      if (list.length < 10) kids.push(el('button', { type: 'button', class: 'btn btn--ghost btn--wide', onclick: function () { list.push({ name: '', phone: '', relation: '' }); draw(); } }, '＋ 再加一位'));
      fill($('sheetBody'), [el('div', { class: 'stack' }, kids), el('p', { class: 'fine', text: '排在第一位的人会最先被联系。' })]);
    }
    draw();
    fill($('sheetFoot'), [act('保存联系人', async function () {
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var c = list[i], name = c.name.trim(), phone = c.phone.trim(), rel = c.relation.trim();
        if (!name && !phone) continue;
        if (!name || !/^[+\d][\d ()+\-]{2,31}$/.test(phone)) { A.toast('第 ' + (i + 1) + ' 位的名字或电话不完整', 'warn'); return; }
        var item = { name: name, phone: phone };
        if (rel) item.relation = rel;
        out.push(item);
      }
      var r = await post('/api/family/profile', { emergencyContacts: out });
      if (r.ok) { closeSheet(); A.toast('紧急联系人已保存', 'ok'); refreshSoon(); }
    }, 'btn--xl btn--wide')]);
  }
  function renderCacheInfo() {
    var c = readCache();
    $('cacheInfo').textContent = c && c.at ? '最近一次缓存：' + when(c.at) : '本机没有缓存';
  }

  /* ---------- 日志与智能体协同轨迹抽屉（委托给 FamilyAgentDrawer） ---------- */
  function renderLogBadge() {
    if (window.FamilyAgentDrawer) window.FamilyAgentDrawer.renderBadge();
  }
  function openLogs(tab) {
    if (window.FamilyAgentDrawer) window.FamilyAgentDrawer.open(tab);
  }
  function closeLogs() {
    if (window.FamilyAgentDrawer) window.FamilyAgentDrawer.close();
  }

  /* ---------- Tab 切换 ---------- */
  var TABS = ['today', 'meds', 'visit', 'me'];
  function switchTab(name, keepScroll) {
    if (TABS.indexOf(name) < 0) name = 'today';
    if (S.tab && S.tab !== name) S.tabScrollY[S.tab] = window.scrollY || 0;
    S.tab = name;
    if (name === 'today' && S.unreadElderProposal) {
      S.unreadElderProposal = false;
      renderTabBadges();
    }
    TABS.forEach(function (k) {
      $('view-' + k).hidden = k !== name;
      $('tab-' + k).setAttribute('aria-selected', String(k === name));
      $('tab-' + k).tabIndex = k === name ? 0 : -1;
    });
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    if (!keepScroll) {
      if (name === 'today' && S.tabScrollY.today) {
        var backY = S.tabScrollY.today;
        requestAnimationFrame(function () { window.scrollTo(0, backY); });
      } else {
        window.scrollTo(0, 0);
      }
    }
    if (name === 'me') { renderCacheInfo(); renderMeSyncLogs(); renderVoiceToggleState(); }
    if (window.FamilyRadarPanels && window.FamilyRadarPanels.renderRadarBanner) {
      window.FamilyRadarPanels.renderRadarBanner();
    }
  }

  /* ---------- 双向呼叫全球来电卡（挂号使用独立 #bookingSheet，挂断电话绝不关闭挂号窗） ---------- */
  function startRingtone() {
    try { if (E.audio && E.audio.playRingtone) E.audio.playRingtone(); } catch (_e) { /* ignore */ }
  }
  function stopRingtone() {
    try { if (E.audio && E.audio.stopRingtone) E.audio.stopRingtone(); } catch (_e) { /* ignore */ }
  }
  function clearCallTick() {
    if (callTickTimer) { clearInterval(callTickTimer); callTickTimer = null; }
  }
  function realDialHref() {
    var contacts = arr(S.today && S.today.emergencyContacts);
    var rawPhone = (contacts[0] && contacts[0].phone) || '13900000001';
    var cleaned = String(rawPhone).replace(/[^\d+]/g, '');
    return 'tel:' + (cleaned || '13900000001');
  }
  function syncCallFromToday() {
    var rawAc = S.today && S.today.activeCall;
    var ac = isElderCall(rawAc) ? rawAc : null;
    if (!ac) {
      if (S.call) {
        stopRingtone();
        clearCallTick();
        S.call = null;
        S.bookingDone = null;
        renderCallModal();
        if (window.FamilyRadarPanels) window.FamilyRadarPanels.refreshBookingCallStatus();
      }
      return;
    }
    var prevId = S.call && S.call.id;
    var prevStatus = S.call && S.call.status;
    S.call = ac;
    if (ac.booking && !S.bookingDone) S.bookingDone = ac.booking;
    if (ac.status === 'ringing') {
      if (prevId !== ac.id || prevStatus !== 'ringing') {
        S.bookingDone = null;
        startRingtone();
      }
    } else if (ac.status === 'answered') {
      stopRingtone();
    }
    renderCallModal();
    if (window.FamilyRadarPanels) window.FamilyRadarPanels.refreshBookingCallStatus();
  }
  async function hangupActiveCall() {
    if (!S.call) return;
    var r = await post('/api/calls/' + encodeURIComponent(S.call.id) + '/cancel', {});
    if (r.ok) {
      S.call = null;
      renderCallModal();
      // 通话挂断时绝不自动关闭独立挂号弹窗
      if (window.FamilyRadarPanels) window.FamilyRadarPanels.refreshBookingCallStatus();
      refreshSoon();
    }
  }
  function renderCallModal() {
    var modal = $('callModal');
    if (!modal) return;
    // 跨 Tab 紧急呼叫统一由顶部 #globalEmergencyBar 置顶呈现，避免强行劫持当前页面
    clearCallTick();
    modal.hidden = true;
    modal.replaceChildren();
    renderGlobalEmergency();
    syncEmergencyTimer();
  }

  /* ---------- 总渲染 ---------- */
  function render() {
    if (S.revoked) return;
    renderBar(); renderGlobalEmergency(); renderAlarm(); renderTabBadges();
    if (window.FamilyRadarPanels) window.FamilyRadarPanels.renderAll();
    renderMeds(); renderVisit(); renderMe(); renderLogBadge(); syncA4Print(); syncSosTimer(); syncEmergencyTimer();
  }

  /* ---------- 失效态 ---------- */
  function revoke(err) {
    if (S.revoked) return;
    S.revoked = true;
    clearInterval(sosTimer); sosTimer = null;
    clearInterval(noticeTimeoutTimer); noticeTimeoutTimer = null;
    clearInterval(emergTickTimer); emergTickTimer = null;
    clearCallTick(); stopRingtone(); S.call = null; renderCallModal();
    clearTimeout(examRetryTimer); examRetryTimer = null;
    try { channel.stop(); } catch (_e) { /* ignore */ }
    try { localStorage.removeItem(CACHE_KEY); } catch (_e) { /* ignore */ }
    if (window.FamilyRadarPanels) window.FamilyRadarPanels.closeBookingSheet();
    if (window.FamilyReviewPage) window.FamilyReviewPage.close();
    if (window.FamilyAiAssistant) window.FamilyAiAssistant.close();
    closeSheet(); closeLogs();
    $('app').hidden = true;
    $('revokedText').textContent = (err && err.message) || '该成员已退出家人协作，请联系管理员重新邀请。';
    $('revoked').hidden = false;
    A.mountRoleSwitcher($('revokedRole'), token);
  }

  /* ---------- 实时通道 ---------- */
  var channel = E.createLiveChannel({
    token: token,
    client: api,
    onSnapshot: function (s) {
      if (!s) return;
      S.todos = arr(s.todos); S.visits = arr(s.visits); S.exams = arr(s.exams);
      if (s.latestLocation) S.latestLocation = s.latestLocation;
      if (Array.isArray(s.recommendedHospitals)) S.recommendedHospitals = s.recommendedHospitals;
      if (Array.isArray(s.customHospitals)) S.customHospitals = s.customHospitals;
      if (s.routeGuide) S.routeGuide = s.routeGuide;
      if (Array.isArray(s.anbanProposals)) {
        S.anbanProposals = s.anbanProposals;
        if (window.FamilyAgentDrawer) window.FamilyAgentDrawer.onProposals(S.anbanProposals);
      }
      if (s.anbanMemorySummary) S.anbanMemorySummary = s.anbanMemorySummary;
      if (Array.isArray(s.recentElderNotices)) S.recentElderNotices = s.recentElderNotices;
      if (s.latestMedNotices && typeof s.latestMedNotices === 'object') S.latestMedNotices = s.latestMedNotices;
      if (Object.prototype.hasOwnProperty.call(s, 'globalEmergency')) S.globalEmergency = s.globalEmergency || null;
      if (typeof s.elderOnline === 'boolean') S.elderOnline = s.elderOnline;
      render();
    },
    onRevoked: revoke,
    onStatus: function (st) {
      var was = S.sse;
      S.sse = st;
      if (st === 'offline' || st === 'reconnecting') {
        S.online = false;
        render();
      } else if (st === 'live') {
        S.online = true;
        renderBar();
        if (was !== 'live') { loadToday(); loadLogs(); }
      } else {
        renderBar();
      }
    },
    onEvent: function (type, evt) {
      if (S.revoked) return;
      var d = (evt && evt.data) || {};
      if (type === 'todo.updated') {
        if (d.resource === 'elder_notice') {
          if (d.action === 'delivered') {
            var deliveredIds = Array.isArray(d.noticeIds) ? d.noticeIds : (d.noticeId ? [d.noticeId] : []);
            var delAt = d.deliveredAt || new Date().toISOString();
            deliveredIds.forEach(function (id) {
              var prevN = arr(S.recentElderNotices).filter(function (n) { return n && n.id === id; })[0];
              if (prevN) {
                upsertElderNotice(Object.assign({}, prevN, {
                  deliveredAt: prevN.deliveredAt || delAt,
                  receiptState: noticeRank(prevN) >= 1 ? prevN.receiptState : 'delivered'
                }), true);
              }
            });
            S.elderOnline = true;
            renderBar();
          } else if (d.action === 'acked') {
            var ackId = d.noticeId || d.ref;
            var existing = arr(S.recentElderNotices).filter(function (n) { return n && n.id === ackId; })[0];
            var ackAction = d.ackAction || (d.kind === 'med_remind' ? 'taken' : 'seen');
            var updatedNotice = Object.assign({}, existing || {
              id: ackId,
              kind: d.kind || 'med_remind',
              targetId: d.targetId || null,
              drugName: d.drugName || null,
              createdAt: d.createdAt || d.ackedAt || new Date().toISOString()
            }, {
              status: 'acked',
              receiptState: d.receiptState || ackAction,
              ackAction: ackAction,
              deliveredAt: d.deliveredAt || (existing && existing.deliveredAt) || d.ackedAt || new Date().toISOString(),
              seenAt: d.seenAt || (existing && existing.seenAt) || d.ackedAt || new Date().toISOString(),
              takenAt: d.takenAt || (ackAction === 'taken' ? d.ackedAt : null),
              ackedAt: d.ackedAt || new Date().toISOString(),
              ackLabel: d.ackLabel || (ackAction === 'taken' ? '已吃药，告诉家人' : (d.kind === 'med_remind' ? '先知道了' : '我知道了'))
            });
            upsertElderNotice(updatedNotice, true);
            renderBar();
            A.toast(
              ackAction === 'taken'
                ? '妈妈已反馈服药'
                : (d.kind === 'med_remind' ? '妈妈已看到提醒' : '妈妈已确认收到'),
              'ok',
              3500
            );
          } else if (d.action === 'created' && typeof d.elderOnline === 'boolean') {
            S.elderOnline = d.elderOnline;
            renderBar();
          }
          refreshSoon();
          return;
        }
        if (d.resource === 'proposal') {
          var pid = d.proposalId || d.ref;
          if (d.kind === 'care_checkin' && d.callId && d.status === 'pending_approval') {
            S.globalEmergency = {
              callId: d.callId,
              kind: 'urgent_proposal',
              status: 'pending',
              title: '妈妈正在呼叫你',
              at: d.emergencyAt || new Date().toISOString(),
              text: '妈妈发起急症求助，请立即联系'
            };
            renderGlobalEmergency();
          }
          if ((d.action === 'created' || d.action === 'merged') && d.origin === 'elder_request') {
            markProposalHighlight(pid);
            if (S.tab !== 'today') {
              S.unreadElderProposal = true;
              renderTabBadges();
            }
            A.toast('收到妈妈的新请求，可在「今天」首页核对', 'warn', 4500);
          }
          loadProposals();
          if (d.action === 'approved' || d.action === 'dismissed') {
            loadToday();
            loadLogs();
          } else {
            refreshSoon();
          }
          return;
        }
        // D1 复用 todo.updated：resource = meds | checkin | profile，或原有待办变化；一律以 /api/today 为准重读。
        refreshSoon();
        if (d.resource === 'checkin' && d.checkin && d.action === 'created' && d.checkin.type !== 'ok') {
          A.toast('她刚按了「' + (PRESS[d.checkin.type] || '按键') + '」', d.checkin.type === 'emergency' ? 'error' : 'warn', 5000);
        }
        return;
      }
      if (type === 'voice.incoming') {
        if (d.templateId || d.source === 'agent_voice') return;
        S.call = {
          id: d.callId,
          status: d.status || 'ringing',
          deadlineAt: d.deadlineAt,
          timeoutSec: d.timeoutSec || 5,
          triggerLabel: d.triggerLabel || null,
          source: d.source || 'elder_emergency_call',
          booking: null
        };
        S.bookingDone = null;
        startRingtone();
        renderCallModal();
        if (window.FamilyRadarPanels) {
          window.FamilyRadarPanels.renderElderAction();
          window.FamilyRadarPanels.refreshBookingCallStatus();
        }
        refreshSoon();
        return;
      }
      if (type === 'voice.answered') {
        if (d.templateId || d.source === 'agent_voice') return;
        if (d.status === 'answered') {
          stopRingtone();
          S.call = Object.assign({}, S.call || {}, { id: d.callId, status: 'answered', answeredAt: d.answeredAt });
          renderCallModal();
        } else if (d.status === 'missed_escalated') {
          stopRingtone();
          clearCallTick();
          S.call = null;
          renderCallModal();
          A.toast('妈的来电未接听，老人端已弹出 120 呼叫卡', 'error', 6000);
        } else if (d.status === 'cancelled' || d.status === 'ended') {
          stopRingtone();
          clearCallTick();
          S.call = null;
          renderCallModal();
          A.toast(d.status === 'cancelled' ? '妈已取消呼叫' : '通话已结束', 'warn');
        }
        // 通话状态变化绝不自动关闭独立挂号弹窗
        if (window.FamilyRadarPanels) window.FamilyRadarPanels.refreshBookingCallStatus();
        refreshSoon();
        return;
      }
      if (type === 'location.updated') {
        if (d.kind === 'realtime_report' && d.location) {
          S.latestLocation = d.location;
          if (Array.isArray(d.recommendedHospitals)) S.recommendedHospitals = d.recommendedHospitals;
          if (S.today) {
            S.today.latestLocation = d.location;
            if (Array.isArray(d.recommendedHospitals)) S.today.recommendedHospitals = d.recommendedHospitals;
          }
          if (window.FamilyRadarPanels) {
            window.FamilyRadarPanels.renderLocationAndRouteAll();
            window.FamilyRadarPanels.refreshBookingIfOpen();
          }
          A.toast('老人位置已更新：' + (d.location.label || '最新定位'), 'info', 2600);
        }
        refreshSoon();
        return;
      }
      if (type === 'agent.trace') {
        if (window.FamilyAgentDrawer) window.FamilyAgentDrawer.onTraceEvent(d);
        return;
      }
      if (type === 'hospital.exam_reported' || type === 'hospital.visit_finished') {
        if (window.FamilyRadarPanels) window.FamilyRadarPanels.onHospitalEvent(type, d);
        return;
      }
      if (['reminder.banner', 'member.revoked'].indexOf(type) >= 0) refreshSoon();
    }
  });

  /* ---------- 事件绑定 ---------- */
  document.querySelectorAll('.tab').forEach(function (b) {
    b.addEventListener('click', function () { switchTab(b.dataset.tab); });
    b.addEventListener('keydown', function (e) {
      var i = TABS.indexOf(b.dataset.tab);
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        var next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
        switchTab(next); $('tab-' + next).focus();
      }
    });
  });
  window.addEventListener('hashchange', function () { switchTab(location.hash.slice(1)); });
  var logOpenBtn = $('logOpen');
  if (logOpenBtn) logOpenBtn.addEventListener('click', openLogs);
  var voiceToggleBtn = $('toggleVoiceReply');
  if (voiceToggleBtn) {
    voiceToggleBtn.addEventListener('click', function () {
      if (!window.FamilyAiAssistant || !window.FamilyAiAssistant.setVoiceEnabled) return;
      var cur = window.FamilyAiAssistant.isVoiceEnabled ? window.FamilyAiAssistant.isVoiceEnabled() : true;
      window.FamilyAiAssistant.setVoiceEnabled(!cur);
      renderVoiceToggleState();
      A.toast(!cur ? '已开启助手语音回执播报' : '已关闭助手语音回执播报', 'info', 2200);
    });
  }
  document.querySelectorAll('[data-drawer-close]').forEach(function (b) { b.addEventListener('click', closeLogs); });
  document.querySelectorAll('[data-sheet-close]').forEach(function (b) { b.addEventListener('click', closeSheet); });
  document.querySelectorAll('[data-booking-close]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (window.FamilyRadarPanels) window.FamilyRadarPanels.closeBookingSheet();
    });
  });
  $('sheetBack').addEventListener('click', function () { if (sheetBackFn) sheetBackFn(); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (window.FamilyReviewPage && window.FamilyReviewPage.isOpen()) {
      window.FamilyReviewPage.close();
    } else if ($('bookingSheet') && !$('bookingSheet').hidden) {
      if (window.FamilyRadarPanels) window.FamilyRadarPanels.closeBookingSheet();
    } else if (!$('sheet').hidden) closeSheet();
    else if (window.FamilyAiAssistant && window.FamilyAiAssistant.isOpen()) window.FamilyAiAssistant.close();
    else if (!$('logDrawer').hidden) closeLogs();
  });
  $('medAdd').addEventListener('click', function () { openFlow(); });
  $('flowEdit').addEventListener('click', openFlowEdit);
  $('a4Btn').addEventListener('click', openA4Preview);
  window.addEventListener('beforeprint', syncA4Print);
  $('profileEdit').addEventListener('click', openProfileEdit);
  $('contactEdit').addEventListener('click', openContactEdit);
  $('clearCache').addEventListener('click', function () {
    try { localStorage.removeItem(CACHE_KEY); } catch (_e) { /* ignore */ }
    renderCacheInfo(); A.toast('本机缓存已清除', 'ok');
  });
  $('demoReset').addEventListener('click', async function () {
    if (!window.confirm('恢复演示数据会清空本户所有记录，确定吗？')) return;
    var r = await post('/api/demo/reset', {});
    if (r.ok) {
      stopRingtone();
      clearCallTick();
      S.call = null;
      S.bookingDone = null;
      S.latestLocation = null;
      S.recommendedHospitals = [];
      S.customHospitals = [];
      S.routeGuide = null;
      S.anbanProposals = [];
      S.anbanMemorySummary = null;
      S.recentElderNotices = [];
      S.latestMedNotices = {};
      S.globalEmergency = null;
      S.elderOnline = false;
      S.remindThrottleUntil = {};
      flippedWarnIds = {};
      S.unreadElderProposal = false;
      S.highlightProposalIds = {};
      Object.keys(highlightTimers).forEach(function (k) { clearTimeout(highlightTimers[k]); });
      highlightTimers = {};
      renderTabBadges();
      renderCallModal();
      renderGlobalEmergency();
      if (window.FamilyReviewPage) window.FamilyReviewPage.close();
      if (window.FamilyRadarPanels) window.FamilyRadarPanels.resetState();
      if (window.FamilyAgentDrawer) window.FamilyAgentDrawer.reset();
      if (window.FamilyAiAssistant) window.FamilyAiAssistant.reset();
      A.toast('已恢复演示数据', 'ok');
      setTimeout(function () { loadToday(); loadLogs(); channel.reconnect(); }, 300);
    }
  });
  window.addEventListener('offline', function () {
    S.online = false;
    S.sse = 'offline';
    render();
  });
  window.addEventListener('online', function () {
    S.online = true;
    loadToday();
    loadLogs();
    channel.reconnect();
  });
  setInterval(function () { if (!document.hidden && !S.revoked && navigator.onLine !== false) loadToday(); }, 60000);
  noticeTimeoutTimer = setInterval(function () {
    if (S.revoked || document.hidden) return;
    var needsFlip = false;
    arr(S.recentElderNotices).forEach(function (n) {
      if (!n || n.status !== 'pending' || flippedWarnIds[n.id]) return;
      if (Date.now() - Date.parse(n.createdAt || 0) >= 60000) {
        flippedWarnIds[n.id] = true;
        needsFlip = true;
      }
    });
    if (needsFlip && window.FamilyRadarPanels) {
      if (window.FamilyRadarPanels.renderAnbanHub) window.FamilyRadarPanels.renderAnbanHub();
      if (window.FamilyRadarPanels.renderMedListsOnly) window.FamilyRadarPanels.renderMedListsOnly();
    }
  }, 5000);

  /* ---------- 启动：挂载扩展模块，先画缓存，再拉实时 ---------- */
  if (window.FamilyAgentDrawer) {
    window.FamilyAgentDrawer.init({
      el: el,
      KIND: KIND,
      when: when,
      dayLabel: dayLabel,
      parts: parts,
      todayYmd: todayYmd,
      ymdOf: ymdOf,
      kindBadge: kindBadge,
      empty: empty,
      isOnline: function () { return S.online; },
      loadLogs: loadLogs
    });
  }
  if (window.FamilyRadarPanels) {
    window.FamilyRadarPanels.init({
      el: el,
      api: api,
      post: post,
      patch: patch,
      act: act,
      toast: A.toast,
      empty: empty,
      when: when,
      whenLong: whenLong,
      md: md,
      todayYmd: todayYmd,
      addDays: addDays,
      unitOf: unitOf,
      drugInfo: drugInfo,
      humanUse: humanUse,
      sayCard: sayCard,
      stockText: stockText,
      SOURCE: SOURCE,
      cdView: cdView,
      cdRank: cdRank,
      miniReceipt: miniReceipt,
      srcLine: srcLine,
      blister: blister,
      buildMedCardBody: buildMedCardBody,
      openEdit: openEdit,
      openFlow: openFlow,
      confirmMed: confirmMed,
      applyMed: applyMed,
      ackCheckin: ackCheckin,
      ackMissedCall: ackMissedCall,
      focusCallModal: function () {
        if (S.call) renderCallModal();
        else loadToday();
      },
      switchTab: switchTab,
      getTab: function () { return S.tab; },
      openSheet: openSheet,
      closeSheet: closeSheet,
      fill: fill,
      syncA4Print: syncA4Print,
      openA4Preview: openA4Preview,
      refreshSoon: refreshSoon,
      loadToday: loadToday,
      loadLogs: loadLogs,
      channel: channel,
      PRESS: PRESS,
      CAMPUSES: CAMPUSES,
      DEPT_REF: DEPT_REF,
      getToday: function () { return S.today; },
      getTodayAt: function () { return S.todayAt; },
      getExams: function () { return S.exams; },
      getActiveCall: function () { return S.call; },
      hangupActiveCall: hangupActiveCall,
      getLatestLocation: function () { return S.latestLocation || (S.today && S.today.latestLocation) || null; },
      getRecommendedHospitals: function () {
        if (S.recommendedHospitals.length) return S.recommendedHospitals;
        return arr(S.today && S.today.recommendedHospitals);
      },
      getCustomHospitals: function () {
        if (S.customHospitals && S.customHospitals.length) return S.customHospitals;
        return arr(S.today && S.today.customHospitals);
      },
      setCustomHospitals: function (list) {
        S.customHospitals = arr(list);
        if (S.today) S.today.customHospitals = arr(list);
      },
      setLocationData: function (loc, recs) {
        S.latestLocation = loc || null;
        S.recommendedHospitals = arr(recs);
        if (S.today) {
          S.today.latestLocation = loc || null;
          S.today.recommendedHospitals = arr(recs);
        }
      },
      getRouteGuide: function () { return S.routeGuide || (S.today && S.today.routeGuide) || null; },
      setRouteGuide: function (guide) {
        S.routeGuide = guide || null;
        if (S.today) S.today.routeGuide = guide || null;
      },
      getProposals: function () {
        if (S.anbanProposals && S.anbanProposals.length) return S.anbanProposals;
        return arr(S.today && S.today.anbanProposals);
      },
      getMemorySummary: function () {
        return S.anbanMemorySummary || (S.today && S.today.anbanMemorySummary) || null;
      },
      getElderNotices: function () {
        if (S.recentElderNotices && S.recentElderNotices.length) return S.recentElderNotices;
        return arr(S.today && S.today.recentElderNotices);
      },
      getLatestMedNotices: function () {
        return S.latestMedNotices || (S.today && S.today.latestMedNotices) || {};
      },
      getElderOnline: function () {
        return Boolean(S.elderOnline);
      },
      isSyncDown: isSyncDown,
      hhmm: hhmm,
      openLogs: openLogs,
      getLogs: function () { return S.logs; },
      getMedHistoryGroups: historyGroups,
      saveTodayScroll: function () { S.tabScrollY.today = window.scrollY || 0; },
      scrollToExams: function () {
        if (S.tab === 'today') S.tabScrollY.today = window.scrollY || 0;
        switchTab('visit', true);
        requestAnimationFrame(function () {
          var target = $('examAnnotatedSection') || $('examAnnotatedBox');
          if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            pulseHighlight(target);
          }
        });
      },
      openReviewForProposal: function (p) {
        if (window.FamilyReviewPage) window.FamilyReviewPage.openForProposal(p);
      },
      openViewArrangement: function (p, notice, visitFallback) {
        if (window.FamilyReviewPage) window.FamilyReviewPage.openViewArrangement(p, notice, visitFallback);
      },
      upsertElderNotice: upsertElderNotice,
      sendMedNotice: sendMedNotice,
      isMedRemindThrottled: function (medId) { return (S.remindThrottleUntil[medId] || 0) > Date.now(); },
      realDialHref: realDialHref,
      getHighlightProposalIds: function () { return S.highlightProposalIds; },
      loadProposals: loadProposals,
      onProposalApproved: async function () {
        await Promise.all([loadProposals(), loadToday(), loadLogs()]);
        if (channel && channel.refresh) channel.refresh();
      },
      onRevoked: revoke,
      isOnline: function () { return !isSyncDown(); },
      isFromCache: function () { return S.fromCache; }
    });
  }
  if (window.FamilyReviewPage) {
    window.FamilyReviewPage.init({
      el: el,
      api: api,
      toast: A.toast,
      whenLong: whenLong,
      md: md,
      hhmm: hhmm,
      todayYmd: todayYmd,
      addDays: addDays,
      CAMPUSES: CAMPUSES,
      DEPT_REF: DEPT_REF,
      getToday: function () { return S.today; },
      getRecommendedHospitals: function () {
        if (S.recommendedHospitals.length) return S.recommendedHospitals;
        return arr(S.today && S.today.recommendedHospitals);
      },
      getCustomHospitals: function () {
        if (S.customHospitals && S.customHospitals.length) return S.customHospitals;
        return arr(S.today && S.today.customHospitals);
      },
      getMemorySummary: function () {
        return S.anbanMemorySummary || (S.today && S.today.anbanMemorySummary) || null;
      },
      setRouteGuide: function (guide) {
        S.routeGuide = guide || null;
        if (S.today) S.today.routeGuide = guide || null;
      },
      upsertElderNotice: upsertElderNotice,
      switchTab: switchTab,
      refreshSoon: refreshSoon,
      onProposalApproved: async function () {
        await Promise.all([loadProposals(), loadToday(), loadLogs()]);
        if (channel && channel.refresh) channel.refresh();
      },
      onRevoked: revoke
    });
  }
  function pulseHighlight(elNode) {
    if (!elNode) return;
    elNode.classList.remove('is-ai-pulse');
    void elNode.offsetWidth;
    elNode.classList.add('is-ai-pulse');
    setTimeout(function () { elNode.classList.remove('is-ai-pulse'); }, 1800);
  }
  if (window.FamilyAiAssistant) {
    window.FamilyAiAssistant.init({
      el: el,
      api: api,
      toast: A.toast,
      getToday: function () { return S.today; },
      getLatestLocation: function () { return S.latestLocation || (S.today && S.today.latestLocation) || null; },
      onRevoked: revoke,
      openBooking: function (preset) {
        if (window.FamilyRadarPanels) window.FamilyRadarPanels.openStandaloneBooking(preset || {});
      },
      openMedsOcr: function () {
        switchTab('meds');
        var target = $('medsRecognizeBox');
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          pulseHighlight(target);
        }
      },
      openExams: function () {
        switchTab('visit');
        var target = $('examAnnotatedBox');
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          pulseHighlight(target);
        }
      },
      onProposalMutated: function () {
        loadProposals();
        loadToday();
        loadLogs();
        if (channel && channel.refresh) channel.refresh();
      }
    });
  }
  A.mountRoleSwitcher($('roleSlot'), token);
  renderInvite();
  var cached = readCache();
  if (cached) {
    S.today = cached.data; S.todayAt = cached.at; S.fromCache = true;
    if (cached.data.latestLocation) S.latestLocation = cached.data.latestLocation;
    if (Array.isArray(cached.data.recommendedHospitals)) S.recommendedHospitals = cached.data.recommendedHospitals;
    if (Array.isArray(cached.data.customHospitals)) S.customHospitals = cached.data.customHospitals;
    if (cached.data.routeGuide) S.routeGuide = cached.data.routeGuide;
    if (Array.isArray(cached.data.anbanProposals)) S.anbanProposals = cached.data.anbanProposals;
    if (cached.data.anbanMemorySummary) S.anbanMemorySummary = cached.data.anbanMemorySummary;
    if (Array.isArray(cached.data.recentElderNotices)) S.recentElderNotices = cached.data.recentElderNotices;
    if (cached.data.latestMedNotices && typeof cached.data.latestMedNotices === 'object') S.latestMedNotices = cached.data.latestMedNotices;
    if (typeof cached.data.elderOnline === 'boolean') S.elderOnline = cached.data.elderOnline;
  }
  if (S.today && window.FamilyAgentDrawer) {
    window.FamilyAgentDrawer.onToday(S.today);
    window.FamilyAgentDrawer.onProposals(S.anbanProposals);
  }
  if (S.today && window.FamilyAiAssistant) window.FamilyAiAssistant.onToday(S.today);
  switchTab(location.hash.slice(1) || 'today', true);
  render();
  loadToday();
  loadLogs();
  channel.start();
})();
