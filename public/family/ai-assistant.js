/*
 * public/family/ai-assistant.js — 右下角「挂对科 · 指令台」圆形徽标按钮与单卡聚焦回执台
 * 零第三方依赖 IIFE，挂载到 window.FamilyAiAssistant。
 * 语音边界：仅本模块内默认自动朗读指令回执文字（带一键静音开关，点击静音立即停止朗读）；
 * 绝不调用 ElderLink.audio.stopAll()，避免干扰来电铃声；被动 SSE 推送绝不发声。
 * 安全铁律：只用 A.el / textContent 渲染；严禁医疗违禁词；严格对齐 POST /api/anban/command 契约。
 */
(function (global) {
  'use strict';

  var QUICK_COMMANDS = [
    { label: '按当前定位帮妈妈安排复诊', text: '按当前定位帮妈妈安排复诊', intentHint: 'booking_sync' },
    { label: '推荐附近社区医院', text: '推荐附近社区医院', intentHint: 'booking_sync' },
    { label: '核对拍药盒录药流程', text: '核对拍药盒录药流程', intentHint: 'med_check' },
    { label: '查看检查单异常标注', text: '查看检查单异常标注', intentHint: 'general_care' }
  ];

  var ALLOWED_INTENTS = {
    booking_sync: true,
    med_check: true,
    route_sync: true,
    care_checkin: true,
    emergency: true,
    product_guide: true,
    general_care: true
  };

  var DEFAULT_DISCLAIMER = '仅作健康科普与就医参考，不替代医生面诊';

  var ctx = null;
  var S = {
    open: false,
    busy: false,
    approveBusy: false,
    voiceEnabled: true,
    engineMode: 'local_fallback',
    speaking: false,
    traceExpanded: false,
    lastCommandText: '',
    lastIntentHint: null,
    receipt: null, // { commandText, receiptText, ttsText, disclaimer, proposal, actions, recommendedHospitals, decisionTrace, approvedReceipt }
    errorText: ''
  };
  var activeSpeech = null;
  var mounted = false;
  var els = {};

  function arr(v) { return Array.isArray(v) ? v : []; }

  function createFallbackEmblem(size) {
    var sz = size || 34;
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 40 40');
    svg.setAttribute('width', String(sz));
    svg.setAttribute('height', String(sz));
    svg.setAttribute('aria-hidden', 'true');
    var shield = document.createElementNS(ns, 'path');
    shield.setAttribute('d', 'M20 3.2L6.8 8.6v10.2c0 8.8 5.6 15.8 13.2 18.2 7.6-2.4 13.2-9.4 13.2-18.2V8.6L20 3.2z');
    shield.setAttribute('fill', '#125C50');
    shield.setAttribute('stroke', '#FBBF24');
    shield.setAttribute('stroke-width', '1.6');
    var heart = document.createElementNS(ns, 'path');
    heart.setAttribute('d', 'M20 27.6c-2.5-1.7-4.8-3.8-4.8-6.4 0-1.5 1.1-2.6 2.5-2.6 1 0 1.8.5 2.3 1.3.5-.8 1.3-1.3 2.3-1.3 1.4 0 2.5 1.1 2.5 2.6 0 2.6-2.3 4.7-4.8 6.4z');
    heart.setAttribute('fill', '#FBBF24');
    svg.appendChild(shield);
    svg.appendChild(heart);
    return svg;
  }

  function makeEmblem(size) {
    if (global.FamilyAnbanUI && typeof global.FamilyAnbanUI.createEmblemSvg === 'function') {
      return global.FamilyAnbanUI.createEmblemSvg(size);
    }
    return createFallbackEmblem(size);
  }

  function stopSpeech() {
    if (activeSpeech && typeof activeSpeech.stop === 'function') {
      try { activeSpeech.stop(); } catch (_e) { /* ignore */ }
    }
    activeSpeech = null;
    try {
      if (global.speechSynthesis && typeof global.speechSynthesis.cancel === 'function') {
        global.speechSynthesis.cancel();
      }
    } catch (_e) { /* ignore */ }
    if (S.speaking) {
      S.speaking = false;
      if (S.open) renderReceiptZone();
    }
  }

  function speakText(text) {
    var clean = String(text || '').trim();
    if (!clean) return;
    stopSpeech();
    var audio = global.ElderLink && global.ElderLink.audio;
    if (audio && typeof audio.unlock === 'function') {
      try { audio.unlock(); } catch (_e) { /* ignore */ }
    }
    S.speaking = true;
    if (S.open) renderReceiptZone();

    function onDone() {
      S.speaking = false;
      activeSpeech = null;
      if (S.open) renderReceiptZone();
    }

    if (audio && typeof audio.speak === 'function' && audio.hasSpeech && audio.hasSpeech()) {
      try {
        activeSpeech = audio.speak(clean, { onEnd: onDone });
        return;
      } catch (_e) { /* fall through */ }
    }
    if (global.speechSynthesis && global.SpeechSynthesisUtterance) {
      try {
        var u = new SpeechSynthesisUtterance(clean);
        u.lang = 'zh-CN';
        u.rate = 0.92;
        u.pitch = 1.02;
        u.onend = onDone;
        u.onerror = onDone;
        activeSpeech = {
          stop: function () {
            try { global.speechSynthesis.cancel(); } catch (_e2) { /* ignore */ }
          }
        };
        global.speechSynthesis.speak(u);
        return;
      } catch (_e) { /* ignore */ }
    }
    onDone();
  }

  function speakerSvg(enabled) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    var p1 = document.createElementNS(ns, 'path');
    p1.setAttribute('d', 'M11 5L6 9H3v6h3l5 4V5z');
    svg.appendChild(p1);
    var p2 = document.createElementNS(ns, 'path');
    p2.setAttribute('d', enabled ? 'M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13' : 'M16 9l5 6M21 9l-5 6');
    svg.appendChild(p2);
    return svg;
  }

  function closeSvg() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M6 6l12 12M18 6L6 18');
    svg.appendChild(p);
    return svg;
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

  function updateEngineBadge() {
    if (!els.engineBadge) return;
    var live = S.engineMode === 'llm';
    els.engineBadge.className = 'anban-engine-pill ' + (live ? 'is-live' : 'is-det');
    els.engineBadge.textContent = live ? '挂对科 · 语义辅助' : '挂对科 · 本地智能助手';
  }

  function updateVoiceButton() {
    if (!els.voiceBtn || !ctx) return;
    els.voiceBtn.className = 'anban-voice-btn ' + (S.voiceEnabled ? 'is-on' : 'is-muted');
    els.voiceBtn.setAttribute('aria-pressed', String(S.voiceEnabled));
    els.voiceBtn.setAttribute('aria-label', S.voiceEnabled ? '关闭挂对科语音播报' : '开启挂对科语音播报');
    els.voiceBtn.replaceChildren(
      speakerSvg(S.voiceEnabled),
      ctx.el('span', { text: S.voiceEnabled ? '语音播报' : '已静音' })
    );
  }

  function syncComposer() {
    if (!els.input || !els.sendBtn) return;
    var disabled = S.busy || S.approveBusy;
    els.input.disabled = disabled;
    els.sendBtn.disabled = disabled;
    els.sendBtn.textContent = S.busy ? '整理中…' : '发送';
    if (els.prompts) {
      els.prompts.querySelectorAll('button').forEach(function (b) {
        b.disabled = disabled;
      });
    }
  }

  function runAction(action) {
    if (!action || !ctx) return;
    var type = action.type;
    var payload = action.payload || {};
    close();
    if (type === 'open_booking' && ctx.openBooking) {
      ctx.openBooking({
        hospitalName: payload.hospitalName || '',
        dept: payload.dept || '',
        floor: payload.floor || '',
        visitType: payload.visitType || null
      });
    } else if (type === 'open_meds_ocr' && ctx.openMedsOcr) {
      ctx.openMedsOcr();
    } else if (type === 'open_exams' && ctx.openExams) {
      ctx.openExams();
    }
  }

  async function approveInlineProposal(proposal) {
    if (!ctx || !proposal || !proposal.id || S.approveBusy) return;
    S.approveBusy = true;
    syncComposer();
    renderReceiptZone();
    try {
      var r = await ctx.api.post('/api/anban/proposals/' + encodeURIComponent(proposal.id) + '/approve', {});
      if (r.status === 401) {
        close();
        if (ctx.onRevoked) ctx.onRevoked(r.error);
        return;
      }
      if (!r.ok || !r.data) {
        if (ctx.toast) ctx.toast((r.error && r.error.message) || '批复未能完成，请重试。', 'error');
        return;
      }
      if (S.receipt) {
        S.receipt.proposal = r.data.proposal || Object.assign({}, proposal, { status: 'approved' });
        S.receipt.approvedReceipt = r.data.elderReceiptText || '已同步老人端。';
      }
      if (ctx.toast) ctx.toast('已一键批复并同步老人端', 'ok', 3600);
      if (ctx.onProposalMutated) ctx.onProposalMutated(r.data);
    } finally {
      S.approveBusy = false;
      syncComposer();
      renderReceiptZone();
    }
  }

  function buildProposalCard(proposal, approvedReceipt) {
    var el = ctx.el;
    var p = proposal.payload || {};
    var isPending = proposal.status === 'pending_approval';
    var isApproved = proposal.status === 'approved';
    var vtLabel = p.visitType === 'first' ? '首诊' : (p.visitType === 'followup' ? '复诊' : '');
    var distLabel = typeof p.distanceKm === 'number' && isFinite(p.distanceKm) ? '约 ' + p.distanceKm + ' km' : '';

    var kids = [
      el('div', { class: 'anban-cmd-prop__head' }, [
        el('span', { class: 'anban-cmd-prop__badge ' + (isApproved ? 'is-ok' : 'is-pending'), text: isApproved ? '已发给妈妈' : (isPending ? '待核对确认' : '已处理') }),
        vtLabel ? el('span', { class: 'anban-spec-chip', text: vtLabel }) : null
      ].filter(Boolean)),
      el('b', { class: 'anban-cmd-prop__title', text: proposal.title || '协同提案' }),
      el('div', { class: 'anban-cmd-prop__meta' }, [
        p.hospital ? el('span', { text: p.hospital + (distLabel ? '（' + distLabel + '）' : '') }) : null,
        p.department ? el('span', { text: p.department + (p.floor ? ' · ' + p.floor : '') }) : null
      ].filter(Boolean))
    ];

    if (isApproved) {
      kids.push(el('div', { class: 'anban-cmd-prop__synced', role: 'status' }, [
        el('p', { text: approvedReceipt || '老人端已收到安全回执并同步安排。' })
      ]));
    } else if (isPending) {
      kids.push(el('div', { class: 'anban-cmd-prop__acts' }, [
        el('button', {
          type: 'button',
          class: 'btn btn--sm anban-btn-approve',
          disabled: S.approveBusy,
          onclick: function () { approveInlineProposal(proposal); }
        }, S.approveBusy ? '发送中…' : '确认并发给妈妈'),
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--ghost',
          disabled: S.approveBusy,
          onclick: function () {
            close();
            if (ctx.openBooking) {
              ctx.openBooking({
                hospitalName: p.hospital || '',
                dept: p.department || '',
                floor: p.floor || '',
                note: p.note || '',
                visitType: p.visitType || null,
                proposalId: proposal.id,
                proposalKind: proposal.kind || 'booking_sync'
              });
            }
          }
        }, '调整详情')
      ]));
    }

    return el('div', { class: 'anban-cmd-prop' + (isApproved ? ' is-approved' : '') }, kids);
  }

  function buildHospitalCard(h) {
    var el = ctx.el;
    var dist = typeof h.distanceKm === 'number' && isFinite(h.distanceKm)
      ? '约 ' + h.distanceKm + ' km'
      : '';
    return el('div', { class: 'anban-hosp-row' }, [
      el('div', { class: 'anban-hosp-row__main' }, [
        el('div', { class: 'anban-hosp-row__top' }, [
          el('b', { text: h.name || '示范社区医院' }),
          dist ? el('span', { class: 'anban-dist-pill', text: dist }) : null
        ].filter(Boolean)),
        el('small', { text: [h.tag, h.departmentHint].filter(Boolean).join(' · ') })
      ]),
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--soft anban-hosp-row__btn',
        onclick: function () {
          close();
          if (ctx.openBooking) {
            ctx.openBooking({
              hospitalName: h.name || '',
              dept: inferDeptFromHint(h.departmentHint)
            });
          }
        }
      }, '一键带入挂号')
    ]);
  }

  function renderReceiptZone() {
    if (!els.receiptZone || !ctx) return;
    var el = ctx.el;

    if (S.busy) {
      els.receiptZone.replaceChildren(
        el('section', { class: 'anban-receipt-card is-busy', role: 'status' }, [
          el('div', { class: 'anban-receipt-card__head' }, [
            el('span', { class: 'anban-receipt-tag', text: '正在为您整理建议' })
          ]),
          el('div', { class: 'anban-progress-dots' }, [
            el('span', { class: 'anban-dot' }),
            el('span', { class: 'anban-dot' }),
            el('span', { class: 'anban-dot' }),
            el('span', { class: 'anban-progress-text', text: '核对步骤：了解家庭情况 → 识别照护需求 → 整理建议方案 → 安全温和核验' })
          ])
        ])
      );
      return;
    }

    if (S.errorText) {
      els.receiptZone.replaceChildren(
        el('section', { class: 'anban-receipt-card is-error', role: 'alert' }, [
          el('div', { class: 'anban-receipt-card__head' }, [
            el('span', { class: 'anban-receipt-tag is-error', text: '暂时未能完成' })
          ]),
          el('p', { class: 'anban-receipt-text', text: S.errorText }),
          S.lastCommandText ? el('button', {
            type: 'button',
            class: 'btn btn--sm btn--ghost',
            onclick: function () { executeCommand(S.lastCommandText, S.lastIntentHint); }
          }, '重试一次') : null
        ].filter(Boolean))
      );
      return;
    }

    if (!S.receipt) {
      var loc = ctx.getLatestLocation ? ctx.getLatestLocation() : null;
      var locLabel = (loc && loc.label) || '无锡新吴示范社区';
      els.receiptZone.replaceChildren(
        el('section', { class: 'anban-receipt-card is-standby' }, [
          el('div', { class: 'anban-receipt-card__head' }, [
            el('span', { class: 'anban-receipt-tag', text: '挂对科助手已就绪' }),
            el('small', { class: 'anban-standby-loc', text: '当前位置：' + locLabel })
          ]),
          el('p', { class: 'anban-standby-text', text: '点击上方常用事项，或直接输入一句需求，挂对科会按核对步骤结合近期用药与复诊记录，整理好建议方案供您确认。' })
        ])
      );
      return;
    }

    var rec = S.receipt;
    var kids = [
      el('div', { class: 'anban-receipt-card__head' }, [
        el('span', { class: 'anban-receipt-tag is-ok', text: '建议回执' }),
        el('button', {
          type: 'button',
          class: 'anban-replay-btn' + (S.speaking ? ' is-speaking' : ''),
          onclick: function () {
            if (S.speaking) {
              stopSpeech();
              return;
            }
            speakText(rec.ttsText || rec.receiptText);
          }
        }, S.speaking ? '停止朗读' : '朗读回执')
      ]),
      rec.commandText ? el('p', { class: 'anban-receipt-cmd', text: '需求：「' + rec.commandText + '」' }) : null,
      el('p', { class: 'anban-receipt-text', text: rec.receiptText })
    ].filter(Boolean);

    if (rec.proposal) {
      kids.push(buildProposalCard(rec.proposal, rec.approvedReceipt));
    }

    if (arr(rec.recommendedHospitals).length) {
      kids.push(el('div', { class: 'anban-receipt-sec' }, [
        el('span', { class: 'anban-receipt-sec__label', text: '推荐附近社区医院' }),
        el('div', { class: 'anban-hosp-list' }, rec.recommendedHospitals.slice(0, 3).map(buildHospitalCard))
      ]));
    }

    var visibleActions = arr(rec.actions).filter(function (act) {
      return act && act.type !== 'open_route';
    });
    if (visibleActions.length) {
      kids.push(el('div', { class: 'anban-receipt-actions' }, visibleActions.map(function (act) {
        return el('button', {
          type: 'button',
          class: 'anban-action-pill',
          onclick: function () { runAction(act); }
        }, act.label || '前往处理');
      })));
    }

    if (arr(rec.decisionTrace).length && global.FamilyAnbanUI && global.FamilyAnbanUI.buildDecisionTracePanel) {
      kids.push(global.FamilyAnbanUI.buildDecisionTracePanel(el, rec.decisionTrace, {
        proposal: rec.proposal || null,
        expanded: S.traceExpanded,
        onToggle: function () {
          S.traceExpanded = !S.traceExpanded;
          renderReceiptZone();
        }
      }));
    }

    kids.push(el('p', { class: 'anban-receipt-disclaimer', text: rec.disclaimer || DEFAULT_DISCLAIMER }));
    els.receiptZone.replaceChildren(el('section', { class: 'anban-receipt-card', 'aria-live': 'polite' }, kids));
  }

  async function executeCommand(rawText, intentHint) {
    if (!ctx || S.busy || S.approveBusy) return;
    var text = String(rawText || '').trim();
    if (!text) return;
    if (text.length > 500) text = text.slice(0, 500);

    var audio = global.ElderLink && global.ElderLink.audio;
    if (audio && typeof audio.unlock === 'function') {
      try { audio.unlock(); } catch (_e) { /* ignore */ }
    }

    stopSpeech();
    if (els.input) els.input.value = '';
    S.lastCommandText = text;
    S.lastIntentHint = intentHint && ALLOWED_INTENTS[intentHint] ? intentHint : null;
    S.busy = true;
    S.errorText = '';
    S.traceExpanded = false;
    syncComposer();
    renderReceiptZone();

    // 严格遵守 POST /api/anban/command 白名单字段：text, role, intentHint, context
    var payload = {
      text: text,
      role: 'family'
    };
    if (S.lastIntentHint) payload.intentHint = S.lastIntentHint;
    var loc = ctx.getLatestLocation ? ctx.getLatestLocation() : null;
    if (loc && typeof loc.lat === 'number' && typeof loc.lng === 'number' && isFinite(loc.lat) && isFinite(loc.lng)) {
      payload.context = { lat: loc.lat, lng: loc.lng };
    }

    var r = await ctx.api.post('/api/anban/command', payload);
    S.busy = false;
    syncComposer();

    if (r.status === 401) {
      close();
      if (ctx.onRevoked) ctx.onRevoked(r.error);
      return;
    }

    if (!r.ok || !r.data) {
      S.errorText = (r.error && r.error.message) || '挂对科语义引擎暂时未能响应，请稍后重试。';
      renderReceiptZone();
      return;
    }

    var data = r.data;
    S.engineMode = data.engineMode === 'llm' ? 'llm' : 'local_fallback';
    updateEngineBadge();

    var receiptText = String(data.receiptText || '已完成本次挂对科指令处理，请核对下方行动项。');
    var ttsText = String(data.ttsText || receiptText);
    S.receipt = {
      commandText: text,
      receiptText: receiptText,
      ttsText: ttsText,
      disclaimer: data.disclaimer || DEFAULT_DISCLAIMER,
      proposal: data.proposal || null,
      actions: arr(data.actions),
      recommendedHospitals: arr(data.recommendedHospitals),
      decisionTrace: arr(data.decisionTrace),
      approvedReceipt: null
    };
    renderReceiptZone();

    if (data.proposal && ctx.onProposalMutated) {
      ctx.onProposalMutated(data);
    }

    if (S.voiceEnabled && S.open) {
      speakText(ttsText);
    }
  }

  function createMinimalShieldSvg(size) {
    var sz = size || 17;
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 28 28');
    svg.setAttribute('width', String(sz));
    svg.setAttribute('height', String(sz));
    svg.setAttribute('aria-hidden', 'true');
    var shield = document.createElementNS(ns, 'path');
    shield.setAttribute('d', 'M14 2.5L4.8 6.4v6.7c0 6 3.9 10.9 9.2 12.6 5.3-1.7 9.2-6.6 9.2-12.6V6.4L14 2.5z');
    shield.setAttribute('fill', 'rgba(31,166,103,0.16)');
    shield.setAttribute('stroke', 'currentColor');
    shield.setAttribute('stroke-width', '2');
    shield.setAttribute('stroke-linejoin', 'round');
    var cross = document.createElementNS(ns, 'path');
    cross.setAttribute('d', 'M14 9.2v8.2M9.9 13.3h8.2');
    cross.setAttribute('fill', 'none');
    cross.setAttribute('stroke', 'currentColor');
    cross.setAttribute('stroke-width', '2.3');
    cross.setAttribute('stroke-linecap', 'round');
    svg.appendChild(shield);
    svg.appendChild(cross);
    return svg;
  }

  function mount() {
    var root = document.getElementById('aiAssistantRoot');
    if (!root || mounted || !ctx) return;
    mounted = true;
    var el = ctx.el;
    var headerSlot = document.getElementById('aiHeaderSlot');

    var fab = el('button', {
      type: 'button',
      class: 'anban-fab anban-fab--docked',
      id: 'aiFabBtn',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      'aria-controls': 'anbanConsole',
      'aria-label': '打开挂对科·助手',
      title: '挂对科·助手',
      onclick: function () {
        if (S.open) close();
        else open();
      }
    }, [
      createMinimalShieldSvg(16),
      el('span', { class: 'anban-dock__text anban-dock__text--full', text: '问助手' }),
      el('span', { class: 'anban-dock__text anban-dock__text--short', text: '助手' })
    ]);

    var scrim = el('div', {
      class: 'anban-console__scrim',
      onclick: close
    });

    var engineBadge = el('span', { class: 'anban-engine-pill is-det', text: '挂对科 · 本地智能助手' });
    var voiceBtn = el('button', {
      type: 'button',
      class: 'anban-voice-btn is-on',
      onclick: function () {
        S.voiceEnabled = !S.voiceEnabled;
        if (!S.voiceEnabled) stopSpeech();
        updateVoiceButton();
        if (ctx.toast) {
          ctx.toast(S.voiceEnabled ? '已开启挂对科回执语音播报' : '已静音并停止当前播报', 'info', 2200);
        }
      }
    });

    var closeBtn = el('button', {
      type: 'button',
      class: 'icon-btn anban-close-btn',
      'aria-label': '关闭挂对科助手',
      onclick: close
    }, [closeSvg()]);

    var promptsBox = el('div', {
      class: 'anban-quick-grid',
      role: 'group',
      'aria-label': '常用照护事项'
    }, QUICK_COMMANDS.map(function (cmd) {
      return el('button', {
        type: 'button',
        class: 'anban-quick-btn',
        onclick: function () { executeCommand(cmd.text, cmd.intentHint); }
      }, cmd.label);
    }));

    var input = el('input', {
      type: 'text',
      class: 'anban-cmd-input',
      maxlength: 500,
      placeholder: '例如：别挂全科了，换江溪挂心内科…',
      'aria-label': '输入您的需求'
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        executeCommand(input.value, null);
      }
    });

    var sendBtn = el('button', {
      type: 'button',
      class: 'btn anban-cmd-send',
      onclick: function () { executeCommand(input.value, null); }
    }, '发送');

    var receiptZone = el('div', {
      class: 'anban-receipt-zone',
      id: 'anbanReceiptZone'
    });

    var consoleDrawer = el('div', {
      class: 'anban-console',
      id: 'anbanConsole',
      hidden: true
    }, [
      scrim,
      el('section', {
        class: 'anban-console__panel',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '挂对科助手'
      }, [
        el('header', { class: 'anban-console__head' }, [
          el('div', { class: 'anban-console__id' }, [
            el('span', { class: 'anban-console__emblem' }, [makeEmblem(36)]),
            el('div', { class: 'anban-console__titles' }, [
              el('h2', { text: '挂对科助手' }),
              engineBadge
            ])
          ]),
          el('div', { class: 'anban-console__ctls' }, [voiceBtn, closeBtn])
        ]),
        el('div', { class: 'anban-console__body' }, [
          el('div', { class: 'anban-cmd-section' }, [
            el('div', { class: 'anban-composer' }, [input, sendBtn]),
            promptsBox
          ]),
          receiptZone
        ])
      ])
    ]);

    if (headerSlot) {
      headerSlot.replaceChildren(fab);
      root.replaceChildren(consoleDrawer);
    } else {
      root.replaceChildren(el('div', { class: 'anban-fab-wrap' }, [fab]), consoleDrawer);
    }
    els = {
      fab: fab,
      drawer: consoleDrawer,
      engineBadge: engineBadge,
      voiceBtn: voiceBtn,
      prompts: promptsBox,
      input: input,
      sendBtn: sendBtn,
      receiptZone: receiptZone
    };
    updateEngineBadge();
    updateVoiceButton();
    renderReceiptZone();
    syncComposer();
  }

  function open() {
    if (!mounted) mount();
    if (!els.drawer) return;
    S.open = true;
    els.drawer.hidden = false;
    if (els.fab) els.fab.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(function () {
      els.drawer.classList.add('is-in');
    });
    updateEngineBadge();
    updateVoiceButton();
    renderReceiptZone();
    syncComposer();
  }

  function close() {
    if (!els.drawer) return;
    S.open = false;
    stopSpeech();
    els.drawer.classList.remove('is-in');
    if (els.fab) els.fab.setAttribute('aria-expanded', 'false');
    setTimeout(function () {
      if (!S.open && els.drawer) els.drawer.hidden = true;
    }, 240);
  }

  function openWithPrompt(prompt, intentHint) {
    open();
    if (prompt) {
      setTimeout(function () {
        if (!S.busy) executeCommand(prompt, intentHint || null);
      }, 60);
    }
  }

  function onToday(todayData) {
    if (!todayData) return;
    if (todayData.aiEngine && !S.receipt) {
      var live = todayData.aiEngine.mode === 'live_llm' && !todayData.aiEngine.circuitOpen;
      S.engineMode = live ? 'llm' : 'local_fallback';
      updateEngineBadge();
    }
  }

  function reset() {
    stopSpeech();
    S.busy = false;
    S.approveBusy = false;
    S.engineMode = 'local_fallback';
    S.traceExpanded = false;
    S.lastCommandText = '';
    S.lastIntentHint = null;
    S.receipt = null;
    S.errorText = '';
    updateEngineBadge();
    if (mounted) {
      renderReceiptZone();
      syncComposer();
    }
  }

  global.FamilyAiAssistant = {
    init: function (options) {
      ctx = options;
      mount();
    },
    open: open,
    close: close,
    isOpen: function () { return S.open; },
    openWithPrompt: openWithPrompt,
    onToday: onToday,
    isVoiceEnabled: function () { return S.voiceEnabled; },
    setVoiceEnabled: function (enabled) {
      S.voiceEnabled = Boolean(enabled);
      if (!S.voiceEnabled) stopSpeech();
      updateVoiceButton();
    },
    reset: reset
  };
})(window);
