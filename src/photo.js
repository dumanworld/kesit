'use strict';
// Fotoğraf: biçim, kalite aşamaları, çıktı boyutu ve EXIF (saf mantık, Node'da sınanır) + tuvalle kodlama (tarayıcı).
// ffmpeg kullanılmaz: fotoğrafı arayüz (WebView2) açar, çizer ve kodlar.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./geometry'));
  else root.KesitPhoto = factory(root.KesitGeometry);
})(typeof self !== 'undefined' ? self : this, function (G) {
  const FORMAT = { '.jpg': 'jpg', '.jpeg': 'jpg', '.jfif': 'jpg', '.png': 'png', '.webp': 'webp', '.bmp': 'bmp', '.avif': 'avif' };
  // WebP ve BMP yalnız "uzantısını değiştir" ile istenirse yazılır (encode'da format); kaydetme ve küçültme hep JPG ya da PNG verir
  const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', bmp: 'image/bmp' };
  const isPhoto = (ext) => !!FORMAT[String(ext).toLowerCase()];
  const isHeic = (ext) => /^\.(heic|heif)$/i.test(ext);

  // Kalite aşamaları videodakiyle aynı adlar ve aynı yaklaşık hedefler. Önce kalite: her aşamanın bir aralığı var,
  // boyut hedefine o aralığın içinde yaklaşılır. Ölçüm: 6 fotoğraf, 2000×1500, kaynak JPG %95, Chromium kodlayıcısı.
  // Kalan boyut / SSIM: JPG 90 → %76/0,983 · 88 → %62/0,979 · 78 → %43/0,968 · 40 → %21/0,940.
  // orig: kırpma, çizim ya da küçültme için yeniden kodlanırken görünür kayıp olmasın, dosya da boşuna şişmesin.
  const LEVELS = {
    orig: { ratio: 1, jpg: [90, 95], webp: [92, 97] },
    high: { ratio: 0.8, jpg: [88, 92] },
    medium: { ratio: 0.6, jpg: [80, 88] },
    low: { ratio: 0.4, jpg: [70, 80] },
    vlow: { ratio: 0.2, jpg: [45, 62] }
  };

  // Hangi biçimde kaydedilecek? JPG ya da PNG. Saydam olan PNG kalır (JPG saydamlık taşımaz);
  // PNG ve BMP kalite düşürülünce JPG olur; WebP ve AVIF her zaman JPG olur.
  function outFormat(src, level, alpha) {
    if (src === 'jpg') return 'jpg';
    if (alpha) return 'png';
    return level === 'orig' && (src === 'png' || src === 'bmp') ? 'png' : 'jpg';
  }
  const canKeep = (src) => src === 'jpg' || src === 'png'; // orijinal dosya olduğu gibi çıktı olabilir mi

  // Kırpma (piksel) ve çıktı boyutu. scale: yüzde (75, 50, 25; 0 = orijinal)
  function dims(info, crop, scale) {
    const c = crop ? G.cropPixels(crop, info) : { x: 0, y: 0, w: info.width, h: info.height };
    const k = scale ? scale / 100 : 1;
    return { c, w: Math.max(1, Math.round(c.w * k)), h: Math.max(1, Math.round(c.h * k)) };
  }

  // [lo, hi] içinde hedefe sığan en yüksek kaliteyi arar. encode(q) → { size }. Hedefe sığmıyorsa lo'da kalır.
  async function pickQuality([lo, hi], target, encode) {
    const top = await encode(hi);
    if (top.size <= target) return top;
    let best = await encode(lo);
    if (best.size >= target) return best;
    let a = lo, b = hi;
    for (let i = 0; i < 3 && b - a > 1; i++) {
      const q = Math.round((a + b) / 2);
      const r = await encode(q);
      if (r.size <= target) { best = r; a = q; } else b = q;
    }
    return best;
  }

  // ---- EXIF: çekim tarihi, konum, makine bilgisi yeniden kodlanan JPG'de de kalsın ----
  // Dönüş: APP1 bölümünün tamamı (işaret ve uzunluk dahil) ya da null
  function readExif(u8) {
    if (u8[0] !== 0xff || u8[1] !== 0xd8) return null;
    let i = 2;
    while (i + 4 <= u8.length && u8[i] === 0xff) {
      const m = u8[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xda || m === 0xd9) return null;
      const end = i + 2 + ((u8[i + 2] << 8) | u8[i + 3]);
      if (m === 0xe1 && end <= u8.length && String.fromCharCode(...u8.subarray(i + 4, i + 10)) === 'Exif\0\0') return u8.slice(i, end);
      i = end;
    }
    return null;
  }
  // Görüntü artık düz durduğu için yön 1 yapılır, boyut yenilenir, eski küçük resim bağı koparılır.
  function fixExif(seg, w, h) {
    try {
      const out = seg.slice();
      const d = new DataView(out.buffer, out.byteOffset + 10, out.length - 10); // 4 işaret + 6 "Exif\0\0"
      const le = d.getUint16(0) === 0x4949;
      const walk = (off, fn) => {
        const n = d.getUint16(off, le);
        for (let i = 0; i < n; i++) { const e = off + 2 + i * 12; fn(d.getUint16(e, le), e); }
        return off + 2 + n * 12;
      };
      const put = (e, val) => { if (d.getUint16(e + 2, le) === 3) d.setUint16(e + 8, val, le); else d.setUint32(e + 8, val, le); };
      let sub = 0;
      const next = walk(d.getUint32(4, le), (tag, e) => {
        if (tag === 0x0112) put(e, 1);
        else if (tag === 0x8769) sub = d.getUint32(e + 8, le);
      });
      d.setUint32(next, 0, le);
      if (sub) walk(sub, (tag, e) => { if (tag === 0xa002) put(e, w); else if (tag === 0xa003) put(e, h); });
      return out;
    } catch (_) { return null; } // bozuk EXIF taşınmaz
  }
  function insertExif(jpg, seg) {
    const at = jpg[2] === 0xff && jpg[3] === 0xe0 ? 4 + ((jpg[4] << 8) | jpg[5]) : 2; // JFIF bölümünden sonra
    const out = new Uint8Array(jpg.length + seg.length);
    out.set(jpg.subarray(0, at)); out.set(seg, at); out.set(jpg.subarray(at), at + seg.length);
    return out;
  }

  // Hareketli PNG, WebP ya da AVIF: tuval yalnız ilk kareyi görür, yeniden kodlanırsa hareket kaybolur
  function isAnimated(u8) {
    const tag = (i) => String.fromCharCode(...u8.subarray(i, i + 4));
    if (tag(0) === 'RIFF' && tag(8) === 'WEBP') return tag(12) === 'VP8X' && !!(u8[20] & 2);
    if (tag(4) === 'ftyp') return tag(8) === 'avis';
    if (tag(1).slice(0, 3) !== 'PNG') return false;
    for (let i = 8; i + 8 <= u8.length;) {
      const t = tag(i + 4);
      if (t === 'acTL') return true;
      if (t === 'IDAT') return false;
      i += 12 + (((u8[i] << 24) | (u8[i + 1] << 16) | (u8[i + 2] << 8) | u8[i + 3]) >>> 0);
    }
    return false;
  }

  // 24 bit BMP (tarayıcı BMP yazamaz). rgba: tuvaldeki pikseller, saydamlık önceden beyaza oturtulmuş olmalı
  function bmpBytes(rgba, w, h) {
    const row = (w * 3 + 3) & ~3, out = new Uint8Array(54 + row * h), d = new DataView(out.buffer);
    out[0] = 0x42; out[1] = 0x4d;
    d.setUint32(2, out.length, true); d.setUint32(10, 54, true); d.setUint32(14, 40, true);
    d.setInt32(18, w, true); d.setInt32(22, h, true); d.setUint16(26, 1, true); d.setUint16(28, 24, true);
    d.setUint32(34, row * h, true);
    for (let y = 0; y < h; y++) { // satırlar alttan yukarı, renkler BGR
      let s = y * w * 4, t = 54 + (h - 1 - y) * row;
      for (let x = 0; x < w; x++, s += 4, t += 3) { out[t] = rgba[s + 2]; out[t + 1] = rgba[s + 1]; out[t + 2] = rgba[s]; }
    }
    return out;
  }

  // ---- Tuvalle kodlama (yalnız tarayıcı) ----
  const toBlob = (cv, fmt, q) => new Promise((res, rej) => cv.toBlob((b) => {
    if (b && b.type === MIME[fmt]) res(b); else rej(new Error('Fotoğraf bu biçimde kaydedilemedi.'));
  }, MIME[fmt], q ? q / 100 : undefined));

  function hasAlpha(ctx, w, h) {
    for (let y = 0; y < h; y += 256) {
      const px = ctx.getImageData(0, y, w, Math.min(256, h - y)).data;
      for (let i = 3; i < px.length; i += 4) if (px[i] < 255) return true;
    }
    return false;
  }

  // o: { img, blob (kaynak dosya), src (biçim), ext, info, crop, scale, level, draw(ctx) | null, format (zorla), stop() }
  // Döner: { blob, ext, format, w, h, kept } — kept: yeniden kodlamak küçültmüyor, orijinal dosya olduğu gibi
  async function encode(o) {
    const { c, w, h } = dims(o.info, o.crop, o.scale);
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    if (!ctx) throw new Error('Fotoğraf çok büyük, açılamadı.');
    ctx.imageSmoothingQuality = 'high';
    ctx.setTransform(w / c.w, 0, 0, h / c.h, (-c.x * w) / c.w, (-c.y * h) / c.h);
    ctx.drawImage(o.img, 0, 0, o.info.width, o.info.height);
    if (o.draw) o.draw(ctx);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const format = o.format || outFormat(o.src, o.level, o.src !== 'jpg' && hasAlpha(ctx, w, h));
    if (format === 'bmp' || (format === 'jpg' && o.src !== 'jpg')) { // JPG ve BMP saydamlık taşımaz: siyah yerine beyaz zemin
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    }
    let blob;
    if (format === 'png') blob = await toBlob(cv, 'png');
    else if (format === 'bmp') blob = new Blob([bmpBytes(ctx.getImageData(0, 0, w, h).data, w, h)], { type: MIME.bmp });
    else {
      const L = LEVELS[o.level] || LEVELS.orig;
      const target = o.blob.size * ((w * h) / (o.info.width * o.info.height)) * L.ratio;
      blob = await pickQuality(L[format], target, (q) => {
        if (o.stop && o.stop()) throw new Error('eski');
        return toBlob(cv, format, q);
      });
    }
    const touched = o.crop || o.scale || o.draw;
    if (!touched && !o.format && canKeep(o.src) && blob.size >= o.blob.size * 0.98) return { blob: o.blob, ext: o.ext, format: o.src, w, h, kept: true };
    if (format === 'jpg' && o.src === 'jpg') {
      const seg = readExif(new Uint8Array(await o.blob.arrayBuffer()));
      const fixed = seg && fixExif(seg, w, h);
      if (fixed) blob = new Blob([insertExif(new Uint8Array(await blob.arrayBuffer()), fixed)], { type: MIME.jpg });
    }
    return { blob, ext: format === o.src ? o.ext : `.${format}`, format, w, h, kept: false };
  }

  return { FORMAT, MIME, LEVELS, isPhoto, isHeic, outFormat, canKeep, dims, pickQuality, readExif, fixExif, insertExif, isAnimated, bmpBytes, encode };
});
