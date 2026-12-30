/*
 * public/shared/map.js
 * 把 /public/shared/hospital-map.svg 内联进容器，并提供定位点高亮控制。
 * zone：lobby（1F 挂号大厅）| pharmacy（1F 药房）| lab（2F 检验科）| cardio（3F 心内科）
 */
(function (global) {
  'use strict';

  var SVG_URL = '/public/shared/hospital-map.svg';
  var cache = null;
  var ZONE_FLOOR = { lobby: 1, pharmacy: 1, lab: 2, cardio: 3 };
  var ZONE_NAME = { lobby: '1 楼 · 挂号大厅', pharmacy: '1 楼 · 药房', lab: '2 楼 · 检验科', cardio: '3 楼 · 心内科' };

  function load() {
    if (!cache) {
      cache = fetch(SVG_URL, { cache: 'force-cache' }).then(function (r) {
        if (!r.ok) throw new Error('map');
        return r.text();
      });
    }
    return cache;
  }

  /** 服务端围栏楼层名 → 示意图区域。GPS 只能粗略判断楼层，最终以现场标识为准。 */
  function zoneFromFloorName(name) {
    if (!name) return null;
    if (/三楼|3\s*楼|3F/i.test(name)) return 'cardio';
    if (/二楼|2\s*楼|2F|检验/i.test(name)) return 'lab';
    if (/药房/.test(name)) return 'pharmacy';
    if (/一楼|1\s*楼|1F|大厅/i.test(name)) return 'lobby';
    return null;
  }

  function mount(container) {
    return load().then(function (text) {
      container.innerHTML = text; // 同源自有静态资产，非用户输入
      var root = container.querySelector('svg');
      var lastPrimary = null;
      function q(sel) { return root.querySelectorAll(sel); }
      function clear() {
        Array.prototype.forEach.call(q('.is-active,.is-route,.is-secondary'), function (n) {
          n.classList.remove('is-active', 'is-route', 'is-secondary');
        });
      }
      /**
       * @param {string|null} primary 主定位区域
       * @param {{secondary?:string[], from?:string}} [opts] from：上一区域，跨楼层时高亮电梯动线
       */
      function setActive(primary, opts) {
        opts = opts || {};
        clear();
        if (!primary) { lastPrimary = null; return; }
        var zone = root.querySelector('#hm-zone-' + primary);
        var pin = root.querySelector('#hm-pin-' + primary);
        if (zone) zone.classList.add('is-active');
        if (pin) pin.classList.add('is-active');
        (opts.secondary || []).forEach(function (z) {
          var zz = root.querySelector('#hm-zone-' + z);
          var pp = root.querySelector('#hm-pin-' + z);
          if (zz) zz.classList.add('is-route');
          if (pp) pp.classList.add('is-active', 'is-secondary');
        });
        var from = opts.from || lastPrimary;
        if (from && ZONE_FLOOR[from] && ZONE_FLOOR[primary] && ZONE_FLOOR[from] !== ZONE_FLOOR[primary]) {
          var shaft = root.querySelector('#hm-shaft');
          if (shaft) shaft.classList.add('is-route');
          [ZONE_FLOOR[from], ZONE_FLOOR[primary]].forEach(function (f) {
            var lift = root.querySelector('#hm-lift-' + f);
            if (lift) lift.classList.add('is-route');
          });
        }
        lastPrimary = primary;
      }
      return { root: root, setActive: setActive, clear: clear };
    });
  }

  global.ElderLink = global.ElderLink || {};
  global.ElderLink.map = { mount: mount, zoneFromFloorName: zoneFromFloorName, ZONE_NAME: ZONE_NAME, ZONE_FLOOR: ZONE_FLOOR };
})(window);
