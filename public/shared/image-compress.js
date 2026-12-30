/*
 * public/shared/image-compress.js
 * 纯前端 Canvas 重绘：
 *  - 只把像素画到新画布再导出 JPEG，原文件中的 EXIF / GPS / 设备型号等元数据全部丢弃；
 *  - 尊重拍摄方向（createImageBitmap imageOrientation:'from-image'，或浏览器默认按 EXIF 摆正）；
 *  - 等比缩放至最长边 <= 1600px，导出 image/jpeg。
 * 返回 { blob, base64, width, height, bytes, originalBytes, mime }。
 */
(function (global) {
  'use strict';

  var MAX_EDGE = 1600;

  function loadBitmap(file) {
    if (global.createImageBitmap) {
      return global.createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () {
        return loadViaImg(file);
      });
    }
    return loadViaImg(file);
  }

  function loadViaImg(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight, revoke: function () { URL.revokeObjectURL(url); } }); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('图片读取失败，请换一张照片。')); };
      img.src = url;
    });
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var s = String(reader.result || '');
        resolve(s.slice(s.indexOf(',') + 1));
      };
      reader.onerror = function () { reject(new Error('图片编码失败。')); };
      reader.readAsDataURL(blob);
    });
  }

  function canvasToBlob(canvas, quality) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (b) { b ? resolve(b) : reject(new Error('图片压缩失败。')); }, 'image/jpeg', quality);
      } else {
        try {
          var data = canvas.toDataURL('image/jpeg', quality);
          var bin = atob(data.split(',')[1]);
          var arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          resolve(new Blob([arr], { type: 'image/jpeg' }));
        } catch (e) { reject(e); }
      }
    });
  }

  /**
   * @param {File|Blob} file
   * @param {{maxEdge?:number, quality?:number, maxBytes?:number}} [opts]
   */
  function compressImage(file, opts) {
    opts = opts || {};
    var maxEdge = opts.maxEdge || MAX_EDGE;
    var quality = opts.quality || 0.82;
    var maxBytes = opts.maxBytes || 3.2 * 1024 * 1024; // 低于服务端 5MB（Base64 膨胀 4/3）
    if (!file || !/^image\//.test(file.type || 'image/')) return Promise.reject(new Error('请选择一张照片。'));

    return loadBitmap(file).then(function (bmp) {
      var source = bmp.source || bmp;
      var w = bmp.width, h = bmp.height;
      if (!w || !h) throw new Error('图片尺寸异常。');
      var scale = Math.min(1, maxEdge / Math.max(w, h));
      var tw = Math.max(1, Math.round(w * scale));
      var th = Math.max(1, Math.round(h * scale));
      var canvas = document.createElement('canvas');
      canvas.width = tw;
      canvas.height = th;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; // PNG 透明底转 JPEG 时避免黑底
      ctx.fillRect(0, 0, tw, th);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, tw, th);
      if (bmp.close) bmp.close();
      if (bmp.revoke) bmp.revoke();

      function attempt(q) {
        return canvasToBlob(canvas, q).then(function (blob) {
          if (blob.size > maxBytes && q > 0.5) return attempt(q - 0.12);
          return blob;
        });
      }
      return attempt(quality).then(function (blob) {
        return blobToBase64(blob).then(function (base64) {
          return { blob: blob, base64: base64, width: tw, height: th, bytes: blob.size, originalBytes: file.size || 0, mime: 'image/jpeg' };
        });
      });
    });
  }

  global.ElderLink = global.ElderLink || {};
  global.ElderLink.compressImage = compressImage;
})(window);
