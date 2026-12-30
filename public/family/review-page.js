/*
 * public/family/review-page.js — V6.0 R1 独立「核对复诊安排」二级页
 * 零第三方依赖 IIFE，挂载到 window.FamilyReviewPage。
 * 安全铁律：只用 A.el / textContent 渲染；默认收起「为什么这样建议？」；
 * 返回绝不触发发送；点击「确认并发给妈妈」立即置灰「发送中…」防连点重复提交；
 * 发送失败保留已填内容并提示「发送失败，请重试」；明确注明仅通知家人未实际挂号。
 */
(function (global) {
  'use strict';

  var ctx = null;
  var S = {
    open: false,
    readOnly: false,
    proposal: null,
    notice: null,
    visitFallback: null,
    hospital: '',
    department: '',
    floor: '',
    visitType: 'followup',
    date: '',
    time: '09:00',
    note: '',
    evidenceOpen: false,
    submitting: false,
    errorMsg: '',
    idemKey: ''
  };

  var BEIJING_OFFSET_MS = 8 * 3600000;

  function $(id) { return document.getElementById(id); }
  function arr(v) { return Array.isArray(v) ? v : []; }

  function inferFloor(dept) {
    var d = String(dept || '');
    if (/心内科|消化内科/.test(d)) return '3楼';
    if (/内分泌科|神经内科/.test(d)) return '4楼';
    if (/呼吸内科|骨科|检验科|影像科/.test(d)) return '2楼';
    if (/眼科/.test(d)) return '5楼';
    return '1楼';
  }

  function toBeijingDateAndTime(iso) {
    if (!iso) return null;
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return null;
    var s = new Date(ms + BEIJING_OFFSET_MS).toISOString();
    return { date: s.slice(0, 10), time: s.slice(11, 16) };
  }

  function newIdemKey() {
    if (global.ElderLink && global.ElderLink.api && typeof global.ElderLink.api.uid === 'function') {
      return global.ElderLink.api.uid('approve');
    }
    return 'approve-' + Date.now().toString(36) + '-' + Math.random().toString(16).slice(2, 10);
  }

  function shortHospital(name) {
    var s = String(name || '').trim();
    if (!s) return '示范社区医院';
    if (s.indexOf('旺庄') >= 0) return '旺庄社区医院';
    if (s.indexOf('江溪') >= 0) return '江溪社区医院';
    if (s.indexOf('硕放') >= 0) return '硕放社区医院';
    if (s.indexOf('心脑血管') >= 0 || s.indexOf('综合院区') >= 0) return '新吴专科院区';
    if (s.indexOf('新吴示范院区') >= 0) return '新吴示范院区';
    return s;
  }

  function buildPlainMemoryRows(mem) {
    if (!mem) return [];
    var rows = [];
    var loc = mem.location || {};
    var nh = loc.nearestHospital;
    rows.push({
      label: '当前定位',
      value: nh
        ? (loc.label || '无锡新吴示范社区') + '（最近：' + shortHospital(nh.name) + (nh.distanceKm != null ? ' ' + nh.distanceKm + 'km' : '') + '）'
        : (loc.label || '无锡新吴示范社区')
    });
    var meds = mem.medications || {};
    var dueMeds = arr(meds.dueMeds);
    if (dueMeds.length > 0) {
      var m0 = dueMeds[0];
      rows.push({
        label: '药品余量',
        value: m0.drugName + (m0.daysLeft <= 0 ? '预计已用完' : '预计还够 ' + m0.daysLeft + ' 天')
      });
    } else {
      rows.push({
        label: '药品余量',
        value: meds.pendingCount > 0 ? ('有 ' + meds.pendingCount + ' 种药待核对') : '当前用药余量平稳'
      });
    }
    var nv = mem.nextVisit;
    rows.push({
      label: '复诊安排',
      value: nv && nv.dept
        ? (nv.dept + (nv.daysUntil != null ? (' · 预计 ' + nv.daysUntil + ' 天后') : ''))
        : '暂未设定复诊日期'
    });
    var ex = mem.exams;
    rows.push({
      label: '检查报告',
      value: ex
        ? ((ex.title || '最近检查单') + (ex.flaggedCount > 0 ? (' · ' + ex.flaggedCount + ' 项待告知医生') : ' · 已同步'))
        : '暂无新的检查报告'
    });
    var req = mem.lastElderRequest;
    rows.push({
      label: '近期请求',
      value: req && req.text ? req.text : '暂无新的主动请求'
    });
    return rows;
  }

  function buildPlainTraceStep(st, idx, proposal) {
    var el = ctx.el;
    var titles = {
      sense: '1. 了解家庭情况',
      intent: '2. 识别照护需求',
      plan: '3. 整理协同方案',
      guard: '4. 安全温和终审'
    };
    var title = titles[st && st.node] || ((idx + 1) + '. ' + ((st && st.label) || '核对步骤'));
    var detail = (global.FamilyAnbanUI && typeof global.FamilyAnbanUI.humanizeTraceDetail === 'function')
      ? global.FamilyAnbanUI.humanizeTraceDetail(st, proposal)
      : String((st && st.detail) || '').trim();
    return el('li', { class: 'review-step' }, [
      el('b', { text: title }),
      detail ? el('p', { text: detail }) : null
    ].filter(Boolean));
  }

  function buildEvidenceAccordion(proposal, mem) {
    var el = ctx.el;
    var trace = arr(proposal && proposal.decisionTrace);
    var memRows = buildPlainMemoryRows(mem);
    if (!trace.length && !memRows.length) return null;
    var ui = global.FamilyAnbanUI || {};
    var today = ctx.getToday ? ctx.getToday() : null;
    var summaryLine = typeof ui.buildPlainWhySummary === 'function' ? ui.buildPlainWhySummary(proposal, mem, today) : '';
    var explainTags = typeof ui.buildExplainTags === 'function' ? ui.buildExplainTags(proposal, trace) : [];

    var toggle = el('button', {
      type: 'button',
      class: 'review-why__toggle' + (S.evidenceOpen ? ' is-open' : ''),
      'aria-expanded': String(S.evidenceOpen),
      onclick: function () {
        S.evidenceOpen = !S.evidenceOpen;
        toggle.classList.toggle('is-open', S.evidenceOpen);
        toggle.setAttribute('aria-expanded', String(S.evidenceOpen));
        fold.classList.toggle('is-open', S.evidenceOpen);
      }
    }, [
      el('span', { text: '为什么这样建议？' }),
      el('span', { class: 'review-why__chev', 'aria-hidden': 'true', text: '▾' })
    ]);

    var panelKids = [];
    if (summaryLine) {
      panelKids.push(el('p', { class: 'why-human-summary', text: summaryLine }));
    }
    if (memRows.length) {
      panelKids.push(el('div', { class: 'review-why__group' }, [
        el('h4', { text: '参考的家庭近况' }),
        el('dl', { class: 'review-mem-dl' }, memRows.reduce(function (acc, r) {
          acc.push(el('dt', { text: r.label }));
          acc.push(el('dd', { text: r.value }));
          return acc;
        }, []))
      ]));
    }
    if (trace.length) {
      panelKids.push(el('div', { class: 'review-why__group' }, [
        el('h4', { text: '核对过程说明' }),
        el('ol', { class: 'review-steps' }, trace.map(function (st, idx) {
          return buildPlainTraceStep(st, idx, proposal);
        }))
      ]));
    }
    if (explainTags.length) {
      panelKids.push(el('div', { class: 'why-meta-tags' }, explainTags.map(function (tag) {
        return el('span', { class: 'why-meta-pill ' + tag.tone, text: tag.label });
      })));
    }
    var fold = el('div', { class: 'fold-wrap' + (S.evidenceOpen ? ' is-open' : '') }, [
      el('div', { class: 'fold-inner' }, [
        el('div', { class: 'review-why__panel' }, panelKids)
      ])
    ]);

    return el('section', { class: 'review-why', 'aria-label': '建议依据' }, [toggle, fold]);
  }

  function resolveAppointmentIso() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(S.date || '') || !/^\d{2}:\d{2}$/.test(S.time || '')) return null;
    var dt = new Date(S.date + 'T' + S.time + ':00+08:00');
    return isNaN(dt) ? null : dt.toISOString();
  }

  function touchField() {
    S.idemKey = newIdemKey();
    if (S.errorMsg) {
      S.errorMsg = '';
    }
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

  async function submitApproval() {
    if (!ctx || S.readOnly || S.submitting || !S.proposal || !S.proposal.id) return;
    var hospital = String(S.hospital || '').trim();
    var department = String(S.department || '').trim();
    var floor = String(S.floor || '').trim() || inferFloor(department);
    var note = String(S.note || '').trim() || null;
    var appointmentAt = resolveAppointmentIso();

    if (!hospital || !department || !appointmentAt) {
      S.errorMsg = '请确认院区、科室和意向日期时间后再发送';
      render();
      return;
    }

    S.submitting = true;
    S.errorMsg = '';
    render();

    var payload;
    if (S.proposal.kind === 'booking_sync') {
      payload = {
        hospital: hospital,
        department: department,
        floor: floor,
        visitType: S.visitType === 'first' ? 'first' : 'followup',
        appointmentAt: appointmentAt,
        note: note
      };
    } else {
      payload = {
        hospital: hospital,
        department: department,
        floor: floor,
        note: note
      };
    }

    try {
      var r = await ctx.api.post(
        '/api/anban/proposals/' + encodeURIComponent(S.proposal.id) + '/approve',
        payload,
        { idempotencyKey: S.idemKey }
      );
      if (r.status === 401) {
        close();
        if (ctx.onRevoked) ctx.onRevoked(r.error);
        return;
      }
      if (!r.ok || !r.data) {
        S.submitting = false;
        S.errorMsg = '发送失败，请重试';
        render();
        return;
      }
      if (r.data.routeGuide && ctx.setRouteGuide) ctx.setRouteGuide(r.data.routeGuide);
      if (r.data.elderDelivery && r.data.elderDelivery.noticeId && ctx.upsertElderNotice) {
        ctx.upsertElderNotice({
          id: r.data.elderDelivery.noticeId,
          kind: 'booking_sync',
          targetId: S.proposal.id,
          title: '家人已确认安排',
          text: r.data.elderReceiptText || '',
          status: r.data.elderDelivery.status || 'pending',
          receiptState: r.data.elderDelivery.receiptState || (r.data.elderDelivery.elderOnline ? 'delivered' : 'sent'),
          deliveredAt: r.data.elderDelivery.deliveredAt || null,
          seenAt: r.data.elderDelivery.seenAt || null,
          takenAt: r.data.elderDelivery.takenAt || null,
          ackAction: r.data.elderDelivery.ackAction || null,
          elderOnlineAtSend: Boolean(r.data.elderDelivery.elderOnline),
          createdAt: new Date().toISOString(),
          ackedAt: null,
          ackLabel: null
        }, r.data.elderDelivery.elderOnline);
      }
      S.submitting = false;
      close();
      if (ctx.switchTab) ctx.switchTab('today');
      if (ctx.toast) ctx.toast('已发给妈妈，待她确认', 'ok', 3600);
      if (ctx.onProposalApproved) await ctx.onProposalApproved(r.data);
      else if (ctx.refreshSoon) ctx.refreshSoon();
    } catch (_e) {
      S.submitting = false;
      S.errorMsg = '发送失败，请重试';
      render();
    }
  }

  function renderReadOnlyBody() {
    var el = ctx.el;
    var p = S.proposal;
    var nv = S.visitFallback || (ctx.getToday && ctx.getToday() && ctx.getToday().nextVisit) || {};
    var payload = (p && p.payload) || {};
    var hosp = payload.hospital || nv.hospitalName || '示范社区医院';
    var dept = payload.department || nv.dept || '全科医学';
    var floor = payload.floor || nv.floor || inferFloor(dept);
    var apptAt = nv.at || (p && p.resolvedAt) || null;
    var notice = S.notice;
    var statusText = '已发给妈妈，待她确认';
    var statusCls = 'is-waiting';
    if (notice && notice.status === 'acked') {
      statusText = '妈妈已确认收到';
      statusCls = 'is-acked';
    } else if (notice && notice.deliveredAt) {
      statusText = '已送达妈妈手机，待她确认';
      statusCls = 'is-waiting';
    } else if (notice && !notice.deliveredAt) {
      statusText = '已发送，等待送达妈妈手机';
      statusCls = 'is-warn';
    }

    var mem = ctx.getMemorySummary ? ctx.getMemorySummary() : null;
    var kids = [
      el('div', { class: 'review-status-pill ' + statusCls, role: 'status', text: statusText }),
      el('section', { class: 'review-card' }, [
        el('dl', { class: 'review-summary-dl' }, [
          el('dt', { text: '院区' }), el('dd', { text: hosp }),
          el('dt', { text: '科室' }), el('dd', { text: dept + (floor ? ' · ' + floor : '') }),
          apptAt ? el('dt', { text: '时间' }) : null,
          apptAt ? el('dd', { text: ctx.whenLong(apptAt) }) : null,
          (payload.note || nv.note) ? el('dt', { text: '说明' }) : null,
          (payload.note || nv.note) ? el('dd', { text: payload.note || nv.note }) : null
        ].filter(Boolean))
      ])
    ];
    var whyNode = buildEvidenceAccordion(p, mem);
    if (whyNode) kids.push(whyNode);
    return kids;
  }

  function renderEditableBody() {
    var el = ctx.el;
    var p = S.proposal || {};
    var mem = ctx.getMemorySummary ? ctx.getMemorySummary() : null;
    var t = ctx.getToday ? ctx.getToday() : null;
    var recs = ctx.getRecommendedHospitals ? arr(ctx.getRecommendedHospitals()) : [];
    var customs = ctx.getCustomHospitals ? arr(ctx.getCustomHospitals()) : [];
    var nvAt = t && t.nextVisit && t.nextVisit.at ? t.nextVisit.at : null;
    var suggestedDt = toBeijingDateAndTime(nvAt);

    var kids = [];

    if (p.elderTriggerText) {
      kids.push(el('section', { class: 'review-quote' }, [
        el('div', { class: 'review-quote__head' }, [
          el('span', { class: 'review-quote__tag', text: '妈妈的请求' }),
          p.updatedAt ? el('time', { text: ctx.hhmm(p.updatedAt) }) : null
        ].filter(Boolean)),
        el('p', { class: 'review-quote__text', text: '「' + p.elderTriggerText + '」' })
      ]));
    }

    if (p.evidenceText) {
      kids.push(el('div', { class: 'review-evidence-chip' }, [
        el('span', { text: '关键依据：' + p.evidenceText })
      ]));
    }

    if (S.errorMsg) {
      kids.push(el('div', { class: 'review-error', role: 'alert', text: S.errorMsg }));
    }

    var hospButtons = [];
    if (recs.length) {
      recs.slice(0, 3).forEach(function (h) {
        var on = S.hospital === h.name;
        hospButtons.push(el('button', {
          type: 'button',
          class: 'review-option' + (on ? ' is-on' : ''),
          'aria-pressed': String(on),
          disabled: S.submitting,
          onclick: function () {
            S.hospital = h.name;
            var inferred = inferDeptFromHint(h.departmentHint);
            if (inferred && !p.elderTriggerText) {
              var matched = arr(ctx.DEPT_REF).filter(function (x) { return x.dept === inferred; })[0];
              if (matched) { S.department = matched.dept; S.floor = matched.floor; }
            }
            touchField();
            render();
          }
        }, [
          el('b', { text: shortHospital(h.name) }),
          el('small', { text: (h.distanceKm != null ? '距约 ' + h.distanceKm + 'km' : (h.tag || '社区门诊')) + (on ? ' · 已选' : '') })
        ]));
      });
    } else {
      arr(ctx.CAMPUSES).forEach(function (camp) {
        var on = S.hospital === camp;
        hospButtons.push(el('button', {
          type: 'button',
          class: 'review-option' + (on ? ' is-on' : ''),
          'aria-pressed': String(on),
          disabled: S.submitting,
          onclick: function () { S.hospital = camp; touchField(); render(); }
        }, [el('b', { text: shortHospital(camp) }), on ? el('small', { text: '已选' }) : null].filter(Boolean)));
      });
    }
    customs.forEach(function (h) {
      var on = S.hospital === h.name;
      hospButtons.push(el('button', {
        type: 'button',
        class: 'review-option' + (on ? ' is-on' : ''),
        'aria-pressed': String(on),
        disabled: S.submitting,
        onclick: function () { S.hospital = h.name; touchField(); render(); }
      }, [el('b', { text: h.name }), el('small', { text: '自定义医院' + (on ? ' · 已选' : '') })]));
    });

    var deptList = arr(ctx.DEPT_REF).map(function (x) { return x.dept; });
    if (S.department && deptList.indexOf(S.department) < 0) deptList.unshift(S.department);

    var floorInput = el('input', {
      type: 'text',
      value: S.floor,
      maxlength: 40,
      disabled: S.submitting,
      placeholder: '例如：1楼 / 3楼',
      'aria-label': '楼层'
    });
    floorInput.addEventListener('input', function () {
      S.floor = floorInput.value;
      touchField();
    });

    var dateInput = el('input', {
      type: 'date',
      value: S.date,
      min: ctx.todayYmd(),
      disabled: S.submitting,
      'aria-label': '意向日期'
    });
    dateInput.addEventListener('change', function () {
      S.date = dateInput.value;
      touchField();
    });

    var timeInput = el('input', {
      type: 'time',
      value: S.time,
      step: 300,
      disabled: S.submitting,
      'aria-label': '意向时间'
    });
    timeInput.addEventListener('change', function () {
      S.time = timeInput.value;
      touchField();
    });

    var noteInput = el('textarea', {
      maxlength: 240,
      disabled: S.submitting,
      placeholder: '例如：带医保卡、药盒和检查单'
    });
    noteInput.value = S.note;
    noteInput.addEventListener('input', function () {
      S.note = noteInput.value;
      touchField();
    });

    var quickDates = [];
    if (suggestedDt) {
      quickDates.push({ label: '建议日 ' + ctx.md(suggestedDt.date), date: suggestedDt.date, time: suggestedDt.time || '09:00' });
    }
    quickDates.push(
      { label: '明天上午', date: ctx.addDays(ctx.todayYmd(), 1), time: '09:00' },
      { label: '后天上午', date: ctx.addDays(ctx.todayYmd(), 2), time: '09:00' }
    );

    kids.push(el('section', { class: 'review-card' }, [
      el('div', { class: 'review-seg', role: 'group', 'aria-label': '就诊类型' }, [
        el('button', {
          type: 'button',
          class: 'review-seg__btn' + (S.visitType === 'followup' ? ' is-on' : ''),
          'aria-pressed': String(S.visitType === 'followup'),
          disabled: S.submitting,
          onclick: function () { S.visitType = 'followup'; touchField(); render(); }
        }, '复诊'),
        el('button', {
          type: 'button',
          class: 'review-seg__btn' + (S.visitType === 'first' ? ' is-on' : ''),
          'aria-pressed': String(S.visitType === 'first'),
          disabled: S.submitting,
          onclick: function () { S.visitType = 'first'; touchField(); render(); }
        }, '首诊')
      ]),

      el('div', { class: 'review-field' }, [
        el('span', { class: 'review-field__label', text: '推荐院区' }),
        el('div', { class: 'review-options' }, hospButtons)
      ]),

      el('div', { class: 'review-field' }, [
        el('span', { class: 'review-field__label', text: '科室与楼层' }),
        el('div', { class: 'chips' }, deptList.map(function (deptName) {
          var on = S.department === deptName;
          return el('button', {
            type: 'button',
            class: on ? 'is-on' : '',
            'aria-pressed': String(on),
            disabled: S.submitting,
            onclick: function () {
              S.department = deptName;
              var matched = arr(ctx.DEPT_REF).filter(function (x) { return x.dept === deptName; })[0];
              S.floor = matched ? matched.floor : inferFloor(deptName);
              touchField();
              render();
            }
          }, deptName);
        })),
        el('label', { class: 'field' }, [el('span', { text: '楼层位置' }), floorInput])
      ]),

      el('div', { class: 'review-field' }, [
        el('span', { class: 'review-field__label', text: '意向日期' }),
        el('div', { class: 'chips' }, quickDates.map(function (qd) {
          var on = S.date === qd.date;
          return el('button', {
            type: 'button',
            class: on ? 'is-on' : '',
            'aria-pressed': String(on),
            disabled: S.submitting,
            onclick: function () { S.date = qd.date; S.time = qd.time; touchField(); render(); }
          }, qd.label);
        })),
        el('div', { class: 'review-date-grid' }, [
          el('label', { class: 'field' }, [el('span', { text: '日期' }), dateInput]),
          el('label', { class: 'field' }, [el('span', { text: '时间' }), timeInput])
        ])
      ]),

      el('label', { class: 'field' }, [el('span', { text: '给妈妈的提醒说明' }), noteInput])
    ]));

    var whyNode = buildEvidenceAccordion(p, mem);
    if (whyNode) kids.push(whyNode);
    return kids;
  }

  function render() {
    var page = $('reviewPage');
    var titleEl = $('reviewPageTitle');
    var body = $('reviewPageBody');
    var foot = $('reviewPageFoot');
    if (!page || !body || !foot || !S.open || !ctx) return;

    var el = ctx.el;
    if (titleEl) {
      titleEl.textContent = S.readOnly ? '查看安排' : '核对复诊安排';
    }

    var bodyNodes = S.readOnly ? renderReadOnlyBody() : renderEditableBody();
    body.replaceChildren.apply(body, bodyNodes);

    if (S.readOnly) {
      var backOnly = el('button', {
        type: 'button',
        class: 'btn btn--ghost btn--wide',
        onclick: close
      }, '返回今天');
      foot.replaceChildren(backOnly);
    } else {
      var submitBtn = el('button', {
        type: 'button',
        class: 'btn btn--wide review-submit-btn',
        id: 'reviewSubmitBtn',
        disabled: S.submitting,
        onclick: submitApproval
      }, S.submitting ? '发送中…' : '确认并发给妈妈');
      foot.replaceChildren(
        el('p', { class: 'review-disclaimer', text: '仅通知家人，未实际挂号（演示环境）' }),
        submitBtn
      );
    }
  }

  function openForProposal(proposal) {
    if (!proposal || !ctx) return;
    var p = proposal.payload || {};
    var t = ctx.getToday ? ctx.getToday() : null;
    var recs = ctx.getRecommendedHospitals ? arr(ctx.getRecommendedHospitals()) : [];
    var nv = (t && t.nextVisit) || {};
    var nvDt = toBeijingDateAndTime(nv.at);
    var defaultDept = p.department || nv.dept || '全科医学';
    S.open = true;
    S.readOnly = false;
    S.proposal = proposal;
    S.notice = null;
    S.visitFallback = null;
    S.hospital = p.hospital || (recs[0] && recs[0].name) || nv.hospitalName || (ctx.CAMPUSES && ctx.CAMPUSES[0]) || '演示医院（无锡新吴示范院区）';
    S.department = defaultDept;
    S.floor = p.floor || nv.floor || inferFloor(defaultDept);
    S.visitType = p.visitType === 'first' ? 'first' : 'followup';
    S.date = nvDt ? nvDt.date : ctx.addDays(ctx.todayYmd(), 1);
    S.time = nvDt ? nvDt.time : '09:00';
    S.note = p.note || '请携带医保卡、当前药盒与最近检查单';
    S.evidenceOpen = false;
    S.submitting = false;
    S.errorMsg = '';
    S.idemKey = newIdemKey();

    var page = $('reviewPage');
    if (page) {
      page.hidden = false;
      requestAnimationFrame(function () { page.classList.add('is-in'); });
      document.body.style.overflow = 'hidden';
    }
    render();
    var body = $('reviewPageBody');
    if (body) body.scrollTop = 0;
  }

  function openViewArrangement(proposal, notice, visitFallback) {
    if (!ctx) return;
    S.open = true;
    S.readOnly = true;
    S.proposal = proposal || null;
    S.notice = notice || null;
    S.visitFallback = visitFallback || null;
    S.evidenceOpen = false;
    S.submitting = false;
    S.errorMsg = '';

    var page = $('reviewPage');
    if (page) {
      page.hidden = false;
      requestAnimationFrame(function () { page.classList.add('is-in'); });
      document.body.style.overflow = 'hidden';
    }
    render();
  }

  function close() {
    S.open = false;
    S.submitting = false;
    var page = $('reviewPage');
    if (!page) return;
    page.classList.remove('is-in');
    var otherSheetOpen = (!$('sheet') || $('sheet').hidden) && (!$('bookingSheet') || $('bookingSheet').hidden);
    if (otherSheetOpen) document.body.style.overflow = '';
    setTimeout(function () {
      if (!S.open && page) {
        page.hidden = true;
      }
    }, 240);
  }

  global.FamilyReviewPage = {
    init: function (options) {
      ctx = options;
      var backBtn = $('reviewBackBtn');
      if (backBtn) backBtn.addEventListener('click', close);
    },
    openForProposal: openForProposal,
    openViewArrangement: openViewArrangement,
    close: close,
    isOpen: function () { return S.open; }
  };
})(window);
