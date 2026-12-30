/*
 * public/family/radar-panels.js — V5.2 挂对科协同中枢、4 步决策链共享组件、
 * 老人实时位置、横排用药卡、拍照/相册识药 2 步核对浮层、
 * 独立挂号弹窗（支持提案预填闭环 + 手动首/复诊 + 就近推荐 + 自定义医院）、
 * 三列检查单结果对照卡。
 * 零第三方依赖 IIFE，挂载到 window.FamilyAnbanUI 与 window.FamilyRadarPanels。
 * 安全铁律：只用 textContent / A.el 渲染；pending/unknown 零天数；零医疗违禁词；零语音合成调用。
 */
(function (global) {
  'use strict';

  var LEGACY_CACHE_KEY = 'elderlink.family.legacyCache.v1';
  var ctx = null;
  var emblemSeq = 0;

  /* ---------- V5 共享 UI 构建器：温暖守护 SVG 徽标 + 4 步决策链 ---------- */
  function createEmblemSvg(size) {
    var sz = size || 36;
    var uid = ++emblemSeq;
    var shieldGradId = 'anbanShieldG_' + uid;
    var amberGradId = 'anbanAmberG_' + uid;
    var ns = 'http://www.w3.org/2000/svg';

    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 40 40');
    svg.setAttribute('width', String(sz));
    svg.setAttribute('height', String(sz));
    svg.setAttribute('class', 'anban-emblem-svg');
    svg.setAttribute('aria-hidden', 'true');

    var defs = document.createElementNS(ns, 'defs');
    var sg = document.createElementNS(ns, 'linearGradient');
    sg.setAttribute('id', shieldGradId);
    sg.setAttribute('x1', '0');
    sg.setAttribute('y1', '0');
    sg.setAttribute('x2', '1');
    sg.setAttribute('y2', '1');
    var s1 = document.createElementNS(ns, 'stop');
    s1.setAttribute('offset', '0%');
    s1.setAttribute('stop-color', '#0B3F36');
    var s2 = document.createElementNS(ns, 'stop');
    s2.setAttribute('offset', '100%');
    s2.setAttribute('stop-color', '#1A7D6B');
    sg.appendChild(s1);
    sg.appendChild(s2);

    var ag = document.createElementNS(ns, 'linearGradient');
    ag.setAttribute('id', amberGradId);
    ag.setAttribute('x1', '0');
    ag.setAttribute('y1', '0');
    ag.setAttribute('x2', '1');
    ag.setAttribute('y2', '1');
    var a1 = document.createElementNS(ns, 'stop');
    a1.setAttribute('offset', '0%');
    a1.setAttribute('stop-color', '#F59E0B');
    var a2 = document.createElementNS(ns, 'stop');
    a2.setAttribute('offset', '100%');
    a2.setAttribute('stop-color', '#FCD34D');
    ag.appendChild(a1);
    ag.appendChild(a2);

    defs.appendChild(sg);
    defs.appendChild(ag);
    svg.appendChild(defs);

    var shield = document.createElementNS(ns, 'path');
    shield.setAttribute('d', 'M20 3.2L6.8 8.6v10.2c0 8.8 5.6 15.8 13.2 18.2 7.6-2.4 13.2-9.4 13.2-18.2V8.6L20 3.2z');
    shield.setAttribute('fill', 'url(#' + shieldGradId + ')');
    shield.setAttribute('stroke', '#FBBF24');
    shield.setAttribute('stroke-width', '1.5');
    svg.appendChild(shield);

    var sheen = document.createElementNS(ns, 'path');
    sheen.setAttribute('d', 'M20 7.2L10.4 11.1v7.4c0 6.3 3.9 11.6 9.6 13.5');
    sheen.setAttribute('fill', 'none');
    sheen.setAttribute('stroke', 'rgba(255,255,255,0.28)');
    sheen.setAttribute('stroke-width', '1.2');
    sheen.setAttribute('stroke-linecap', 'round');
    svg.appendChild(sheen);

    var ringLeft = document.createElementNS(ns, 'circle');
    ringLeft.setAttribute('cx', '16.4');
    ringLeft.setAttribute('cy', '19.6');
    ringLeft.setAttribute('r', '4.8');
    ringLeft.setAttribute('fill', 'none');
    ringLeft.setAttribute('stroke', 'url(#' + amberGradId + ')');
    ringLeft.setAttribute('stroke-width', '2.4');
    svg.appendChild(ringLeft);

    var ringRight = document.createElementNS(ns, 'circle');
    ringRight.setAttribute('cx', '23.6');
    ringRight.setAttribute('cy', '19.6');
    ringRight.setAttribute('r', '4.8');
    ringRight.setAttribute('fill', 'none');
    ringRight.setAttribute('stroke', '#FFFFFF');
    ringRight.setAttribute('stroke-width', '2.2');
    ringRight.setAttribute('opacity', '0.92');
    svg.appendChild(ringRight);

    var heart = document.createElementNS(ns, 'path');
    heart.setAttribute('d', 'M20 27.6c-2.5-1.7-4.8-3.8-4.8-6.4 0-1.5 1.1-2.6 2.5-2.6 1 0 1.8.5 2.3 1.3.5-.8 1.3-1.3 2.3-1.3 1.4 0 2.5 1.1 2.5 2.6 0 2.6-2.3 4.7-4.8 6.4z');
    heart.setAttribute('fill', 'url(#' + amberGradId + ')');
    svg.appendChild(heart);

    return svg;
  }

  function humanizeIntentLabel(intent) {
    var map = {
      booking_sync: '复诊与余量联动',
      med_check: '用药核对协同',
      route_sync: '院内路线同步',
      care_checkin: '照护联系确认',
      emergency: '紧急联系优先',
      product_guide: '操作指引',
      general_care: '日常照护咨询'
    };
    return map[intent] || '照护协同建议';
  }

  function extractTokenVal(detail, key) {
    var m = String(detail || '').match(new RegExp(key + '=([^，。,；;\\s）)]+)'));
    return m ? m[1] : '';
  }

  function shortIntentPhrase(intent) {
    var map = {
      booking_sync: '复诊余量联动',
      med_check: '用药盒核对',
      route_sync: '院内路线同步',
      care_checkin: '照护联系确认',
      emergency: '紧急联系优先',
      product_guide: '操作指引',
      general_care: '日常照护咨询'
    };
    return map[intent] || '照护协同';
  }

  function humanizeTraceDetail(step, proposal) {
    var node = (step && step.node) || '';
    var status = (step && step.status) || 'ok';
    var raw = String((step && step.detail) || '').trim();
    var p = (proposal && proposal.payload) || {};

    if (node === 'sense') {
      return '已核对定位、余药、复诊与近况。';
    }

    if (node === 'intent') {
      var intentCode = extractTokenVal(raw, 'intent') || (proposal && proposal.kind) || '';
      var phrase = shortIntentPhrase(intentCode);
      if (status === 'ok' && (raw.indexOf('语义增强') >= 0 || raw.indexOf('LLM') >= 0)) {
        return '语义核对为' + phrase + '需求。';
      }
      return '规则识别为' + phrase + '需求。';
    }

    if (node === 'plan') {
      if (raw.indexOf('仅回复指引') >= 0 || (!p.hospital && !p.department && !proposal)) {
        return '仅整理操作指引，不改写任何记录。';
      }
      var hosp = p.hospital ? shortHospitalName(p.hospital).replace(/社区医院$/, '社区') : '';
      var dept = p.department ? String(p.department).replace(/医学$/, '') : '';
      var target = (hosp + dept).slice(0, 8);
      return '已拟' + (target || '就近复诊') + '草稿，待您确认。';
    }

    if (node === 'guard') {
      if (status === 'sanitized') {
        return '已过滤敏感措辞，改为温和表达。';
      }
      return '已通过合规核验，老人端零余药透出。';
    }

    return '已完成本步骤本地规则核验。';
  }

  function buildPlainWhySummary(proposal, mem, today) {
    var p = (proposal && proposal.payload) || {};
    var t = today || (ctx && ctx.getToday ? ctx.getToday() : null);
    var mInfo = mem && mem.medications ? mem.medications : null;
    var dueList = arr((mInfo && mInfo.dueMeds) || (t && t.radar && t.radar.dueMeds));
    var due0 = null;
    if (p.drugName) {
      due0 = dueList.filter(function (x) { return x && x.drugName === p.drugName; })[0] || null;
    }
    if (!due0) due0 = dueList[0] || null;

    var nvAt = (mem && mem.nextVisit && mem.nextVisit.at) || (t && t.nextVisit && t.nextVisit.at) || null;
    var nvMd = nvAt ? formatMdZh(nvAt) : '';
    var hospShort = p.hospital ? shortHospitalName(p.hospital) : '';

    if (proposal && proposal.origin === 'elder_request' && proposal.elderTriggerText) {
      return '因为妈妈刚发来托付「' + clipText(proposal.elderTriggerText, 24) + '」，结合当前位置与近期用药记录，已整理好' + (hospShort ? hospShort : '就近院区') + '方案供您核对。';
    }
    if (proposal && proposal.kind === 'booking_sync') {
      var drugName = p.drugName || (due0 && due0.drugName) || '';
      var daysLeft = due0 && typeof due0.daysLeft === 'number' ? due0.daysLeft : null;
      if (drugName && daysLeft !== null) {
        var stockPhrase = daysLeft <= 0 ? (drugName + '预计已用完') : (drugName + '预计还够 ' + daysLeft + ' 天');
        if (nvMd) {
          return '因为' + stockPhrase + '，且 ' + nvMd + ' 已有复诊安排，提前核对可避免断药。';
        }
        return '因为' + stockPhrase + '，已结合当前位置整理好就近复诊方案，提前核对可避免断药。';
      }
      if (nvMd) {
        return '因为 ' + nvMd + ' 临近复诊日期，已按当前位置为您整理好院区与科室，方便提前核对。';
      }
      return '结合当前定位与近期用药记录，已为您整理好就近复诊方案，确认后再同步给妈妈。';
    }
    if (proposal && proposal.kind === 'med_check') {
      return '因为' + (p.drugName ? '「' + p.drugName + '」' : '当前用药') + '需要对照实物药盒核对用法与数量，提前确认可确保吃药提醒准确无误。';
    }
    if (proposal && proposal.kind === 'route_sync') {
      return '已根据所选院区与科室整理好院内路线指引，确认后可同步到妈妈手机方便问路。';
    }
    if (proposal && proposal.kind === 'care_checkin') {
      return '收到妈妈近况提醒，建议尽快联系确认安全，再决定是否安排后续就医。';
    }
    return '已综合妈妈当前定位、余药余量与复诊安排整理出本条建议，确认后才会发给妈妈。';
  }

  function buildExplainTags(proposal, traceList) {
    var list = arr(traceList);
    var intentCode = (proposal && proposal.kind) || '';
    if (!intentCode) {
      for (var i = 0; i < list.length; i++) {
        var found = extractTokenVal(list[i] && list[i].detail, 'intent');
        if (found) { intentCode = found; break; }
      }
    }
    var usedLlm = list.some(function (st) {
      return st && st.node === 'intent' && st.status === 'ok' && (String(st.detail || '').indexOf('LLM') >= 0 || String(st.detail || '').indexOf('语义增强') >= 0);
    });
    var guardSanitized = list.some(function (st) { return st && st.node === 'guard' && st.status === 'sanitized'; });
    return [
      { label: '协同类型：' + humanizeIntentLabel(intentCode), tone: 'is-kind' },
      { label: '核对方式：' + (usedLlm ? '语义辅助整理 · 未直写病历' : '本地规则核验 · 未直写病历'), tone: 'is-mode' },
      { label: '安全护栏：' + (guardSanitized ? '已自动改写为温和表达' : '已通过用药安全与温和表达核验'), tone: 'is-guard' }
    ];
  }

  function traceStepMeta(step, idx) {
    var node = (step && step.node) || '';
    var status = (step && step.status) || 'ok';
    var detail = String((step && step.detail) || '');
    if (node === 'sense') {
      return { num: '1', title: '1. 了解家庭情况', badge: '规则核验', tone: 'is-det' };
    }
    if (node === 'intent') {
      if (status === 'fallback') {
        return { num: '2', title: '2. 识别照护需求', badge: '本地规则', tone: 'is-fallback' };
      }
      if (status === 'ok' && (detail.indexOf('LLM') >= 0 || detail.indexOf('语义增强') >= 0)) {
        return { num: '2', title: '2. 识别照护需求', badge: '语义辅助', tone: 'is-llm' };
      }
      return { num: '2', title: '2. 识别照护需求', badge: '本地规则', tone: 'is-det' };
    }
    if (node === 'plan') {
      return { num: '3', title: '3. 整理协同方案', badge: '草稿待确认', tone: 'is-det' };
    }
    if (node === 'guard') {
      if (status === 'sanitized') {
        return { num: '4', title: '4. 安全温和终审', badge: '已温和改写', tone: 'is-guard' };
      }
      return { num: '4', title: '4. 安全温和终审', badge: '合规通过', tone: 'is-ok' };
    }
    return {
      num: String((step && step.step) || (idx + 1)),
      title: ((step && step.step) || (idx + 1)) + '. ' + ((step && step.label) || '核对步骤'),
      badge: status === 'fallback' ? '本地规则' : (status === 'sanitized' ? '已温和改写' : '规则核验'),
      tone: status === 'fallback' ? 'is-fallback' : (status === 'sanitized' ? 'is-guard' : 'is-det')
    };
  }

  function formatDurationMs(val) {
    if (typeof val !== 'number' || !isFinite(val)) return '';
    return (val < 10 ? val.toFixed(1) : String(Math.round(val))) + ' ms';
  }

  function buildDecisionTracePanel(el, traceList, options) {
    var list = arr(traceList);
    if (!list.length) return null;
    options = options || {};
    var compact = !!options.compact;
    var expanded = compact ? true : !!options.expanded;
    var proposal = options.proposal || null;
    var kids = [];

    if (!compact) {
      kids.push(el('button', {
        type: 'button',
        class: 'anban-trace-toggle' + (expanded ? ' is-open' : ''),
        'aria-expanded': String(expanded),
        onclick: function () {
          if (typeof options.onToggle === 'function') options.onToggle();
        }
      }, [
        el('span', { text: expanded ? '收起建议依据' : '为什么这样建议？' }),
        el('span', { class: 'anban-trace-toggle__chev', 'aria-hidden': 'true', text: expanded ? '▴' : '▾' })
      ]));
    }

    if (expanded) {
      var mem = ctx && ctx.getMemorySummary ? ctx.getMemorySummary() : null;
      var today = ctx && ctx.getToday ? ctx.getToday() : null;
      var summaryText = options.summaryText || buildPlainWhySummary(proposal, mem, today);
      var explainTags = buildExplainTags(proposal, list);
      var rows = list.map(function (st, idx) {
        var meta = traceStepMeta(st, idx);
        var plainDetail = humanizeTraceDetail(st, proposal);
        return el('li', { class: 'anban-trace-step ' + meta.tone }, [
          el('span', { class: 'anban-trace-step__dot', 'aria-hidden': 'true', text: meta.num }),
          el('div', { class: 'anban-trace-step__body' }, [
            el('div', { class: 'anban-trace-step__top' }, [
              el('b', { text: meta.title }),
              el('div', { class: 'anban-trace-step__pills' }, [
                el('span', { class: 'anban-node-pill ' + meta.tone, text: meta.badge })
              ])
            ]),
            plainDetail ? el('p', { class: 'anban-trace-step__detail', text: plainDetail }) : null
          ].filter(Boolean))
        ]);
      });
      kids.push(el('div', { class: 'anban-trace-panel' + (compact ? ' is-compact' : '') }, [
        summaryText ? el('p', { class: 'why-human-summary', text: summaryText }) : null,
        el('ol', { class: 'anban-trace-list', 'aria-label': '建议依据核对步骤' }, rows),
        el('div', { class: 'why-meta-tags' }, explainTags.map(function (tag) {
          return el('span', { class: 'why-meta-pill ' + tag.tone, text: tag.label });
        }))
      ].filter(Boolean)));
    }

    return el('div', { class: 'anban-trace' + (compact ? ' anban-trace--compact' : '') }, kids);
  }

  global.FamilyAnbanUI = {
    createEmblemSvg: createEmblemSvg,
    traceStepMeta: traceStepMeta,
    humanizeIntentLabel: humanizeIntentLabel,
    humanizeTraceDetail: humanizeTraceDetail,
    buildPlainWhySummary: buildPlainWhySummary,
    buildExplainTags: buildExplainTags,
    buildDecisionTracePanel: buildDecisionTracePanel
  };

  var XINWU_PRESETS = [
    {
      id: 'wangzhuang',
      shortLabel: '旺庄社区',
      lat: 31.5486,
      lng: 120.3698,
      accuracy: 25,
      source: 'demo_fallback',
      label: '无锡市新吴区旺庄示范社区'
    },
    {
      id: 'jiangxi',
      shortLabel: '江溪街道',
      lat: 31.5648,
      lng: 120.3880,
      accuracy: 18,
      source: 'gps',
      label: '无锡新吴区江溪示范点'
    },
    {
      id: 'shuofang',
      shortLabel: '硕放公园',
      lat: 31.5040,
      lng: 120.4310,
      accuracy: 12,
      source: 'gps',
      label: '无锡新吴区硕放示范公园'
    }
  ];

  var S = {
    bannerDismissedKey: null,
    expandedMeds: {},
    expandedTraces: {},
    moreTodosOpen: false,
    whyOpenMap: {},
    visitLocExpanded: false,
    memExpanded: false,
    busyProposals: {},
    lastApprovedReceipt: null,
    medsAutoInit: false,
    medSearchQuery: '',
    searchLibExpanded: false,
    regularGroupOpen: true,
    scheduleDrafts: {},
    simTriggerBusy: {},
    locationBusy: false,
    recognition: {
      busy: false,
      result: null,
      error: null
    },
    verify: null,
    booking: {
      open: false,
      callId: null,
      proposalId: null,
      proposalKind: null,
      draft: null,
      ctx: null,
      loading: false,
      error: null,
      medRows: [],
      customOpen: false,
      customName: '',
      customNote: '',
      customBusy: false,
      customError: null,
      lastCreated: null,
      onDone: null
    }
  };

  function $(id) { return document.getElementById(id); }
  function arr(v) { return Array.isArray(v) ? v : []; }

  function normalizeVisitType(vt) {
    if (vt === 'followup' || vt === 'follow_up') return 'followup';
    if (vt === 'first') return 'first';
    return null;
  }

  function isLiveEngineName(engine) {
    return engine === 'live_llm' || engine === 'llm' || (typeof engine === 'string' && engine.indexOf('_llm') > 0);
  }

  function engineBadgeText(engine) {
    if (isLiveEngineName(engine)) {
      return '挂对科视觉 · 语义增强';
    }
    return '挂对科 · 本地确定性';
  }

  function drugTagLabel(name) {
    var d = ctx.drugInfo(name);
    return d && d.tag ? d.tag + '药' : '慢病药';
  }

  function shortSourceBadge(m) {
    if (!m) return '家属填';
    if (m.recognition && m.status === 'pending') return '识图草稿';
    if (m.source === 'elder_confirmed') return '老人确认';
    if (m.source === 'hospital') return '医院推送';
    return '家属填';
  }

  function formatDueBannerSummary(dueMeds) {
    if (!dueMeds || !dueMeds.length) return '';
    var first = dueMeds[0];
    var daysPart = first.daysLeft <= 0 ? '已到期' : '还剩 ' + first.daysLeft + ' 天';
    var morePart = dueMeds.length > 1 ? '等 ' + dueMeds.length + ' 种药' : '';
    return first.drugName + daysPart + morePart;
  }

  function formatDueBannerText(dueMeds) {
    if (!dueMeds || !dueMeds.length) return '';
    return formatDueBannerSummary(dueMeds) + ' · 点此去挂号';
  }

  function inferDeptFromHint(hint) {
    var h = String(hint || '');
    if (/心内科/.test(h)) return '心内科';
    if (/内分泌科/.test(h)) return '内分泌科';
    if (/神经内科/.test(h)) return '神经内科';
    if (/呼吸内科/.test(h)) return '呼吸内科';
    if (/骨科/.test(h)) return '骨科';
    if (/消化内科/.test(h)) return '消化内科';
    if (/眼科/.test(h)) return '眼科';
    if (/全科/.test(h)) return '全科医学';
    return '';
  }

  /* ---------- 1. 顶部 6 天复诊雷达横幅 ---------- */
  function renderRadarBanner() {
    var box = $('radarBanner');
    var t = ctx.getToday();
    if (!box) return;
    if (!t || !t.radar || !arr(t.radar.dueMeds).length) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    var activeTab = ctx && ctx.getTab ? ctx.getTab() : 'today';
    if (activeTab === 'today') {
      box.hidden = true;
      return;
    }
    var dueMeds = arr(t.radar.dueMeds);
    var bannerKey = dueMeds.map(function (m) { return m.id + ':' + m.daysLeft; }).join('|');
    if (S.bannerDismissedKey === bannerKey) {
      box.hidden = true;
      return;
    }
    var el = ctx.el;
    box.replaceChildren(
      el('button', {
        type: 'button',
        class: 'radar-banner__main',
        onclick: function () { openStandaloneBooking(); }
      }, [
        el('span', { class: 'radar-banner__tag', text: '复诊提醒' }),
        el('span', { class: 'radar-banner__text' }, [
          formatDueBannerSummary(dueMeds) + ' ',
          el('span', { class: 'radar-banner__cta', text: '点此去挂号 ›' })
        ])
      ]),
      el('button', {
        type: 'button',
        class: 'radar-banner__close',
        'aria-label': '暂不显示此提醒横幅',
        onclick: function (e) {
          e.stopPropagation();
          S.bannerDismissedKey = bannerKey;
          box.hidden = true;
        }
      }, '×')
    );
    box.hidden = false;
  }

  /* ---------- 2A-0. V5.1 首页 C 位：挂对科 · 协同中枢（瘦身版） ---------- */
  function clipText(str, max) {
    var s = String(str || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    return s.length > max ? s.slice(0, max) + '…' : s;
  }

  function shortHospitalName(name) {
    var s = String(name || '').trim();
    if (!s) return '示范社区医院';
    if (s.indexOf('旺庄') >= 0) return '旺庄社区医院';
    if (s.indexOf('江溪') >= 0) return '江溪社区医院';
    if (s.indexOf('硕放') >= 0) return '硕放社区医院';
    if (s.indexOf('心脑血管') >= 0 || s.indexOf('综合院区') >= 0) return '新吴专科院区';
    if (s.indexOf('新吴示范院区') >= 0) return '新吴示范院区';
    return s
      .replace(/（(?:演示|示范|无锡新吴示范院区)）/g, '')
      .replace(/^无锡(?:市)?新吴区/, '')
      .replace(/街道社区卫生服务中心$/, '社区医院')
      .trim() || s;
  }

  function shortDrugName(name) {
    return String(name || '').replace(/(?:缓释|控释|肠溶|分散)?(?:片|胶囊|颗粒|口服液|丸)$/, '').trim() || String(name || '');
  }

  function originBadgeMeta(origin) {
    if (origin === 'elder_request') return { label: '妈妈的请求', cls: 'anban-origin--elder' };
    if (origin === 'family_command') return { label: '我的安排', cls: 'anban-origin--family' };
    return { label: '复诊提醒', cls: 'anban-origin--proactive' };
  }

  function formatCompactTime(iso) {
    var d = new Date(iso);
    if (!iso || isNaN(d)) return '';
    if (ctx && ctx.hhmm) return ctx.hhmm(iso);
    var txt = ctx.when(iso);
    return txt.indexOf('今天 ') === 0 ? txt.slice(3) : txt;
  }

  function noticeRankLocal(n) {
    if (!n) return -1;
    var map = { sent: 0, delivered: 1, seen: 2, taken: 3 };
    if (n.receiptState && map[n.receiptState] != null) return map[n.receiptState];
    if (n.status === 'acked') return n.ackAction === 'seen' ? 2 : 3;
    if (n.deliveredAt) return 1;
    return 0;
  }

  function buildDeliveryStrip(notice, options) {
    if (!notice || !ctx) return null;
    options = options || {};
    var el = ctx.el;
    var extra = options.extraClass ? (' ' + options.extraClass) : '';
    var href = ctx.realDialHref ? ctx.realDialHref() : 'tel:13900000001';
    var state = notice.receiptState;
    if (!state) {
      state = notice.status === 'acked'
        ? (notice.ackAction === 'seen' ? 'seen' : 'taken')
        : (notice.deliveredAt ? 'delivered' : 'sent');
    }

    if (notice.status === 'expired') {
      return el('div', { class: 'delivery-bar delivery-bar--idle' + extra, role: 'status' }, [
        el('span', { class: 'delivery-bar__text', text: '昨日提醒已过期' })
      ]);
    }

    if (notice.kind === 'med_remind') {
      if (state === 'taken') {
        var takenTime = (notice.takenAt || notice.ackedAt) ? formatCompactTime(notice.takenAt || notice.ackedAt) : '';
        return el('div', { class: 'delivery-bar delivery-bar--acked' + extra, role: 'status' }, [
          el('span', { class: 'delivery-bar__text', text: '✓ 妈妈已反馈服药' }),
          takenTime ? el('time', { class: 'delivery-bar__time num', text: takenTime }) : null
        ].filter(Boolean));
      }
      if (state === 'seen') {
        var seenTime = (notice.seenAt || notice.ackedAt) ? formatCompactTime(notice.seenAt || notice.ackedAt) : '';
        return el('div', { class: 'delivery-bar delivery-bar--seen' + extra, role: 'status' }, [
          el('span', { class: 'delivery-bar__text', text: '妈妈已看到提醒' }),
          seenTime ? el('time', { class: 'delivery-bar__time num', text: seenTime }) : null
        ].filter(Boolean));
      }
      var elapsedMs = Date.now() - Date.parse(notice.createdAt || 0);
      if (isFinite(elapsedMs) && elapsedMs >= 60000) {
        return el('div', { class: 'delivery-bar delivery-bar--warn' + extra, role: 'status' }, [
          el('span', { class: 'delivery-bar__text', text: '暂未收到反馈' }),
          el('a', { class: 'delivery-bar__call', href: href }, '一键打电话')
        ]);
      }
      if (state === 'delivered' || notice.deliveredAt) {
        var delTime = notice.deliveredAt ? formatCompactTime(notice.deliveredAt) : '';
        return el('div', { class: 'delivery-bar delivery-bar--waiting' + extra, role: 'status' }, [
          el('span', { class: 'delivery-bar__text', text: '已送达，等待反馈' }),
          delTime ? el('time', { class: 'delivery-bar__time num', text: delTime }) : null
        ].filter(Boolean));
      }
      return el('div', { class: 'delivery-bar delivery-bar--warn' + extra, role: 'status' }, [
        el('span', { class: 'delivery-bar__text', text: '已发送，等待送达' }),
        el('a', { class: 'delivery-bar__call', href: href }, '一键打电话')
      ]);
    }

    // 非吃药提醒（booking_sync / med_confirmed）
    if (notice.status === 'acked') {
      var ackTime = notice.ackedAt ? formatCompactTime(notice.ackedAt) : '';
      return el('div', { class: 'delivery-bar delivery-bar--acked' + extra, role: 'status' }, [
        el('span', { class: 'delivery-bar__text', text: '妈妈已确认收到' }),
        ackTime ? el('time', { class: 'delivery-bar__time num', text: ackTime }) : null
      ].filter(Boolean));
    }
    var nonMedElapsed = Date.now() - Date.parse(notice.createdAt || 0);
    if (!notice.deliveredAt || (isFinite(nonMedElapsed) && nonMedElapsed >= 60000)) {
      return el('div', { class: 'delivery-bar delivery-bar--warn' + extra, role: 'status' }, [
        el('span', { class: 'delivery-bar__text', text: '暂未收到反馈 · ' }),
        el('a', { class: 'delivery-bar__call', href: href }, '一键打电话')
      ]);
    }
    return el('div', { class: 'delivery-bar delivery-bar--waiting' + extra, role: 'status' }, [
      el('span', { class: 'delivery-bar__text', text: '已发给妈妈，待她确认' })
    ]);
  }

  function findLatestBookingNotice(proposalId) {
    var list = ctx && ctx.getElderNotices ? arr(ctx.getElderNotices()) : [];
    var exact = null;
    var fallback = null;
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      if (!n || n.kind !== 'booking_sync') continue;
      if (!fallback || Date.parse(n.createdAt || 0) > Date.parse(fallback.createdAt || 0)) fallback = n;
      if (proposalId && n.targetId === proposalId) {
        if (!exact || Date.parse(n.createdAt || 0) > Date.parse(exact.createdAt || 0)) exact = n;
      }
    }
    return exact || fallback;
  }

  function findLatestMedNotice(medId, drugName) {
    if (ctx && ctx.getLatestMedNotices) {
      var map = ctx.getLatestMedNotices() || {};
      if (medId && map[medId]) return map[medId];
      if (drugName && map['drug:' + drugName]) return map['drug:' + drugName];
    }
    var list = ctx && ctx.getElderNotices ? arr(ctx.getElderNotices()) : [];
    var best = null;
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      if (!n || n.kind !== 'med_remind') continue;
      var matched = (medId && n.targetId === medId) || (!n.targetId && drugName && n.drugName === drugName);
      if (!matched) continue;
      if (!best) { best = n; continue; }
      var bc = Date.parse(best.createdAt || 0);
      var cc = Date.parse(n.createdAt || 0);
      if (cc > bc || (cc === bc && noticeRankLocal(n) > noticeRankLocal(best))) best = n;
    }
    return best;
  }

  function buildShortProposalTitle(proposal) {
    var p = (proposal && proposal.payload) || {};
    var vtLabel = p.visitType === 'first' ? '首诊' : '复诊';
    if (proposal && proposal.kind === 'booking_sync') {
      if (p.drugName && String(proposal.targetKey || '').indexOf('med:') === 0) {
        return p.drugName + ' · ' + vtLabel + '协同';
      }
      return (p.department || '全科医学') + ' · ' + vtLabel + '协同';
    }
    if (proposal && proposal.kind === 'med_check') {
      return p.drugName ? ('核对 · ' + p.drugName) : '用药清单核对';
    }
    if (proposal && proposal.kind === 'route_sync') {
      return shortHospitalName(p.hospital) + ' · 路线';
    }
    if (proposal && proposal.kind === 'care_checkin') {
      return String(proposal.targetKey || '') === 'care:urgent' ? '紧急联系确认' : '老人照护托付';
    }
    return clipText((proposal && proposal.title) || '协同待确认', 14);
  }

  function formatShortDateTime(iso) {
    var d = new Date(iso);
    if (!iso || isNaN(d)) return '';
    var h = String(d.getHours()).padStart(2, '0');
    var m = String(d.getMinutes()).padStart(2, '0');
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + h + ':' + m;
  }

  function buildCompactMemorySummary(mem, hasElderPending, today) {
    var t = today || (ctx && ctx.getToday ? ctx.getToday() : null);
    if (!mem && !t) return '正在感知家庭状态';
    var parts = [];
    var radarDue = arr(t && t.radar && t.radar.dueMeds);
    var gone = arr(t && t.meds).filter(function (m) { return m && m.state === 'depleted'; });
    var meds = (mem && mem.medications) || {};
    var dueMeds = arr(meds.dueMeds).length ? arr(meds.dueMeds) : radarDue;
    if (gone.length > 0 || (dueMeds.length > 0 && dueMeds[0].daysLeft <= 0)) {
      parts.push('余药已到期');
    } else if (dueMeds.length > 0) {
      parts.push('余药 ' + dueMeds[0].daysLeft + '天');
    } else if (meds.pendingCount > 0) {
      parts.push('待核对 ' + meds.pendingCount + '项');
    } else {
      parts.push('用药平稳');
    }
    var fuAt = (mem && mem.nextVisit && mem.nextVisit.at)
      || (t && t.radar && t.radar.doctorFollowUp && t.radar.doctorFollowUp.at)
      || (t && t.nextVisit && t.nextVisit.at)
      || null;
    if (fuAt) {
      var dt = formatShortDateTime(fuAt);
      if (dt) parts.push('复诊 ' + dt);
    } else if (hasElderPending) {
      parts.push('老人托付待批');
    } else {
      parts.push('复诊待定');
    }
    var nh = mem && mem.location && mem.location.nearestHospital;
    if (nh && nh.name) {
      var hShort = clipText(shortHospitalName(nh.name).replace(/社区医院$/, ''), 4);
      parts.push(hShort + (nh.distanceKm != null ? ' ' + nh.distanceKm + 'km' : ''));
    } else if (mem && mem.location && mem.location.label) {
      parts.push(clipText(mem.location.label, 5));
    }
    return parts.join(' · ');
  }

  function buildApprovedSummaryLine(proposal) {
    var p = (proposal && proposal.payload) || {};
    var subject = p.drugName
      ? clipText(p.drugName, 8)
      : clipText(buildShortProposalTitle(proposal).replace(/\s*·\s*(?:首诊|复诊)协同$/, ''), 8);
    var hosp = p.hospital ? shortHospitalName(p.hospital) : '';
    var deptShort = p.department ? String(p.department).replace(/医学$/, '') : '';
    var place = [hosp, deptShort + (p.floor || '')].filter(Boolean).join(' ');
    return ['已批复', subject, place].filter(Boolean).join(' · ');
  }

  function kindLabelText(kind) {
    if (kind === 'booking_sync') return '复诊协同';
    if (kind === 'med_check') return '用药核对';
    if (kind === 'route_sync') return '路线同步';
    if (kind === 'care_checkin') return '照护联系';
    return '协同事项';
  }

  function buildMemoryPills(mem) {
    var pills = [];
    if (!mem) {
      return [
        { key: 'loc', label: '定位：无锡新吴示范社区', tone: '' },
        { key: 'med', label: '用药：同步中', tone: '' },
        { key: 'visit', label: '复诊：同步中', tone: '' },
        { key: 'exam', label: '检查：同步中', tone: '' },
        { key: 'req', label: '托付：同步中', tone: '' }
      ];
    }

    var loc = mem.location || {};
    var nh = loc.nearestHospital;
    pills.push({
      key: 'loc',
      label: nh
        ? ('就近：' + clipText(shortHospitalName(nh.name), 8) + (nh.distanceKm != null ? ' ' + nh.distanceKm + 'km' : ''))
        : ('定位：' + clipText(loc.label || '旺庄示范社区', 8)),
      tone: 'is-loc'
    });

    var meds = mem.medications || {};
    var dueMeds = arr(meds.dueMeds);
    if (dueMeds.length > 0) {
      var m0 = dueMeds[0];
      var dTxt = m0.daysLeft <= 0 ? '已到期' : '余' + m0.daysLeft + '天';
      pills.push({ key: 'med', label: '备药：' + clipText(shortDrugName(m0.drugName), 6) + ' ' + dTxt, tone: m0.daysLeft <= 1 ? 'is-bad' : 'is-warn' });
    } else if (meds.pendingCount > 0) {
      pills.push({ key: 'med', label: '用药：' + meds.pendingCount + '项待核对', tone: 'is-warn' });
    } else {
      pills.push({ key: 'med', label: '用药平稳', tone: 'is-ok' });
    }

    var nv = mem.nextVisit;
    if (nv && nv.dept) {
      var shortDept = String(nv.dept).replace(/医学$/, '');
      var du = nv.daysUntil === 0 ? '今日' : (nv.daysUntil != null ? nv.daysUntil + '天后' : '待定');
      pills.push({ key: 'visit', label: '复诊：' + clipText(shortDept, 4) + '·' + du, tone: nv.daysUntil != null && nv.daysUntil <= 2 ? 'is-warn' : '' });
    } else {
      pills.push({ key: 'visit', label: '复诊待定', tone: '' });
    }

    var ex = mem.exams;
    if (ex) {
      pills.push({
        key: 'exam',
        label: ex.flaggedCount > 0 ? ('检查：' + ex.flaggedCount + '项标注') : '检查已出',
        tone: ex.flaggedCount > 0 ? 'is-warn' : 'is-ok'
      });
    } else {
      pills.push({ key: 'exam', label: '无新检查', tone: '' });
    }

    var req = mem.lastElderRequest;
    pills.push({
      key: 'req',
      label: req && req.text ? ('托付：' + clipText(req.text, 5)) : '无新托付',
      tone: req && req.source === 'proposal' ? 'is-elder' : ''
    });

    return pills;
  }

  function channelRefreshNow() {
    if (!ctx || !ctx.channel) return;
    if (typeof ctx.channel.refreshNow === 'function') ctx.channel.refreshNow();
    else if (typeof ctx.channel.refresh === 'function') ctx.channel.refresh();
  }

  async function approveProposalDirect(proposal) {
    if (!proposal || !proposal.id || S.busyProposals[proposal.id]) return;
    S.busyProposals[proposal.id] = true;
    renderAnbanHub();
    try {
      var r = await ctx.post('/api/anban/proposals/' + encodeURIComponent(proposal.id) + '/approve', {});
      if (r.ok && r.data) {
        if (r.data.routeGuide && ctx.setRouteGuide) ctx.setRouteGuide(r.data.routeGuide);
        if (r.data.elderDelivery && r.data.elderDelivery.noticeId && ctx.upsertElderNotice) {
          ctx.upsertElderNotice({
            id: r.data.elderDelivery.noticeId,
            kind: 'booking_sync',
            targetId: proposal.id,
            title: '家人已确认安排',
            text: r.data.elderReceiptText || '',
            status: r.data.elderDelivery.status || 'pending',
            elderOnlineAtSend: Boolean(r.data.elderDelivery.elderOnline),
            createdAt: new Date().toISOString(),
            ackedAt: null,
            ackLabel: null
          }, r.data.elderDelivery.elderOnline);
        }
        S.lastApprovedReceipt = {
          proposalId: proposal.id,
          title: proposal.title || '协同提案',
          text: r.data.elderReceiptText || '已向老人端同步安排与回执。',
          at: new Date().toISOString()
        };
        ctx.toast('已一键批复并同步老人端', 'ok', 4000);
        if (ctx.onProposalApproved) await ctx.onProposalApproved(r.data);
        else ctx.refreshSoon();
      }
    } finally {
      delete S.busyProposals[proposal.id];
      renderAnbanHub();
    }
  }

  async function dismissProposalDirect(proposal) {
    if (!proposal || !proposal.id || S.busyProposals[proposal.id]) return;
    S.busyProposals[proposal.id] = true;
    renderAnbanHub();
    try {
      var r = await ctx.post('/api/anban/proposals/' + encodeURIComponent(proposal.id) + '/dismiss', {});
      if (r.ok && r.data) {
        ctx.toast('已暂缓该协同提案', 'info', 2600);
        if (ctx.loadProposals) await ctx.loadProposals();
        ctx.refreshSoon();
      }
    } finally {
      delete S.busyProposals[proposal.id];
      renderAnbanHub();
    }
  }

  function openProposalAdjust(proposal) {
    if (!proposal) return;
    var p = proposal.payload || {};
    if (proposal.kind === 'med_check') {
      var t = ctx.getToday();
      var meds = arr(t && t.meds).filter(function (m) { return m && m.status !== 'stopped'; });
      var target = p.drugName
        ? meds.filter(function (m) { return String(m.drugName || '').indexOf(p.drugName) >= 0 || String(p.drugName).indexOf(m.drugName) >= 0; })[0]
        : meds[0];
      if (target && ctx.openEdit) {
        ctx.openEdit(target);
        return;
      }
      ctx.switchTab('meds');
      return;
    }
    openStandaloneBooking({
      hospitalName: p.hospital || '',
      dept: p.department || '',
      floor: p.floor || '',
      note: p.note || '',
      visitType: p.visitType || null,
      proposalId: proposal.id,
      proposalKind: proposal.kind || 'booking_sync'
    });
  }

  function buildProposalCardNode(proposal, highlightIds) {
    var el = ctx.el;
    var p = proposal.payload || {};
    var origin = originBadgeMeta(proposal.origin);
    var isElder = proposal.origin === 'elder_request';
    var isBusy = !!S.busyProposals[proposal.id];
    var isHighlighted = !!(highlightIds && highlightIds[proposal.id]);
    var vtLabel = p.visitType === 'first' ? '首诊' : (p.visitType === 'followup' ? '复诊' : '');
    var distLabel = typeof p.distanceKm === 'number' && isFinite(p.distanceKm) ? p.distanceKm + 'km' : '';
    var shortHosp = shortHospitalName(p.hospital);
    var deptFloor = [p.department || '全科医学', p.floor || '1楼'].join(' · ');

    var infoRow1 = el('div', { class: 'anban-compact-info__row' }, [
      el('b', { class: 'anban-compact-info__hosp', text: shortHosp }),
      distLabel ? el('span', { class: 'anban-dist-pill num', text: distLabel }) : null,
      el('span', { class: 'anban-compact-info__sep', 'aria-hidden': 'true', text: '·' }),
      el('span', { class: 'anban-compact-info__dept', text: deptFloor }),
      vtLabel && (proposal.kind === 'booking_sync' || p.visitType)
        ? el('span', { class: 'anban-spec-chip' + (p.visitType === 'first' ? ' is-first' : ''), text: vtLabel })
        : null
    ].filter(Boolean));

    var infoRow2 = (isElder && proposal.elderTriggerText)
      ? el('div', { class: 'anban-compact-quote' }, [
          el('span', { class: 'anban-compact-quote__label', text: '妈妈说：' }),
          el('span', { class: 'anban-compact-quote__text', text: '「' + clipText(proposal.elderTriggerText, 24) + '」' })
        ])
      : null;

    var tracePanel = buildDecisionTracePanel(el, proposal.decisionTrace, {
      proposal: proposal,
      expanded: !!S.expandedTraces[proposal.id],
      onToggle: function () {
        S.expandedTraces[proposal.id] = !S.expandedTraces[proposal.id];
        renderAnbanHub();
      }
    });

    var cardCls = 'anban-prop' + (isElder ? ' anban-prop--elder' : '') + (isHighlighted ? ' is-elder-arrive' : '');
    return el('article', { class: cardCls, dataset: { proposalId: proposal.id } }, [
      el('div', { class: 'anban-prop__top' }, [
        el('h3', { class: 'anban-prop__title', text: buildShortProposalTitle(proposal) }),
        el('div', { class: 'anban-prop__meta' }, [
          el('span', { class: 'anban-origin ' + origin.cls, text: origin.label }),
          proposal.updatedAt ? el('time', { class: 'anban-prop__time num', text: formatCompactTime(proposal.updatedAt) }) : null
        ].filter(Boolean))
      ]),
      el('div', { class: 'anban-compact-info' }, [infoRow1, infoRow2].filter(Boolean)),
      el('div', { class: 'anban-prop__acts' }, [
        el('button', {
          type: 'button',
          class: 'btn anban-btn-approve',
          disabled: isBusy,
          onclick: function () { approveProposalDirect(proposal); }
        }, isBusy ? '同步中…' : '一键批复并同步'),
        el('button', {
          type: 'button',
          class: 'btn btn--ghost anban-btn-adjust',
          disabled: isBusy,
          onclick: function () { openProposalAdjust(proposal); }
        }, '调整'),
        el('button', {
          type: 'button',
          class: 'anban-btn-dismiss',
          disabled: isBusy,
          onclick: function () { dismissProposalDirect(proposal); }
        }, '忽略')
      ]),
      tracePanel
    ].filter(Boolean));
  }

  function todoPlainTitle(proposal) {
    if (!proposal) return '帮妈妈确认安排';
    if (proposal.kind === 'booking_sync') return '帮妈妈安排复诊';
    if (proposal.kind === 'med_check') return '帮妈妈核对用药';
    if (proposal.kind === 'route_sync') return '发院内路线给妈妈';
    if (proposal.kind === 'care_checkin') {
      return String(proposal.targetKey || '') === 'care:urgent' ? '紧急联系确认近况' : '联系确认妈妈近况';
    }
    return '待核对事项';
  }

  function todoEvidenceLine(proposal) {
    if (!proposal) return '';
    if (proposal.evidenceText) return proposal.evidenceText;
    if (proposal.origin === 'elder_request' && proposal.elderTriggerText) {
      return '「' + clipText(proposal.elderTriggerText, 24) + '」';
    }
    var p = proposal.payload || {};
    if (p.drugName) return '涉及药品：' + p.drugName;
    if (p.hospital || p.department) {
      return [shortHospitalName(p.hospital), p.department || '全科医学'].filter(Boolean).join(' · ');
    }
    return '';
  }

  function todoActionLabel(proposal) {
    if (!proposal) return '核对复诊安排 →';
    if (proposal.kind === 'booking_sync') return '核对复诊安排 →';
    if (proposal.kind === 'med_check') return '去核对用药 →';
    if (proposal.kind === 'route_sync') return '核对路线安排 →';
    return '查看并处理 →';
  }

  function todoPriorityScore(proposal) {
    if (!proposal) return 0;
    if (proposal.kind === 'care_checkin' && proposal.targetKey === 'care:urgent') return 4;
    if (proposal.origin === 'elder_request') return 3;
    if (proposal.origin === 'family_command') return 2;
    return 1;
  }

  function handleTodoAction(proposal) {
    if (!proposal) return;
    if (proposal.kind === 'booking_sync' || proposal.kind === 'route_sync') {
      if (ctx.openReviewForProposal) ctx.openReviewForProposal(proposal);
      else openProposalAdjust(proposal);
    } else if (proposal.kind === 'med_check') {
      openProposalAdjust(proposal);
    } else {
      if (ctx.openReviewForProposal) ctx.openReviewForProposal(proposal);
    }
  }

  /* ---------- V6.0-R2 原创内联双色 SVG 图标工厂 ---------- */
  function svgEl(tag, attrs) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) { node.setAttribute(k, String(attrs[k])); });
    }
    return node;
  }
  function svgHeartShield() {
    var s = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    s.appendChild(svgEl('path', { d: 'M12 2.8L4.5 6v5.4c0 4.8 3.2 8.7 7.5 10.1 4.3-1.4 7.5-5.3 7.5-10.1V6L12 2.8z', fill: 'rgba(255,255,255,0.22)', stroke: '#FFFFFF', 'stroke-width': '1.8', 'stroke-linejoin': 'round' }));
    s.appendChild(svgEl('path', { d: 'M12 15.2c-1.8-1.2-3.2-2.6-3.2-4.2 0-1 .7-1.7 1.6-1.7.7 0 1.2.3 1.6.9.4-.6.9-.9 1.6-.9.9 0 1.6.7 1.6 1.7 0 1.6-1.4 3-3.2 4.2z', fill: '#FFFFFF', stroke: 'none' }));
    return s;
  }
  function svgCheckCircle() {
    var s = svgEl('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' });
    s.appendChild(svgEl('circle', { cx: '10', cy: '10', r: '8', fill: 'rgba(255,255,255,0.26)', stroke: 'none' }));
    s.appendChild(svgEl('path', { d: 'M6.6 10.2l2.3 2.3 4.6-4.8', fill: 'none', stroke: '#FFFFFF', 'stroke-width': '1.9', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    return s;
  }
  function svgOfflineCloud() {
    var s = svgEl('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' });
    s.appendChild(svgEl('path', { d: 'M6 14.5h8.2a3 3 0 0 0 .3-6 4.2 4.2 0 0 0-8-1.2A2.8 2.8 0 0 0 6 14.5z', fill: 'rgba(154,99,24,0.16)', stroke: '#9A6318', 'stroke-width': '1.6' }));
    s.appendChild(svgEl('path', { d: 'M3.5 3.5l13 13', stroke: '#9A6318', 'stroke-width': '1.6', 'stroke-linecap': 'round' }));
    return s;
  }
  function svgQuoteBubble() {
    var s = svgEl('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' });
    s.appendChild(svgEl('path', { d: 'M3.5 5.2A2.2 2.2 0 0 1 5.7 3h8.6a2.2 2.2 0 0 1 2.2 2.2v6.1a2.2 2.2 0 0 1-2.2 2.2H8.4l-3.4 2.8v-2.8H5.7a2.2 2.2 0 0 1-2.2-2.2V5.2z', fill: '#F3DFB5', stroke: '#B87C22', 'stroke-width': '1.4', 'stroke-linejoin': 'round' }));
    s.appendChild(svgEl('circle', { cx: '7.5', cy: '8.3', r: '0.9', fill: '#9A6318', stroke: 'none' }));
    s.appendChild(svgEl('circle', { cx: '10', cy: '8.3', r: '0.9', fill: '#9A6318', stroke: 'none' }));
    s.appendChild(svgEl('circle', { cx: '12.5', cy: '8.3', r: '0.9', fill: '#9A6318', stroke: 'none' }));
    return s;
  }
  function svgCameraMed() {
    var s = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    s.appendChild(svgEl('rect', { x: '3', y: '6.5', width: '18', height: '13', rx: '3.2', fill: '#D1F0DF', stroke: '#1FA667', 'stroke-width': '1.7' }));
    s.appendChild(svgEl('path', { d: 'M8.5 6.5l1.2-2.2h4.6l1.2 2.2', fill: '#D1F0DF', stroke: '#1FA667', 'stroke-width': '1.7', 'stroke-linejoin': 'round' }));
    s.appendChild(svgEl('circle', { cx: '12', cy: '13', r: '3.3', fill: '#FFFFFF', stroke: '#1FA667', 'stroke-width': '1.7' }));
    s.appendChild(svgEl('circle', { cx: '17.2', cy: '10', r: '0.9', fill: '#1FA667', stroke: 'none' }));
    return s;
  }
  function svgReportChart() {
    var s = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    s.appendChild(svgEl('rect', { x: '4.5', y: '3.5', width: '15', height: '17', rx: '2.8', fill: '#D8EAFE', stroke: '#2A76D2', 'stroke-width': '1.7' }));
    s.appendChild(svgEl('path', { d: 'M8.2 8.2h7.6M8.2 12h4.2', stroke: '#2A76D2', 'stroke-width': '1.7', 'stroke-linecap': 'round' }));
    s.appendChild(svgEl('path', { d: 'M8.2 16.5l2.5-2.2 2.2 1.7 3-3.2', fill: 'none', stroke: '#1D5CA8', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    return s;
  }
  function svgVisitCard() {
    var s = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    s.appendChild(svgEl('rect', { x: '3', y: '5.5', width: '18', height: '13', rx: '2.8', fill: '#D1ECE9', stroke: '#148D82', 'stroke-width': '1.7' }));
    s.appendChild(svgEl('circle', { cx: '8.5', cy: '11', r: '2', fill: '#FFFFFF', stroke: '#148D82', 'stroke-width': '1.5' }));
    s.appendChild(svgEl('path', { d: 'M5.6 15.6c.7-1.4 1.8-2 2.9-2s2.2.6 2.9 2', stroke: '#148D82', 'stroke-width': '1.5', 'stroke-linecap': 'round' }));
    s.appendChild(svgEl('path', { d: 'M13.8 10h4.2M13.8 13.6h3.2', stroke: '#148D82', 'stroke-width': '1.7', 'stroke-linecap': 'round' }));
    return s;
  }
  function svgLocPin() {
    var s = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    s.appendChild(svgEl('path', { d: 'M12 21s6.5-5.6 6.5-10.8a6.5 6.5 0 1 0-13 0C5.5 15.4 12 21 12 21z', fill: '#D8EAFE', stroke: '#2A76D2', 'stroke-width': '1.7', 'stroke-linejoin': 'round' }));
    s.appendChild(svgEl('circle', { cx: '12', cy: '10.2', r: '2.3', fill: '#FFFFFF', stroke: '#2A76D2', 'stroke-width': '1.6' }));
    return s;
  }
  function svgEventIcon(kind) {
    var s = svgEl('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' });
    if (kind === 'med') {
      s.appendChild(svgEl('rect', { x: '3.2', y: '6.8', width: '13.6', height: '6.4', rx: '3.2', transform: 'rotate(-35 10 10)', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }));
      s.appendChild(svgEl('path', { d: 'M8 7.5l4 5', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round' }));
    } else if (kind === 'visit') {
      s.appendChild(svgEl('rect', { x: '3.5', y: '4.5', width: '13', height: '12', rx: '2.2', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }));
      s.appendChild(svgEl('path', { d: 'M7 2.8v2.8M13 2.8v2.8M3.5 8.5h13', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round' }));
    } else if (kind === 'exam') {
      s.appendChild(svgEl('rect', { x: '4', y: '3', width: '12', height: '14', rx: '2', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }));
      s.appendChild(svgEl('path', { d: 'M7 7.5h6M7 10.5h4M7 13.5h6', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round' }));
    } else if (kind === 'alert') {
      s.appendChild(svgEl('path', { d: 'M10 3.5l6.8 12.2H3.2L10 3.5z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linejoin': 'round' }));
      s.appendChild(svgEl('path', { d: 'M10 8v3.6M10 13.6v.2', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round' }));
    } else {
      s.appendChild(svgEl('path', { d: 'M10 3L4.2 5.4v4.4c0 3.8 2.5 6.8 5.8 7.8 3.3-1 5.8-4 5.8-7.8V5.4L10 3z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linejoin': 'round' }));
      s.appendChild(svgEl('path', { d: 'M7.4 10.2l1.8 1.8 3.5-3.6', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    }
    return s;
  }

  function formatMdZh(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var bj = new Date(d.getTime() + 8 * 3600000);
    return (bj.getUTCMonth() + 1) + '月' + bj.getUTCDate() + '日';
  }
  function formatFullMdTimeZh(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var bj = new Date(d.getTime() + 8 * 3600000);
    var hh = String(bj.getUTCHours()).padStart(2, '0');
    var mm = String(bj.getUTCMinutes()).padStart(2, '0');
    return (bj.getUTCMonth() + 1) + '月' + bj.getUTCDate() + '日 ' + hh + ':' + mm;
  }

  /* ---------- 「今天」① 翡翠薄荷渐变状态概览卡 ---------- */
  function renderTodayStatusHero() {
    var box = $('todayStatusHero');
    if (!box || !ctx) return;
    var el = ctx.el;
    var t = ctx.getToday();
    var isDown = ctx.isSyncDown ? ctx.isSyncDown() : false;
    var hhmmFn = ctx.hhmm || formatCompactTime;
    var todayStr = ctx.todayYmd();
    var meds = arr(t && t.meds).filter(function (m) { return m && m.status !== 'stopped'; });
    var activeMeds = meds.filter(function (m) { return m.status === 'active'; });

    // 1) 余药：从真实 meds 计算最低余量天数
    var withDays = meds.filter(function (m) { return m.state === 'active' || m.state === 'depleted'; });
    var lowCount = withDays.filter(function (m) { return m.state === 'depleted' || (typeof m.daysLeft === 'number' && m.daysLeft <= 7); }).length;
    var minDays = withDays.length
      ? withDays.reduce(function (acc, m) { return Math.min(acc, typeof m.daysLeft === 'number' ? m.daysLeft : 0); }, Infinity)
      : null;
    var stockVal = '待填';
    var stockSub = '点击录入药品';
    var stockCls = '';
    if (minDays !== null && isFinite(minDays)) {
      if (minDays <= 0) {
        stockVal = '已用完';
        stockSub = lowCount + '种需补足';
        stockCls = 'is-bad';
      } else {
        stockVal = minDays + '天';
        stockSub = lowCount > 0 ? (lowCount + '种需补足') : '余量充足';
        stockCls = minDays <= 7 ? 'is-warn' : '';
      }
    } else if (meds.some(function (m) { return m.state === 'pending' || m.state === 'unknown'; })) {
      stockVal = '待核对';
      stockSub = meds.length + '种用药';
      stockCls = 'is-warn';
    }

    // 2) 服药：统计今日真实 med_remind 回执进度
    var notices = ctx.getElderNotices ? arr(ctx.getElderNotices()) : arr(t && t.recentElderNotices);
    var todayMedNotices = notices.filter(function (n) {
      if (!n || n.kind !== 'med_remind') return false;
      var stamp = n.takenAt || n.seenAt || n.createdAt;
      if (!stamp) return false;
      var d = new Date(stamp);
      if (isNaN(d)) return false;
      var bjDate = new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10);
      return bjDate === todayStr;
    });
    var takenIds = {};
    var seenIds = {};
    var latestTakenAt = null;
    todayMedNotices.forEach(function (n) {
      var k = n.targetId || n.drugName || n.id;
      var st = n.receiptState || (n.status === 'acked' ? (n.ackAction === 'seen' ? 'seen' : 'taken') : 'sent');
      if (st === 'taken') {
        takenIds[k] = true;
        var at = n.takenAt || n.ackedAt;
        if (at && (!latestTakenAt || Date.parse(at) > Date.parse(latestTakenAt))) latestTakenAt = at;
      } else if (st === 'seen') {
        seenIds[k] = true;
      }
    });
    var totalActive = activeMeds.length || meds.length;
    var takenCount = Object.keys(takenIds).length;
    var seenCount = Object.keys(seenIds).length;
    var doseVal = totalActive > 0 ? (takenCount + '/' + totalActive) : '暂无';
    var doseSub = '今日待提醒';
    if (totalActive > 0) {
      if (takenCount >= totalActive) doseSub = '今日已全部反馈';
      else if (takenCount > 0) doseSub = latestTakenAt ? (hhmmFn(latestTakenAt) + ' 已反馈') : ('已反馈 ' + takenCount + ' 种');
      else if (seenCount > 0) doseSub = '妈妈已看提醒';
      else if (todayMedNotices.length > 0) doseSub = '已发提醒待反馈';
      else doseSub = '点此发提醒';
    }

    // 3) 复诊：真实待办复诊提案或 nextVisit
    var proposals = ctx.getProposals ? arr(ctx.getProposals()) : arr(t && t.anbanProposals);
    var pendingBooking = proposals.filter(function (p) { return p && p.status === 'pending_approval' && p.kind === 'booking_sync'; })[0] || null;
    var nv = t && t.nextVisit;
    var visitAt = nv && nv.at ? nv.at : null;
    var visitHosp = (pendingBooking && pendingBooking.payload && pendingBooking.payload.hospital)
      || (nv && nv.hospitalName)
      || (t && t.recommendedHospitals && t.recommendedHospitals[0] && t.recommendedHospitals[0].name)
      || '';
    var visitVal = visitAt ? formatMdZh(visitAt) : (pendingBooking ? '待确认' : '暂未排');
    var visitSub = visitHosp ? shortHospitalName(visitHosp) : (nv && nv.dept ? nv.dept : '点击安排');

    // 底部 1 行状态安抚条（离线态单点收敛）
    var footNode;
    if (isDown) {
      footNode = el('button', {
        type: 'button',
        class: 'status-hero__foot is-offline',
        onclick: function () {
          ctx.loadToday();
          if (ctx.channel && ctx.channel.reconnect) ctx.channel.reconnect();
        }
      }, [
        svgOfflineCloud(),
        el('span', { text: '当前离线，保留上次数据 · 点击重试' }),
        el('em', { class: 'status-hero__retry', style: 'font-style:normal', text: '重试' })
      ]);
    } else {
      var elderOnline = ctx.getElderOnline ? ctx.getElderOnline() : Boolean(t && t.elderOnline);
      var latestN = notices[0] || null;
      var calmText = '实时守护连接正常 · 数据已同步';
      if (latestN) {
        var nState = latestN.receiptState || (latestN.status === 'acked' ? (latestN.ackAction === 'seen' ? 'seen' : 'taken') : (latestN.deliveredAt ? 'delivered' : 'sent'));
        if (latestN.kind === 'med_remind' && nState === 'taken') calmText = '妈妈已反馈服药 · 守护连接正常';
        else if (latestN.kind === 'med_remind' && nState === 'seen') calmText = '妈妈已看到用药提醒 · 守护连接正常';
        else if (latestN.kind === 'booking_sync' && latestN.status === 'acked') calmText = '妈妈已确认复诊安排 · 守护连接正常';
        else if (nState === 'delivered') calmText = '提醒已送达妈妈手机 · 守护连接正常';
      } else if (elderOnline) {
        calmText = '妈妈设备在线 · 守护连接正常';
      }
      footNode = el('div', { class: 'status-hero__foot', role: 'status' }, [
        svgCheckCircle(),
        el('span', { text: calmText })
      ]);
    }

    var pillNode = el('span', { class: 'status-hero__pill' + (isDown ? ' is-offline' : '') }, [
      el('i', { 'aria-hidden': 'true' }),
      el('span', { text: isDown ? '离线模式' : '数据已同步' })
    ]);

    var grid = el('div', { class: 'status-hero__grid' }, [
      el('button', {
        type: 'button',
        class: 'status-metric',
        onclick: function () { ctx.switchTab('meds'); }
      }, [
        el('span', { class: 'status-metric__label', text: '余药' }),
        el('b', { class: 'status-metric__val num' + (stockCls ? ' ' + stockCls : ''), text: stockVal }),
        el('small', { class: 'status-metric__sub', text: stockSub })
      ]),
      el('button', {
        type: 'button',
        class: 'status-metric',
        onclick: function () { ctx.switchTab('meds'); }
      }, [
        el('span', { class: 'status-metric__label', text: '服药' }),
        el('b', { class: 'status-metric__val num', text: doseVal }),
        el('small', { class: 'status-metric__sub', text: doseSub })
      ]),
      el('button', {
        type: 'button',
        class: 'status-metric',
        onclick: function () { ctx.switchTab('visit'); }
      }, [
        el('span', { class: 'status-metric__label', text: '复诊' }),
        el('b', { class: 'status-metric__val num', text: visitVal }),
        el('small', { class: 'status-metric__sub', text: visitSub })
      ])
    ]);

    box.replaceChildren(
      el('article', { class: 'status-hero' }, [
        el('div', { class: 'status-hero__top' }, [
          el('h2', { class: 'status-hero__title' }, [svgHeartShield(), '健康小记 · 妈妈今日状态']),
          pillNode
        ]),
        grid,
        footNode
      ])
    );
  }

  /* ---------- 「今天」③ 3 列粉彩常用工具（严格去除「院内位置问路」） ---------- */
  function openMedRecognizeModal() {
    if (!ctx) return;
    var el = ctx.el;
    ctx.switchTab('meds');
    // 若已有待核对识药草稿，直接打开 2 步核对浮层
    var t = ctx.getToday();
    var allMeds = arr(t && t.meds);
    var medById = {};
    allMeds.forEach(function (m) { medById[m.id] = m; });
    if (S.recognition.result) {
      var pendingDrafts = arr(S.recognition.result.drafts)
        .map(function (d) { return medById[d.id] || d; })
        .filter(function (d) { return d && d.status === 'pending'; });
      if (pendingDrafts.length) {
        openRecognizeVerifyOverlay(pendingDrafts, S.recognition.result);
        return;
      }
    }

    // 打开 2 步拍药盒核对引导弹窗
    var camInput = el('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
    var albInput = el('input', { type: 'file', accept: 'image/*', hidden: true });
    camInput.addEventListener('change', function () {
      if (camInput.files && camInput.files[0]) {
        ctx.closeSheet();
        handleRecognizeFile(camInput.files[0], 'camera');
      }
      camInput.value = '';
    });
    albInput.addEventListener('change', function () {
      if (albInput.files && albInput.files[0]) {
        ctx.closeSheet();
        handleRecognizeFile(albInput.files[0], 'album');
      }
      albInput.value = '';
    });

    ctx.openSheet('拍照识药核对');
    ctx.fill($('sheetBody'), [
      el('div', { class: 'ocr-banner' }, [
        el('div', { class: 'ocr-banner__top' }, [
          el('span', { class: 'ocr-step-pill', text: '2 步核对药盒' })
        ]),
        el('p', { class: 'ocr-banner__text', text: '先拍药盒或选处方照片生成草稿，核对无误后再确认生效并通知妈妈。' })
      ]),
      el('section', { class: 'ocr-step-card' }, [
        el('div', { class: 'ocr-step-head' }, [
          el('span', { class: 'ocr-step-num', text: '1' }),
          el('div', {}, [
            el('h3', { text: '第 1 步 · 拍摄或选择药盒' }),
            el('small', { text: '支持相机直拍、相册导入或使用演示样张' })
          ])
        ]),
        camInput,
        albInput,
        el('div', { class: 'recog-card__btns' }, [
          el('button', { type: 'button', class: 'btn', onclick: function () { camInput.click(); } }, '拍照识别'),
          el('button', { type: 'button', class: 'btn btn--ghost', onclick: function () { albInput.click(); } }, '从相册选择'),
          el('button', {
            type: 'button',
            class: 'btn btn--soft',
            onclick: function () { runRecognize({ captureMode: 'album', sampleId: 'sample_amlodipine' }); }
          }, '使用演示药盒样张（氨氯地平）')
        ])
      ]),
      el('section', { class: 'ocr-step-card ocr-step-card--confirm' }, [
        el('div', { class: 'ocr-step-head' }, [
          el('span', { class: 'ocr-step-num ocr-step-num--done', text: '2' }),
          el('div', {}, [
            el('h3', { text: '第 2 步 · 核对用量与盒数并生效' }),
            el('small', { text: '识别后自动进入核对页，照药盒确认后才开始计算余量' })
          ])
        ])
      ])
    ]);
    ctx.fill($('sheetFoot'), [
      el('button', {
        type: 'button',
        class: 'btn btn--ghost btn--wide',
        onclick: function () { ctx.closeSheet(); }
      }, '关闭')
    ]);
  }

  function renderQuickTools() {
    var box = $('todayQuickTools');
    if (!box || !ctx) return;
    var el = ctx.el;
    box.replaceChildren(
      el('div', { class: 'sec-title-row' }, [
        el('h2', { text: '常用工具' })
      ]),
      el('div', { class: 'tools-grid' }, [
        el('button', {
          type: 'button',
          class: 'tool-card tool-card--mint',
          onclick: function () {
            if (ctx.saveTodayScroll) ctx.saveTodayScroll();
            openMedRecognizeModal();
          }
        }, [
          el('span', { class: 'tool-card__ico' }, [svgCameraMed()]),
          el('b', { class: 'tool-card__title', text: '拍照识药核对' }),
          el('small', { class: 'tool-card__sub', text: '2步核对药盒' })
        ]),
        el('button', {
          type: 'button',
          class: 'tool-card tool-card--sky',
          onclick: function () {
            if (ctx.scrollToExams) ctx.scrollToExams();
            else ctx.switchTab('visit');
          }
        }, [
          el('span', { class: 'tool-card__ico' }, [svgReportChart()]),
          el('b', { class: 'tool-card__title', text: '报告指标解读' }),
          el('small', { class: 'tool-card__sub', text: '检查单偏高/偏低标注' })
        ]),
        el('button', {
          type: 'button',
          class: 'tool-card tool-card--celadon',
          onclick: function () {
            if (ctx.saveTodayScroll) ctx.saveTodayScroll();
            ctx.switchTab('visit', true);
            if (ctx.openA4Preview) ctx.openA4Preview();
          }
        }, [
          el('span', { class: 'tool-card__ico' }, [svgVisitCard()]),
          el('b', { class: 'tool-card__title', text: '随身就诊卡' }),
          el('small', { class: 'tool-card__sub', text: '就医信息随身带' })
        ])
      ])
    );
  }

  function buildPlainWhyPanel(proposal) {
    var el = ctx.el;
    var mem = ctx.getMemorySummary ? ctx.getMemorySummary() : null;
    var today = ctx.getToday ? ctx.getToday() : null;
    var trace = arr(proposal && proposal.decisionTrace);
    var open = !!S.whyOpenMap[proposal.id];
    var summaryLine = buildPlainWhySummary(proposal, mem, today);
    var explainTags = buildExplainTags(proposal, trace);

    var memRows = [];
    if (mem) {
      var loc = mem.location || {};
      var nh = loc.nearestHospital;
      memRows.push(['定位', nh ? (shortHospitalName(nh.name) + (nh.distanceKm != null ? '（约 ' + nh.distanceKm + ' 公里）' : '')) : (loc.label || '旺庄社区')]);
      var meds = mem.medications || {};
      var m0 = arr(meds.dueMeds)[0];
      memRows.push(['余药', m0 ? (m0.drugName + (m0.daysLeft <= 0 ? '已用完' : '还够 ' + m0.daysLeft + ' 天')) : (meds.pendingCount > 0 ? meds.pendingCount + '种待核对' : '余量充足')]);
      var nv = mem.nextVisit;
      memRows.push(['复诊', nv && nv.dept ? (nv.dept + (nv.daysUntil != null ? '（' + nv.daysUntil + '天后）' : '')) : '暂未排定']);
      var ex = mem.exams;
      memRows.push(['检查', ex ? (ex.title + (ex.flaggedCount > 0 ? ' · ' + ex.flaggedCount + '项待告知' : ' · 已同步')) : '暂无新报告']);
      var req = mem.lastElderRequest;
      memRows.push(['请求', req && req.text ? clipText(req.text, 18) : '暂无新请求']);
    }

    var toggle = el('button', {
      type: 'button',
      class: 'todo-why__toggle' + (open ? ' is-open' : ''),
      'aria-expanded': String(open),
      onclick: function () {
        var next = !S.whyOpenMap[proposal.id];
        S.whyOpenMap[proposal.id] = next;
        toggle.classList.toggle('is-open', next);
        toggle.setAttribute('aria-expanded', String(next));
        fold.classList.toggle('is-open', next);
      }
    }, [
      el('span', { text: '为什么这样建议？' }),
      el('span', { class: 'todo-why__chev', 'aria-hidden': 'true', text: '▾' })
    ]);

    var panelKids = [];
    if (summaryLine) {
      panelKids.push(el('p', { class: 'why-human-summary', text: summaryLine }));
    }
    if (memRows.length) {
      panelKids.push(el('div', { class: 'todo-why__group' }, [
        el('h4', { text: '参考的家庭近况' }),
        el('dl', { class: 'todo-why__dl' }, memRows.reduce(function (acc, r) {
          acc.push(el('dt', { text: r[0] }));
          acc.push(el('dd', { text: r[1] }));
          return acc;
        }, []))
      ]));
    }
    if (trace.length) {
      panelKids.push(el('div', { class: 'todo-why__group' }, [
        el('h4', { text: '核对过程说明' }),
        el('ol', { class: 'review-steps' }, trace.map(function (st, idx) {
          var meta = traceStepMeta(st, idx);
          var detailText = humanizeTraceDetail(st, proposal);
          return el('li', { class: 'review-step' }, [
            el('b', { text: meta.title }),
            detailText ? el('p', { text: detailText }) : null
          ].filter(Boolean));
        }))
      ]));
    }
    if (explainTags.length) {
      panelKids.push(el('div', { class: 'why-meta-tags' }, explainTags.map(function (tag) {
        return el('span', { class: 'why-meta-pill ' + tag.tone, text: tag.label });
      })));
    }

    var fold = el('div', { class: 'fold-wrap' + (open ? ' is-open' : '') }, [
      el('div', { class: 'fold-inner' }, [
        el('div', { class: 'todo-why__panel' }, panelKids)
      ])
    ]);

    return el('div', { class: 'todo-why' }, [toggle, fold]);
  }

  function buildRecentEvents() {
    var t = ctx.getToday();
    var events = [];
    var seen = {};
    var seenNoticeEvents = {};
    function pushEvt(key, at, text, tone, icon, action, dedupTag) {
      if (!at || !text || seen[key]) return;
      if (dedupTag && seenNoticeEvents[dedupTag]) return;
      var ms = Date.parse(at);
      if (!isFinite(ms)) return;
      // 过滤连接噪声
      if (/上线|离线|连接|重连|播报完成|开始新的一天/.test(text)) return;
      seen[key] = true;
      if (dedupTag) seenNoticeEvents[dedupTag] = true;
      events.push({ at: at, ms: ms, text: text, tone: tone || 'info', icon: icon || 'shield', action: action });
    }

    var hasBookingSent = false;
    arr(ctx.getElderNotices ? ctx.getElderNotices() : (t && t.recentElderNotices)).forEach(function (n) {
      if (!n || !n.id) return;
      var state = n.receiptState || (n.status === 'acked' ? (n.ackAction === 'seen' ? 'seen' : 'taken') : (n.deliveredAt ? 'delivered' : 'sent'));
      var drug = n.drugName ? (' · ' + n.drugName) : '';
      var medObj = arr(t && t.meds).filter(function (m) { return m.id === n.targetId || (n.drugName && m.drugName === n.drugName); })[0] || null;
      if (n.kind === 'med_remind') {
        if (state === 'taken') pushEvt('ntc_t_' + n.id, n.takenAt || n.ackedAt, '妈妈已反馈服药' + drug, 'ok', 'med', { type: 'med', med: medObj });
        else if (state === 'seen') pushEvt('ntc_s_' + n.id, n.seenAt || n.ackedAt, '妈妈已看到用药提醒' + drug, 'blue', 'med', { type: 'med', med: medObj });
      } else if (n.kind === 'booking_sync') {
        if (n.status === 'acked') pushEvt('ntc_b_' + n.id, n.ackedAt, '妈妈已确认复诊安排', 'ok', 'visit', { type: 'arrangement', notice: n });
        else {
          hasBookingSent = true;
          pushEvt('ntc_bs_' + n.id, n.createdAt, '已发复诊安排给妈妈', 'info', 'visit', { type: 'arrangement', notice: n }, 'booking_sent_latest');
        }
      }
    });

    if (t && t.latestExam && t.latestExam.reportedAt) {
      pushEvt('exam_' + (t.latestExam.examId || t.latestExam.id), t.latestExam.reportedAt, '新检查报告 · ' + (t.latestExam.title || '检查单'), 'warn', 'exam', { type: 'exam' });
    }

    arr(t && t.checkins).forEach(function (c) {
      if (!c || !c.id) return;
      if (c.type === 'ok') pushEvt('chk_' + c.id, c.at, '妈妈报了平安', 'ok', 'shield', { type: 'logs' });
      else if (c.type === 'arrived') pushEvt('chk_' + c.id, c.at, '妈妈已到院打卡', 'ok', 'visit', { type: 'visit' });
      else if (c.type === 'lost') pushEvt('chk_' + c.id, c.at, '妈妈查看了院内指引', 'warn', 'visit', { type: 'visit' });
      else if (c.type === 'emergency') pushEvt('chk_' + c.id, c.at, '妈妈发起了紧急求助', 'bad', 'alert', { type: 'logs' });
    });

    arr(ctx.getProposals ? ctx.getProposals() : (t && t.anbanProposals)).forEach(function (p) {
      if (!p || !p.id) return;
      if (p.status === 'approved' && p.resolvedAt) {
        if (!hasBookingSent) {
          pushEvt('prop_ok_' + p.id, p.resolvedAt, '已确认复诊安排并发给妈妈', 'info', 'visit', { type: 'arrangement', proposal: p }, 'booking_sent_latest');
        }
      } else if (p.status === 'pending_approval' && p.origin === 'elder_request' && p.elderTriggerText) {
        pushEvt('prop_req_' + p.id, p.updatedAt || p.createdAt, '收到妈妈的请求：' + clipText(p.elderTriggerText, 14), 'warn', 'alert', { type: 'proposal', proposal: p });
      }
    });

    events.sort(function (a, b) { return b.ms - a.ms; });
    // 严格只展示最多 2 条有效变化
    return events.slice(0, 2);
  }

  function handleRecentClick(ev) {
    if (!ev || !ev.action || !ctx) return;
    if (ctx.saveTodayScroll) ctx.saveTodayScroll();
    var act = ev.action;
    if (act.type === 'proposal' && act.proposal) {
      handleTodoAction(act.proposal);
    } else if (act.type === 'arrangement') {
      var t = ctx.getToday();
      if (ctx.openViewArrangement) ctx.openViewArrangement(act.proposal || null, act.notice || null, t && t.nextVisit);
    } else if (act.type === 'med' && act.med && ctx.openEdit) {
      ctx.openEdit(act.med);
    } else if (act.type === 'exam') {
      if (ctx.scrollToExams) ctx.scrollToExams();
      else ctx.switchTab('visit');
    } else if (act.type === 'visit') {
      ctx.switchTab('visit');
    } else if (ctx.openLogs) {
      ctx.openLogs('logs');
    }
  }

  function renderTodayHome() {
    renderTodayStatusHero();
    renderQuickTools();

    var todoSec = $('todayTodoSection');
    var recentSec = $('todayRecentSection');
    if (!todoSec || !ctx) return;

    var el = ctx.el;
    var t = ctx.getToday();
    var isDown = ctx.isSyncDown ? ctx.isSyncDown() : false;
    var hhmmFn = ctx.hhmm || formatCompactTime;
    var proposals = ctx.getProposals ? arr(ctx.getProposals()) : arr(t && t.anbanProposals);
    var pending = proposals
      .filter(function (p) { return p && p.status === 'pending_approval'; })
      .sort(function (a, b) {
        var pd = todoPriorityScore(b) - todoPriorityScore(a);
        if (pd !== 0) return pd;
        return Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0);
      });
    var approvedList = proposals
      .filter(function (p) { return p && p.status === 'approved'; })
      .sort(function (a, b) { return Date.parse(b.resolvedAt || b.updatedAt || 0) - Date.parse(a.resolvedAt || a.updatedAt || 0); });
    var lastApproved = approvedList[0] || null;
    var highlightIds = ctx.getHighlightProposalIds ? ctx.getHighlightProposalIds() : {};

    var mainNodes = [];

    if (pending.length > 0) {
      var top = pending[0];
      var originMeta = originBadgeMeta(top.origin);
      var evidence = todoEvidenceLine(top);
      var isUrgent = top.kind === 'care_checkin' && top.targetKey === 'care:urgent';
      var cardCls = 'todo-hero-card' + (isUrgent ? ' is-urgent' : '') + (highlightIds && highlightIds[top.id] ? ' is-elder-arrive' : '');
      var extraCount = pending.length - 1;

      var topBar = el('div', { class: 'todo-hero__top' }, [
        el('span', { class: 'todo-tag' + (isUrgent ? ' todo-tag--urgent' : ''), text: isUrgent ? '紧急待办' : '今天待办' }),
        extraCount > 0 ? el('button', {
          type: 'button',
          class: 'todo-more-inline',
          'aria-expanded': String(S.moreTodosOpen),
          onclick: function () { S.moreTodosOpen = !S.moreTodosOpen; renderTodayHome(); }
        }, '还有 ' + extraCount + ' 件待办 ' + (S.moreTodosOpen ? '▴' : '▾')) : null
      ].filter(Boolean));

      var p = top.payload || {};
      var hospShort = p.hospital ? shortHospitalName(p.hospital) : '';
      var deptText = p.department || '';
      var floorText = p.floor || '';
      var nvAt = t && t.nextVisit && t.nextVisit.at ? formatFullMdTimeZh(t.nextVisit.at) : '';
      var suggestParts = [hospShort, deptText, floorText].filter(Boolean).join(' · ');
      var suggestText = suggestParts + (nvAt ? ('（' + nvAt + '）') : '');

      var originTimeSuffix = top.origin === 'elder_request' ? ' 发起' : ' 更新';
      var cardKids = [
        topBar,
        el('div', { class: 'todo-origin-row' }, [
          el('span', { class: 'todo-origin-dot' + (isUrgent ? ' is-urgent' : (top.origin === 'proactive_care' ? ' is-proactive' : '')), 'aria-hidden': 'true' }),
          el('span', { text: originMeta.label + ((top.updatedAt || top.createdAt) ? ' · ' + hhmmFn(top.updatedAt || top.createdAt) + originTimeSuffix : '') })
        ]),
        el('h2', { class: 'todo-hero__title', text: todoPlainTitle(top) })
      ];

      if (evidence) {
        cardKids.push(el('div', { class: 'todo-evidence-pill' }, [
          el('span', { text: '依据：' + evidence.replace(/^依据：/, '') })
        ]));
      }
      if (top.elderTriggerText) {
        cardKids.push(el('div', { class: 'todo-quote' }, [
          svgQuoteBubble(),
          el('span', { text: '“' + clipText(top.elderTriggerText, 28) + '”' })
        ]));
      }
      if (suggestText && (top.kind === 'booking_sync' || top.kind === 'route_sync')) {
        cardKids.push(el('p', { class: 'todo-suggest' }, [
          el('b', { text: '建议：' }),
          el('span', { text: suggestText })
        ]));
      }
      if (arr(top.decisionTrace).length || ctx.getMemorySummary) {
        cardKids.push(buildPlainWhyPanel(top));
      }
      cardKids.push(el('button', {
        type: 'button',
        class: 'btn btn--wide todo-hero__cta',
        onclick: function () { handleTodoAction(top); }
      }, todoActionLabel(top)));

      mainNodes.push(el('article', { class: cardCls, dataset: { proposalId: top.id } }, cardKids));

      if (extraCount > 0 && S.moreTodosOpen) {
        var extra = pending.slice(1);
        mainNodes.push(el('div', { class: 'todo-more-list' }, extra.map(function (item) {
          var mMeta = originBadgeMeta(item.origin);
          var mSuffix = item.origin === 'elder_request' ? ' 发起' : ' 更新';
          return el('div', { class: 'todo-more-item' }, [
            el('div', { class: 'todo-more-item__copy' }, [
              el('small', { text: mMeta.label + ((item.updatedAt || item.createdAt) ? ' · ' + hhmmFn(item.updatedAt || item.createdAt) + mSuffix : '') }),
              el('b', { text: todoPlainTitle(item) })
            ]),
            el('button', {
              type: 'button',
              class: 'btn btn--sm btn--ghost',
              onclick: function () { handleTodoAction(item); }
            }, '核对 →')
          ]);
        })));
      }
    } else if (isDown) {
      // 离线且无本地待办缓存时，绝不误报「今天暂无待处理事项」
      mainNodes.push(el('article', { class: 'todo-hero-card', role: 'status' }, [
        el('div', { class: 'todo-hero__top' }, [
          el('span', { class: 'todo-tag todo-tag--offline', text: '暂未同步' })
        ]),
        el('h2', { class: 'todo-hero__title', text: '暂时无法确认最新待办' }),
        el('p', { class: 'todo-suggest', text: '当前处于离线状态，已保留上次数据。连接恢复后会自动更新。' }),
        el('button', {
          type: 'button',
          class: 'btn btn--ghost btn--wide',
          onclick: function () { ctx.loadToday(); if (ctx.channel && ctx.channel.reconnect) ctx.channel.reconnect(); }
        }, '重试同步')
      ]));
    } else {
      var latestNotice = findLatestBookingNotice(lastApproved && lastApproved.id);
      if (latestNotice && latestNotice.status !== 'acked') {
        var elapsed = Date.now() - Date.parse(latestNotice.createdAt || 0);
        var needFallback = !latestNotice.deliveredAt || (isFinite(elapsed) && elapsed >= 60000);
        var callHref = ctx.realDialHref ? ctx.realDialHref() : 'tel:13900000001';
        var sentKids = [
          el('div', { class: 'sent-card__row' }, [
            el('div', { class: 'sent-card__copy' }, [
              el('span', { class: 'sent-card__dot', 'aria-hidden': 'true' }),
              el('b', { text: '已发给妈妈，待她确认' })
            ]),
            el('button', {
              type: 'button',
              class: 'link sent-card__view',
              onclick: function () {
                if (ctx.openViewArrangement) ctx.openViewArrangement(lastApproved, latestNotice, t && t.nextVisit);
              }
            }, '查看安排')
          ])
        ];
        if (needFallback) {
          sentKids.push(el('div', { class: 'sent-card__fallback' }, [
            el('span', { text: '暂未收到反馈' }),
            el('a', { class: 'delivery-bar__call', href: callHref }, '一键打电话')
          ]));
        }
        mainNodes.push(el('article', { class: 'sent-card', role: 'status' }, sentKids));
      } else {
        mainNodes.push(el('article', { class: 'todo-calm-card', role: 'status' }, [
          el('span', { class: 'todo-calm__ico', 'aria-hidden': 'true', text: '✓' }),
          el('div', { class: 'todo-calm__copy' }, [
            el('h2', { text: '今天暂无待处理事项' }),
            el('p', { text: (t && t.nextVisit && t.nextVisit.dept) ? ('已同步复诊：' + t.nextVisit.dept + ' · ' + formatFullMdTimeZh(t.nextVisit.at)) : '家人端与妈妈的提醒均已同步' })
          ])
        ]));
      }
    }

    todoSec.replaceChildren.apply(todoSec, mainNodes);

    if (recentSec) {
      var recentEvents = buildRecentEvents();
      var rHead = el('div', { class: 'recent-head' }, [
        el('h2', { text: '最近动态' }),
        el('button', {
          type: 'button',
          class: 'link recent-head__all',
          onclick: function () { if (ctx.openLogs) ctx.openLogs('logs'); }
        }, '全部记录 >')
      ]);
      var rBody = recentEvents.length
        ? el('ol', { class: 'recent-list' }, recentEvents.map(function (ev) {
            return el('li', {}, [
              el('button', {
                type: 'button',
                class: 'recent-item-btn',
                onclick: function () { handleRecentClick(ev); }
              }, [
                el('span', { class: 'recent-item__ico is-' + ev.tone, 'aria-hidden': 'true' }, [svgEventIcon(ev.icon)]),
                el('span', { class: 'recent-item__text', text: ev.text }),
                el('time', { class: 'recent-item__time num', text: hhmmFn(ev.at) }),
                el('span', { class: 'recent-item__chev', 'aria-hidden': 'true', text: '›' })
              ])
            ]);
          }))
        : el('p', { class: 'recent-empty', text: '暂无新的动态' });
      recentSec.replaceChildren(rHead, rBody);
    }
  }

  function renderAnbanHub() {
    renderTodayHome();
  }

  /* ---------- 2A. V5.2 已合并进挂对科中枢单行摘要，仅保留安全判空 ---------- */
  function renderRadarCard() {
    var box = $('radarCard');
    if (!box) return;
    box.hidden = true;
    box.replaceChildren();
  }

  /* ---------- 2B. 「老人按键动态条」 ---------- */
  function isElderEmergencyCall(c) {
    return c && !c.templateId && c.source !== 'agent_voice';
  }

  function renderElderAction() {
    var box = $('elderActionStrip');
    var t = ctx.getToday();
    var el = ctx.el;
    if (!box) return;
    if (!t) { box.hidden = true; return; }

    var missedCalls = arr(t.missedCalls).filter(isElderEmergencyCall);
    var activeCall = isElderEmergencyCall(t.activeCall) ? t.activeCall : null;
    var unackedCheckins = arr(t.checkins).filter(function (c) {
      return ['emergency', 'help', 'lost'].indexOf(c.type) >= 0 && !c.ackAt;
    });
    var recent = t.recentElderAction;
    var cards = [];

    missedCalls.forEach(function (mc) {
      var contacts = arr(t.emergencyContacts);
      var firstC = contacts[0] || null;
      var secondC = contacts[1] || null;
      var callBackHref = firstC && firstC.phone ? 'tel:' + String(firstC.phone).replace(/[^\d+]/g, '') : 'tel:120';
      var acts = [
        el('a', { class: 'btn btn--sm btn--warn', href: callBackHref }, '回拨电话'),
        secondC && secondC.phone ? el('a', { class: 'btn btn--sm btn--ghost', href: 'tel:' + String(secondC.phone).replace(/[^\d+]/g, '') }, '第二联系人：' + (secondC.name || '家人')) : null,
        ctx.act('解除红灯', function () { return ctx.ackMissedCall(mc); }, 'btn--sm btn--bad')
      ].filter(Boolean);
      cards.push(el('article', { class: 'action-strip action-strip--red' }, [
        el('div', { class: 'action-strip__head' }, [
          el('span', { class: 'action-strip__src', text: '来源：' + (mc.triggerLabel || '老人端「打电话（连点 3 次）」') }),
          el('time', { text: ctx.when(mc.escalatedAt || mc.createdAt) })
        ]),
        el('p', { class: 'action-strip__msg', text: '来电 ' + (mc.timeoutSec || 5) + ' 秒未接 · 老人端已弹出 120 呼叫卡' }),
        el('div', { class: 'action-strip__acts' }, acts)
      ]));
    });

    if (activeCall) {
      var ringing = activeCall.status === 'ringing';
      cards.push(el('article', { class: 'action-strip ' + (ringing ? 'action-strip--red' : 'action-strip--ok') }, [
        el('div', { class: 'action-strip__head' }, [
          el('span', { class: 'action-strip__src', text: '来源：' + (activeCall.triggerLabel || '老人端「打电话（连点 3 次）」') }),
          el('time', { text: ctx.when(activeCall.createdAt) })
        ]),
        el('p', { class: 'action-strip__msg', text: ringing ? '正在响铃呼入中，请及时接听' : '通话已接通 · 妈在线上等待说明' }),
        el('div', { class: 'action-strip__acts' }, [
          ctx.act(ringing ? '去接听' : '打开通话面板', function () { ctx.focusCallModal(); }, 'btn--sm ' + (ringing ? 'btn--bad' : ''))
        ])
      ]));
    }

    unackedCheckins.forEach(function (c) {
      var isEmerg = c.type === 'emergency';
      var srcLabel = c.triggerLabel || (c.type === 'lost' ? '老人端「问路」' : '老人端按键');
      cards.push(el('article', { class: 'action-strip ' + (isEmerg ? 'action-strip--red' : 'action-strip--warn') }, [
        el('div', { class: 'action-strip__head' }, [
          el('span', { class: 'action-strip__src', text: '来源：' + srcLabel }),
          el('time', { text: ctx.when(c.at) })
        ]),
        el('p', { class: 'action-strip__msg', text: '她按了「' + (ctx.PRESS[c.type] || '求助') + '」' }),
        el('div', { class: 'action-strip__acts' }, [
          ctx.act('我知道了', function () { return ctx.ackCheckin(c); }, 'btn--sm')
        ])
      ]));
    });

    if (!cards.length) {
      if (recent && recent.triggerLabel) {
        cards.push(el('article', { class: 'action-strip action-strip--plain' }, [
          el('div', { class: 'action-strip__head' }, [
            el('span', { class: 'action-strip__src', text: '来源：' + recent.triggerLabel }),
            el('time', { text: ctx.when(recent.at) })
          ]),
          el('p', { class: 'action-strip__msg', text: '最近一次老人端按键动态已同步，仅记录事实操作。' })
        ]));
      } else {
        cards.push(el('article', { class: 'action-strip action-strip--plain' }, [
          el('p', { class: 'action-strip__msg', text: '老人按键动态：她按「打电话 / 问路 / 听一遍」后会在此实时显示来源。' })
        ]));
      }
    }

    box.replaceChildren.apply(box, cards);
    box.hidden = false;
  }

  /* ---------- 3. 分层压缩用药列表 + 单行搜药 + 本地慢病药库 + 自定义吃药时间 ---------- */
  var REMINDER_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  var PRESET_SLOTS = [
    { label: '早 08:00', value: '08:00' },
    { label: '午 12:30', value: '12:30' },
    { label: '晚 20:00', value: '20:00' }
  ];

  function noticeStateOf(notice) {
    if (!notice) return null;
    if (notice.status === 'expired') return 'expired';
    if (notice.receiptState) return notice.receiptState;
    if (notice.status === 'acked') return notice.ackAction === 'seen' ? 'seen' : 'taken';
    return notice.deliveredAt ? 'delivered' : 'sent';
  }

  function isNoticeOverdueOrOffline(notice) {
    if (!notice || notice.status === 'expired') return false;
    var st = noticeStateOf(notice);
    if (st === 'taken' || st === 'seen') return false;
    if (!notice.deliveredAt) return true;
    var elapsed = Date.now() - Date.parse(notice.createdAt || 0);
    return isFinite(elapsed) && elapsed >= 60000;
  }

  function isTodayStamp(iso) {
    if (!iso) return false;
    var d = new Date(iso);
    if (isNaN(d)) return false;
    var local = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    var now = new Date();
    var todayLocal = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    return local === todayLocal;
  }

  function findElderProposalForMed(m, proposals) {
    if (!m || !Array.isArray(proposals)) return null;
    var lib = global.ElderLinkDrugLibrary;
    var stem = lib && lib.stripSuffix ? lib.stripSuffix(m.drugName) : String(m.drugName || '');
    for (var i = 0; i < proposals.length; i++) {
      var p = proposals[i];
      if (!p || p.status !== 'pending_approval' || p.origin !== 'elder_request') continue;
      var pDrug = p.payload && p.payload.drugName;
      if (pDrug && (pDrug === m.drugName || (stem && pDrug.indexOf(stem) >= 0))) return p;
      if (p.elderTriggerText && stem && stem.length >= 2 && p.elderTriggerText.indexOf(stem) >= 0) return p;
    }
    return null;
  }

  function isAttentionMed(m, medNotice, elderProposal) {
    if (!m) return false;
    if (m.state === 'depleted' || (m.state === 'active' && typeof m.daysLeft === 'number' && m.daysLeft <= 7)) return true;
    if (m.state === 'pending' || m.state === 'unknown') return true;
    if (medNotice && isNoticeOverdueOrOffline(medNotice)) return true;
    if (elderProposal) return true;
    return false;
  }

  function computeNextSlotLabel(m) {
    var times = arr(m && m.reminderTimes).filter(function (t) { return REMINDER_TIME_RE.test(t); }).sort();
    if (!times.length || m.autoRemindEnabled === false) return '待提醒';
    var now = new Date();
    var cur = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    for (var i = 0; i < times.length; i++) {
      if (times[i] > cur) return '下次 ' + times[i];
    }
    return '下次 ' + times[0];
  }

  function getScheduleDraft(m) {
    var savedTimes = arr(m.reminderTimes).filter(function (t) { return REMINDER_TIME_RE.test(t); }).sort();
    var savedEnabled = savedTimes.length > 0 ? m.autoRemindEnabled !== false : false;
    var existing = S.scheduleDrafts[m.id];
    if (!existing) {
      existing = {
        times: savedTimes.slice(),
        enabled: savedEnabled,
        customTime: '08:00',
        dirty: false,
        busy: false,
        error: ''
      };
      S.scheduleDrafts[m.id] = existing;
    } else if (!existing.dirty && !existing.busy) {
      existing.times = savedTimes.slice();
      existing.enabled = savedEnabled;
    }
    return existing;
  }

  function saveMedSchedule(m) {
    var draft = getScheduleDraft(m);
    if (draft.busy || !ctx.patch) return;
    draft.busy = true;
    draft.error = '';
    renderMedListsOnly();
    var payload = {
      reminderTimes: draft.times.slice().sort(),
      autoRemindEnabled: draft.times.length > 0 ? Boolean(draft.enabled) : false
    };
    ctx.patch('/api/meds/' + encodeURIComponent(m.id) + '/schedule', payload).then(function (r) {
      draft.busy = false;
      if (r.ok && r.data && r.data.med) {
        draft.dirty = false;
        draft.times = arr(r.data.med.reminderTimes).slice().sort();
        draft.enabled = Boolean(r.data.med.autoRemindEnabled);
        if (ctx.applyMed) ctx.applyMed(r.data.med);
        ctx.toast('吃药提醒时间已保存', 'ok', 2600);
        if (ctx.refreshSoon) ctx.refreshSoon();
      } else {
        draft.error = (r.error && r.error.message) || '时间保存失败，请重试';
      }
      renderMedListsOnly();
    });
  }

  function triggerSimulatedScheduled(m) {
    if (!m || S.simTriggerBusy[m.id]) return;
    S.simTriggerBusy[m.id] = true;
    renderMedListsOnly();
    var req = ctx.api && ctx.api.post
      ? ctx.api.post('/api/meds/' + encodeURIComponent(m.id) + '/trigger-scheduled', {})
      : ctx.post('/api/meds/' + encodeURIComponent(m.id) + '/trigger-scheduled', {});
    req.then(function (r) {
      delete S.simTriggerBusy[m.id];
      if (r && r.status === 401) {
        if (ctx.onRevoked) ctx.onRevoked(r.error);
        renderMedListsOnly();
        return;
      }
      if (!r || !r.ok) {
        var errMsg = (r && r.error && r.error.message) || '模拟到点提醒失败，请稍后重试';
        if (ctx.toast) ctx.toast(errMsg, 'error', 3600);
        renderMedListsOnly();
        return;
      }
      if (r.data) {
        if (r.data.notice && ctx.upsertElderNotice) {
          ctx.upsertElderNotice(r.data.notice, r.data.elderOnline);
        }
        if (r.data.skipped) {
          ctx.toast(
            r.data.reason === 'already_taken'
              ? '今日该时段已反馈服药，未重复发送'
              : '今日该时段已发送过到点提醒，未重复推送',
            'info',
            3000
          );
        } else {
          ctx.toast(
            r.data.elderOnline
              ? ('已模拟 ' + r.data.scheduledSlot + ' 到点提醒并推送老人端')
              : ('已模拟 ' + r.data.scheduledSlot + ' 到点提醒，等待老人端上线接收'),
            r.data.elderOnline ? 'ok' : 'warn',
            3400
          );
        }
        if (ctx.refreshSoon) ctx.refreshSoon();
      }
      renderMedListsOnly();
    }).catch(function () {
      delete S.simTriggerBusy[m.id];
      if (ctx.toast) ctx.toast('模拟到点提醒失败，请检查网络后重试', 'error', 3600);
      renderMedListsOnly();
    });
  }

  function buildMedScheduleEditor(m) {
    var el = ctx.el;
    var draft = getScheduleDraft(m);
    var isPending = Boolean(m && m.status === 'pending');

    function addTime(raw) {
      var t = String(raw || '').trim();
      if (!REMINDER_TIME_RE.test(t)) {
        draft.error = '请选择有效的 HH:MM 时间';
        renderMedListsOnly();
        return;
      }
      if (draft.times.indexOf(t) >= 0) {
        draft.error = '';
        return;
      }
      if (draft.times.length >= 4) {
        draft.error = '每种药最多设置 4 个提醒时段';
        renderMedListsOnly();
        return;
      }
      draft.times = draft.times.concat([t]).sort();
      if (!isPending) draft.enabled = true;
      draft.dirty = true;
      draft.error = '';
      renderMedListsOnly();
    }

    function removeTime(target) {
      draft.times = draft.times.filter(function (t) { return t !== target; });
      if (!draft.times.length) draft.enabled = false;
      draft.dirty = true;
      draft.error = '';
      renderMedListsOnly();
    }

    var switchOn = !isPending && Boolean(draft.enabled && draft.times.length);
    var toggleBtn = el('button', {
      type: 'button',
      class: 'med-sched-toggle' + (isPending ? ' is-disabled' : (switchOn ? ' is-on' : '')),
      role: 'switch',
      disabled: isPending,
      'aria-checked': String(switchOn),
      'aria-disabled': String(isPending),
      'aria-label': isPending ? '到点自动提醒（核对药盒生效后可开启）' : '到点自动提醒',
      onclick: function () {
        if (isPending) return;
        if (!draft.times.length) {
          draft.error = '请先添加至少一个提醒时间';
          renderMedListsOnly();
          return;
        }
        draft.enabled = !draft.enabled;
        draft.dirty = true;
        draft.error = '';
        renderMedListsOnly();
      }
    }, [
      el('span', { class: 'med-sched-toggle__lbl', text: '到点自动提醒' }),
      el('span', { class: 'set-switch' + (switchOn ? ' is-on' : '') + (isPending ? ' is-disabled' : ''), 'aria-hidden': 'true' }, [el('i')])
    ]);

    var timeChips = draft.times.length
      ? el('div', { class: 'med-sched-chips' }, draft.times.map(function (tm) {
          return el('span', { class: 'med-sched-chip' }, [
            el('span', { class: 'num', text: tm }),
            el('button', {
              type: 'button',
              'aria-label': '删除 ' + tm,
              onclick: function () { removeTime(tm); }
            }, '×')
          ]);
        }))
      : el('p', { class: 'med-sched-empty', text: '暂未设置提醒时间，可点下方快捷时段或自定义添加' });

    var timeInput = el('input', {
      type: 'time',
      class: 'med-sched-time-input',
      value: draft.customTime || '08:00',
      'aria-label': m.drugName + ' 自定义提醒时间'
    });
    timeInput.addEventListener('change', function () { draft.customTime = timeInput.value; });
    timeInput.addEventListener('input', function () { draft.customTime = timeInput.value; });

    var freqWarnText = (m && Number.isInteger(m.freqPerDay) && m.freqPerDay >= 1 && draft.times.length > m.freqPerDay)
      ? '已设 ' + draft.times.length + ' 个提醒，超过一天 ' + m.freqPerDay + ' 次，请按药盒核对'
      : '';

    return el('div', { class: 'med-sched-box' }, [
      el('div', { class: 'med-sched-head' }, [
        el('b', { text: '吃药提醒时间' }),
        toggleBtn
      ]),
      isPending ? el('p', { class: 'med-sched-pending-note', role: 'status', text: '核对药盒生效后可开启提醒' }) : null,
      el('p', { class: 'med-sched-hint', text: '请按实物药盒说明书或医嘱设定提醒时间' }),
      timeChips,
      el('div', { class: 'med-sched-presets' }, PRESET_SLOTS.map(function (slot) {
        var on = draft.times.indexOf(slot.value) >= 0;
        return el('button', {
          type: 'button',
          class: 'med-sched-preset' + (on ? ' is-on' : ''),
          'aria-pressed': String(on),
          onclick: function () {
            if (on) removeTime(slot.value);
            else addTime(slot.value);
          }
        }, slot.label);
      })),
      el('div', { class: 'med-sched-custom' }, [
        timeInput,
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--soft',
          onclick: function () { addTime(timeInput.value || draft.customTime); }
        }, '+ 添加')
      ]),
      freqWarnText ? el('p', { class: 'med-sched-warn', role: 'status', text: freqWarnText }) : null,
      draft.error ? el('p', { class: 'med-sched-error', role: 'alert', text: draft.error }) : null,
      el('div', { class: 'med-sched-acts' }, [
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--sched-save',
          disabled: draft.busy || !draft.dirty,
          onclick: function () { saveMedSchedule(m); }
        }, draft.busy ? '保存中…' : (draft.dirty ? '保存时间' : '时间已保存'))
      ])
    ].filter(Boolean));
  }

  function ensureMedSearchBar(controlsBox) {
    if (!controlsBox || !ctx) return;
    var existing = $('medSearchInput');
    var clearBtn = $('medSearchClearBtn');
    if (existing && controlsBox.contains(existing)) {
      if (clearBtn) clearBtn.hidden = !String(S.medSearchQuery || '').trim();
      return;
    }
    var el = ctx.el;
    var mag = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'med-search-bar__ico' });
    mag.appendChild(svgEl('circle', { cx: '11', cy: '11', r: '6.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.9' }));
    mag.appendChild(svgEl('path', { d: 'M16 16l4.2 4.2', stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round' }));

    var input = el('input', {
      type: 'text',
      id: 'medSearchInput',
      class: 'med-search-bar__input',
      inputmode: 'search',
      autocomplete: 'off',
      placeholder: '搜药名、俗称或拼音（降压/aldp）',
      'aria-label': '搜索药品',
      value: S.medSearchQuery || ''
    });
    var clr = el('button', {
      type: 'button',
      id: 'medSearchClearBtn',
      class: 'med-search-bar__clear',
      'aria-label': '清空搜索词',
      hidden: !String(S.medSearchQuery || '').trim(),
      onclick: function () {
        S.medSearchQuery = '';
        S.searchLibExpanded = false;
        input.value = '';
        clr.hidden = true;
        renderMedResultsOnly();
        input.focus();
      }
    }, '×');

    input.addEventListener('input', function () {
      S.medSearchQuery = input.value;
      S.searchLibExpanded = false;
      clr.hidden = !String(input.value || '').trim();
      renderMedResultsOnly();
    });

    controlsBox.replaceChildren(
      el('div', { class: 'med-search-bar' }, [mag, input, clr])
    );
  }

  function isUrgentOrPending(m) {
    if (!m) return false;
    if (m.state === 'pending' || m.state === 'unknown' || m.state === 'depleted') return true;
    if (m.state === 'active' && typeof m.daysLeft === 'number' && m.daysLeft <= 7) return true;
    return false;
  }

  function ensureDefaultExpanded() {
    S.medsAutoInit = true;
  }

  function markMedExpanded(medId) {
    if (medId) S.expandedMeds[medId] = true;
  }

  function accordionBadge(m) {
    var el = ctx.el;
    if (m.state === 'unknown') return el('span', { class: 'med-pill med-pill--dash', text: '待补用量' });
    if (m.state === 'pending') return el('span', { class: 'med-pill med-pill--warn', text: '待确认' });
    if (m.state === 'depleted') return el('span', { class: 'med-pill med-pill--bad', text: '已用完' });
    var n = m.daysLeft;
    if (typeof n !== 'number') return el('span', { class: 'med-pill med-pill--warn', text: '待确认' });
    return el('span', {
      class: 'med-pill ' + (n <= 1 ? 'med-pill--bad' : n <= 7 ? 'med-pill--warn' : 'med-pill--ok'),
      text: '余 ' + n + ' 天'
    });
  }

  function formatDrugFormLabel(form) {
    var f = String(form || '').trim();
    if (!f) return '';
    if (f === '粒' || f === '粒剂' || f === '胶囊') return '胶囊';
    if (f === '片') return '片剂';
    return f;
  }

  function buildDrugLibCard(entry) {
    var el = ctx.el;
    var metaParts = [];
    if (arr(entry.aliases).length) metaParts.push('俗称：' + entry.aliases.slice(0, 3).join(' / '));
    var formLabel = formatDrugFormLabel(entry.form);
    if (formLabel) metaParts.push('剂型：' + formLabel);
    return el('article', { class: 'drug-lib-card' }, [
      el('div', { class: 'drug-lib-card__top' }, [
        el('div', { class: 'drug-lib-card__title' }, [
          el('b', { text: entry.name }),
          el('span', { class: 'drug-lib-cat', text: entry.category })
        ]),
        el('button', {
          type: 'button',
          class: 'btn btn--sm drug-lib-add-btn',
          onclick: function () {
            if (ctx.openFlow) ctx.openFlow({ drugName: entry.name, form: formLabel || '片剂' });
          }
        }, '+ 加入用药卡')
      ]),
      metaParts.length ? el('p', { class: 'drug-lib-card__meta', text: metaParts.join(' · ') }) : null,
      el('p', { class: 'drug-lib-card__note', text: entry.note })
    ].filter(Boolean));
  }

  function buildFocusMedCard(m, medNotice, elderProposal) {
    var el = ctx.el;
    var expanded = !!S.expandedMeds[m.id];
    var tone = m.state === 'depleted' || (m.state === 'active' && m.daysLeft <= 1) ? 'red'
      : (m.state === 'pending' || (m.state === 'active' && m.daysLeft <= 7) || elderProposal || isNoticeOverdueOrOffline(medNotice)) ? 'yellow'
        : m.state === 'unknown' ? 'unknown' : 'ok';
    var throttled = ctx.isMedRemindThrottled ? ctx.isMedRemindThrottled(m.id) : false;
    var simBusy = !!S.simTriggerBusy[m.id];
    var overdueWarn = isNoticeOverdueOrOffline(medNotice);
    var statusBar = buildDeliveryStrip(medNotice) || el('div', { class: 'delivery-bar delivery-bar--idle', role: 'status' }, [
      el('span', { class: 'delivery-bar__text', text: m.state === 'pending' ? '新药待核对药盒' : (m.state === 'unknown' ? '用量未填齐，暂不计算天数' : '今日尚未发送吃药提醒') })
    ]);

    var primaryBtn;
    if (overdueWarn) {
      primaryBtn = el('a', {
        class: 'btn btn--sm btn--warn med-focus-call',
        href: ctx.realDialHref ? ctx.realDialHref() : 'tel:13900000001'
      }, '一键打电话');
    } else if (m.state === 'pending') {
      primaryBtn = ctx.act('核对提醒', function () { return ctx.confirmMed(m); }, 'btn--sm btn--remind');
    } else if (m.state === 'unknown') {
      primaryBtn = el('button', {
        type: 'button',
        class: 'btn btn--sm btn--warn',
        onclick: function () { ctx.openEdit(m); }
      }, '核对提醒');
    } else {
      primaryBtn = el('button', {
        type: 'button',
        class: 'btn btn--sm btn--remind',
        disabled: throttled,
        onclick: function () { if (ctx.sendMedNotice) ctx.sendMedNotice('med_remind', m); }
      }, throttled ? '已发送' : '提醒吃药');
    }

    var detailLabel = el('span', { text: expanded ? '收起详情' : '查看详情' });
    var detailBtn = el('button', {
      type: 'button',
      class: 'med-card-v6__detail-btn' + (expanded ? ' is-open' : ''),
      'aria-expanded': String(expanded),
      onclick: function () {
        var next = !S.expandedMeds[m.id];
        S.expandedMeds[m.id] = next;
        detailBtn.classList.toggle('is-open', next);
        detailBtn.setAttribute('aria-expanded', String(next));
        detailLabel.textContent = next ? '收起详情' : '查看详情';
        fold.classList.toggle('is-open', next);
      }
    }, [
      detailLabel,
      el('span', { class: 'chev', 'aria-hidden': 'true', text: '▾' })
    ]);

    var rawBody = ctx.buildMedCardBody(m);
    var innerActs = rawBody.querySelector('.med__acts');
    if (innerActs) innerActs.remove();

    var extraActs = [
      overdueWarn ? el('button', {
        type: 'button',
        class: 'btn btn--sm btn--remind',
        disabled: throttled,
        onclick: function () { if (ctx.sendMedNotice) ctx.sendMedNotice('med_remind', m); }
      }, throttled ? '已发送' : '立即提醒吃药') : null,
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--ghost',
        disabled: simBusy,
        onclick: function () { triggerSimulatedScheduled(m); }
      }, simBusy ? '触发中…' : '模拟到点提醒'),
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--ghost',
        onclick: function () { ctx.openEdit(m); }
      }, '改用量')
    ].filter(Boolean);

    var drawerContent = el('div', { class: 'med-card-v6__details' }, [
      rawBody,
      el('div', { class: 'med-drawer-extra' }, [
        buildMedScheduleEditor(m),
        el('div', { class: 'med-drawer-acts' }, extraActs)
      ])
    ]);

    var fold = el('div', { class: 'fold-wrap' + (expanded ? ' is-open' : '') }, [
      el('div', { class: 'fold-inner' }, [drawerContent])
    ]);

    var kids = [
      el('div', { class: 'med-card-v6__top' }, [
        el('h3', { class: 'med-card-v6__name', text: m.drugName }),
        accordionBadge(m)
      ]),
      el('div', { class: 'med-card-v6__status' }, [statusBar])
    ];
    if (elderProposal && elderProposal.elderTriggerText) {
      kids.push(el('div', { class: 'med-elder-quote' }, [
        svgQuoteBubble(),
        el('span', { text: '妈妈说：「' + clipText(elderProposal.elderTriggerText, 26) + '」' })
      ]));
    }
    kids.push(el('div', { class: 'med-card-v6__actions' }, [primaryBtn, detailBtn]));
    kids.push(fold);

    return el('article', {
      class: 'med-card-v6 med-card-v6--' + tone,
      dataset: { med: m.id, tier: 'attention' }
    }, kids);
  }

  function buildCompactRegularItem(m, medNotice) {
    var el = ctx.el;
    var expanded = !!S.expandedMeds[m.id];
    var throttled = ctx.isMedRemindThrottled ? ctx.isMedRemindThrottled(m.id) : false;
    var simBusy = !!S.simTriggerBusy[m.id];
    var st = noticeStateOf(medNotice);

    var rightText = computeNextSlotLabel(m);
    var rightCls = rightText === '待提醒' ? 'is-idle' : 'is-next';
    if (medNotice) {
      var ts = medNotice.takenAt || medNotice.seenAt || medNotice.ackedAt || medNotice.createdAt;
      if (st === 'taken' && isTodayStamp(ts)) {
        rightText = '✓ 已服药 ' + formatCompactTime(ts);
        rightCls = 'is-taken';
      } else if (st === 'seen' && isTodayStamp(ts)) {
        rightText = '已看到提醒';
        rightCls = 'is-seen';
      } else if (medNotice.status === 'pending' && medNotice.deliveredAt) {
        rightText = '已送达 · 待反馈';
        rightCls = 'is-delivered';
      }
    }

    var pillText = (typeof m.daysLeft === 'number') ? ('余 ' + m.daysLeft + ' 天') : '常备';
    var rowBtn = el('button', {
      type: 'button',
      class: 'med-compact-row' + (expanded ? ' is-open' : ''),
      'aria-expanded': String(expanded),
      onclick: function () {
        var next = !S.expandedMeds[m.id];
        S.expandedMeds[m.id] = next;
        rowBtn.classList.toggle('is-open', next);
        rowBtn.setAttribute('aria-expanded', String(next));
        fold.classList.toggle('is-open', next);
      }
    }, [
      el('div', { class: 'med-compact-row__left' }, [
        el('b', { class: 'med-compact-row__name', text: m.drugName }),
        el('span', { class: 'med-mini-pill', text: pillText })
      ]),
      el('div', { class: 'med-compact-row__right' }, [
        el('span', { class: 'med-row-state num ' + rightCls, text: rightText }),
        el('span', { class: 'med-compact-row__chev', 'aria-hidden': 'true', text: '▾' })
      ])
    ]);

    var srcMap = ctx.SOURCE || { family: '家属填写', elder_confirmed: '老人已确认', hospital: '医院推送' };
    var verifyText = '用药卡已核对 · ' + (srcMap[m.source] || '家属填写') + (m.confirmedAt ? ' · ' + ctx.when(m.confirmedAt) : '');
    var usageText = ctx.sayCard ? ctx.sayCard(m) : ctx.humanUse(m);
    var stockInfo = ctx.stockText ? ctx.stockText(m) : '';

    var drawerBody = el('div', { class: 'med-compact-drawer' }, [
      el('div', { class: 'med-compact-meta' }, [
        el('p', { class: 'med-compact-usage', text: usageText }),
        stockInfo ? el('small', { class: 'med-compact-stock', text: stockInfo + (m.startDate ? ' · ' + ctx.md(m.startDate) + '开始' : '') }) : null,
        el('p', { class: 'med__verify-info', text: verifyText })
      ].filter(Boolean)),
      buildMedScheduleEditor(m),
      el('div', { class: 'med-drawer-acts' }, [
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--remind',
          disabled: throttled,
          onclick: function () { if (ctx.sendMedNotice) ctx.sendMedNotice('med_remind', m); }
        }, throttled ? '已发送' : '立即提醒吃药'),
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--ghost',
          disabled: simBusy,
          onclick: function () { triggerSimulatedScheduled(m); }
        }, simBusy ? '触发中…' : '模拟到点提醒'),
        el('button', {
          type: 'button',
          class: 'link med-compact-edit',
          onclick: function () { ctx.openEdit(m); }
        }, '改用量')
      ])
    ]);

    var fold = el('div', { class: 'fold-wrap' + (expanded ? ' is-open' : '') }, [
      el('div', { class: 'fold-inner' }, [drawerBody])
    ]);

    return el('div', {
      class: 'med-compact-item',
      dataset: { med: m.id, tier: 'regular' }
    }, [rowBtn, fold]);
  }

  function renderTieredMedGroups(container, activeMeds, proposals) {
    var el = ctx.el;
    var attention = [];
    var regular = [];
    activeMeds.forEach(function (m) {
      var notice = findLatestMedNotice(m.id, m.drugName);
      var elderProp = findElderProposalForMed(m, proposals);
      if (isAttentionMed(m, notice, elderProp)) {
        attention.push({ med: m, notice: notice, elderProp: elderProp });
      } else {
        regular.push({ med: m, notice: notice });
      }
    });

    attention.sort(function (a, b) {
      var oa = isNoticeOverdueOrOffline(a.notice) ? 0 : 1;
      var ob = isNoticeOverdueOrOffline(b.notice) ? 0 : 1;
      if (oa !== ob) return oa - ob;
      return ctx.cdRank(a.med) - ctx.cdRank(b.med);
    });
    regular.sort(function (a, b) { return Date.parse(b.med.filledAt || 0) - Date.parse(a.med.filledAt || 0); });

    var nodes = [];
    if (attention.length > 0) {
      nodes.push(el('div', { class: 'med-group-head med-group-head--attention' }, [
        el('span', { class: 'med-group-title' }, [
          el('i', { class: 'med-group-dot', 'aria-hidden': 'true' }),
          el('span', { text: '需关注药品 (' + attention.length + ')' })
        ])
      ]));
      attention.forEach(function (item) {
        nodes.push(buildFocusMedCard(item.med, item.notice, item.elderProp));
      });
    } else {
      nodes.push(el('p', { class: 'med-group-calm', role: 'status', text: '当前没有需额外关注的药品' }));
    }

    if (regular.length > 0) {
      var open = S.regularGroupOpen !== false;
      var chevronText = open ? '∧' : '∨';
      var toggleBtn = el('button', {
        type: 'button',
        class: 'med-group-head med-group-toggle' + (open ? ' is-open' : ''),
        'aria-expanded': String(open),
        onclick: function () {
          S.regularGroupOpen = !(S.regularGroupOpen !== false);
          renderMedResultsOnly();
        }
      }, [
        el('span', { class: 'med-group-title' }, [
          el('span', { text: '其他常备药 (' + regular.length + ')' })
        ]),
        el('span', { class: 'med-group-chev', 'aria-hidden': 'true', text: chevronText })
      ]);
      nodes.push(toggleBtn);
      var regCard = el('div', { class: 'med-regular-card' }, regular.map(function (item) {
        return buildCompactRegularItem(item.med, item.notice);
      }));
      nodes.push(el('div', { class: 'fold-wrap' + (open ? ' is-open' : '') }, [
        el('div', { class: 'fold-inner' }, [regCard])
      ]));
    }

    container.replaceChildren.apply(container, nodes);
  }

  function renderMedSearchResults(container, activeMeds, proposals, queryRaw) {
    var el = ctx.el;
    var q = String(queryRaw || '').trim();
    var lib = global.ElderLinkDrugLibrary;
    var existingHits = lib && lib.matchExistingMeds
      ? lib.matchExistingMeds(activeMeds, q)
      : activeMeds.filter(function (m) { return String(m.drugName || '').indexOf(q) >= 0; });
    var rawLibHits = lib && lib.matchDrugs ? lib.matchDrugs(q, { limit: 12 }) : [];
    var unaddedHits = lib && lib.filterUnadded ? lib.filterUnadded(rawLibHits, activeMeds) : [];

    var nodes = [];
    if (existingHits.length > 0) {
      nodes.push(el('p', { class: 'med-search-summary', role: 'status', text: '找到 ' + existingHits.length + ' 种已有药' }));
      existingHits.forEach(function (m) {
        var notice = findLatestMedNotice(m.id, m.drugName);
        var elderProp = findElderProposalForMed(m, proposals);
        if (isAttentionMed(m, notice, elderProp)) {
          nodes.push(buildFocusMedCard(m, notice, elderProp));
        } else {
          nodes.push(el('div', { class: 'med-regular-card' }, [buildCompactRegularItem(m, notice)]));
        }
      });

      if (unaddedHits.length > 0) {
        var expanded = !!S.searchLibExpanded;
        var label = '查更多同类常见药（' + unaddedHits.length + '）';
        var moreBtn = el('button', {
          type: 'button',
          class: 'drug-lib-more-btn' + (expanded ? ' is-open' : ''),
          'aria-expanded': String(expanded),
          onclick: function () {
            S.searchLibExpanded = !S.searchLibExpanded;
            renderMedResultsOnly();
          }
        }, [
          el('span', { text: label }),
          el('span', { class: 'chev', 'aria-hidden': 'true', text: '▾' })
        ]);
        nodes.push(moreBtn);
        if (expanded) {
          nodes.push(el('div', { class: 'drug-lib-list' }, unaddedHits.map(buildDrugLibCard)));
        }
      }
    } else if (unaddedHits.length > 0) {
      nodes.push(el('p', { class: 'med-search-summary', role: 'status', text: '当前用药卡中没有「' + q + '」' }));
      nodes.push(el('div', { class: 'med-group-head' }, [
        el('span', { class: 'med-group-title', text: '本地常见药库（未添加）' })
      ]));
      nodes.push(el('div', { class: 'drug-lib-list' }, unaddedHits.map(buildDrugLibCard)));
    } else {
      nodes.push(el('div', { class: 'med-search-empty', role: 'status' }, [
        el('p', { text: '没找到「' + q + '」' }),
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--soft',
          onclick: function () {
            if (ctx.openFlow) ctx.openFlow({ drugName: q, form: '片' });
          }
        }, '+ 按此名称手动新增')
      ]));
    }

    container.replaceChildren.apply(container, nodes);
  }

  function renderMedResultsOnly() {
    var container = $('medList');
    var t = ctx && ctx.getToday ? ctx.getToday() : null;
    if (!container || !t) return;
    var activeMeds = arr(t.meds).filter(function (m) { return m && m.status !== 'stopped'; });
    var proposals = ctx.getProposals ? arr(ctx.getProposals()) : arr(t && t.anbanProposals);
    var q = String(S.medSearchQuery || '').trim();
    ensureDefaultExpanded(activeMeds);
    if (q) {
      renderMedSearchResults(container, activeMeds, proposals, q);
      return;
    }
    if (!activeMeds.length) {
      container.replaceChildren(ctx.el('p', { class: 'empty', text: '还没有用药卡，可上方搜药加入或手动新增。' }));
      return;
    }
    renderTieredMedGroups(container, activeMeds, proposals);
  }

  function renderAccordionList(container, meds, mode, controlsBox) {
    if (!container) return;
    var activeMeds = arr(meds).filter(function (m) { return m && m.status !== 'stopped'; });
    if (mode === 'meds') {
      ensureMedSearchBar(controlsBox);
      renderMedResultsOnly();
      return;
    }
    var el = ctx.el;
    if (!activeMeds.length) {
      if (controlsBox) controlsBox.replaceChildren();
      container.replaceChildren(el('div', { class: 'start' }, [
        el('h2', { text: '还没有用药卡' }),
        el('p', { text: '用拍照 / 相册识药或手动点选添加后，这里会清晰展示现在的用药卡。' }),
        ctx.act('去添加用药', function () { ctx.switchTab('meds'); ctx.openFlow(); }, 'btn--wide')
      ]));
      return;
    }
    var sorted = activeMeds.slice().sort(function (a, b) { return ctx.cdRank(a) - ctx.cdRank(b) || ((a.daysLeft || 0) - (b.daysLeft || 0)); });
    var cards = sorted.map(function (m) {
      var expanded = !!S.expandedMeds[m.id];
      var tone = m.state === 'depleted' || (m.state === 'active' && m.daysLeft <= 1) ? 'red'
        : (m.state === 'pending' || (m.state === 'active' && m.daysLeft <= 7)) ? 'yellow'
          : m.state === 'unknown' ? 'unknown' : 'ok';
      var headBtn = el('button', {
        type: 'button',
        class: 'med-card-v6__top',
        style: 'width:100%;border:0;background:transparent;text-align:left',
        'aria-expanded': String(expanded),
        onclick: function () {
          S.expandedMeds[m.id] = !S.expandedMeds[m.id];
          renderMedListsOnly();
        }
      }, [
        el('b', { class: 'med-card-v6__name', text: m.drugName }),
        accordionBadge(m)
      ]);
      var v = ctx.cdView(m);
      var todayFold = el('div', { class: 'fold-wrap' + (expanded ? ' is-open' : '') }, [
        el('div', { class: 'fold-inner' }, [
          el('div', { class: 'med-card-v6__details' }, [
            el('div', { class: 'med' }, [
              el('p', { class: 'cd__use', text: ctx.humanUse(m) }),
              v.days ? ctx.srcLine(m) : el('p', { class: 'src src--plain' }, el('span', { class: 'src__text', text: v.plain }))
            ])
          ])
        ])
      ]);
      return el('article', { class: 'med-card-v6 med-card-v6--' + tone, dataset: { med: m.id } }, [headBtn, todayFold]);
    });
    container.replaceChildren.apply(container, cards);
  }

  function renderMedListsOnly() {
    var t = ctx.getToday();
    if (!t) return;
    renderAccordionList($('todayMedsList'), t.meds, 'today', $('todayMedsControls'));
    renderAccordionList($('medList'), t.meds, 'meds', $('medListControls'));
  }

  /* ---------- 4. 拍照 / 相册识药 + 自动弹出 2 步核对浮层 ---------- */
  function createVerifyDraftState(d) {
    var u = ctx.unitOf(d.form || '片剂') || '片';
    return {
      id: d.id,
      drugName: d.drugName || '',
      form: d.form || (u === '粒' ? '胶囊' : '片剂'),
      perDose: d.perDose != null ? d.perDose : null,
      freqPerDay: d.freqPerDay != null ? d.freqPerDay : null,
      timing: d.timing || '',
      boxCount: d.boxCount != null ? d.boxCount : 1,
      perBox: d.perBox != null ? d.perBox : 30,
      startDate: d.startDate || ctx.todayYmd(),
      saved: false
    };
  }

  function openRecognizeVerifyOverlay(drafts, recogRes) {
    var list = arr(drafts).filter(Boolean);
    if (!list.length) return;
    S.verify = {
      index: 0,
      engine: (recogRes && recogRes.engine) || 'local_fallback',
      summary: (recogRes && recogRes.summary) || '',
      items: list.map(createVerifyDraftState)
    };
    ctx.openSheet('识药 2 步核对');
    renderVerifyOverlay();
  }

  function renderVerifyOverlay() {
    var V = S.verify;
    if (!V || !V.items.length) return;
    var el = ctx.el;
    var item = V.items[V.index];
    if (!item) return;
    var unit = ctx.unitOf(item.form) || '片';
    var info = ctx.drugInfo(item.drugName);
    var ready = item.drugName.trim() && item.perDose > 0 && item.freqPerDay >= 1 && item.boxCount >= 0 && item.perBox >= 1 && /^\d{4}-\d{2}-\d{2}$/.test(item.startDate || '');

    var kids = [
      el('div', { class: 'ocr-banner' }, [
        el('div', { class: 'ocr-banner__top' }, [
          el('span', { class: 'ocr-step-pill', text: '已识别草稿' }),
          el('span', {
            class: 'engine-pill ' + (isLiveEngineName(V.engine) ? 'engine-pill--live' : 'engine-pill--fallback'),
            text: engineBadgeText(V.engine)
          })
        ]),
        el('p', { class: 'ocr-banner__text', text: V.summary || '请完成下面 2 步核对后生效，未确认前不计算天数。' })
      ])
    ];

    if (V.items.length > 1) {
      kids.push(el('div', { class: 'ocr-tabs' }, V.items.map(function (it, idx) {
        return el('button', {
          type: 'button',
          class: 'ocr-tab' + (idx === V.index ? ' is-on' : '') + (it.saved ? ' is-done' : ''),
          onclick: function () { V.index = idx; renderVerifyOverlay(); }
        }, (it.saved ? '✓ ' : '') + (it.drugName || '待核对药品 ' + (idx + 1)));
      })));
    }

    var nameInput = el('input', {
      type: 'text',
      value: item.drugName,
      maxlength: 120,
      placeholder: '请输入药盒上的药品全称'
    });
    nameInput.addEventListener('input', function () { item.drugName = nameInput.value; });

    var formInput = el('input', {
      type: 'text',
      value: item.form,
      maxlength: 40,
      placeholder: '如：片剂 / 胶囊 / 袋'
    });
    formInput.addEventListener('input', function () { item.form = formInput.value; });

    var doseInput = el('input', {
      type: 'number',
      step: '0.5',
      min: '0.5',
      max: '10000',
      value: item.perDose == null ? '' : String(item.perDose),
      placeholder: '每次几' + unit
    });
    doseInput.addEventListener('input', function () {
      item.perDose = doseInput.value === '' ? null : Number(doseInput.value);
      updateVerifyPreviewOnly();
    });

    var startInput = el('input', {
      type: 'date',
      value: item.startDate || ctx.todayYmd(),
      max: ctx.todayYmd()
    });
    startInput.addEventListener('change', function () {
      item.startDate = startInput.value;
      updateVerifyPreviewOnly();
    });

    var previewTextNode = el('p', { class: 'ocr-preview__say' });
    var previewStockNode = el('p', { class: 'ocr-preview__stock' });
    function updateVerifyPreviewOnly() {
      var u = ctx.unitOf(item.form) || '片';
      var dn = item.drugName.trim() || '未填药名';
      var say = (item.perDose > 0 && item.freqPerDay >= 1 && item.timing)
        ? '「' + dn + '」一天 ' + item.freqPerDay + ' 次，每次 ' + item.perDose + ' ' + u + '，' + item.timing + '吃。'
        : '请先补全每次用量、每日次数和服用时段。';
      previewTextNode.textContent = say;
      previewStockNode.textContent = '共 ' + item.boxCount + ' 盒，每盒 ' + item.perBox + ' ' + u + ' · 开始日期 ' + (item.startDate || '未选') + ' · 以药盒为准';
    }
    updateVerifyPreviewOnly();

    var step1 = el('section', { class: 'ocr-step-card' }, [
      el('div', { class: 'ocr-step-head' }, [
        el('span', { class: 'ocr-step-num', text: '1' }),
        el('div', {}, [
          el('h3', { text: '第 1 步 · 核对药名、剂型与用法数量' }),
          el('small', { text: '请照药盒说明核对，不确定的项可先改准' })
        ])
      ]),
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--soft ocr-quick-fill',
        onclick: function () {
          item.perDose = item.perDose || 1;
          item.freqPerDay = item.freqPerDay || 1;
          item.timing = item.timing || '饭后';
          item.boxCount = item.boxCount == null ? 1 : item.boxCount;
          item.perBox = item.perBox || 30;
          item.startDate = item.startDate || ctx.todayYmd();
          renderVerifyOverlay();
        }
      }, '填入常见参考（每次 1 ' + unit + ' · 每日 1 次 · 饭后 · 1 盒 30 ' + unit + '）'),
      el('div', { class: 'ocr-grid-2' }, [
        el('label', { class: 'field' }, [el('span', { text: '识别药名' }), nameInput]),
        el('label', { class: 'field' }, [el('span', { text: '剂型' }), formInput])
      ]),
      info && info.note ? el('p', { class: 'med__note', text: info.name + ' · ' + info.tag + ' · ' + info.note }) : null,
      el('div', { class: 'chips ocr-chips' }, ['片剂', '胶囊', '丸剂', '袋', '支'].map(function (f) {
        var on = item.form === f;
        return el('button', {
          type: 'button',
          class: on ? 'is-on' : '',
          'aria-pressed': String(on),
          onclick: function () { item.form = f; renderVerifyOverlay(); }
        }, f);
      })),
      el('div', { class: 'ocr-field-block' }, [
        el('span', { class: 'ocr-field-label', text: '每次用量（' + unit + '）' }),
        el('div', { class: 'ocr-chip-grid ocr-chip-grid--5' }, [0.5, 1, 1.5, 2, 3].map(function (v) {
          var on = Number(item.perDose) === v;
          return el('button', {
            type: 'button',
            class: 'ocr-pick-btn' + (on ? ' is-on' : ''),
            'aria-pressed': String(on),
            onclick: function () { item.perDose = v; renderVerifyOverlay(); }
          }, (v === 0.5 ? '半' : String(v)) + unit);
        })),
        el('label', { class: 'field ocr-inline-num' }, [el('span', { text: '或手动输入每次用量' }), doseInput])
      ]),
      el('div', { class: 'ocr-field-block' }, [
        el('span', { class: 'ocr-field-label', text: '每日次数' }),
        el('div', { class: 'ocr-chip-grid ocr-chip-grid--4' }, [1, 2, 3, 4].map(function (v) {
          var on = Number(item.freqPerDay) === v;
          return el('button', {
            type: 'button',
            class: 'ocr-pick-btn' + (on ? ' is-on' : ''),
            'aria-pressed': String(on),
            onclick: function () { item.freqPerDay = v; renderVerifyOverlay(); }
          }, v + ' 次');
        }))
      ]),
      el('div', { class: 'ocr-field-block' }, [
        el('span', { class: 'ocr-field-label', text: '服用时段' }),
        el('div', { class: 'ocr-chip-grid ocr-chip-grid--4' }, ['饭前', '饭后', '睡前', '晨起'].map(function (tm) {
          var on = item.timing === tm;
          return el('button', {
            type: 'button',
            class: 'ocr-pick-btn' + (on ? ' is-on' : ''),
            'aria-pressed': String(on),
            onclick: function () { item.timing = tm; renderVerifyOverlay(); }
          }, tm);
        }))
      ]),
      el('div', { class: 'stack' }, [
        el('div', { class: 'stepper' }, [
          el('div', { class: 'stepper__label' }, ['盒数', el('small', { text: '家里现有几盒' })]),
          el('div', { class: 'stepper__ctl' }, [
            el('button', { type: 'button', 'aria-label': '减少盒数', onclick: function () { item.boxCount = Math.max(0, (item.boxCount || 0) - 1); renderVerifyOverlay(); } }, '−'),
            el('output', { text: item.boxCount + ' 盒' }),
            el('button', { type: 'button', 'aria-label': '增加盒数', onclick: function () { item.boxCount = Math.min(99, (item.boxCount || 0) + 1); renderVerifyOverlay(); } }, '＋')
          ])
        ]),
        el('div', { class: 'stepper' }, [
          el('div', { class: 'stepper__label' }, ['每盒数量', el('small', { text: '每盒多少' + unit })]),
          el('div', { class: 'stepper__ctl' }, [
            el('button', { type: 'button', 'aria-label': '减少每盒数量', onclick: function () { item.perBox = Math.max(1, (item.perBox || 1) - 1); renderVerifyOverlay(); } }, '−'),
            el('output', { text: item.perBox + ' ' + unit }),
            el('button', { type: 'button', 'aria-label': '增加每盒数量', onclick: function () { item.perBox = Math.min(999, (item.perBox || 1) + 1); renderVerifyOverlay(); } }, '＋')
          ])
        ]),
        el('div', { class: 'chips ocr-chips' }, [7, 14, 20, 28, 30, 60].map(function (n) {
          var on = Number(item.perBox) === n;
          return el('button', {
            type: 'button',
            class: on ? 'is-on' : '',
            'aria-pressed': String(on),
            onclick: function () { item.perBox = n; renderVerifyOverlay(); }
          }, n + ' ' + unit);
        }))
      ]),
      el('div', { class: 'ocr-date-row' }, [
        el('label', { class: 'field', style: 'flex:1' }, [el('span', { text: '开始日期' }), startInput]),
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--ghost',
          onclick: function () { item.startDate = ctx.todayYmd(); renderVerifyOverlay(); }
        }, '设为今天')
      ])
    ].filter(Boolean));

    var step2 = el('section', { class: 'ocr-step-card ocr-step-card--confirm' }, [
      el('div', { class: 'ocr-step-head' }, [
        el('span', { class: 'ocr-step-num ocr-step-num--done', text: '2' }),
        el('div', {}, [
          el('h3', { text: '第 2 步 · 确认生效并通知老人' }),
          el('small', { text: '点击下方主按钮后保存落盘，并向老人端发送安全核对播报' })
        ])
      ]),
      el('div', { class: 'ocr-preview' }, [previewTextNode, previewStockNode])
    ]);

    kids.push(step1, step2);
    ctx.fill($('sheetBody'), kids);

    ctx.fill($('sheetFoot'), [
      el('div', { class: 'stack' }, [
        ctx.act('确认生效并通知老人', async function () {
          var name = String(item.drugName || '').trim();
          var perDose = Number(item.perDose);
          var freqPerDay = Number(item.freqPerDay);
          var boxCount = Number(item.boxCount);
          var perBox = Number(item.perBox);
          if (!name) { ctx.toast('请先核对并填写药名', 'warn'); return; }
          if (!(perDose > 0 && perDose <= 10000)) { ctx.toast('请选择或填写每次用量', 'warn'); return; }
          if (!Number.isInteger(freqPerDay) || freqPerDay < 1 || freqPerDay > 100) { ctx.toast('请选择每日次数', 'warn'); return; }
          if (!Number.isInteger(boxCount) || boxCount < 0 || boxCount > 100000) { ctx.toast('请核对盒数', 'warn'); return; }
          if (!Number.isInteger(perBox) || perBox < 1 || perBox > 100000) { ctx.toast('请核对每盒数量', 'warn'); return; }
          if (!/^\d{4}-\d{2}-\d{2}$/.test(item.startDate || '')) { ctx.toast('请选择开始日期', 'warn'); return; }

          var body = {
            id: item.id,
            drugName: name,
            form: String(item.form || '').trim() || null,
            perDose: perDose,
            freqPerDay: freqPerDay,
            timing: String(item.timing || '').trim() || null,
            boxCount: boxCount,
            perBox: perBox,
            startDate: item.startDate,
            status: 'active'
          };
          var r = await ctx.post('/api/meds', body);
          if (!r.ok || !r.data || !r.data.med) return;
          item.saved = true;
          markMedExpanded(r.data.med.id);
          ctx.applyMed(r.data.med);
          if (ctx.sendMedNotice) ctx.sendMedNotice('med_confirmed', r.data.med, { silent: true });
          var nextIdx = -1;
          for (var i = 0; i < V.items.length; i++) {
            if (!V.items[i].saved) { nextIdx = i; break; }
          }
          if (nextIdx >= 0) {
            V.index = nextIdx;
            ctx.toast('已确认「' + name + '」，请继续核对下一张', 'ok', 3200);
            renderVerifyOverlay();
            $('sheetBody').scrollTop = 0;
          } else {
            S.verify = null;
            ctx.closeSheet();
            ctx.toast('已确认生效并通知老人端播报', 'ok', 4200);
            ctx.refreshSoon();
          }
        }, 'btn--xl btn--wide' + (ready ? '' : ' btn--soft')),
        el('button', {
          type: 'button',
          class: 'btn btn--ghost btn--wide',
          onclick: function () { S.verify = null; ctx.closeSheet(); }
        }, '稍后核对（先存为草稿）')
      ])
    ]);
  }

  async function runRecognize(payload) {
    if (S.recognition.busy) return;
    S.recognition.busy = true;
    S.recognition.error = null;
    renderRecognizeBox();
    try {
      var r = await ctx.post('/api/meds/recognize', payload);
      if (r.ok && r.data) {
        S.recognition.result = r.data;
        var drafts = arr(r.data.drafts);
        drafts.forEach(function (d) {
          markMedExpanded(d.id);
          ctx.applyMed(d);
        });
        ctx.toast('识别完成，请完成 2 步核对后生效', 'ok', 3500);
        if (drafts.length) {
          openRecognizeVerifyOverlay(drafts, r.data);
        }
        ctx.refreshSoon();
      } else {
        S.recognition.error = (r.error && r.error.message) || '识别未完成，请重试或改用手动点选录入。';
      }
    } finally {
      S.recognition.busy = false;
      renderRecognizeBox();
    }
  }

  async function handleRecognizeFile(file, captureMode) {
    if (!file) return;
    if (!global.ElderLink || !global.ElderLink.compressImage) {
      ctx.toast('图片压缩模块未就绪', 'error');
      return;
    }
    S.recognition.busy = true;
    S.recognition.error = null;
    renderRecognizeBox();
    try {
      var compressed = await global.ElderLink.compressImage(file, { maxEdge: 1600, quality: 0.82 });
      S.recognition.busy = false;
      await runRecognize({ captureMode: captureMode, imageBase64: compressed.base64 });
    } catch (e) {
      S.recognition.busy = false;
      S.recognition.error = (e && e.message) || '图片处理失败，请换一张清晰的药盒或处方照片。';
      renderRecognizeBox();
    }
  }

  function renderRecognizeBox() {
    var box = $('medsRecognizeBox');
    if (!box || !ctx) return;
    var el = ctx.el;
    var t = ctx.getToday();
    var allMeds = arr(t && t.meds);
    var medById = {};
    allMeds.forEach(function (m) { medById[m.id] = m; });

    var cameraInput = el('input', {
      type: 'file', accept: 'image/*', capture: 'environment', hidden: true
    });
    cameraInput.addEventListener('change', function () {
      if (cameraInput.files && cameraInput.files[0]) handleRecognizeFile(cameraInput.files[0], 'camera');
      cameraInput.value = '';
    });

    var albumInput = el('input', {
      type: 'file', accept: 'image/*', hidden: true
    });
    albumInput.addEventListener('change', function () {
      if (albumInput.files && albumInput.files[0]) handleRecognizeFile(albumInput.files[0], 'album');
      albumInput.value = '';
    });

    var kids = [
      el('div', { class: 'recog-strip__head' }, [
        el('div', { class: 'recog-strip__title' }, [
          el('span', { class: 'recog-strip__ico', 'aria-hidden': 'true' }, [svgCameraMed()]),
          el('h2', { text: '拍照 / 相册识药' }),
          el('span', { class: 'recog-strip__sub', text: '2步核对' })
        ]),
        S.recognition.result ? el('span', {
          class: 'engine-pill ' + (isLiveEngineName(S.recognition.result.engine) ? 'engine-pill--live' : 'engine-pill--fallback'),
          text: engineBadgeText(S.recognition.result.engine)
        }) : null
      ].filter(Boolean)),
      cameraInput,
      albumInput,
      el('div', { class: 'recog-strip__btns' }, [
        el('button', {
          type: 'button', class: 'btn btn--sm', disabled: S.recognition.busy,
          'aria-label': '拍照识别药盒或处方',
          onclick: function () { cameraInput.click(); }
        }, '拍照识别'),
        el('button', {
          type: 'button', class: 'btn btn--sm btn--ghost', disabled: S.recognition.busy,
          'aria-label': '从相册选择药盒或处方',
          onclick: function () { albumInput.click(); }
        }, '相册选择'),
        el('button', {
          type: 'button', class: 'btn btn--sm btn--soft', disabled: S.recognition.busy,
          'aria-label': '使用演示处方样张（氨氯地平）',
          onclick: function () { runRecognize({ captureMode: 'album', sampleId: 'sample_amlodipine' }); }
        }, '演示样张')
      ])
    ];

    if (S.recognition.busy) {
      kids.push(el('p', { class: 'recog-status', role: 'status', text: '正在压缩图片并识别药盒/处方…' }));
    }
    if (S.recognition.error) {
      kids.push(el('p', { class: 'recog-error', role: 'alert', text: S.recognition.error }));
    }
    if (S.recognition.result) {
      var res = S.recognition.result;
      var drafts = arr(res.drafts).map(function (d) { return medById[d.id] || d; }).filter(function (d) { return d && d.status !== 'stopped'; });
      kids.push(el('div', { class: 'recog-result', role: 'status' }, [
        el('div', { class: 'recog-result__head' }, [
          el('b', { text: drafts.some(function (d) { return d.status === 'pending'; }) ? '识药草稿待核对' : '本次识药草稿已确认生效' }),
          el('span', { class: 'chip chip--warn', text: engineBadgeText(res.engine) })
        ]),
        el('p', { class: 'recog-result__summary', text: res.summary || '请点击下方按钮完成 2 步核对。' }),
        drafts.length ? el('div', { class: 'recog-drafts' }, drafts.map(function (d) {
          var statusText = d.status === 'active' ? '已确认生效' : d.state === 'pending' ? '待核对确认' : '待补用量与盒数';
          return el('div', { class: 'recog-draft' }, [
            el('div', { class: 'recog-draft__info' }, [
              el('b', { text: d.drugName + (d.form ? ' · ' + d.form : '') }),
              el('small', { text: statusText })
            ]),
            d.status === 'pending' ? el('div', { class: 'recog-draft__acts' }, [
              el('button', {
                type: 'button',
                class: 'btn btn--sm',
                onclick: function () { openRecognizeVerifyOverlay([d], res); }
              }, '去 2 步核对')
            ]) : null
          ].filter(Boolean));
        })) : null
      ].filter(Boolean)));
    }

    box.replaceChildren(el('section', { class: 'recog-card', 'aria-label': '拍照或相册识药' }, kids));
  }

  /* ---------- 5. 老人实时位置卡（V5.2 家属端已移除同步就医路线图） ---------- */
  async function reportPresetLocation(preset) {
    if (S.locationBusy) return;
    S.locationBusy = true;
    renderLocationAndRouteAll();
    try {
      var payload = {
        lat: preset.lat,
        lng: preset.lng,
        accuracy: preset.accuracy,
        source: preset.source,
        label: preset.label
      };
      var r = await ctx.post('/api/location/report', payload);
      if (r.ok && r.data) {
        if (ctx.setLocationData) ctx.setLocationData(r.data.location, r.data.recommendedHospitals);
        ctx.toast('已切换老人位置：' + preset.shortLabel, 'ok', 2800);
        await ctx.loadToday();
        refreshBookingIfOpen();
      }
    } finally {
      S.locationBusy = false;
      renderLocationAndRouteAll();
    }
  }

  function isPresetActive(loc, preset) {
    if (!loc || typeof loc.lat !== 'number' || typeof loc.lng !== 'number') return false;
    return Math.abs(loc.lat - preset.lat) < 0.002 && Math.abs(loc.lng - preset.lng) < 0.002;
  }

  function buildLocationAndRouteNodes() {
    var el = ctx.el;
    var loc = ctx.getLatestLocation ? ctx.getLatestLocation() : null;
    var recs = ctx.getRecommendedHospitals ? arr(ctx.getRecommendedHospitals()) : [];
    var top = recs[0] || null;
    var guide = ctx.getRouteGuide ? ctx.getRouteGuide() : null;

    var sourceLabel = loc && loc.source === 'gps' ? '实时 GPS' : '无锡新吴示范点';
    var isGps = !!(loc && loc.source === 'gps');
    var placeText = (loc && loc.label) || '无锡市新吴区旺庄示范社区';
    var summaryText = top ? (shortHospitalName(top.name) + ' · 约 ' + top.distanceKm + 'km') : placeText;
    var open = !!S.visitLocExpanded;

    var toggleSpan = el('span', { text: open ? '收起' : '展开查看' });
    var headBtn = el('button', {
      type: 'button',
      class: 'loc-fold-head' + (open ? ' is-open' : ''),
      'aria-expanded': String(open),
      onclick: function () {
        var next = !S.visitLocExpanded;
        S.visitLocExpanded = next;
        headBtn.classList.toggle('is-open', next);
        headBtn.setAttribute('aria-expanded', String(next));
        toggleSpan.textContent = next ? '收起' : '展开查看';
        fold.classList.toggle('is-open', next);
      }
    }, [
      el('div', { class: 'loc-fold-head__left' }, [
        el('span', { class: 'loc-fold-ico' }, [svgLocPin()]),
        el('div', { class: 'loc-fold-copy' }, [
          el('b', { text: '位置与路线' }),
          el('small', { text: summaryText })
        ])
      ]),
      el('span', { class: 'loc-fold-toggle' }, [
        toggleSpan,
        el('span', { class: 'chev', 'aria-hidden': 'true', text: '▾' })
      ])
    ]);

    var bodyKids = [
      el('div', { class: 'loc-fold-body__top' }, [
        el('span', { class: 'loc-source-pill ' + (isGps ? 'is-gps' : 'is-demo'), text: sourceLabel }),
        loc && loc.updatedAt ? el('time', { class: 'loc-card__time', text: ctx.when(loc.updatedAt) }) : null
      ].filter(Boolean)),
      el('p', { class: 'loc-card__place', text: placeText }),
      top ? el('div', { class: 'loc-rec-bar' }, [
        el('div', { class: 'loc-rec-bar__copy' }, [
          el('span', { class: 'ai-rec-badge', text: '就近推荐 · 约 ' + top.distanceKm + ' km' }),
          el('b', { text: top.name })
        ]),
        el('button', {
          type: 'button',
          class: 'btn btn--sm',
          onclick: function () {
            openStandaloneBooking({
              hospitalName: top.name,
              dept: inferDeptFromHint(top.departmentHint)
            });
          }
        }, '去挂号')
      ]) : null,
      guide && (guide.hospital || guide.department) ? el('div', { class: 'loc-route-guide' }, [
        el('b', { text: '当前路线指引' }),
        el('p', { text: [shortHospitalName(guide.hospital), guide.department, guide.floor].filter(Boolean).join(' · ') }),
        guide.note ? el('p', { text: guide.note }) : null
      ].filter(Boolean)) : null,
      el('div', { class: 'loc-presets' }, [
        el('span', { class: 'loc-presets__label', text: '演示坐标一键切换：' }),
        el('div', { class: 'loc-presets__btns' }, XINWU_PRESETS.map(function (preset) {
          var active = isPresetActive(loc, preset);
          return el('button', {
            type: 'button',
            class: 'loc-preset-btn' + (active ? ' is-on' : ''),
            disabled: S.locationBusy,
            'aria-pressed': String(active),
            onclick: function () { reportPresetLocation(preset); }
          }, preset.shortLabel);
        }))
      ])
    ].filter(Boolean);

    var fold = el('div', { class: 'fold-wrap' + (open ? ' is-open' : '') }, [
      el('div', { class: 'fold-inner' }, [
        el('div', { class: 'loc-fold-body' }, bodyKids)
      ])
    ]);

    return [el('article', { class: 'loc-fold-card' }, [headBtn, fold])];
  }

  function renderLocationAndRouteInto(id) {
    var box = $(id);
    if (!box || !ctx) return;
    var nodes = buildLocationAndRouteNodes();
    box.replaceChildren.apply(box, nodes);
  }

  function renderLocationAndRouteAll() {
    renderLocationAndRouteInto('todayLocationRouteBox');
    renderLocationAndRouteInto('visitLocationRouteBox');
  }

  /* ---------- 6. 就诊 Tab 顶部独立「去挂号」按钮 ---------- */
  function renderVisitBookingCta() {
    var box = $('visitBookingCta');
    if (!box || !ctx) return;
    var el = ctx.el;
    var t = ctx.getToday();
    var nv = t && t.nextVisit;
    var visitCtaLabel = (nv && nv.dept) ? '修改或再挂号' : '去挂号';
    box.replaceChildren(
      el('div', { class: 'visit-cta-card' }, [
        el('div', { class: 'visit-cta-card__copy' }, [
          el('b', { text: '随时独立挂号' }),
          el('small', { text: '支持首/复诊手切 · 就近推荐 · 自定义医院' })
        ]),
        ctx.act(visitCtaLabel, function () { openStandaloneBooking(); }, 'btn--sm visit-cta-card__btn')
      ])
    );
  }

  /* ---------- 7. 独立挂号弹窗（#bookingSheet，挂断电话绝不关闭） ---------- */
  function syncMedRowsFromContext(contextData) {
    var cur = arr(contextData && contextData.currentMeds);
    S.booking.medRows = cur.map(function (m) {
      return {
        id: m.id,
        drugName: m.drugName || '',
        form: m.form || '片剂',
        perDose: m.perDose,
        freqPerDay: m.freqPerDay,
        timing: m.timing || '饭后',
        boxCount: m.boxCount,
        perBox: m.perBox,
        startDate: m.startDate || null,
        editing: false,
        dirty: false,
        removed: false,
        isNew: false
      };
    });
  }

  function getFollowUpAt(bctx) {
    var t = ctx.getToday();
    return (bctx && bctx.doctorFollowUpAt) || (t && t.nextVisit && t.nextVisit.at) || null;
  }

  async function loadBookingContext(presetVisitType, options) {
    var forceSync = Boolean(options && options.forceSync);
    S.booking.loading = true;
    S.booking.error = null;
    if (S.booking.open) renderBookingSheet();
    var r = await ctx.api.get('/api/calls/booking-context');
    S.booking.loading = false;
    if (r.ok && r.data) {
      S.booking.ctx = r.data;
      if (forceSync || !hasPendingMedEdits()) {
        syncMedRowsFromContext(r.data);
      }
      if (S.booking.draft && !S.booking.draft.visitTypeTouched) {
        var autoType = normalizeVisitType(r.data.visitType) || 'first';
        S.booking.draft.visitType = normalizeVisitType(presetVisitType) || autoType;
      }
    } else {
      S.booking.error = (r.error && r.error.message) || '暂时无法读取首/复诊历史记录。';
    }
    if (S.booking.open) renderBookingSheet();
  }

  function formatFirstVisitMed(item) {
    if (typeof item === 'string') return item;
    if (!item) return '';
    var parts = [item.drugName];
    if (item.perDose != null) parts.push('每次 ' + item.perDose + (ctx.unitOf(item.form) || '片'));
    if (item.freqPerDay != null) parts.push('一天 ' + item.freqPerDay + ' 次');
    if (item.timing) parts.push(item.timing);
    return parts.filter(Boolean).join(' · ');
  }

  function collectMedEdits() {
    var edits = [];
    for (var i = 0; i < S.booking.medRows.length; i++) {
      var row = S.booking.medRows[i];
      if (row.removed) {
        if (row.id) edits.push({ action: 'remove', id: row.id });
        continue;
      }
      if (!row.dirty && !row.isNew) continue;
      var name = String(row.drugName || '').trim();
      if (!name) return { error: '新增药品名称不能为空' };
      var edit = { action: 'upsert', drugName: name };
      if (row.id) edit.id = row.id;
      if (row.form) edit.form = String(row.form).trim();
      if (row.perDose !== '' && row.perDose != null) {
        var pd = Number(row.perDose);
        if (!(pd > 0 && pd <= 10000)) return { error: '「' + name + '」每次用量需大于 0' };
        edit.perDose = pd;
      }
      if (row.freqPerDay !== '' && row.freqPerDay != null) {
        var fq = Number(row.freqPerDay);
        if (!Number.isInteger(fq) || fq < 1 || fq > 100) return { error: '「' + name + '」一天次数需为 1-100 的整数' };
        edit.freqPerDay = fq;
      }
      if (row.timing) edit.timing = String(row.timing).trim();
      if (row.boxCount !== '' && row.boxCount != null) {
        var bc = Number(row.boxCount);
        if (!Number.isInteger(bc) || bc < 0 || bc > 100000) return { error: '「' + name + '」盒数需为非负整数' };
        edit.boxCount = bc;
      }
      if (row.perBox !== '' && row.perBox != null) {
        var pb = Number(row.perBox);
        if (!Number.isInteger(pb) || pb < 1 || pb > 100000) return { error: '「' + name + '」每盒数量需为正整数' };
        edit.perBox = pb;
      }
      if (row.isNew) {
        edit.startDate = ctx.todayYmd();
        edit.status = 'active';
      }
      edits.push(edit);
    }
    return { edits: edits };
  }

  function rowSummaryText(row) {
    var summary = [
      row.perDose != null ? '每次 ' + row.perDose + (ctx.unitOf(row.form) || '片') : '用量未填',
      row.freqPerDay != null ? '一天 ' + row.freqPerDay + ' 次' : null,
      row.timing || null
    ].filter(Boolean).join(' · ');
    return summary + (row.isNew ? ' · 待新增' : row.dirty ? ' · 已修改' : '');
  }

  function hasPendingMedEdits() {
    return S.booking.medRows.some(function (r) { return r.dirty || r.removed || r.isNew; });
  }

  function buildMedEditsSection(rerender) {
    var el = ctx.el;
    var rows = S.booking.medRows;
    var saveOnlyBtn = ctx.act('仅保存用药改动', async function () {
      var collected = collectMedEdits();
      if (collected.error) { ctx.toast(collected.error, 'warn'); return; }
      if (!collected.edits.length) { ctx.toast('没有用药改动', 'warn'); return; }
      var res = await ctx.post('/api/meds/edits', { medEdits: collected.edits });
      if (res.ok) {
        ctx.toast('已更新正在吃的药', 'ok');
        await loadBookingContext(S.booking.draft ? S.booking.draft.visitType : null, { forceSync: true });
        ctx.refreshSoon();
      }
    }, 'btn--sm btn--soft');
    saveOnlyBtn.hidden = !hasPendingMedEdits();

    var nodes = rows.map(function (row, idx) {
      if (row.removed) {
        return el('div', { class: 'bmed bmed--removed' }, [
          el('span', { text: row.drugName + '（提交时移出正在吃药）' }),
          el('button', {
            type: 'button', class: 'link',
            onclick: function () { row.removed = false; rerender(); }
          }, '撤销')
        ]);
      }
      var titleNode = el('b', { text: row.drugName || '新药' });
      var summaryNode = el('small', { text: rowSummaryText(row) });
      function onFieldDirty() {
        row.dirty = true;
        titleNode.textContent = row.drugName || '新药';
        summaryNode.textContent = rowSummaryText(row);
        saveOnlyBtn.hidden = !hasPendingMedEdits();
      }

      var cardKids = [
        el('div', { class: 'bmed__head' }, [
          el('div', {}, [titleNode, summaryNode]),
          el('div', { class: 'bmed__acts' }, [
            el('button', {
              type: 'button', class: 'link',
              onclick: function () { row.editing = !row.editing; rerender(); }
            }, row.editing ? '收起' : '改'),
            el('button', {
              type: 'button', class: 'link link--bad',
              onclick: function () {
                if (row.isNew) S.booking.medRows.splice(idx, 1);
                else row.removed = true;
                rerender();
              }
            }, '删')
          ])
        ])
      ];

      if (row.editing) {
        var nameInp = el('input', { type: 'text', value: row.drugName, maxlength: 120, placeholder: '药名' });
        nameInp.addEventListener('input', function () { row.drugName = nameInp.value; onFieldDirty(); });
        var doseInp = el('input', { type: 'number', step: '0.5', min: '0.5', max: '100', value: row.perDose == null ? '' : String(row.perDose), placeholder: '每次几片' });
        doseInp.addEventListener('input', function () { row.perDose = doseInp.value === '' ? null : Number(doseInp.value); onFieldDirty(); });
        var freqInp = el('input', { type: 'number', step: '1', min: '1', max: '10', value: row.freqPerDay == null ? '' : String(row.freqPerDay), placeholder: '一天几次' });
        freqInp.addEventListener('input', function () { row.freqPerDay = freqInp.value === '' ? null : Number(freqInp.value); onFieldDirty(); });
        var timingInp = el('input', { type: 'text', value: row.timing || '', maxlength: 40, placeholder: '例如：饭后' });
        timingInp.addEventListener('input', function () { row.timing = timingInp.value; onFieldDirty(); });
        var boxInp = el('input', { type: 'number', step: '1', min: '0', max: '99', value: row.boxCount == null ? '' : String(row.boxCount), placeholder: '盒数' });
        boxInp.addEventListener('input', function () { row.boxCount = boxInp.value === '' ? null : Number(boxInp.value); onFieldDirty(); });
        var perBoxInp = el('input', { type: 'number', step: '1', min: '1', max: '999', value: row.perBox == null ? '' : String(row.perBox), placeholder: '每盒几片' });
        perBoxInp.addEventListener('input', function () { row.perBox = perBoxInp.value === '' ? null : Number(perBoxInp.value); onFieldDirty(); });

        cardKids.push(el('div', { class: 'bmed__form' }, [
          row.isNew ? el('label', { class: 'field' }, [el('span', { text: '药名' }), nameInp]) : null,
          el('div', { class: 'bmed__grid' }, [
            el('label', { class: 'field' }, [el('span', { text: '每次用量' }), doseInp]),
            el('label', { class: 'field' }, [el('span', { text: '一天几次' }), freqInp]),
            el('label', { class: 'field' }, [el('span', { text: '服用时点' }), timingInp]),
            el('label', { class: 'field' }, [el('span', { text: '盒数' }), boxInp]),
            el('label', { class: 'field' }, [el('span', { text: '每盒数量' }), perBoxInp])
          ])
        ].filter(Boolean)));
      }
      return el('div', { class: 'bmed' }, cardKids);
    });

    var addRow = el('div', { class: 'bmed__toolbar' }, [
      el('button', {
        type: 'button', class: 'btn btn--sm btn--ghost',
        onclick: function () {
          S.booking.medRows.push({
            id: null, drugName: '', form: '片剂', perDose: 1, freqPerDay: 1,
            timing: '饭后', boxCount: 1, perBox: 30,
            editing: true, dirty: true, removed: false, isNew: true
          });
          rerender();
        }
      }, '＋ 新增正在吃的药'),
      saveOnlyBtn
    ]);

    return el('div', { class: 'bmed-box' }, [
      nodes.length ? el('div', { class: 'stack' }, nodes) : el('p', { class: 'fine', style: 'margin:0', text: '当前没有已确认的正在吃药记录，可直接新增。' }),
      addRow
    ]);
  }

  function resolveDraftAppointment(d, bctx) {
    var fuAt = getFollowUpAt(bctx);
    if (d.timeMode === 'doctor_followup' && fuAt) return fuAt;
    if (d.timeMode === 'today_pm') return new Date(ctx.todayYmd() + 'T14:30:00+08:00').toISOString();
    if (d.timeMode === 'tomorrow_am') return new Date(ctx.addDays(ctx.todayYmd(), 1) + 'T09:00:00+08:00').toISOString();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.customDate || '') || !/^\d{2}:\d{2}$/.test(d.customTime || '')) return null;
    var dt = new Date(d.customDate + 'T' + d.customTime + ':00+08:00');
    return isNaN(dt) ? null : dt.toISOString();
  }

  async function submitCustomHospitalAdd() {
    var name = String(S.booking.customName || '').trim();
    var note = String(S.booking.customNote || '').trim();
    if (!name) {
      S.booking.customError = '请填写医院名称。';
      renderBookingSheet();
      return;
    }
    S.booking.customBusy = true;
    S.booking.customError = null;
    renderBookingSheet();
    try {
      var payload = { action: 'add', name: name };
      if (note) payload.note = note;
      var r = await ctx.api.post('/api/profile/hospitals', payload);
      if (r.status === 409 && r.error && r.error.code === 'DUPLICATE_HOSPITAL') {
        var existing = (ctx.getCustomHospitals ? arr(ctx.getCustomHospitals()) : []).filter(function (h) {
          return String(h.name || '').trim().toLowerCase() === name.toLowerCase();
        })[0];
        if (S.booking.draft) S.booking.draft.hospitalName = existing ? existing.name : name;
        S.booking.customError = '该医院已保存过，已直接为你选中。';
        ctx.toast('该医院已在列表中，已直接选中', 'warn', 3200);
        return;
      }
      if (!r.ok || !r.data) {
        if (r.status === 401 && ctx.onRevoked) { ctx.onRevoked(r.error); return; }
        S.booking.customError = (r.error && r.error.message) || '保存失败，请稍后重试。';
        return;
      }
      if (ctx.setCustomHospitals) ctx.setCustomHospitals(arr(r.data.customHospitals));
      if (S.booking.draft && r.data.hospital) S.booking.draft.hospitalName = r.data.hospital.name;
      S.booking.customName = '';
      S.booking.customNote = '';
      S.booking.customOpen = false;
      S.booking.customError = null;
      ctx.toast('已保存并选中该医院', 'ok', 2800);
      ctx.refreshSoon();
    } finally {
      S.booking.customBusy = false;
      if (S.booking.open) renderBookingSheet();
    }
  }

  async function removeCustomHospital(hospital) {
    if (!hospital || !hospital.id) return;
    var r = await ctx.post('/api/profile/hospitals', { action: 'remove', id: hospital.id });
    if (r.ok && r.data) {
      if (ctx.setCustomHospitals) ctx.setCustomHospitals(arr(r.data.customHospitals));
      ctx.toast('已移除自定义医院「' + hospital.name + '」', 'info', 2500);
      if (S.booking.open) renderBookingSheet();
      ctx.refreshSoon();
    }
  }

  function renderBookingSheet() {
    var sheet = $('bookingSheet');
    var body = $('bookingSheetBody');
    var foot = $('bookingSheetFoot');
    var titleEl = $('bookingSheetTitle');
    if (!sheet || !body || !foot || !S.booking.open || !S.booking.draft) return;

    var el = ctx.el;
    var d = S.booking.draft;
    var bctx = S.booking.ctx;
    var activeCall = ctx.getActiveCall ? ctx.getActiveCall() : null;
    var recs = ctx.getRecommendedHospitals ? arr(ctx.getRecommendedHospitals()) : [];
    var customs = ctx.getCustomHospitals ? arr(ctx.getCustomHospitals()) : [];
    var isFollowUp = d.visitType === 'followup';

    if (titleEl) {
      titleEl.textContent = S.booking.proposalId
        ? '调整提案详情并同步（演示）'
        : (S.booking.callId ? '代挂号登记（演示）' : '去挂号（演示）');
    }

    var panelKids = [];

    if (S.booking.callId) {
      if (activeCall && activeCall.status === 'answered') {
        panelKids.push(el('div', { class: 'booking-call-strip is-live' }, [
          el('span', { text: '通话进行中 · 挂断电话不会关闭本挂号窗' }),
          ctx.act('挂断', function () { return ctx.hangupActiveCall(); }, 'btn--sm btn--ghost')
        ]));
      } else {
        panelKids.push(el('div', { class: 'booking-call-strip is-ended' }, [
          el('span', { text: '通话已结束 · 可继续安心完成挂号提交' })
        ]));
      }
    }

    panelKids.push(el('div', { class: 'booking-badges' }, [
      el('span', { class: 'demo-badge', text: '演示用 · 非真实挂号' }),
      el('span', {
        class: 'visit-type-badge ' + (isFollowUp ? 'is-followup' : 'is-first'),
        text: bctx
          ? (normalizeVisitType(bctx.visitType) === 'followup' ? '历史识别默认：复诊' : '历史识别默认：首诊')
          : (S.booking.loading ? '正在识别历史就诊…' : '可自由切换首/复诊')
      })
    ]));

    /* 现代分段切换控件：第一次去（首诊） / 复诊 */
    panelKids.push(el('div', { class: 'seg-ctl', role: 'group', 'aria-label': '选择初诊或复诊' }, [
      el('button', {
        type: 'button',
        class: 'seg-ctl__btn' + (!isFollowUp ? ' is-on' : ''),
        'aria-pressed': String(!isFollowUp),
        onclick: function () {
          d.visitType = 'first';
          d.visitTypeTouched = true;
          renderBookingSheet();
        }
      }, '第一次去（首诊）'),
      el('button', {
        type: 'button',
        class: 'seg-ctl__btn' + (isFollowUp ? ' is-on' : ''),
        'aria-pressed': String(isFollowUp),
        onclick: function () {
          d.visitType = 'followup';
          d.visitTypeTouched = true;
          renderBookingSheet();
        }
      }, '复诊')
    ]));

    if (S.booking.error) {
      panelKids.push(el('p', { class: 'recog-error', text: S.booking.error }));
    }

    if (isFollowUp) {
      var firstMeds = arr(bctx && bctx.firstVisitMeds);
      panelKids.push(el('div', { class: 'followup-ctx' }, [
        el('div', { class: 'followup-ctx__row' }, [
          el('b', { text: '既往就诊对照：已完成 ' + ((bctx && bctx.visitCount) || 0) + ' 次' }),
          bctx && bctx.doctorFollowUpAt ? el('span', { text: '医生复诊时间：' + ctx.whenLong(bctx.doctorFollowUpAt) }) : null
        ].filter(Boolean)),
        el('div', { class: 'followup-ctx__meds' }, [
          el('span', { class: 'followup-ctx__label', text: '既往开药清单对照：' }),
          firstMeds.length
            ? el('ul', { class: 'followup-ctx__list' }, firstMeds.map(function (fm) {
                return el('li', { text: formatFirstVisitMed(fm) });
              }))
            : el('span', { text: '暂无既往开药明细，可在下方核对正在吃的药。' })
        ])
      ]));
    }

    /* 1. 选择院区：AI 推荐置顶 + 自定义医院列表 + 添加其他医院 */
    panelKids.push(el('h3', { class: 'booking-sec-title', text: '1. 选择院区' }));

    if (recs.length) {
      panelKids.push(el('div', { class: 'hosp-group' }, [
        el('p', { class: 'hosp-group__label', text: 'AI 就近推荐（按老人当前定位排序）' }),
        el('div', { class: 'hosp-card-list' }, recs.map(function (h) {
          var on = d.hospitalName === h.name;
          return el('button', {
            type: 'button',
            class: 'hosp-card hosp-card--rec' + (on ? ' is-on' : ''),
            'aria-pressed': String(on),
            onclick: function () {
              d.hospitalName = h.name;
              var autoDept = inferDeptFromHint(h.departmentHint);
              if (autoDept) {
                var matched = ctx.DEPT_REF.filter(function (x) { return x.dept === autoDept; })[0];
                if (matched) {
                  d.dept = matched.dept;
                  d.floor = matched.floor;
                  d.note = matched.note;
                }
              }
              renderBookingSheet();
            }
          }, [
            el('div', { class: 'hosp-card__top' }, [
              el('span', { class: 'ai-rec-badge', text: 'AI 就近推荐 · 约 ' + h.distanceKm + ' km' }),
              on ? el('span', { class: 'hosp-card__check', text: '已选' }) : null
            ].filter(Boolean)),
            el('b', { class: 'hosp-card__name', text: h.name }),
            el('small', { class: 'hosp-card__meta', text: [h.tag, h.departmentHint].filter(Boolean).join(' · ') })
          ]);
        }))
      ]));
    } else {
      panelKids.push(el('div', { class: 'chips' }, ctx.CAMPUSES.map(function (camp) {
        var on = d.hospitalName === camp;
        return el('button', {
          type: 'button',
          class: on ? 'is-on' : '',
          'aria-pressed': String(on),
          onclick: function () { d.hospitalName = camp; renderBookingSheet(); }
        }, camp);
      })));
    }

    if (customs.length) {
      panelKids.push(el('div', { class: 'hosp-group' }, [
        el('p', { class: 'hosp-group__label', text: '已保存的自定义医院' }),
        el('div', { class: 'hosp-card-list' }, customs.map(function (h) {
          var on = d.hospitalName === h.name;
          return el('div', { class: 'hosp-custom-row' + (on ? ' is-on' : '') }, [
            el('button', {
              type: 'button',
              class: 'hosp-custom-row__pick',
              'aria-pressed': String(on),
              onclick: function () { d.hospitalName = h.name; renderBookingSheet(); }
            }, [
              el('div', { class: 'hosp-card__top' }, [
                el('span', { class: 'hosp-custom-pill', text: '自定义医院' }),
                on ? el('span', { class: 'hosp-card__check', text: '已选' }) : null
              ].filter(Boolean)),
              el('b', { class: 'hosp-card__name', text: h.name }),
              h.note ? el('small', { class: 'hosp-card__meta', text: h.note }) : null
            ].filter(Boolean)),
            el('button', {
              type: 'button',
              class: 'link link--bad hosp-custom-row__del',
              'aria-label': '删除自定义医院 ' + h.name,
              onclick: function () { removeCustomHospital(h); }
            }, '删除')
          ]);
        }))
      ]));
    }

    var customToggleBtn = el('button', {
      type: 'button',
      class: 'btn btn--sm btn--ghost hosp-add-toggle',
      onclick: function () {
        S.booking.customOpen = !S.booking.customOpen;
        S.booking.customError = null;
        renderBookingSheet();
      }
    }, S.booking.customOpen ? '收起添加医院' : '＋ 添加其他医院');

    var customKids = [customToggleBtn];
    if (S.booking.customOpen) {
      var cNameInp = el('input', {
        type: 'text',
        maxlength: 120,
        value: S.booking.customName,
        placeholder: '输入其他医院或社区门诊名称'
      });
      cNameInp.addEventListener('input', function () { S.booking.customName = cNameInp.value; });

      var cNoteInp = el('input', {
        type: 'text',
        maxlength: 240,
        value: S.booking.customNote,
        placeholder: '备注（选填，例如：停车方便 / 医保定点）'
      });
      cNoteInp.addEventListener('input', function () { S.booking.customNote = cNoteInp.value; });

      customKids.push(el('div', { class: 'hosp-add-box' }, [
        el('label', { class: 'field' }, [el('span', { text: '医院名称' }), cNameInp]),
        el('label', { class: 'field' }, [el('span', { text: '备注（选填）' }), cNoteInp]),
        S.booking.customError ? el('p', { class: 'recog-error', text: S.booking.customError }) : null,
        el('div', { class: 'hosp-add-box__acts' }, [
          el('button', {
            type: 'button',
            class: 'btn btn--sm',
            disabled: S.booking.customBusy,
            onclick: submitCustomHospitalAdd
          }, S.booking.customBusy ? '保存中…' : '保存并选中')
        ])
      ].filter(Boolean)));
    }
    panelKids.push(el('div', { class: 'hosp-group' }, customKids));

    /* 2. 选择科室 */
    var floorInput = el('input', { type: 'text', maxlength: 40, value: d.floor || '', placeholder: '例如：3楼' });
    floorInput.addEventListener('input', function () { d.floor = floorInput.value; });
    var noteInput = el('textarea', { maxlength: 240, placeholder: '走法指引，例如：坐 3 号电梯上 3 楼' });
    noteInput.value = d.note || '';
    noteInput.addEventListener('input', function () { d.note = noteInput.value; });

    panelKids.push(
      el('h3', { class: 'booking-sec-title', text: '2. 选择科室' }),
      el('p', { class: 'dept-note', text: '参考表 · 以医院分诊台为准' }),
      el('div', { class: 'dept-grid' }, ctx.DEPT_REF.map(function (item) {
        var on = d.dept === item.dept;
        return el('button', {
          type: 'button',
          class: 'dept-btn' + (on ? ' is-on' : ''),
          onclick: function () {
            d.dept = item.dept;
            d.floor = item.floor;
            d.note = item.note;
            renderBookingSheet();
          }
        }, [el('b', { text: item.dept }), el('small', { text: item.floor })]);
      })),
      el('label', { class: 'field' }, [el('span', { text: '楼层位置' }), floorInput]),
      el('label', { class: 'field' }, [el('span', { text: '走法指引（同步老人端问路）' }), noteInput])
    );

    /* 3. 就诊时间 */
    panelKids.push(el('h3', { class: 'booking-sec-title', text: '3. 就诊时间' }));
    var timeOpts = [];
    var fuAt = getFollowUpAt(bctx);
    if (fuAt) timeOpts.push(['doctor_followup', '医生复诊时间（' + ctx.when(fuAt) + '）']);
    timeOpts.push(['today_pm', '今天下午'], ['tomorrow_am', '明天上午'], ['custom', '自定义时间']);
    if (d.timeMode === 'doctor_followup' && !fuAt) d.timeMode = 'tomorrow_am';

    panelKids.push(el('div', { class: 'chips ocr-chips' }, timeOpts.map(function (opt) {
      var on = d.timeMode === opt[0];
      return el('button', {
        type: 'button',
        class: on ? 'is-on' : '',
        'aria-pressed': String(on),
        onclick: function () { d.timeMode = opt[0]; renderBookingSheet(); }
      }, opt[1]);
    })));

    if (d.timeMode === 'custom') {
      var cDate = el('input', { type: 'date', value: d.customDate || ctx.todayYmd(), min: ctx.todayYmd(), 'aria-label': '就诊日期' });
      var cTime = el('input', { type: 'time', value: d.customTime || '09:00', step: 300, 'aria-label': '就诊时间' });
      cDate.addEventListener('change', function () { d.customDate = cDate.value; });
      cTime.addEventListener('change', function () { d.customTime = cTime.value; });
      panelKids.push(el('div', { class: 'call-card__row' }, [
        el('label', { class: 'field', style: 'flex:1' }, [el('span', { text: '日期' }), cDate]),
        el('label', { class: 'field', style: 'flex:1' }, [el('span', { text: '时间' }), cTime])
      ]));
    }

    /* 4. 仅在复诊时展开原地改药 */
    if (isFollowUp) {
      panelKids.push(
        el('h3', { class: 'booking-sec-title', text: '4. 正在吃药核对（原地增/改/删）' }),
        buildMedEditsSection(renderBookingSheet)
      );
    }

    body.replaceChildren(el('div', { class: 'booking-panel booking-panel--v4' }, panelKids));

    var endpoint = S.booking.callId
      ? '/api/calls/' + encodeURIComponent(S.booking.callId) + '/register'
      : '/api/bookings';
    var submitLabel = S.booking.proposalId
      ? '确认调整并同步老人'
      : (S.booking.callId ? '确认登记并告诉妈（演示）' : '确认提交挂号单（演示）');

    foot.replaceChildren(
      ctx.act(submitLabel, async function () {
        var hospitalName = String(d.hospitalName || '').trim();
        var dept = String(d.dept || '').trim();
        var floor = String(d.floor || '').trim() || null;
        var note = String(d.note || '').trim() || null;
        var appointmentAt = resolveDraftAppointment(d, S.booking.ctx);
        if (!hospitalName || !dept || !appointmentAt) {
          ctx.toast('请选好院区、科室和就诊时间', 'warn');
          return;
        }
        var visitTypeVal = d.visitType === 'first' ? 'first' : 'followup';
        var collected = isFollowUp ? collectMedEdits() : { edits: [] };
        if (collected.error) { ctx.toast(collected.error, 'warn'); return; }

        if (S.booking.proposalId) {
          var propId = S.booking.proposalId;
          var propKind = S.booking.proposalKind || 'booking_sync';
          if (isFollowUp && collected.edits.length) {
            var mr = await ctx.post('/api/meds/edits', { medEdits: collected.edits });
            if (!mr.ok) return;
          }
          var approveBody;
          if (propKind === 'booking_sync') {
            approveBody = {
              hospital: hospitalName,
              department: dept,
              floor: floor,
              visitType: visitTypeVal,
              appointmentAt: appointmentAt,
              note: note
            };
          } else {
            var br = await ctx.post('/api/bookings', {
              hospitalName: hospitalName,
              dept: dept,
              floor: floor,
              note: note,
              appointmentAt: appointmentAt,
              visitType: visitTypeVal
            });
            if (!br.ok || !br.data) return;
            approveBody = {
              hospital: hospitalName,
              department: dept,
              floor: floor,
              note: note
            };
          }
          var ar = await ctx.post('/api/anban/proposals/' + encodeURIComponent(propId) + '/approve', approveBody);
          if (ar.ok && ar.data) {
            S.booking.lastCreated = ar.data.booking || { hospitalName: hospitalName, dept: dept, floor: floor, appointmentAt: appointmentAt };
            if (ar.data.routeGuide && ctx.setRouteGuide) ctx.setRouteGuide(ar.data.routeGuide);
            if (ar.data.elderDelivery && ar.data.elderDelivery.noticeId && ctx.upsertElderNotice) {
              ctx.upsertElderNotice({
                id: ar.data.elderDelivery.noticeId,
                kind: 'booking_sync',
                targetId: propId,
                title: '家人已确认安排',
                text: ar.data.elderReceiptText || '',
                status: ar.data.elderDelivery.status || 'pending',
                elderOnlineAtSend: Boolean(ar.data.elderDelivery.elderOnline),
                createdAt: new Date().toISOString(),
                ackedAt: null,
                ackLabel: null
              }, ar.data.elderDelivery.elderOnline);
            }
            S.lastApprovedReceipt = {
              proposalId: propId,
              title: (ar.data.proposal && ar.data.proposal.title) || (hospitalName + ' · ' + dept),
              text: ar.data.elderReceiptText || '已向老人端同步路线与回执。',
              at: new Date().toISOString()
            };
            var pDoneCb = S.booking.onDone;
            closeBookingSheet();
            if (pDoneCb) pDoneCb(ar.data, approveBody);
            ctx.toast('已调整并同步老人端', 'ok', 4200);
            if (ctx.onProposalApproved) await ctx.onProposalApproved(ar.data);
            else { ctx.loadToday(); ctx.loadLogs(); channelRefreshNow(); }
          }
          return;
        }

        var bodyPayload = {
          hospitalName: hospitalName,
          dept: dept,
          floor: floor,
          note: note,
          appointmentAt: appointmentAt,
          visitType: visitTypeVal
        };
        if (isFollowUp && collected.edits.length) bodyPayload.medEdits = collected.edits;
        var r = await ctx.post(endpoint, bodyPayload);
        if (r.ok && r.data) {
          S.booking.lastCreated = r.data.booking || bodyPayload;
          if (r.data.routeGuide && ctx.setRouteGuide) ctx.setRouteGuide(r.data.routeGuide);
          var doneCb = S.booking.onDone;
          closeBookingSheet();
          if (doneCb) doneCb(r.data, bodyPayload);
          ctx.toast('已登记' + (bodyPayload.visitType === 'first' ? '首诊' : '复诊') + '挂号并同步双端路线', 'ok', 4200);
          ctx.loadToday();
          ctx.loadLogs();
          channelRefreshNow();
        }
      }, 'btn--xl btn--wide')
    );
  }

  function openStandaloneBooking(preset) {
    preset = preset || {};
    var t = ctx.getToday();
    var nv = (t && t.nextVisit) || {};
    var recs = ctx.getRecommendedHospitals ? arr(ctx.getRecommendedHospitals()) : [];
    var initialHospital = preset.hospitalName || (recs[0] && recs[0].name) || nv.hospitalName || ctx.CAMPUSES[0];
    var targetDeptName = preset.dept || nv.dept || (recs[0] && inferDeptFromHint(recs[0].departmentHint)) || ctx.DEPT_REF[0].dept;
    var matchedDept = ctx.DEPT_REF.filter(function (x) { return x.dept === targetDeptName; })[0] || ctx.DEPT_REF[0];
    var presetVt = normalizeVisitType(preset.visitType);

    S.booking.open = true;
    S.booking.callId = preset.callId || null;
    S.booking.proposalId = preset.proposalId || null;
    S.booking.proposalKind = preset.proposalKind || null;
    S.booking.onDone = preset.onSuccess || null;
    S.booking.customOpen = false;
    S.booking.customError = null;
    S.booking.draft = {
      hospitalName: initialHospital,
      dept: preset.dept || nv.dept || matchedDept.dept,
      floor: preset.floor || nv.floor || matchedDept.floor,
      note: preset.note || nv.note || matchedDept.note,
      timeMode: nv.at ? 'doctor_followup' : 'tomorrow_am',
      customDate: ctx.addDays(ctx.todayYmd(), 1),
      customTime: '09:00',
      visitType: presetVt || (S.booking.ctx ? (normalizeVisitType(S.booking.ctx.visitType) || 'first') : 'followup'),
      visitTypeTouched: !!presetVt
    };

    var sheet = $('bookingSheet');
    if (sheet) {
      sheet.hidden = false;
      requestAnimationFrame(function () { sheet.classList.add('is-in'); });
      document.body.style.overflow = 'hidden';
    }
    renderBookingSheet();
    loadBookingContext(presetVt);
  }

  function closeBookingSheet() {
    S.booking.open = false;
    S.booking.callId = null;
    S.booking.proposalId = null;
    S.booking.proposalKind = null;
    S.booking.onDone = null;
    S.booking.medRows = [];
    var sheet = $('bookingSheet');
    if (!sheet) return;
    sheet.classList.remove('is-in');
    var otherSheetOpen = !$('sheet') || $('sheet').hidden;
    if (otherSheetOpen) document.body.style.overflow = '';
    setTimeout(function () {
      if (!S.booking.open && sheet) {
        sheet.hidden = true;
        var b = $('bookingSheetBody'), f = $('bookingSheetFoot');
        if (b) b.replaceChildren();
        if (f) f.replaceChildren();
      }
    }, 240);
  }

  function refreshBookingIfOpen() {
    if (S.booking.open) renderBookingSheet();
  }

  /* ---------- 8. 三列对照检查单结果标注卡 ---------- */
  function buildMetricTable(items) {
    var el = ctx.el;
    return el('div', { class: 'metric-table', role: 'table', 'aria-label': '检查指标三列对照' }, [
      el('div', { class: 'metric-head', role: 'row' }, [
        el('span', { role: 'columnheader', text: '指标名称' }),
        el('span', { role: 'columnheader', text: '实测值 / 参考区间' }),
        el('span', { role: 'columnheader', class: 'metric-head__right', text: '状态标注' })
      ]),
      el('div', { class: 'metric-list', role: 'rowgroup' }, items.map(function (it) {
        var flag = it.flag || (it.abnormal ? 'high' : 'normal');
        var badgeLabel = flag === 'high' ? '↑ 偏高' : flag === 'low' ? '↓ 偏低' : '正常';
        var pillCls = flag === 'high' ? 'metric-pill--high' : flag === 'low' ? 'metric-pill--low' : 'metric-pill--normal';
        return el('div', {
          class: 'metric-row' + (flag !== 'normal' ? ' is-flagged is-' + flag : ''),
          role: 'row'
        }, [
          el('div', { class: 'metric-col metric-col--name', role: 'cell' }, [
            el('b', { text: it.name || '检查项' })
          ]),
          el('div', { class: 'metric-col metric-col--val', role: 'cell' }, [
            el('span', { class: 'metric-val num', text: String(it.value) + (it.unit ? ' ' + it.unit : '') }),
            it.referenceRange ? el('small', { class: 'metric-ref', text: '参考 ' + it.referenceRange }) : null
          ].filter(Boolean)),
          el('div', { class: 'metric-col metric-col--state', role: 'cell' }, [
            el('span', { class: 'metric-pill ' + pillCls, text: badgeLabel }),
            flag !== 'normal' ? el('small', { class: 'metric-ask', text: '请告知医生' }) : null
          ].filter(Boolean))
        ]);
      }))
    ]);
  }

  function renderExamAnnotated() {
    var box = $('examAnnotatedBox');
    if (!box || !ctx) return;
    var el = ctx.el;
    var t = ctx.getToday();
    var exams = ctx.getExams().slice();
    if ((!exams || !exams.length) && t && t.latestExam) {
      exams = [{
        id: t.latestExam.examId || t.latestExam.id,
        title: t.latestExam.title,
        result: {
          status: 'ready',
          reportedAt: t.latestExam.reportedAt,
          metrics: t.latestExam.items || t.latestExam.metrics || [],
          abnormal: t.latestExam.abnormal || []
        }
      }];
    }

    var kids = [
      el('div', { class: 'exam-notice', text: '模拟医院数据 · 仅供复诊参考，偏高或偏低请告知医生' })
    ];

    if (!exams.length) {
      kids.push(ctx.empty('暂无检查单记录，医院回传或拍照上传后会显示在这里。'));
      box.replaceChildren.apply(box, kids);
      return;
    }

    exams.forEach(function (ex) {
      var res = ex.result || {};
      var ready = res.status === 'ready';
      var items = arr(res.metrics || res.items);
      var cardKids = [
        el('div', { class: 'exam-ann__head' }, [
          el('div', {}, [
            el('h3', { text: ex.title || '检查单' }),
            el('small', { text: (ex.hospitalName || '') + (ready && res.reportedAt ? ' · ' + ctx.whenLong(res.reportedAt) : '') })
          ]),
          el('span', { class: 'chip ' + (ready ? 'chip--ok' : 'chip--warn'), text: ready ? '结果已出' : '等待结果' })
        ])
      ];

      if (res.summary) {
        cardKids.push(el('p', { class: 'exam-ann__summary', text: res.summary }));
      }

      if (ready && items.length) {
        cardKids.push(buildMetricTable(items));
      } else if (ready && arr(res.abnormal).length) {
        cardKids.push(el('p', { class: 'exam-ann__abn', text: '需核对项：' + arr(res.abnormal).join('、') + ' · 请告知医生' }));
      } else if (!ready) {
        cardKids.push(el('p', { class: 'fine', style: 'margin:0', text: '结果出炉后会自动按参考区间三列对照标注偏高、偏低或正常项。' }));
      }

      kids.push(el('article', { class: 'exam-ann' }, cardKids));
    });

    box.replaceChildren.apply(box, kids);
  }

  function renderLatestExamSummary() {
    var box = $('latestExamCard');
    var t = ctx.getToday();
    var el = ctx.el;
    if (!box) return;
    if (!t || !t.latestExam) {
      box.replaceChildren(el('article', { class: 'latest-exam latest-exam--empty' }, [
        el('div', { class: 'latest-exam__head' }, [
          el('h2', { text: '最新检查单结果标注' }),
          el('span', { class: 'block__hint', text: '模拟医院数据 · 仅供复诊参考' })
        ]),
        el('p', { class: 'fine', style: 'margin:0', text: '暂无已出炉检查单，模拟医院回传结果后会在此三列对照展示。' })
      ]));
      return;
    }

    var le = t.latestExam;
    var items = arr(le.items || le.metrics);
    var showItems = items.slice(0, 6);

    box.replaceChildren(el('article', { class: 'latest-exam' }, [
      el('div', { class: 'latest-exam__head' }, [
        el('div', {}, [
          el('h2', { text: '最新检查单 · ' + (le.title || '检查结果') }),
          el('small', { text: '模拟医院数据 · 仅供复诊参考，请告知医生' })
        ]),
        le.reportedAt ? el('time', { text: ctx.when(le.reportedAt) }) : null
      ].filter(Boolean)),
      showItems.length ? buildMetricTable(showItems) : el('p', { class: 'fine', text: '结果已同步，请查看原报告并告知医生。' }),
      el('div', { class: 'latest-exam__acts' }, [
        ctx.act('查看全部检查单', function () { ctx.switchTab('visit'); }, 'btn--sm btn--ghost'),
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--soft',
          onclick: function () {
            if (global.FamilyAiAssistant) {
              global.FamilyAiAssistant.openWithPrompt('帮我核对最新检查单中的偏高和偏低项，整理复诊准备', 'general_care');
            }
          }
        }, '挂对科解读指标')
      ])
    ]));
  }

  /* ---------- 总渲染入口 & SSE 联动 ---------- */
  function renderToday() {
    renderRadarBanner();
    renderAnbanHub();
    renderElderAction();
    renderMedListsOnly();
    renderLocationAndRouteAll();
    renderLatestExamSummary();
  }

  function renderAll() {
    renderRadarBanner();
    renderAnbanHub();
    renderElderAction();
    renderRecognizeBox();
    renderMedListsOnly();
    renderVisitBookingCta();
    renderLocationAndRouteAll();
    renderLatestExamSummary();
    renderExamAnnotated();
  }

  function onHospitalEvent(type, data) {
    if (type === 'hospital.exam_reported') {
      ctx.toast('模拟医院已回传检查结果：' + ((data && data.title) || '检查单'), 'ok', 4500);
      ctx.refreshSoon();
    } else if (type === 'hospital.visit_finished') {
      ctx.toast('模拟医院已同步本次就诊与复诊时间', 'ok', 4500);
      ctx.refreshSoon();
    }
  }

  function resetState() {
    S.bannerDismissedKey = null;
    S.expandedMeds = {};
    S.expandedTraces = {};
    S.moreTodosOpen = false;
    S.whyOpenMap = {};
    S.visitLocExpanded = false;
    S.memExpanded = false;
    S.busyProposals = {};
    S.lastApprovedReceipt = null;
    S.medsAutoInit = false;
    S.medSearchQuery = '';
    S.searchLibExpanded = false;
    S.regularGroupOpen = true;
    S.scheduleDrafts = {};
    S.simTriggerBusy = {};
    var searchInp = $('medSearchInput');
    if (searchInp) searchInp.value = '';
    var searchClr = $('medSearchClearBtn');
    if (searchClr) searchClr.hidden = true;
    S.locationBusy = false;
    S.recognition = { busy: false, result: null, error: null };
    S.verify = null;
    S.booking = {
      open: false, callId: null, proposalId: null, proposalKind: null, draft: null, ctx: null, loading: false, error: null,
      medRows: [], customOpen: false, customName: '', customNote: '', customBusy: false,
      customError: null, lastCreated: null, onDone: null
    };
    closeBookingSheet();
    try { localStorage.removeItem(LEGACY_CACHE_KEY); } catch (_e) { /* ignore */ }
  }

  global.FamilyRadarPanels = {
    init: function (options) {
      ctx = options;
      try { localStorage.removeItem(LEGACY_CACHE_KEY); } catch (_e) { /* ignore */ }
    },
    renderToday: renderToday,
    renderAnbanHub: renderAnbanHub,
    renderRadarBanner: renderRadarBanner,
    renderElderAction: renderElderAction,
    renderRecognizeBox: renderRecognizeBox,
    renderMedListsOnly: renderMedListsOnly,
    renderLocationAndRouteAll: renderLocationAndRouteAll,
    renderVisitBookingCta: renderVisitBookingCta,
    renderExamAnnotated: renderExamAnnotated,
    renderAll: renderAll,
    openStandaloneBooking: openStandaloneBooking,
    openMedRecognizeModal: openMedRecognizeModal,
    closeBookingSheet: closeBookingSheet,
    refreshBookingIfOpen: refreshBookingIfOpen,
    refreshBookingCallStatus: refreshBookingIfOpen,
    isBookingOpen: function () { return !!S.booking.open; },
    markMedExpanded: markMedExpanded,
    onHospitalEvent: onHospitalEvent,
    resetState: resetState
  };
})(window);
