/*
 * public/shared/api.js
 * 零依赖前端基础：Token 读取与持久化、相对路径 fetch 封装、演示身份快捷切换。
 * 铁律：所有请求一律相对路径（/api/...），不写死主机，局域网真机直连。
 */
(function (global) {
  'use strict';

  var ROLES = [
    { token: 'demo-elder-001', label: '老人端 · 王秀兰', page: '/elder', scope: 'elder' },
    { token: 'demo-member-admin', label: '家属管理员 · 小李', page: '/family', scope: 'family' },
    { token: 'demo-member-002', label: '普通成员 · 小王', page: '/family', scope: 'family' }
  ];

  var KEY_PREFIX = 'elderlink.token.';
  var memory = {};

  function storageGet(key) {
    try {
      var s = global.sessionStorage.getItem(key);
      if (s) return s;
    } catch (_e) { /* ignore */ }
    try { return global.localStorage.getItem(key); } catch (_e) { return memory[key] || null; }
  }
  function storageSet(key, value, persistLocal) {
    memory[key] = value;
    try { global.sessionStorage.setItem(key, value); } catch (_e) { /* ignore */ }
    if (persistLocal) {
      try { global.localStorage.setItem(key, value); } catch (_e) { /* ignore */ }
    }
  }

  /**
   * 读取 Token：URL ?token= / ?t= 优先（写入本标签页 sessionStorage 防多标签页串号，随后从地址栏抹掉防截图泄露），
   * 其次读取存储，最后回落演示默认值。
   */
  function resolveToken(scope, fallback) {
    var token = null;
    try {
      var url = new URL(global.location.href);
      token = url.searchParams.get('token') || url.searchParams.get('t');
      if (token) {
        token = token.trim();
        storageSet(KEY_PREFIX + scope, token, false);
        url.searchParams.delete('token');
        url.searchParams.delete('t');
        global.history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + url.hash);
      }
    } catch (_e) { /* 旧内核忽略 */ }
    if (!token) token = storageGet(KEY_PREFIX + scope);
    if (!token) token = fallback || null;
    return token;
  }

  function setToken(scope, token) { storageSet(KEY_PREFIX + scope, token, true); }

  /**
   * 统一请求：永不抛出 HTTP 错误，返回 { ok, status, data, error }。
   */
  function createClient(getToken) {
    function request(method, path, body, opts) {
      opts = opts || {};
      var headers = { accept: 'application/json' };
      var token = getToken();
      if (token) headers.authorization = 'Bearer ' + token;
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (opts.idempotencyKey) headers['idempotency-key'] = opts.idempotencyKey;
      var init = { method: method, headers: headers, cache: 'no-store' };
      if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
      return fetch(path, init).then(function (res) {
        return res.text().then(function (text) {
          var json = null;
          try { json = text ? JSON.parse(text) : null; } catch (_e) { json = null; }
          if (json && json.ok) return { ok: true, status: res.status, data: json.data, error: null };
          var error = (json && json.error) || { code: 'HTTP_' + res.status, message: '服务暂时不可用，请稍后再试。' };
          return { ok: false, status: res.status, data: null, error: error };
        });
      }).catch(function () {
        return { ok: false, status: 0, data: null, error: { code: 'NETWORK', message: '网络连接中断，请检查 Wi-Fi 后重试。' } };
      });
    }
    return {
      get: function (p) { return request('GET', p); },
      post: function (p, b, o) { return request('POST', p, b === undefined ? {} : b, o); },
      patch: function (p, b, o) { return request('PATCH', p, b === undefined ? {} : b, o); },
      request: request
    };
  }

  function uid(prefix) {
    var rand = '';
    try {
      var a = new Uint8Array(6); global.crypto.getRandomValues(a);
      for (var i = 0; i < a.length; i++) rand += ('0' + a[i].toString(16)).slice(-2);
    } catch (_e) { rand = Math.random().toString(16).slice(2, 14); }
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + rand;
  }

  /** 文本安全渲染小工具：只用 textContent，绝不拼 HTML。 */
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'dataset') Object.keys(v).forEach(function (d) { node.dataset[d] = v[d]; });
        else if (k.indexOf('on') === 0 && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? '' : v);
      });
    }
    (Array.isArray(children) ? children : children === undefined ? [] : [children]).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    });
    return node;
  }

  function fmtTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function fmtRelative(iso) {
    if (!iso) return '';
    var diff = (Date.now() - Date.parse(iso)) / 1000;
    if (diff < 10) return '刚刚';
    if (diff < 60) return Math.floor(diff) + ' 秒前';
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
    return Math.floor(diff / 86400) + ' 天前';
  }

  /**
   * 演示身份快捷切换（兜底入口）：小胶囊按钮 + 弹出菜单。
   * 切换即写入对应 scope 的 Token 并跳转到对应页面。
   */
  function mountRoleSwitcher(container, currentToken) {
    var normalizedToken = currentToken === 'demo-family-001' ? 'demo-member-admin' : currentToken;
    var wrap = el('div', { class: 'el-roleswitch' });
    var current = ROLES.filter(function (r) { return r.token === normalizedToken; })[0];
    var btn = el('button', { type: 'button', class: 'el-roleswitch__btn', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, [
      el('span', { class: 'el-roleswitch__dot', 'aria-hidden': 'true' }),
      el('span', { text: current ? current.label : '切换演示身份' })
    ]);
    var menu = el('div', { class: 'el-roleswitch__menu', role: 'menu', hidden: true });
    menu.appendChild(el('p', { class: 'el-roleswitch__hint', text: '演示身份快捷切换' }));
    ROLES.forEach(function (r) {
      menu.appendChild(el('button', {
        type: 'button', role: 'menuitem',
        class: 'el-roleswitch__item' + (r.token === normalizedToken ? ' is-current' : ''),
        onclick: function () {
          setToken(r.scope, r.token);
          global.location.href = r.page;
        }
      }, [el('b', { text: r.label }), el('small', { text: r.token })]));
    });
    menu.appendChild(el('a', { class: 'el-roleswitch__item el-roleswitch__item--link', href: '/hospital', role: 'menuitem' }, [el('b', { text: '模拟医院 · 评委中控台' }), el('small', { text: '扫码 / 重置 / 触发医院事件' })]));
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = menu.hidden;
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', function () { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); });
    wrap.appendChild(btn);
    wrap.appendChild(menu);
    container.appendChild(wrap);
    return wrap;
  }

  function toast(message, tone, ms) {
    var host = document.getElementById('el-toast-host');
    if (!host) {
      host = el('div', { id: 'el-toast-host', class: 'el-toast-host', 'aria-live': 'polite' });
      document.body.appendChild(host);
    }
    while (host.children.length >= 1) {
      host.firstElementChild.remove();
    }
    var t = el('div', { class: 'el-toast el-toast--' + (tone || 'info'), role: 'status', text: message });
    var timer = null;
    function dismiss() {
      if (timer) { clearTimeout(timer); timer = null; }
      t.classList.remove('is-in');
      setTimeout(function () { if (t.parentNode) t.remove(); }, 260);
    }
    t.addEventListener('click', dismiss);
    host.appendChild(t);
    requestAnimationFrame(function () { t.classList.add('is-in'); });
    timer = setTimeout(dismiss, ms || 3000);
  }

  // 桌面浏览器与双屏演示台 (/pair iframe) 点击 tel: 链接时拦截外部协议跳转，防止中断活跃 SSE 连接；移动真机保留原生直拨。
  if (global.document && global.document.addEventListener) {
    global.document.addEventListener('click', function (e) {
      if (e.defaultPrevented) return;
      var target = e.target && e.target.closest ? e.target.closest('a[href^="tel:"]') : null;
      if (!target) return;
      var href = target.getAttribute('href') || '';
      var num = href.replace(/^tel:/i, '').trim();
      var ua = (global.navigator && global.navigator.userAgent) || '';
      var isMobile = /(?:Android|iPhone|iPad|iPod|HarmonyOS)/i.test(ua);
      var inFrame = false;
      try { inFrame = global.self !== global.top; } catch (_e) { inFrame = true; }
      if (!isMobile || inFrame) {
        e.preventDefault();
        toast('已发起电话拨号：' + (num || '紧急联系人') + '（桌面演示保持实时连接，手机真机直接呼出）', 'info', 2800);
      }
    });
  }

  global.ElderLink = global.ElderLink || {};
  global.ElderLink.api = {
    ROLES: ROLES,
    resolveToken: resolveToken,
    setToken: setToken,
    createClient: createClient,
    uid: uid,
    el: el,
    fmtTime: fmtTime,
    fmtRelative: fmtRelative,
    mountRoleSwitcher: mountRoleSwitcher,
    toast: toast
  };
})(window);
