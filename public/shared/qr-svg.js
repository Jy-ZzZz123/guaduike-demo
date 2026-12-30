/*
 * public/shared/qr-svg.js
 * 零依赖纯前端二维码 SVG 生成器（ISO/IEC 18004，字节模式，版本 1–40，纠错 L/M/Q/H，自动掩码择优）。
 * 用法：ElderLink.qrSvg('http://192.168.0.8:8951/public/elder/index.html?token=...', { ecl: 'M', size: 220 })
 * 返回 SVG 字符串（仅由本函数生成的 path/rect，无外部依赖，可直接 innerHTML 安全插入）。
 */
(function (global) {
  'use strict';

  var ECL = { L: { ord: 0, fmt: 1 }, M: { ord: 1, fmt: 0 }, Q: { ord: 2, fmt: 3 }, H: { ord: 3, fmt: 2 } };

  var ECC_PER_BLOCK = [
    [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
    [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30]
  ];
  var NUM_BLOCKS = [
    [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
    [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81]
  ];

  function utf8(str) {
    if (global.TextEncoder) return Array.prototype.slice.call(new TextEncoder().encode(str));
    var out = [], s = unescape(encodeURIComponent(str));
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }

  function rawModules(ver) {
    var r = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      var n = Math.floor(ver / 7) + 2;
      r -= (25 * n - 10) * n - 55;
      if (ver >= 7) r -= 36;
    }
    return r;
  }
  function dataCodewords(ver, e) {
    return Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[e][ver] * NUM_BLOCKS[e][ver];
  }

  function gfMul(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z & 0xff;
  }
  function rsDivisor(deg) {
    var res = [];
    for (var i = 0; i < deg - 1; i++) res.push(0);
    res.push(1);
    var root = 1;
    for (var k = 0; k < deg; k++) {
      for (var j = 0; j < res.length; j++) {
        res[j] = gfMul(res[j], root);
        if (j + 1 < res.length) res[j] ^= res[j + 1];
      }
      root = gfMul(root, 0x02);
    }
    return res;
  }
  function rsRemainder(data, div) {
    var res = div.map(function () { return 0; });
    data.forEach(function (b) {
      var f = b ^ res.shift();
      res.push(0);
      div.forEach(function (c, i) { res[i] ^= gfMul(c, f); });
    });
    return res;
  }

  function encode(text, eclName) {
    var ecl = ECL[eclName] || ECL.M;
    var bytes = utf8(text);
    var ver, ccBits;
    for (ver = 1; ver <= 40; ver++) {
      ccBits = ver <= 9 ? 8 : 16;
      var used = 4 + ccBits + bytes.length * 8;
      if (used <= dataCodewords(ver, ecl.ord) * 8) break;
    }
    if (ver > 40) throw new Error('内容过长，无法生成二维码。');

    // 位流
    var bits = [];
    function push(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
    push(4, 4);
    push(bytes.length, ccBits);
    bytes.forEach(function (b) { push(b, 8); });
    var cap = dataCodewords(ver, ecl.ord) * 8;
    push(0, Math.min(4, cap - bits.length));
    push(0, (8 - bits.length % 8) % 8);
    for (var pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) push(pad, 8);
    var data = [];
    for (var i = 0; i < bits.length; i += 8) {
      var v = 0;
      for (var j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      data.push(v);
    }

    // 纠错与交织
    var nb = NUM_BLOCKS[ecl.ord][ver];
    var eccLen = ECC_PER_BLOCK[ecl.ord][ver];
    var rawCw = Math.floor(rawModules(ver) / 8);
    var numShort = nb - rawCw % nb;
    var shortLen = Math.floor(rawCw / nb);
    var div = rsDivisor(eccLen);
    var blocks = [];
    for (var b = 0, k = 0; b < nb; b++) {
      var dat = data.slice(k, k + shortLen - eccLen + (b < numShort ? 0 : 1));
      k += dat.length;
      var ecc = rsRemainder(dat, div);
      if (b < numShort) dat.push(0);
      blocks.push(dat.concat(ecc));
    }
    var final = [];
    for (var c = 0; c < blocks[0].length; c++) {
      for (var bb = 0; bb < blocks.length; bb++) {
        if (c !== shortLen - eccLen || bb >= numShort) final.push(blocks[bb][c]);
      }
    }

    // 矩阵
    var size = ver * 4 + 17;
    var mod = [], fn = [];
    for (var y = 0; y < size; y++) { mod.push(new Array(size).fill(false)); fn.push(new Array(size).fill(false)); }
    function setF(x, y2, dark) { mod[y2][x] = dark; fn[y2][x] = true; }

    for (var t = 0; t < size; t++) { setF(6, t, t % 2 === 0); setF(t, 6, t % 2 === 0); }
    function finder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) {
        var d = Math.max(Math.abs(dx), Math.abs(dy)), xx = cx + dx, yy = cy + dy;
        if (xx >= 0 && xx < size && yy >= 0 && yy < size) setF(xx, yy, d !== 2 && d !== 4);
      }
    }
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);

    var align = [];
    if (ver > 1) {
      var na = Math.floor(ver / 7) + 2;
      var step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (na * 2 - 2)) * 2;
      align = [6];
      for (var pos = size - 7; align.length < na; pos -= step) align.splice(1, 0, pos);
    }
    for (var ai = 0; ai < align.length; ai++) for (var aj = 0; aj < align.length; aj++) {
      if ((ai === 0 && aj === 0) || (ai === 0 && aj === align.length - 1) || (ai === align.length - 1 && aj === 0)) continue;
      for (var dy2 = -2; dy2 <= 2; dy2++) for (var dx2 = -2; dx2 <= 2; dx2++) {
        setF(align[ai] + dx2, align[aj] + dy2, Math.max(Math.abs(dx2), Math.abs(dy2)) !== 1);
      }
    }

    function drawFormat(mask) {
      var d = (ecl.fmt << 3) | mask, rem = d;
      for (var i2 = 0; i2 < 10; i2++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      var fb = ((d << 10) | rem) ^ 0x5412;
      var bit = function (i3) { return ((fb >>> i3) & 1) !== 0; };
      for (var a = 0; a <= 5; a++) setF(8, a, bit(a));
      setF(8, 7, bit(6)); setF(8, 8, bit(7)); setF(7, 8, bit(8));
      for (var a2 = 9; a2 < 15; a2++) setF(14 - a2, 8, bit(a2));
      for (var a3 = 0; a3 < 8; a3++) setF(size - 1 - a3, 8, bit(a3));
      for (var a4 = 8; a4 < 15; a4++) setF(8, size - 15 + a4, bit(a4));
      setF(8, size - 8, true);
    }
    drawFormat(0);

    if (ver >= 7) {
      var rv = ver;
      for (var q = 0; q < 12; q++) rv = (rv << 1) ^ ((rv >>> 11) * 0x1f25);
      var vb = (ver << 12) | rv;
      for (var q2 = 0; q2 < 18; q2++) {
        var bt = ((vb >>> q2) & 1) !== 0;
        var aa = size - 11 + q2 % 3, bb2 = Math.floor(q2 / 3);
        setF(aa, bb2, bt); setF(bb2, aa, bt);
      }
    }

    // 数据码字 Z 形填充
    var bi = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var jj = 0; jj < 2; jj++) {
          var x = right - jj;
          var up = ((right + 1) & 2) === 0;
          var yy2 = up ? size - 1 - vert : vert;
          if (!fn[yy2][x] && bi < final.length * 8) {
            mod[yy2][x] = ((final[bi >>> 3] >>> (7 - (bi & 7))) & 1) !== 0;
            bi++;
          }
        }
      }
    }

    function maskFn(m, x3, y3) {
      switch (m) {
        case 0: return (x3 + y3) % 2 === 0;
        case 1: return y3 % 2 === 0;
        case 2: return x3 % 3 === 0;
        case 3: return (x3 + y3) % 3 === 0;
        case 4: return (Math.floor(x3 / 3) + Math.floor(y3 / 2)) % 2 === 0;
        case 5: return (x3 * y3) % 2 + (x3 * y3) % 3 === 0;
        case 6: return ((x3 * y3) % 2 + (x3 * y3) % 3) % 2 === 0;
        default: return ((x3 + y3) % 2 + (x3 * y3) % 3) % 2 === 0;
      }
    }
    function applyMask(m) {
      for (var y4 = 0; y4 < size; y4++) for (var x4 = 0; x4 < size; x4++) {
        if (!fn[y4][x4] && maskFn(m, x4, y4)) mod[y4][x4] = !mod[y4][x4];
      }
    }
    function penalty() {
      var p = 0, dark = 0;
      function runs(get) {
        for (var a5 = 0; a5 < size; a5++) {
          var run = 1;
          for (var b5 = 1; b5 < size; b5++) {
            if (get(a5, b5) === get(a5, b5 - 1)) { run++; if (run === 5) p += 3; else if (run > 5) p++; }
            else run = 1;
          }
          // 类定位图形 1011101 前后留白
          for (var c5 = 0; c5 + 10 < size; c5++) {
            var s = '';
            for (var d5 = 0; d5 < 11; d5++) s += get(a5, c5 + d5) ? '1' : '0';
            if (s === '10111010000' || s === '00001011101') p += 40;
          }
        }
      }
      runs(function (r, c6) { return mod[r][c6]; });
      runs(function (r, c6) { return mod[c6][r]; });
      for (var y5 = 0; y5 < size - 1; y5++) for (var x5 = 0; x5 < size - 1; x5++) {
        var cc = mod[y5][x5];
        if (cc === mod[y5][x5 + 1] && cc === mod[y5 + 1][x5] && cc === mod[y5 + 1][x5 + 1]) p += 3;
      }
      for (var y6 = 0; y6 < size; y6++) for (var x6 = 0; x6 < size; x6++) if (mod[y6][x6]) dark++;
      var total = size * size;
      p += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
      return p;
    }

    var bestMask = 0, bestP = Infinity;
    for (var m2 = 0; m2 < 8; m2++) {
      applyMask(m2); drawFormat(m2);
      var pv = penalty();
      if (pv < bestP) { bestP = pv; bestMask = m2; }
      applyMask(m2);
    }
    applyMask(bestMask); drawFormat(bestMask);
    return { size: size, version: ver, modules: mod };
  }

  function qrSvg(text, opts) {
    opts = opts || {};
    var qr = encode(String(text), opts.ecl || 'M');
    var border = opts.border == null ? 4 : opts.border;
    var dim = qr.size + border * 2;
    var d = '';
    for (var y = 0; y < qr.size; y++) {
      for (var x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) d += 'M' + (x + border) + ',' + (y + border) + 'h1v1h-1z';
      }
    }
    var fg = opts.color || '#0B1F1A';
    var bg = opts.background || '#FFFFFF';
    var px = opts.size ? ' width="' + Number(opts.size) + '" height="' + Number(opts.size) + '"' : '';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim + '"' + px +
      ' shape-rendering="crispEdges" role="img" aria-label="二维码"><rect width="100%" height="100%" fill="' + bg +
      '"/><path d="' + d + '" fill="' + fg + '"/></svg>';
  }

  global.ElderLink = global.ElderLink || {};
  global.ElderLink.qrSvg = qrSvg;
  global.ElderLink.qrEncode = encode;
})(typeof window !== 'undefined' ? window : globalThis);
