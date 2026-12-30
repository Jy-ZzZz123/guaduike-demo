/*
 * public/shared/audio-player.js
 * 适老化音频中枢（零依赖）：
 *  - 读取 /public/shared/audio/manifest.json，按真实文件名加载 .wav；
 *  - 页面首次用户点击（pointerdown/touchend/click/keydown）时静默解锁 AudioContext、
 *    预热 HTMLAudio 与 speechSynthesis（iOS / 微信 WebView 必须在手势内首播）；
 *  - ringtone.wav 循环来电铃声；人声 .wav 播放并提供实时电平（驱动声波动画）与进度（驱动同步字幕）；
 *  - 自定义文案（与录音原文不一致）自动平滑降级为 speechSynthesis 中文最优声线；
 *  - playScript() 必须在“接听”按钮的同步点击回调里调用：内部全部同步发声，不等待任何 Promise。
 */
(function (global) {
  'use strict';

  var MANIFEST_URL = '/public/shared/audio/manifest.json';
  var BASE = '/public/shared/audio/';
  var TEMPLATE_TO_ID = { followup: 'followup_remind', med: 'med_remind', exam_ready: 'exam_report', exam: 'exam_report', ringtone: 'ringtone' };

  var ctx = null;
  var unlocked = false;
  var manifest = null;
  var entries = {};      // id -> manifest entry
  var buffers = {};      // file -> AudioBuffer
  var htmlEls = {};      // file -> HTMLAudioElement
  var mediaNodes = {};   // file -> MediaElementSourceNode
  var ring = null;
  var current = null;
  var activeUtterances = [];
  var listeners = [];
  var manifestPromise = null;

  function AudioCtor() { return global.AudioContext || global.webkitAudioContext || null; }

  function loadManifest() {
    if (manifestPromise) return manifestPromise;
    manifestPromise = fetch(MANIFEST_URL, { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (m) {
      manifest = m;
      (m.files || []).forEach(function (f) { if (f && f.id && f.file) entries[f.id] = f; });
      return m;
    }).catch(function () { manifest = { files: [] }; return manifest; });
    return manifestPromise;
  }

  function fileFor(idOrTemplate) {
    var id = TEMPLATE_TO_ID[idOrTemplate] || idOrTemplate;
    var e = entries[id];
    return e ? e.file : (id ? id + '.wav' : null);
  }

  function getEl(file) {
    if (!htmlEls[file]) {
      var a = new Audio();
      a.preload = 'auto';
      a.src = BASE + file;
      a.setAttribute('playsinline', '');
      htmlEls[file] = a;
    }
    return htmlEls[file];
  }

  function decode(file) {
    if (!ctx || buffers[file]) return;
    buffers[file] = null;
    fetch(BASE + file).then(function (r) { return r.arrayBuffer(); }).then(function (ab) {
      return new Promise(function (resolve, reject) {
        var p = ctx.decodeAudioData(ab, resolve, reject);
        if (p && p.then) p.then(resolve, reject);
      });
    }).then(function (buf) { buffers[file] = buf; }).catch(function () { delete buffers[file]; });
  }

  /** 在任意用户手势内同步调用：解锁一切音频通道。 */
  function unlock() {
    if (navigator.userActivation && !navigator.userActivation.isActive) return;
    if (unlocked && ctx && ctx.state === 'running') return;
    var Ctor = AudioCtor();
    if (Ctor && !ctx) {
      try { ctx = new Ctor(); } catch (_e) { ctx = null; }
    }
    if (ctx) {
      try {
        if (ctx.state === 'suspended') ctx.resume();
        var silent = ctx.createBuffer(1, 1, 22050);
        var s = ctx.createBufferSource();
        s.buffer = silent;
        s.connect(ctx.destination);
        s.start(0);
      } catch (_e) { /* ignore */ }
    }
    if (!unlocked) {
      unlocked = true;
      // 预热 speechSynthesis：iOS 首次发声必须发生在手势中。
      try {
        if (global.speechSynthesis) {
          var u = new SpeechSynthesisUtterance(' ');
          u.volume = 0;
          global.speechSynthesis.speak(u);
          global.speechSynthesis.getVoices();
        }
      } catch (_e) { /* ignore */ }
      loadManifest().then(function () {
        Object.keys(entries).forEach(function (id) {
          var f = entries[id].file;
          var el = getEl(f);
          try { el.load(); } catch (_e) { /* ignore */ }
          decode(f);
        });
      });
      // 静音预播放一次铃声元素，换取后续非手势回放权限（移动端）。
      try {
        var r = getEl(fileFor('ringtone'));
        r.muted = true;
        var pr = r.play();
        if (pr && pr.then) pr.then(function () { r.pause(); r.currentTime = 0; r.muted = false; }).catch(function () { r.muted = false; });
        else { r.pause(); r.muted = false; }
      } catch (_e) { /* ignore */ }
      listeners.forEach(function (fn) { try { fn(); } catch (_e) { /* ignore */ } });
    }
  }

  function bindAutoUnlock() {
    var handler = function () { unlock(); };
    ['pointerdown', 'touchend', 'click', 'keydown'].forEach(function (t) {
      global.addEventListener(t, handler, { capture: true, passive: true });
    });
  }

  function ctxRunning() { return ctx && ctx.state === 'running'; }
  function canVibrate() { return !!(navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)); }

  /* ---------------- 铃声 ---------------- */
  function playRingtone() {
    stopRingtone();
    var file = fileFor('ringtone');
    var buf = buffers[file];
    if (ctxRunning() && buf) {
      var src = ctx.createBufferSource();
      var gain = ctx.createGain();
      gain.gain.value = 0.9;
      src.buffer = buf;
      src.loop = true;
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(0);
      ring = { stop: function () { try { src.stop(); } catch (_e) { /* ignore */ } } };
    } else {
      var el = getEl(file);
      el.loop = true;
      el.currentTime = 0;
      var p = el.play();
      if (p && p.catch) p.catch(function () { /* 未解锁：静默，来电画面仍有震动与视觉提示 */ });
      ring = { stop: function () { el.pause(); el.loop = false; el.currentTime = 0; } };
    }
    try { if (canVibrate()) navigator.vibrate([600, 400, 600, 400, 600]); } catch (_e) { /* ignore */ }
    return ring;
  }

  function stopRingtone() {
    var hadRing = !!ring;
    if (ring) { ring.stop(); ring = null; }
    try { if (hadRing && canVibrate()) navigator.vibrate(0); } catch (_e) { /* ignore */ }
  }

  /* ---------------- 人声录音 ---------------- */
  function playClip(idOrTemplate, opts) {
    opts = opts || {};
    var file = fileFor(idOrTemplate);
    var entry = entries[TEMPLATE_TO_ID[idOrTemplate] || idOrTemplate] || {};
    var buf = buffers[file];
    var analyser = null;
    var data = null;
    var handle = { mode: 'wav', file: file, text: entry.text || '', duration: entry.durationSec || 0, ended: false };

    function finish() {
      if (handle.ended) return;
      handle.ended = true;
      if (opts.onEnd) opts.onEnd();
    }

    if (ctxRunning() && buf) {
      var src = ctx.createBufferSource();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.buffer = buf;
      src.connect(analyser);
      analyser.connect(ctx.destination);
      var t0 = ctx.currentTime;
      src.onended = finish;
      src.start(0);
      handle.duration = buf.duration;
      handle.getTime = function () { return ctx.currentTime - t0; };
      handle.stop = function () { try { src.onended = null; src.stop(); } catch (_e) { /* ignore */ } handle.ended = true; };
    } else {
      var el = getEl(file);
      el.loop = false;
      el.currentTime = 0;
      if (ctx && !mediaNodes[file]) {
        try { mediaNodes[file] = ctx.createMediaElementSource(el); } catch (_e) { mediaNodes[file] = null; }
      }
      if (ctx && mediaNodes[file]) {
        analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        try { mediaNodes[file].disconnect(); } catch (_e) { /* ignore */ }
        mediaNodes[file].connect(analyser);
        analyser.connect(ctx.destination);
      }
      el.onended = finish;
      var p = el.play();
      if (p && p.catch) p.catch(function () { finish(); });
      handle.getTime = function () { return el.currentTime || 0; };
      handle.stop = function () { el.onended = null; el.pause(); handle.ended = true; };
      el.onloadedmetadata = function () { if (el.duration && isFinite(el.duration)) handle.duration = el.duration; };
    }
    if (analyser) data = new Uint8Array(analyser.frequencyBinCount);
    handle.getProgress = function () { return handle.duration ? Math.min(1, handle.getTime() / handle.duration) : 0; };
    handle.getLevel = function () {
      if (!analyser || handle.ended) return handle.ended ? 0 : 0.35 + 0.25 * Math.sin(Date.now() / 120);
      analyser.getByteTimeDomainData(data);
      var peak = 0;
      for (var i = 0; i < data.length; i++) { var v = Math.abs(data[i] - 128); if (v > peak) peak = v; }
      return Math.min(1, peak / 64);
    };
    current = handle;
    return handle;
  }

  /* ---------------- 合成语音降级 ---------------- */
  function pickZhVoice() {
    if (!global.speechSynthesis) return null;
    var voices = global.speechSynthesis.getVoices() || [];
    var best = null, bestScore = -1;
    voices.forEach(function (v) {
      var lang = (v.lang || '').toLowerCase().replace('_', '-');
      if (lang.indexOf('zh') !== 0 && lang.indexOf('cmn') !== 0) return;
      if (/hk|tw|yue/.test(lang) && !/cn/.test(lang)) return;
      var name = v.name || '';
      var score = 0;
      if (lang === 'zh-cn' || lang === 'cmn-hans-cn') score += 3;
      if (/Xiaoxiao|Xiaoyi|Yunxi|Yunjian|Natural|Neural|Online/i.test(name)) score += 6;
      if (/Google.*(普通话|Mandarin|中国)/i.test(name)) score += 5;
      if (/Tingting|Ting-Ting|Meijia|Lili|Yaoyao|Huihui|Kangkang/i.test(name)) score += 3;
      if (v.localService) score += 10;
      if (score > bestScore) { best = v; bestScore = score; }
    });
    return best;
  }

  function hasSpeech() { return !!(global.speechSynthesis && global.SpeechSynthesisUtterance); }

  function speak(text, opts) {
    opts = opts || {};
    var handle = { mode: 'tts', text: text, ended: false, spoken: 0 };
    var synth = global.speechSynthesis;
    var voice = pickZhVoice();
    // Chrome 长句 15 秒截断：按标点切分逐句排队。
    var parts = (String(text).match(/[^。！？；，,.!?;]+[。！？；，,.!?;]*/g) || []).filter(function (s) { return s.trim(); });
    if (!parts.length) parts = [String(text)];
    var offsets = [];
    var acc = 0;
    parts.forEach(function (p) { offsets.push(acc); acc += p.length; });
    var total = acc || 1;
    var startedAt = Date.now();
    var estPerChar = 1000 / 4.2;

    try { synth.cancel(); } catch (_e) { /* ignore */ }
    activeUtterances = [];
    parts.forEach(function (part, idx) {
      var u = new SpeechSynthesisUtterance(part);
      activeUtterances.push(u);
      u.lang = 'zh-CN';
      if (voice) u.voice = voice;
      u.rate = 0.9;
      u.pitch = 1.02;
      u.volume = 1;
      u.onboundary = function (e) {
        if (typeof e.charIndex === 'number') handle.spoken = Math.max(handle.spoken, offsets[idx] + e.charIndex);
      };
      u.onend = function () {
        handle.spoken = Math.max(handle.spoken, offsets[idx] + part.length);
        if (idx === parts.length - 1 && !handle.ended) { handle.ended = true; activeUtterances = []; if (opts.onEnd) opts.onEnd(); }
      };
      u.onerror = u.onend;
      synth.speak(u);
    });
    handle.getProgress = function () {
      if (handle.ended) return 1;
      var est = (Date.now() - startedAt) / (estPerChar * total);
      return Math.min(0.98, Math.max(handle.spoken / total, est));
    };
    handle.getLevel = function () {
      if (handle.ended) return 0;
      var t = Date.now() / 1000;
      return 0.35 + 0.3 * Math.abs(Math.sin(t * 7.3)) * Math.abs(Math.sin(t * 2.1 + 1));
    };
    handle.stop = function () { handle.ended = true; try { synth.cancel(); } catch (_e) { /* ignore */ } };
    handle.voiceName = voice ? voice.name : '系统默认中文声线';
    current = handle;
    return handle;
  }

  function normalize(s) { return String(s || '').replace(/[\s，。,.！!？?、；;：:“”"']/g, ''); }

  /**
   * 来电接听后的播报决策（同步调用，确保在点击手势内出声）：
   *  文案为空或与录音原文一致 → 播放自然人声 .wav；
   *  自定义文案 → speechSynthesis 中文最优声线；
   *  设备无合成语音 → 回落播放对应模板录音。
   */
  function playScript(opts) {
    opts = opts || {};
    var id = TEMPLATE_TO_ID[opts.templateId] || 'followup_remind';
    var entry = entries[id];
    var script = (opts.script || '').trim();
    if (opts.preferWav && (entry || id)) {
      return playClip(id, { onEnd: opts.onEnd });
    }
    if (!script || (entry && normalize(script) === normalize(entry.text))) {
      return playClip(id, { onEnd: opts.onEnd });
    }
    if (hasSpeech()) return speak(script, { onEnd: opts.onEnd });
    if (entry) {
      var h = playClip(id, { onEnd: opts.onEnd });
      h.fallbackFromText = script;
      return h;
    }
    var start = Date.now();
    var dur = Math.max(4, script.length / 4.2) * 1000;
    var handle = { mode: 'text', text: script, ended: false };
    var timer = setTimeout(function () { handle.ended = true; if (opts.onEnd) opts.onEnd(); }, dur);
    handle.getProgress = function () { return Math.min(1, (Date.now() - start) / dur); };
    handle.getLevel = function () { return 0; };
    handle.stop = function () { clearTimeout(timer); handle.ended = true; };
    return handle;
  }

  function stopAll() {
    stopRingtone();
    if (current && current.stop) current.stop();
    current = null;
    try { if (global.speechSynthesis) global.speechSynthesis.cancel(); } catch (_e) { /* ignore */ }
  }

  /** 横幅提醒用的柔和双音提示（WebAudio 合成，不占用录音）。 */
  function chime() {
    if (!ctxRunning()) return;
    var now = ctx.currentTime;
    [659.25, 880].forEach(function (freq, i) {
      var o = ctx.createOscillator();
      var g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, now + i * 0.22);
      g.gain.exponentialRampToValueAtTime(0.28, now + i * 0.22 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.22 + 0.9);
      o.connect(g); g.connect(ctx.destination);
      o.start(now + i * 0.22);
      o.stop(now + i * 0.22 + 1);
    });
    try { if (canVibrate()) navigator.vibrate([200, 120, 200]); } catch (_e) { /* ignore */ }
  }

  function entryText(idOrTemplate) {
    var e = entries[TEMPLATE_TO_ID[idOrTemplate] || idOrTemplate];
    return e ? e.text : '';
  }

  if (global.speechSynthesis && global.speechSynthesis.addEventListener) {
    global.speechSynthesis.addEventListener('voiceschanged', function () { pickZhVoice(); });
  }

  loadManifest();
  bindAutoUnlock();

  global.ElderLink = global.ElderLink || {};
  global.ElderLink.audio = {
    loadManifest: loadManifest,
    unlock: unlock,
    get unlocked() { return unlocked && (!ctx || ctx.state === 'running'); },
    onUnlock: function (fn) { listeners.push(fn); if (unlocked) fn(); },
    playRingtone: playRingtone,
    stopRingtone: stopRingtone,
    playClip: playClip,
    speak: speak,
    playScript: playScript,
    stopAll: stopAll,
    chime: chime,
    entryText: entryText,
    hasSpeech: hasSpeech,
    pickZhVoice: pickZhVoice,
    get entries() { return entries; }
  };
})(window);
