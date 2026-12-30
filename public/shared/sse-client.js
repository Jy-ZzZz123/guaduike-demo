/*
 * public/shared/sse-client.js
 * 实时通道：SSE 增量 + 快照对账。
 *  - Last-Event-ID：浏览器原生自动重连会带上该头；手动重连时以 ?lastEventId= 显式补发。
 *  - member.revoked（且是本人）或快照返回 401 时，立即切入“家庭绑定已解除”提示态，不再重连。
 *  - visibilitychange / online / pageshow：手机亮屏、网络恢复瞬间立即重连并拉取 GET /api/state/snapshot 对账。
 *  - 全部相对路径，零硬编码主机。
 */
(function (global) {
  'use strict';

  var EVENT_TYPES = [
    'hello', 'todo.updated', 'reminder.banner', 'voice.incoming', 'voice.answered',
    'hospital.exam_reported', 'hospital.visit_finished', 'location.updated',
    'member.revoked', 'agent.trace'
  ];

  /**
   * @param {{token:string, client:object, onEvent?:Function, onSnapshot?:Function,
   *          onStatus?:Function, onRevoked?:Function}} opts
   */
  function createLiveChannel(opts) {
    var token = opts.token;
    var client = opts.client;
    var es = null;
    var lastSeq = 0;
    var seen = {};
    var me = { memberId: null, role: null };
    var revoked = false;
    var stopped = false;
    var retryTimer = null;
    var retryDelay = 2000;
    var snapshotTimer = null;
    var snapshotInflight = null;
    var status = 'idle';

    function setStatus(next, detail) {
      if (status === next && !detail) return;
      status = next;
      if (opts.onStatus) opts.onStatus(next, detail || null);
    }

    function enterRevoked(reason) {
      if (revoked) return;
      revoked = true;
      closeStream();
      clearTimeout(retryTimer);
      setStatus('revoked', reason);
      if (opts.onRevoked) opts.onRevoked(reason || {});
    }

    function closeStream() {
      if (es) {
        try { es.close(); } catch (_e) { /* ignore */ }
        es = null;
      }
    }

    /** 拉取全量快照（防抖合并），401 视为绑定解除/链接失效。 */
    function refreshSnapshot(immediate) {
      if (revoked || stopped) return Promise.resolve(null);
      clearTimeout(snapshotTimer);
      return new Promise(function (resolve) {
        snapshotTimer = setTimeout(function () {
          if (snapshotInflight) { snapshotInflight.then(resolve); return; }
          snapshotInflight = client.get('/api/state/snapshot').then(function (r) {
            snapshotInflight = null;
            if (r.ok) {
              if (opts.onSnapshot) opts.onSnapshot(r.data);
              return r.data;
            }
            if (r.status === 401) {
              enterRevoked({ code: r.error && r.error.code, message: r.error && r.error.message });
            }
            return null;
          });
          snapshotInflight.then(resolve);
        }, immediate ? 0 : 250);
      });
    }

    function handle(type, raw, lastEventId) {
      var evt;
      try { evt = JSON.parse(raw); } catch (_e) { return; }
      var seq = Number(evt.seq || lastEventId || 0);
      if (type === 'hello') {
        // 服务端重启后序号归零：回退本地游标，避免把新事件误判为重复。
        if (seq && seq <= lastSeq) { lastSeq = 0; seen = {}; }
        me.memberId = evt.data && evt.data.memberId;
        me.role = evt.data && evt.data.role;
        retryDelay = 2000;
        setStatus('live');
        refreshSnapshot(true);
      } else {
        if (seq && seen[seq]) return;
        if (seq) {
          seen[seq] = 1;
          if (seq > lastSeq) lastSeq = seq;
        }
      }
      if (type === 'member.revoked' && evt.data && me.memberId && evt.data.memberId === me.memberId) {
        if (opts.onEvent) opts.onEvent(type, evt);
        enterRevoked({ code: 'TOKEN_REVOKED', by: evt.data.by, at: evt.data.revokedAt, name: evt.data.name });
        return;
      }
      if (opts.onEvent) opts.onEvent(type, evt);
    }

    function connect() {
      if (revoked || stopped) return;
      closeStream();
      clearTimeout(retryTimer);
      setStatus('connecting');
      var url = '/api/stream?token=' + encodeURIComponent(token || '');
      if (lastSeq > 0) url += '&lastEventId=' + lastSeq;
      var source;
      try {
        source = new EventSource(url);
      } catch (_e) {
        scheduleRetry();
        return;
      }
      es = source;
      EVENT_TYPES.forEach(function (type) {
        source.addEventListener(type, function (e) {
          if (es !== source) return;
          handle(type, e.data, e.lastEventId);
        });
      });
      source.onerror = function () {
        if (es !== source) return;
        if (source.readyState === 2) {
          // 连接被拒（如 401）或被服务端关闭后不再自动重连：先探测快照判断是否已解绑。
          closeStream();
          setStatus('offline');
          client.get('/api/state/snapshot').then(function (r) {
            if (r.status === 401) enterRevoked({ code: r.error && r.error.code, message: r.error && r.error.message });
            else scheduleRetry();
          });
        } else {
          setStatus('reconnecting');
        }
      };
    }

    function scheduleRetry() {
      if (revoked || stopped) return;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 1.6, 15000);
    }

    /** 亮屏 / 网络恢复：立刻对账 + 若断开则立即重连。 */
    function wake() {
      if (revoked || stopped) return;
      refreshSnapshot(true);
      if (!es || es.readyState === 2) {
        retryDelay = 2000;
        connect();
      }
    }

    function onVisibility() {
      if (document.visibilityState === 'visible') wake();
    }

    document.addEventListener('visibilitychange', onVisibility);
    global.addEventListener('online', wake);
    global.addEventListener('pageshow', function (e) { if (e.persisted) wake(); });
    global.addEventListener('offline', function () { setStatus('offline'); });

    return {
      start: function () {
        stopped = false;
        refreshSnapshot(true).then(function () { if (!revoked) connect(); });
      },
      stop: function () {
        stopped = true;
        closeStream();
        clearTimeout(retryTimer);
      },
      refresh: function () { return refreshSnapshot(false); },
      refreshNow: function () { return refreshSnapshot(true); },
      reconnect: function () { retryDelay = 2000; connect(); },
      get me() { return me; },
      get status() { return status; },
      get revoked() { return revoked; },
      get lastEventId() { return lastSeq; }
    };
  }

  global.ElderLink = global.ElderLink || {};
  global.ElderLink.createLiveChannel = createLiveChannel;
  global.ElderLink.SSE_EVENT_TYPES = EVENT_TYPES;
})(window);
