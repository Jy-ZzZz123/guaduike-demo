/*
 * public/family/agent-drawer.js — 挂对科决策轨迹（agent.trace + 4 步 decisionTrace）与系统事实日志双标签抽屉
 * 零第三方依赖 IIFE，挂载到 window.FamilyAgentDrawer。
 * 铁律：只用 textContent / A.el 渲染；无医疗违禁词；零语音合成调用；相对路径。
 */
(function (global) {
  'use strict';

  var ctx = null;
  var activeTab = 'traces'; // 'traces' | 'logs'
  var traces = [];
  var proposals = [];
  var aiEngine = { mode: 'local_fallback', circuitOpen: false };
  var logs = [];
  var logsLoaded = false;
  var logFilter = 'all';

  var TOOL_NAMES = {
    anban_command: '挂对科 · 行动指令',
    anban_proposal_approve: '挂对科提案批复与双端同步',
    anban_proactive_proposal: '挂对科主动感知提案',
    recognize_med_sheet: '识图录药',
    annotate_exam_metrics: '检查指标客观标注',
    register_followup_booking: '复诊模拟挂号',
    push_banner: '发送提醒横幅',
    initiate_ai_voice_call: '语音外呼提醒',
    generate_dual_report: '检查单客观整理',
    generate_nav_script: '院内路线指引',
    create_overdue_followup: '逾期检查催办',
    create_pinned_todo: '生成置顶待办'
  };

  var TRIGGER_NAMES = {
    'anban.command': '快捷指令',
    'anban.proposal.approve': '确认并发给妈妈',
    'anban.proactive': '复诊提醒',
    'agent.chat': '快捷指令',
    'med.recognize': '拍照 / 相册识药',
    'hospital.exam_reported': '检查结果同步',
    'hospital.visit_finished': '复诊信息同步',
    'call.register': '通话中登记安排',
    'booking.create': '独立登记安排',
    'elder.receipt': '妈妈确认回执',
    manual: '手动操作'
  };

  var PHASE_NAMES = {
    perceive: '感知',
    reason_plan: '决策',
    act: '执行',
    verify: '核验'
  };

  function $(id) { return document.getElementById(id); }

  function arr(v) { return Array.isArray(v) ? v : []; }

  function resolveToolName(tool) {
    if (TOOL_NAMES[tool]) return TOOL_NAMES[tool];
    if (typeof tool === 'string' && /chat$/i.test(tool)) return '挂对科协同指令';
    return tool || '协同任务';
  }

  function isLiveEngine(t) {
    if (!t) return false;
    if (t.mode === 'llm_live' || t.engineMode === 'llm' || t.engine === 'live_llm') return true;
    return typeof t.engine === 'string' && t.engine.indexOf('_llm') > 0;
  }

  function engineText(t) {
    return isLiveEngine(t) ? '挂对科 · 语义增强' : '挂对科 · 本地中文语义引擎';
  }

  function inferTraceLiveFromDecision(decisionTrace) {
    var list = arr(decisionTrace);
    for (var i = 0; i < list.length; i++) {
      var st = list[i];
      if (st && st.node === 'intent' && st.status === 'ok' && (String(st.detail || '').indexOf('LLM') >= 0 || String(st.detail || '').indexOf('语义增强') >= 0)) {
        return true;
      }
    }
    return false;
  }

  function buildProposalTraces() {
    var out = [];
    arr(proposals).forEach(function (p) {
      if (!p || !p.id || !Array.isArray(p.decisionTrace) || !p.decisionTrace.length) return;
      var live = inferTraceLiveFromDecision(p.decisionTrace);
      var totalMs = p.decisionTrace.reduce(function (sum, st) {
        return sum + (typeof st.durationMs === 'number' && isFinite(st.durationMs) ? st.durationMs : 0);
      }, 0);
      var guardBlocked = p.decisionTrace.some(function (st) { return st && st.status === 'sanitized'; });
      if (p.status === 'approved') {
        out.push({
          traceId: 'proposal_approved_' + p.id,
          tool: 'anban_proposal_approve',
          trigger: 'anban.proposal.approve',
          engineMode: live ? 'llm' : 'local_fallback',
          at: p.resolvedAt || p.updatedAt || p.createdAt,
          summary: '已批复「' + (p.title || '协同提案') + '」并向老人端同步路线与回执。',
          guardrailPassed: true,
          guardrailBlocked: guardBlocked,
          durationMs: totalMs > 0 ? totalMs : null,
          decisionTrace: p.decisionTrace
        });
      }
      if (p.origin === 'proactive_care') {
        out.push({
          traceId: 'proposal_proactive_' + p.id,
          tool: 'anban_proactive_proposal',
          trigger: 'anban.proactive',
          engineMode: 'local_fallback',
          at: p.createdAt || p.updatedAt,
          summary: p.summary || ('已主动感知并生成待批复提案：' + (p.title || '协同事项')),
          guardrailPassed: true,
          guardrailBlocked: guardBlocked,
          durationMs: totalMs > 0 ? totalMs : null,
          decisionTrace: p.decisionTrace
        });
      }
    });
    return out;
  }

  function mergeTraces(list) {
    var map = {};
    var out = [];
    arr(list).forEach(function (item) {
      if (!item || !item.traceId) return;
      if (!map[item.traceId]) {
        map[item.traceId] = item;
        out.push(item);
      }
    });
    out.sort(function (a, b) {
      return Date.parse(b.at || b.finishedAt || b.startedAt || 0) - Date.parse(a.at || a.finishedAt || a.startedAt || 0);
    });
    return out.slice(0, 60);
  }

  function combinedTraces() {
    return mergeTraces(traces.concat(buildProposalTraces()));
  }

  function renderEngineBadge() {
    var badge = $('aiEngineBadge');
    if (!badge || !ctx) return;
    var el = ctx.el;
    var live = aiEngine && aiEngine.mode === 'live_llm' && !aiEngine.circuitOpen;
    badge.className = 'engine-pill ' + (live ? 'engine-pill--live' : 'engine-pill--fallback');
    badge.replaceChildren(
      el('span', { class: 'engine-pill__dot', 'aria-hidden': 'true' }),
      el('span', { text: live ? '挂对科 · 语义增强' : '挂对科 · 本地中文语义引擎' })
    );
  }

  function renderDrawerTabs() {
    var box = $('drawerTabs');
    if (!box || !ctx) return;
    var el = ctx.el;
    var allCount = combinedTraces().length;
    var tabs = [
      { id: 'traces', label: '操作记录 (' + allCount + ')' },
      { id: 'logs', label: '同步日志 (' + logs.length + ')' }
    ];
    box.replaceChildren.apply(box, tabs.map(function (t) {
      var on = activeTab === t.id;
      return el('button', {
        type: 'button',
        role: 'tab',
        class: 'drawer-tab' + (on ? ' is-on' : ''),
        'aria-selected': String(on),
        onclick: function () { setTab(t.id); }
      }, t.label);
    }));
  }

  function renderTraces() {
    var box = $('traceList');
    if (!box || !ctx) return;
    var el = ctx.el;
    var list = combinedTraces();
    if (!list.length) {
      box.replaceChildren(el('li', {}, ctx.empty('暂无操作记录，核对安排、发送提醒或同步报告后会显示在这里。')));
      return;
    }
    var ui = global.FamilyAnbanUI;
    var nodes = list.map(function (t) {
      var live = isLiveEngine(t);
      var at = t.at || t.finishedAt || t.startedAt;
      var decisionTrace = arr(t.decisionTrace);
      var hasDecisionTrace = decisionTrace.length > 0;
      var steps = arr(t.steps);
      var stepLine = steps.map(function (s) {
        return PHASE_NAMES[s.phase] || s.phase;
      }).join(' → ');
      var guardText = t.guardrailBlocked ? '护栏拦截已切换兜底' : (t.guardrailPassed ? '合规终审通过' : '受约束执行');
      var triggerLabel = TRIGGER_NAMES[t.trigger] || t.trigger || '系统触发';
      var tracePanel = null;
      if (hasDecisionTrace && ui && ui.buildDecisionTracePanel) {
        tracePanel = ui.buildDecisionTracePanel(el, decisionTrace, { expanded: true, compact: true });
      }
      var kids = [
        el('div', { class: 'trace-item__top' }, [
          el('b', { text: resolveToolName(t.tool) }),
          el('span', { class: 'chip ' + (live ? 'chip--ok' : 'chip--warn'), text: engineText(t) })
        ]),
        el('p', { class: 'trace-item__summary', text: t.summary || t.reason || '已完成结构化核对。' }),
        el('div', { class: 'trace-item__meta' }, [
          el('span', { class: 'trace-pill', text: '来源：' + triggerLabel }),
          el('span', { class: 'trace-pill ' + (t.guardrailBlocked ? 'trace-pill--warn' : 'trace-pill--ok'), text: guardText }),
          t.durationMs != null ? el('span', { class: 'trace-pill', text: (Math.round(t.durationMs * 10) / 10) + ' ms' }) : null
        ].filter(Boolean)),
        tracePanel || (stepLine ? el('p', { class: 'trace-item__steps', text: '协同链路：' + stepLine }) : null),
        at ? el('time', { class: 'trace-item__time', text: ctx.when(at) }) : null
      ].filter(Boolean);
      return el('li', { class: 'trace-item' }, kids);
    });
    box.replaceChildren.apply(box, nodes);
  }

  function renderLogs() {
    var filterBox = $('logFilter');
    var listBox = $('logList');
    if (!filterBox || !listBox || !ctx) return;
    var el = ctx.el;
    var KIND = ctx.KIND;
    var counts = { all: logs.length, press: 0, fill: 0, clock: 0, calc: 0 };
    logs.forEach(function (l) { if (counts[l.kind] != null) counts[l.kind]++; });
    var filters = [['all', '全部']].concat(Object.keys(KIND).map(function (k) { return [k, KIND[k].label]; }));
    filterBox.replaceChildren.apply(filterBox, filters.map(function (f) {
      var on = logFilter === f[0];
      return el('button', {
        type: 'button',
        'aria-pressed': String(on),
        onclick: function () { logFilter = f[0]; renderLogs(); }
      }, [
        f[0] === 'all' ? null : el('i', { style: 'background:var(--k-' + f[0] + ')' }),
        f[1] + ' ' + counts[f[0]]
      ].filter(Boolean));
    }));

    var list = logs.filter(function (l) { return logFilter === 'all' || l.kind === logFilter; });
    if (!logsLoaded) {
      listBox.replaceChildren(el('li', {}, ctx.empty(ctx.isOnline() ? '正在读取日志…' : '数据暂时没连上，稍后再试')));
      return;
    }
    if (!list.length) {
      listBox.replaceChildren(el('li', {}, ctx.empty('这一类还没有记录。')));
      return;
    }
    var kids = [];
    var lastDay = null;
    list.slice(0, 200).forEach(function (l) {
      var d = ctx.dayLabel(l.at);
      if (d !== lastDay) {
        kids.push(el('li', { class: 'log-day', text: d }));
        lastDay = d;
      }
      var p = ctx.parts(l.at);
      var textWrap = [el('p', { text: l.text })];
      if (l.triggerLabel) {
        textWrap.push(el('small', { class: 'log-item__src', text: '来源：' + l.triggerLabel }));
      }
      kids.push(el('li', { class: 'log-item' }, [
        ctx.kindBadge(l.kind),
        el('div', { class: 'log-item__body' }, textWrap),
        el('time', { text: p ? p.hour + ':' + p.minute : '' })
      ]));
    });
    listBox.replaceChildren.apply(listBox, kids);
  }

  function renderPanelVisibility() {
    var tp = $('tracePanel');
    var lp = $('logsPanel');
    if (tp) tp.hidden = activeTab !== 'traces';
    if (lp) lp.hidden = activeTab !== 'logs';
  }

  function renderDrawer() {
    renderEngineBadge();
    renderDrawerTabs();
    renderPanelVisibility();
    if (activeTab === 'traces') renderTraces();
    else renderLogs();
  }

  function renderBadge() {
    var today = ctx.todayYmd();
    var nLogs = logs.filter(function (l) { return ctx.ymdOf(l.at) === today; }).length;
    var nTraces = combinedTraces().filter(function (t) { return ctx.ymdOf(t.at || t.finishedAt || t.startedAt) === today; }).length;
    var n = nLogs + nTraces;
    var badge = $('logCount');
    if (badge) badge.textContent = n > 99 ? '99+' : String(n);
    var meCount = $('meSyncLogCount');
    if (meCount) {
      meCount.textContent = (nLogs ? '今日 ' + nLogs + ' 条' : '共 ' + logs.length + ' 条') + '记录';
    }
  }

  function setTab(tab) {
    activeTab = tab === 'logs' ? 'logs' : 'traces';
    renderDrawer();
    if (activeTab === 'logs' && ctx && ctx.loadLogs) ctx.loadLogs();
  }

  function open(tab) {
    if (tab) activeTab = tab === 'logs' ? 'logs' : 'traces';
    var th = $('el-toast-host');
    if (th) th.replaceChildren();
    var drawer = $('logDrawer');
    if (!drawer) return;
    drawer.hidden = false;
    requestAnimationFrame(function () { drawer.classList.add('is-in'); });
    var btn = $('logOpen');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    renderDrawer();
    if (ctx && ctx.loadLogs) ctx.loadLogs();
  }

  function close() {
    var drawer = $('logDrawer');
    if (!drawer) return;
    drawer.classList.remove('is-in');
    var btn = $('logOpen');
    if (btn) btn.setAttribute('aria-expanded', 'false');
    setTimeout(function () {
      if (!drawer.classList.contains('is-in')) drawer.hidden = true;
    }, 260);
  }

  function onToday(todayData) {
    if (!todayData) return;
    if (todayData.aiEngine) aiEngine = todayData.aiEngine;
    if (Array.isArray(todayData.anbanProposals)) proposals = todayData.anbanProposals;
    if (Array.isArray(todayData.agentTraces)) {
      traces = mergeTraces(todayData.agentTraces.concat(traces));
    }
    renderBadge();
    var drawer = $('logDrawer');
    if (drawer && !drawer.hidden) renderDrawer();
  }

  function onProposals(list) {
    if (!Array.isArray(list)) return;
    proposals = list;
    renderBadge();
    var drawer = $('logDrawer');
    if (drawer && !drawer.hidden) renderDrawer();
  }

  function onLogs(nextLogs, loaded) {
    logs = arr(nextLogs);
    logsLoaded = !!loaded;
    renderBadge();
    var drawer = $('logDrawer');
    if (drawer && !drawer.hidden) renderDrawer();
  }

  function onTraceEvent(trace) {
    if (!trace || !trace.traceId) return;
    traces = mergeTraces([trace].concat(traces));
    renderBadge();
    var drawer = $('logDrawer');
    if (drawer && !drawer.hidden) renderDrawer();
  }

  function reset() {
    traces = [];
    proposals = [];
    logs = [];
    logsLoaded = false;
    aiEngine = { mode: 'local_fallback', circuitOpen: false };
    renderBadge();
  }

  global.FamilyAgentDrawer = {
    init: function (options) { ctx = options; renderBadge(); },
    open: open,
    close: close,
    setTab: setTab,
    onToday: onToday,
    onProposals: onProposals,
    onLogs: onLogs,
    onTraceEvent: onTraceEvent,
    renderBadge: renderBadge,
    renderDrawer: renderDrawer,
    reset: reset,
    getEngineStatus: function () { return aiEngine; }
  };
})(window);
