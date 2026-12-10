'use strict';
// Kesit — ffmpeg komutlarını kuran saf mantık (bilgi okuma, kesim planı, filtreler, hata metinleri).
// Hem Tauri ön yüzünde (tarayıcı) hem Node testlerinde çalışır; süreç başlatmaz.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('path'), require('./geometry'));
  else root.KesitCore = factory(root.KesitPath, root.KesitGeometry);
})(typeof self !== 'undefined' ? self : this, function (path, G) {
  const { videoFilter, videoChain, TONEMAP } = G;

  function normRot(deg) {
    let r = Math.round(deg / 90) * 90;
    r = ((r % 360) + 360) % 360;
    return r;
  }

  // `ffmpeg -hide_banner -i dosya` çıktısını çözümler.
  function parseProbe(text) {
    const info = {
      duration: 0, width: 0, height: 0, codedWidth: 0, codedHeight: 0,
      rotation: 0, fps: 30, sar: 1, hdr: false, hasVideo: false, hasAudio: false,
      videoCodec: '', videoProfile: '', pixFmt: '', audioCodec: '', format: '', start: 0
    };
    const fm = text.match(/Input #0, ([^,\s]+)/);
    if (fm) info.format = fm[1];
    const d = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (d) info.duration = (+d[1]) * 3600 + (+d[2]) * 60 + parseFloat(d[3]);
    const st = text.match(/Duration:.*?start:\s*(-?\d+(?:\.\d+)?)/);
    if (st) info.start = parseFloat(st[1]);

    const lines = text.split(/\r?\n/);
    let vIdx = -1;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      let m;
      if (!info.hasVideo && (m = l.match(/Stream #\d+:\d+.*?: Video: ([^\s,]+)(.*)$/))) {
        if (/\(attached pic\)/.test(l)) continue; // kapak resmi
        info.hasVideo = true;
        info.videoCodec = m[1];
        const rest = m[2];
        const pm = rest.match(/^\s*\(([^)]+)\)/);
        if (pm) info.videoProfile = pm[1];
        const parts = rest.split(', ');
        if (parts[1]) info.pixFmt = parts[1].split('(')[0].trim();
        const s = rest.match(/\b(\d{2,5})x(\d{2,5})\b/);
        if (s) { info.codedWidth = +s[1]; info.codedHeight = +s[2]; }
        const f = rest.match(/(\d+(?:\.\d+)?)\s*fps/) || rest.match(/(\d+(?:\.\d+)?)\s*tbr/);
        if (f) {
          const v = parseFloat(f[1]);
          if (v >= 1 && v <= 240) info.fps = v;
        }
        const sar = rest.match(/SAR (\d+):(\d+)/);
        if (sar && +sar[1] > 0 && +sar[2] > 0) info.sar = (+sar[1]) / (+sar[2]);
        info.hdr = /arib-std-b67|smpte2084/.test(rest);
        vIdx = i;
      } else if (!info.hasAudio && (m = l.match(/Stream #\d+:\d+.*?: Audio: ([^\s,]+)/))) {
        info.hasAudio = true;
        info.audioCodec = m[1];
      }
    }

    if (vIdx >= 0) {
      for (let i = vIdx + 1; i < lines.length; i++) {
        if (/^\s*Stream #/.test(lines[i])) break;
        let m = lines[i].match(/rotation of (-?\d+(?:\.\d+)?) degrees/);
        if (m) { info.rotation = normRot(-parseFloat(m[1])); break; }
        m = lines[i].match(/^\s*rotate\s*:\s*(-?\d+(?:\.\d+)?)/);
        if (m) info.rotation = normRot(parseFloat(m[1]));
      }
    }

    const swap = info.rotation === 90 || info.rotation === 270;
    // ffmpeg varsayılan olarak döndürmeyi uygular; filtreler döndürülmüş kareyi görür.
    info.width = swap ? info.codedHeight : info.codedWidth;
    info.height = swap ? info.codedWidth : info.codedHeight;
    return info;
  }

  const fmt = (n) => (Math.max(0, n)).toFixed(3);

  const MOV_LIKE = new Set(['.mp4', '.mov', '.m4v', '.3gp']);

  // Kalite (sıkıştırma): yüksek = görünür kayıp yok; orta ve düşük dosyayı belirgin küçültür.
  // cq: NVIDIA kodlayıcıda (NVENC) aynı görüntü kalitesini ve dosya boyutunu veren karşılık (RTX 5070'te SSIM ile ölçüldü).
  // hq: HEVC 10 bit için cq. Orijinal boyutta Orta 36 ≈ VMAF 91,6, Düşük 39 ≈ VMAF 86 (34/37'ye göre ~%20 küçük).
  // hqs: küçültmede (720p vb.) 34/37: orada görüntü zaten yumuşuyor, 37 ile Düşük VMAF 86,6.
  const COMPRESS = { high: { crf: 18, cq: 25, ab: '192k' }, medium: { crf: 23, cq: 30, hq: 36, hqs: 34, ab: '160k' }, low: { crf: 28, cq: 35, hq: 39, hqs: 37, ab: '96k' } };
  // encoder: 'x264' (işlemci, her yerde çalışır) | 'nvenc' (NVIDIA ekran kartı, ölçümde yaklaşık 1,5 kat hızlı)
  // scaled: küçültme varsa p4 (p1 orada hızlandırmıyor, dosyayı büyütüyor); orijinal boyutta p1 (ölçümde 20x → 34x, boyut ve kalite aynı).
  // Orta ve Düşük, NVIDIA kartta 10 bit H.265 (HEVC) p1 ile kodlanır. Kaan'ın bilgisayarında VMAF ile ölçüldü (54 dk video,
  // Orta): H.264 1379 MB → HEVC 10 bit 793 MB, görüntü farkı gözle seçilmiyor, hız aynı. AQ/ileri bakış/yavaş ön ayarlar
  // dosyayı büyütüp kaydı yavaşlattı; kullanılmıyor. HEVC yalnız mp4/mov/mkv'ye yazılır, öbürlerinde H.264 kalır.
  const HEVC_OUT = new Set(['.mp4', '.mov', '.mkv']);
  const useHevc = (compress, encoder, output) => encoder === 'nvenc' && !!compress && compress !== 'high' &&
    HEVC_OUT.has(path.extname(output || '.mp4').toLowerCase());
  // ---- Kalite aşamaları (tek satır: Orijinal / Yüksek / Orta / Düşük / Çok düşük) ----
  // Önce kalite: her aşamanın bir H.265 cq aralığı var. Kesit 3 kısa örnekle boyutu ölçer ve cq'yu aşamanın
  // yaklaşık hedefine (kaynağın ~%80/60/40/20'si) doğru kaydırır; aralığın dışına çıkmaz. Şişkin videoda hedefin
  // altında kalır (kalite düşmez), zaten sıkıştırılmış videoda hedefe varamaz (görüntü bozulmaz, daha az küçülür).
  // Aralıklar Kaan'ın bilgisayarında 6 videoda VMAF ile ölçüldü (2026-12-08). Normal videoda kalan boyut / VMAF:
  // Yüksek ~%77/97, Orta ~%59/95, Düşük ~%39/92, Çok düşük ~%23/80; şişkin telefon videosu %38→%12 (VMAF 99→94).
  // Çözünürlük kendiliğinden düşürülmez: aynı boyutta çoğu videoda 2–32 VMAF puanı daha kötüydü (elle seçilebilir).
  // ab: ses bit hızı. cq: H.265 10 bit (NVENC). H.264 NVENC'te aynı kalite için cq − 2; x264'te crf = cq − 11 (ölçülmedi).
  const LEVELS = {
    high: { ratio: 0.8, lo: 26, hi: 32, start: 29, ab: '192k' },
    medium: { ratio: 0.6, lo: 29, hi: 35, start: 32, ab: '160k' },
    low: { ratio: 0.4, lo: 32, hi: 38, start: 35, ab: '128k' },
    vlow: { ratio: 0.2, lo: 35, hi: 42, start: 38, ab: '96k' }
  };
  const CQ_STEP = 0.111; // cq bir artınca boyut ~%11 küçülür (medyan; H.265 −%11,1, H.264 −%11,5)
  // Ölçülen boyuttan (start cq'da) hedefe varmak için cq
  function levelCq(level, measuredBytes, targetBytes) {
    const L = LEVELS[level];
    if (!L) return 0;
    if (!(measuredBytes > 0) || !(targetBytes > 0)) return L.start;
    const d = Math.round(Math.log(measuredBytes / targetBytes) / -Math.log(1 - CQ_STEP));
    return Math.max(L.lo, Math.min(L.hi, L.start + d));
  }
  function levelArgs(withAudio, hdr, encoder, output, scaled, level, cq) {
    const L = LEVELS[level];
    const hevc = encoder === 'nvenc' && HEVC_OUT.has(path.extname(output || '.mp4').toLowerCase());
    const a = hevc
      ? ['-c:v', 'hevc_nvenc', '-tag:v', 'hvc1', '-preset', 'p1', '-rc', 'vbr', '-cq', String(cq), '-b:v', '0', '-pix_fmt', 'p010le']
      : encoder === 'nvenc'
        ? ['-c:v', 'h264_nvenc', '-preset', scaled ? 'p4' : 'p1', '-rc', 'vbr', '-cq', String(cq - 2), '-b:v', '0', '-pix_fmt', 'yuv420p']
        : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(Math.max(16, cq - 11)), '-pix_fmt', 'yuv420p'];
    if (hdr) a.push('-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709');
    if (withAudio) a.push('-c:a', 'aac', '-b:a', L.ab); else a.push('-an');
    a.push('-movflags', '+faststart');
    return a;
  }

  function encodeArgs(withAudio, hdr, compress, encoder, scaled, output, small = scaled, target = null, lv = null) {
    const c = COMPRESS[compress] || COMPRESS.high;
    if (lv && LEVELS[lv.level]) return levelArgs(withAudio, hdr, encoder, output, scaled, lv.level, lv.cq || LEVELS[lv.level].start);
    if (target) return targetArgs(withAudio, hdr, encoder, output, target);
    const a = useHevc(compress, encoder, output)
      ? ['-c:v', 'hevc_nvenc', '-tag:v', 'hvc1', '-preset', 'p1', '-rc', 'vbr', '-cq', String(small ? c.hqs : c.hq), '-b:v', '0', '-pix_fmt', 'p010le']
      : encoder === 'nvenc'
        ? ['-c:v', 'h264_nvenc', '-preset', scaled ? 'p4' : 'p1', '-rc', 'vbr', '-cq', String(c.cq), '-b:v', '0', '-pix_fmt', 'yuv420p']
        : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(c.crf), '-pix_fmt', 'yuv420p'];
    if (hdr) a.push('-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709');
    if (withAudio) a.push('-c:a', 'aac', '-b:a', c.ab); else a.push('-an');
    a.push('-movflags', '+faststart');
    return a;
  }

  // ---- Hedef boyuta küçültme (sağ tık: %25 / %50 / %75 küçült) ----
  // Kalite yerine bit hızı verilir: hedef bayt / süre. Bit hızı o çözünürlük için çok düşükse
  // (piksel başına bit az: görüntü bloklanır) video kademeli küçültülür. Boyut ±%10 tutar;
  // tutmazsa bridge.shrinkVideo bit hızını düzeltip bir kez daha kodlar.
  // En az 480p: daha küçüğe inmek, zaten sıkıştırılmış videoda bitleri korumaktan daha çok bozuyor
  // (0,5 Mb/sn 720p videoda %25 küçültme: 360p VMAF 63, 720p 72).
  const SHORT_SIDES = [2160, 1440, 1080, 720, 540, 480];
  function targetPlan(info, targetBytes, { encoder = 'nvenc', withAudio = info.hasAudio, width, height, duration, resize: fixed = 0 } = {}) {
    const D = duration || info.duration || 1; // width/height/duration: kırpma ve kesimden sonraki çıktı
    const total = (targetBytes * 8) / D / 1000 * 0.97; // kbps; %3 kap payı
    const ak = !withAudio ? 0 : total > 1500 ? 128 : total > 600 ? 96 : 64;
    const vk = Math.max(80, Math.round(total - ak));
    const minBpp = encoder === 'nvenc' ? 0.035 : 0.06; // HEVC 10 bit daha az bitle idare eder
    const w = width || info.width || 1280, h = height || info.height || 720, fps = Math.min(info.fps || 30, 60);
    const short = Math.min(w, h);
    const bpp = (side) => (vk * 1000) / (w * h * (side / short) ** 2 * fps);
    let resize = 0;
    if (fixed) resize = fixed < short ? fixed : 0; // elle seçilen çözünürlük korunur
    else if (bpp(short) < minBpp) {
      resize = SHORT_SIDES.find((side) => side < short && bpp(side) >= minBpp) || 480;
      if (resize >= short) resize = 0;
    }
    // lowQuality: en küçük boyutta bile bit az; görüntü bozulabilir (arayüz uyarır)
    return { resize, target: { v: vk, a: ak }, lowQuality: bpp(resize || short) < minBpp };
  }
  function targetArgs(withAudio, hdr, encoder, output, t) {
    const rate = ['-b:v', `${t.v}k`, '-maxrate', `${Math.round(t.v * 1.5)}k`, '-bufsize', `${t.v * 2}k`];
    const hevc = encoder === 'nvenc' && HEVC_OUT.has(path.extname(output || '.mp4').toLowerCase());
    const a = hevc
      ? ['-c:v', 'hevc_nvenc', '-tag:v', 'hvc1', '-preset', 'p4', '-rc', 'vbr', ...rate, '-pix_fmt', 'p010le']
      : encoder === 'nvenc'
        ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', ...rate, '-pix_fmt', 'yuv420p']
        : ['-c:v', 'libx264', '-preset', 'veryfast', ...rate, '-pix_fmt', 'yuv420p'];
    if (hdr) a.push('-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709');
    if (withAudio) a.push('-c:a', 'aac', '-b:a', `${t.a || 96}k`); else a.push('-an');
    a.push('-movflags', '+faststart');
    return a;
  }

  const lvOf = (opts) => (opts.level && LEVELS[opts.level] ? { level: opts.level, cq: opts.cq } : null);

  const PROGRESS = ['-progress', 'pipe:1', '-nostats'];

  // Hassas kayıt yerine akış kopyalamaya geçmek güvenli mi: hedef kap bu kodekleri sorunsuz taşıyabilmeli.
  const COPY_SAFE_FORMAT = new Set(['mov', 'matroska']);
  const COPY_SAFE_OUT = new Set(['.mp4', '.mov', '.m4v', '.mkv']);
  function canCopyTo(info, withAudio, outExt) {
    return COPY_SAFE_FORMAT.has(info.format) && COPY_SAFE_OUT.has(outExt) &&
      /^(h264|hevc)$/.test(info.videoCodec) && (!withAudio || /^(aac|mp3)$/.test(info.audioCodec));
  }

  // ---- Akıllı kesim ----
  // Görüntüye dokunulmuyorsa (kırpma, küçültme, kalite, çizim, HDR yok) yalnız kesim noktasından sonraki ilk anahtar
  // kareye kadar olan kısa bölüm kodlanır; anahtar kareden anahtar kareye olan gövde olduğu gibi kopyalanır.
  // Kesim yine kare doğruluğunda olur, gövde kayıpsız kalır ve uzun videolarda kayıt birkaç kat hızlanır.
  // ---- Hız (kayıtta uygulanır, önizlemede değil) ----
  // Görüntü setpts ile, ses atempo ile (perde değişmez). atempo'lar 0,5–2 aralığında zincirlenir.
  // Kare hızı kaynağınki kalır (-fps_mode cfr): hızlıda kareler atlanır, yavaşta tekrarlanır.
  const speedOf = (opts) => (opts && opts.speed > 0 && Math.abs(opts.speed - 1) > 1e-3 ? +opts.speed : 1);
  function atempoChain(s) {
    const f = [];
    while (s > 2 + 1e-9) { f.push(2); s /= 2; }
    while (s < 0.5 - 1e-9) { f.push(0.5); s /= 0.5; }
    f.push(+s.toFixed(6));
    return f.map((x) => `atempo=${x}`).join(',');
  }
  const SMART_PROFILES = { High: 'high', Main: 'main', 'Constrained Baseline': 'baseline', Baseline: 'baseline' };
  function smartCutEligible(opts) {
    const { info } = opts;
    if (!info || info.videoCodec !== 'h264' || !SMART_PROFILES[info.videoProfile]) return false;
    if (!/^yuvj?420p$/.test(info.pixFmt) || info.hdr || !COPY_SAFE_FORMAT.has(info.format)) return false;
    if (!MOV_LIKE.has(path.extname(opts.output || '').toLowerCase())) return false;
    if (info.rotation && !opts.canRotate) return false; // döndürme etiketini yazmak için ffmpeg 7+ (-display_rotation) gerekir
    if (opts.quality === 'fast' || opts.crop || opts.resize || opts.overlay || opts.target || opts.level || speedOf(opts) !== 1 || (opts.compress && opts.compress !== 'high')) return false;
    return !videoFilter(opts).vf;
  }
  // Video paketlerinin listesi (zaman ve anahtar kare bilgisi); ffprobe olmadan.
  const packetArgs = (input) => ['-hide_banner', '-loglevel', 'error', '-i', input, '-map', '0:v:0', '-c', 'copy', '-f', 'framecrc', '-'];
  // Yalnız gerçek IDR kareleri (NAL türü 5) geçer. "Anahtar kare" işaretli her paket IDR değildir (intra-refresh,
  // kurtarma noktaları); gövde yalnız IDR'den kopyalanabilir.
  const idrArgs = (input) => ['-hide_banner', '-loglevel', 'error', '-i', input, '-map', '0:v:0', '-c', 'copy', '-bsf:v', 'filter_units=pass_types=5', '-f', 'framecrc', '-'];
  // packets.key'i yalnız IDR olan paketlerle sınırlar (idr: parsePackets(idrArgs çıktısı)); ham zamanlarla eşlenir.
  function markIdr(packets, idr) {
    if (!packets || !idr) return null;
    const set = new Set(idr.pts.map((t) => Math.round((t + idr.p0) * 1e4)));
    return { ...packets, rawKey: packets.key, key: packets.key.map((k, i) => k && set.has(Math.round((packets.pts[i] + packets.p0) * 1e4))) };
  }
  // framecrc çıktısı → { pts: [saniye, kod çözme sırasıyla, ilk kare 0], key: [anahtar kare mi] }
  function parsePackets(text) {
    const tb = text.match(/#tb 0: (\d+)\/(\d+)/);
    if (!tb) return null;
    const unit = (+tb[1]) / (+tb[2]);
    const pts = [], key = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line || line[0] === '#') continue;
      const f = line.split(',');
      if (f.length < 6) continue;
      pts.push((+f[2]) * unit);
      key.push(!/F=0x/.test(line)); // framecrc yalnız anahtar olmayan paketlere F=0x… yazar
    }
    if (!pts.length) return null;
    let p0 = Infinity; for (const t of pts) if (t < p0) p0 = t; // Math.min(...) uzun videoda yığını taşırır
    return { pts: pts.map((t) => t - p0), key, p0 };
  }
  const fmt6 = (n) => (Math.max(0, n)).toFixed(6);
  // Açık GOP: anahtar kareden sonra çözülüp ondan önce gösterilen kare varsa, o kare bir önceki GOP'a dayanır;
  // gövde anahtar kareden kopyalanınca bu kareler bozulur. Böyle videolarda akıllı kesim kullanılmaz.
  function openGop(packets) {
    const { pts } = packets;
    const key = packets.rawKey || packets.key; // IDR süzmesinden önceki işaretler
    let k = -1;
    for (let i = 0; i < pts.length; i++) {
      if (key[i]) { k = pts[i]; continue; }
      if (k >= 0 && pts[i] < k - 1e-6) return true;
    }
    return false;
  }
  function smartCutSteps(opts, segments, withAudio) {
    const { input, output, info, packets, tmpDir } = opts;
    const fps = info.fps || 30;
    const eps = 0.25 / fps;
    const keys = packets.pts.filter((_, i) => packets.key[i]).sort((x, y) => x - y);
    const steps = [], tmpFiles = [], pieces = [];
    const enc = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-profile:v', SMART_PROFILES[info.videoProfile], '-pix_fmt', info.pixFmt];
    // dump_extra: SPS/PPS her anahtar karenin önüne yazılır; gövde, baş kısmın (x264) başlığıyla çözülmez.
    const annexb = ['-bsf:v', 'h264_mp4toannexb,dump_extra=freq=keyframe', '-f', 'mpegts'];
    const piece = (dur) => { const p = path.join(tmpDir, `akilli${pieces.length + 1}.ts`); pieces.push({ p, dur }); tmpFiles.push(p); return p; };
    const encode = (x, y) => steps.push({
      args: ['-y', '-hide_banner', '-noautorotate', '-ss', fmt6(x), '-i', input, '-t', fmt6(y - x), '-map', '0:v:0', '-an', ...enc, ...annexb, ...PROGRESS, piece(y - x)],
      duration: y - x, label: 'Kesim yerleri kodlanıyor'
    });
    for (const [a, b] of segments) {
      const k1 = keys.find((k) => k >= a - eps);
      let kn; for (const k of keys) if (k <= b + eps) kn = k;
      if (k1 == null || kn == null || kn - k1 < 1 / fps) { encode(a, b); continue; }
      if (k1 - a > eps) encode(a, k1);
      // Kod çözme sırasında k1'den kn'ye kadarki paketler tam olarak bu aralığın GOP'larıdır; sayıyla kesilir.
      const n = packets.pts.filter((t) => t >= k1 - eps && t < kn - eps).length;
      // Aramada küçük zaman kaymaları bir önceki anahtar kareye düşmesin: k1 ile sonraki anahtar karenin arasına aranır.
      const k2 = keys.find((k) => k > k1 + eps) ?? kn;
      const seek = k1 + Math.min(0.25, (k2 - k1) / 2);
      steps.push({
        args: ['-y', '-hide_banner', '-ss', fmt6(seek), '-i', input, '-map', '0:v:0', '-an', '-c', 'copy', '-frames:v', String(n), ...annexb, ...PROGRESS, piece(kn - k1)],
        duration: kn - k1, label: 'Kopyalanıyor'
      });
      if (b - kn > eps) encode(kn, b);
    }
    const list = path.join(tmpDir, 'akilli.txt');
    tmpFiles.push(list);
    const listText = pieces.map(({ p, dur }) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\nduration ${fmt6(dur)}`).join('\n') + '\n';
    const args = ['-y', '-hide_banner'];
    if (info.rotation) args.push('-display_rotation', String(-info.rotation));
    args.push('-f', 'concat', '-safe', '0', '-i', list);
    if (withAudio) for (const [a, b] of segments) { if (a > 0) args.push('-ss', fmt6(a)); args.push('-t', fmt6(b - a), '-i', input); }
    args.push('-map', '0:v:0');
    if (withAudio) {
      if (segments.length === 1) {
        // Tek parçada AAC ses olduğu gibi kopyalanır (uzun videoda sesi kodlamak sürenin çoğunu alıyordu)
        args.push('-map', '1:a:0', ...(info.audioCodec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']));
      } else {
        const ins = segments.map((_, i) => `[${i + 1}:a:0]`).join('');
        args.push('-filter_complex', `${ins}concat=n=${segments.length}:v=0:a=1[a]`, '-map', '[a]', '-c:a', 'aac', '-b:a', '192k');
      }
    } else args.push('-an');
    const outDuration = segments.reduce((s, [a, b]) => s + (b - a), 0);
    args.push('-c:v', 'copy', '-movflags', '+faststart', ...PROGRESS, output);
    steps.push({ args, duration: outDuration * 0.2, label: 'Birleştiriliyor', writeFile: { path: list, content: listText } });
    // Kayıttan sonra denetim için: çıktıda olması gereken kare sayısı (kaynakta bu aralıklara düşen paketler)
    const expectedFrames = segments.reduce((s, [a, b]) => s + packets.pts.filter((t) => t >= a - eps && t < b - eps).length, 0);
    return { steps, tmpFiles, expectedFrames };
  }

  // Dışa aktarma planı: sırayla çalıştırılacak ffmpeg adımları.
  // opts: { input, output, info, segments: [[a, b], …] | (start, end, mode: 'keep'|'remove'), quality: 'precise'|'fast',
  //         crop: null|{x,y,w,h,ratio}, mute, resize: false|true|1080|720|480, compress: 'high'|'medium'|'low', encoder: 'x264'|'nvenc', tmpDir }
  function buildExportPlan(opts) {
    const { input, output, info } = opts;
    const D = info.duration;
    const start = Math.max(0, Math.min(opts.start, D));
    const end = Math.max(start, Math.min(opts.end, D));
    const withAudio = info.hasAudio && !opts.mute;
    const compressed = !!opts.compress && opts.compress !== 'high';
    const speed = speedOf(opts);
    const needsEncode = !!opts.crop || !!opts.resize || !!opts.overlay || compressed || !!opts.target || !!(opts.level && LEVELS[opts.level]) || speed !== 1;
    // Varsayılan H.264: her yerde açılır (WhatsApp HEVC'yi "desteklenmiyor" diye reddediyordu). HEVC yalnız opts.hevc ile.
    // Kodek seçimi yalnız uzantıya bakar; '.h264' uzantısı HEVC dışı yola düşürür.
    const encOut = opts.hevc && !opts.h264 ? output : '.h264';
    const spV = speed !== 1 ? `setpts=PTS/${speed}` : '';
    const spA = speed !== 1 ? atempoChain(speed) : '';
    const spOut = speed !== 1 ? ['-fps_mode:v', 'cfr'] : [];
    const spJoin = (vf) => [vf, spV].filter(Boolean).join(',');
    // filter_complex'in sonundaki [v] çıkışına hız eklenir
    const spTail = (fc) => (spV ? fc.replace(/\[v\]$/, '[vs]') + `;[vs]${spV}[v]` : fc);
    let quality = needsEncode ? 'precise' : opts.quality;
    const { vf, outW, outH } = videoFilter(opts);
    const scaled = /scale=/.test(vf);
    const EPS = 0.05;

    // Hangi parçalar kalacak?
    let segments;
    if (Array.isArray(opts.segments)) {
      // Birden çok parça: sırala, sınırla, çakışanları birleştir
      segments = [];
      opts.segments
        .map(([a, b]) => [Math.max(0, Math.min(a, D)), Math.max(0, Math.min(b, D))])
        .sort((p, q) => p[0] - q[0])
        .forEach(([a, b]) => {
          const last = segments[segments.length - 1];
          if (last && a <= last[1]) last[1] = Math.max(last[1], b);
          else segments.push([a, b]);
        });
    } else if (opts.mode === 'remove') {
      segments = [];
      if (start > EPS) segments.push([0, start]);
      if (D - end > EPS) segments.push([end, D]);
    } else {
      segments = [[start, end]];
    }
    segments = segments.filter(([a, b]) => b - a > 0.01);
    if (!segments.length) throw new Error('Çıktıda kalacak bir bölüm yok. Film şeridinde en az bir parça bırak.');

    // Videonun tamamı kalıyorsa ve görüntüye dokunan bir şey yoksa (ör. yalnızca ses kaldırıldı) yeniden
    // kodlamaya gerek yok: kesim noktası olmadığından akış kopyalama hem kayıpsız hem tam doğru, hem de anında biter.
    const whole = segments.length === 1 && segments[0][0] <= EPS && segments[0][1] >= D - EPS;
    if (quality === 'precise' && whole && !needsEncode && !vf && canCopyTo(info, withAudio, path.extname(output).toLowerCase())) quality = 'fast';

    const outDuration = segments.reduce((s, [a, b]) => s + (b - a), 0) / speed;
    const ext = path.extname(output).toLowerCase();
    const movflags = MOV_LIKE.has(ext) ? ['-movflags', '+faststart'] : [];
    const mapA = withAudio ? ['-map', '0:a:0?'] : [];
    const steps = [];
    const tmpFiles = [];

    // Düzenleme listesi (edit list) olan dosyada (ör. başı kopyalanarak kesilmiş) paket zamanları görünen başlangıçla
    // örtüşmez; kopyalanan gövde sesten kayıyordu (Kaan'ın bilgisayarında 2,73 sn). Böyle dosyada akıllı kesim yok.
    const editList = opts.packets && Math.abs(opts.packets.p0 - (info.start || 0)) > 1.5 / (info.fps || 30);
    if (quality === 'precise' && opts.packets && !editList && smartCutEligible(opts) && !openGop(opts.packets)) {
      const sc = smartCutSteps(opts, segments, withAudio);
      // Kodlanacak kısım toplamın yarısını aşıyorsa (anahtar kare seyrek ya da yok) akıllı kesim kazandırmaz:
      // tamamı ekran kartıyla kodlanmak üzere normal yola geçilir.
      const encoded = sc.steps.filter((st) => st.label === 'Kesim yerleri kodlanıyor').reduce((s, st) => s + st.duration, 0);
      if (encoded <= outDuration * 0.5) {
        steps.push(...sc.steps); tmpFiles.push(...sc.tmpFiles);
        return { steps, tmpFiles, outDuration, outW, outH, quality: 'smart', expectedFrames: sc.expectedFrames };
      }
    }
    // Küçültürken her şey ekran kartında: çözme (NVDEC) → küçültme (scale_cuda) → kodlama (NVENC).
    // Ölçüm (RTX 5070, 1080p → 720p): 41x → yaklaşık 73x. Kırpma, çizim ve HDR dönüşümü işlemcide kalır.
    const gpuScale = quality === 'precise' && opts.encoder === 'nvenc' && scaled && !opts.crop && !opts.overlay && !info.hdr &&
      /^(h264|hevc|vp9|mpeg2video|mpeg4)$/.test(info.videoCodec) && segments.length <= 8 && !opts.noGpuScale;
    if (gpuScale) {
      const swap = info.rotation === 90 || info.rotation === 270;
      // Döndürülmüş videoda kart kodlanmış (yatay) kareyi küçültür; çevirme küçük karede işlemcide yapılır.
      const sw = swap ? outH : outW, sh = swap ? outW : outH;
      const rot = { 90: ',transpose=1', 270: ',transpose=2', 180: ',hflip,vflip' }[info.rotation] || '';
      const download = !!rot || segments.length > 1; // tek parça ve döndürme yoksa kareler kartta kalır
      const hevc = useHevc(opts.compress, 'nvenc', encOut) || (!!lvOf(opts) && HEVC_OUT.has(path.extname(encOut).toLowerCase()));
      const pf = hevc ? 'p010le' : 'yuv420p'; // HEVC 10 bit
      const scale = `scale_cuda=${sw}:${sh}:interp_algo=bicubic:format=${pf}`;
      const chain = download ? `${scale},hwdownload,format=${pf}${rot},setsar=1` : `${scale},setsar=1`;
      // -display_rotation 0: döndürme etiketi çıktıya taşınmasın (görüntüyü biz çeviriyoruz, oynatıcı ikinci kez çevirmesin)
      const hwIn = ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', ...(info.rotation ? ['-display_rotation', '0'] : []), '-noautorotate'];
      const enc = encodeArgs(withAudio, false, opts.compress, 'nvenc', false, encOut, true, opts.target, lvOf(opts)) /* p1: kart yolunda p4 darboğaz (41x), p1 73x */
        // H.264'te p1 + kartta küçültme aynı cq'da dosyayı ~%16 büyütüyor; cq bir artırılınca fark %3'e iniyor. HEVC'de gerekmez.
        .map((x, i, A) => (A[i - 1] === '-cq' && !hevc ? String(+x + 1) : x)).filter((x, i, A) => download || (x !== '-pix_fmt' && A[i - 1] !== '-pix_fmt'));
      const args = ['-y', '-hide_banner'];
      if (segments.length === 1) {
        const [a, b] = segments[0];
        args.push(...hwIn, '-ss', fmt(a), '-i', input, '-t', fmt((b - a) / speed), '-map', '0:v:0', ...mapA, '-vf', spJoin(chain));
        if (withAudio && spA) args.push('-af', spA);
      } else {
        const n = segments.length;
        for (const [a, b] of segments) { args.push(...hwIn); if (a > 0) args.push('-ss', fmt(a)); args.push('-t', fmt(b - a), '-i', input); }
        let fc = '', ins = '';
        for (let i = 0; i < n; i++) {
          fc += `[${i}:v:0]${chain},setpts=PTS-STARTPTS[v${i}];`;
          if (withAudio) fc += `[${i}:a:0]asetpts=PTS-STARTPTS[a${i}];`;
          ins += withAudio ? `[v${i}][a${i}]` : `[v${i}]`;
        }
        fc += withAudio ? `${ins}concat=n=${n}:v=1:a=1[vx][ac];[ac]${spA || 'anull'}[a];` : `${ins}concat=n=${n}:v=1:a=0[vx];`;
        fc += `[vx]${spV || 'null'}[v]`;
        args.push('-filter_complex', fc, '-map', '[v]');
        if (withAudio) args.push('-map', '[a]');
      }
      args.push(...enc, ...spOut, ...PROGRESS, output);
      steps.push({ args, duration: outDuration, label: 'Kodlanıyor' });
      return { steps, tmpFiles, outDuration, outW, outH, quality: 'gpu' };
    }
    if (quality === 'precise') {
      // NVIDIA kartı kullanılırken video da kartta çözülür (NVDEC), kareler işlemciye alınıp filtrelenir.
      // Kart bu kodeki çözemiyorsa ffmpeg kendiliğinden işlemciye geçer.
      // Ölçüm (8 çekirdek + RTX 5070): HEVC'de kartta çözmek çok hızlı; 1080p H.264'te işlemci daha hızlı,
      // 4K H.264'te yalnız küçültürken kart öne geçiyor.
      const big = (info.codedWidth || info.width) * (info.codedHeight || info.height) > 1920 * 1088;
      const gpuDecode = /^(hevc|vp9)$/.test(info.videoCodec) || (info.videoCodec === 'h264' && big && scaled);
      const hw = opts.encoder === 'nvenc' && gpuDecode && segments.length <= 8 ? ['-hwaccel', 'cuda'] : [];
      if (segments.length === 1) {
        const [a, b] = segments[0];
        const args = ['-y', '-hide_banner', ...hw, '-ss', fmt(a), '-i', input];
        if (opts.overlay) {
          args.push('-i', opts.overlay, '-t', fmt((b - a) / speed), '-filter_complex', spTail(overlayGraph('[0:v:0]', '[1:v]', opts)), '-map', '[v]', ...mapA);
        } else {
          args.push('-t', fmt((b - a) / speed), '-map', '0:v:0', ...mapA);
          if (spJoin(vf)) args.push('-vf', spJoin(vf));
        }
        if (withAudio && spA) args.push('-af', spA);
        args.push(...encodeArgs(withAudio, info.hdr, opts.compress, opts.encoder, scaled, encOut, scaled, opts.target, lvOf(opts)), ...spOut, ...PROGRESS, output);
        steps.push({ args, duration: (b - a) / speed, label: 'Kodlanıyor' });
      } else {
        // Her parça ayrı bir giriş olarak açılır ve concat ile birleştirilir (2 ya da daha çok parça).
        const n = segments.length;
        const args = ['-y', '-hide_banner'];
        for (const [a, b] of segments) {
          args.push(...hw);
          if (a > 0) args.push('-ss', fmt(a));
          args.push('-t', fmt(b - a), '-i', input);
        }
        if (opts.overlay) args.push('-i', opts.overlay);
        let fc = '', ins = '';
        for (let i = 0; i < n; i++) {
          fc += `[${i}:v:0]setpts=PTS-STARTPTS[v${i}];`;
          if (withAudio) fc += `[${i}:a:0]asetpts=PTS-STARTPTS[a${i}];`;
          ins += withAudio ? `[v${i}][a${i}]` : `[v${i}]`;
        }
        fc += withAudio ? `${ins}concat=n=${n}:v=1:a=1[vc][ac];[ac]${spA || 'anull'}[a];` : `${ins}concat=n=${n}:v=1:a=0[vc];`;
        fc += spTail(opts.overlay ? overlayGraph('[vc]', `[${n}:v]`, opts) : `[vc]${vf || 'null'}[v]`);
        args.push('-filter_complex', fc, '-map', '[v]');
        if (withAudio) args.push('-map', '[a]');
        args.push(...encodeArgs(withAudio, info.hdr, opts.compress, opts.encoder, scaled, encOut, scaled, opts.target, lvOf(opts)), ...spOut, ...PROGRESS, output);
        steps.push({ args, duration: outDuration, label: 'Kodlanıyor' });
      }
    } else {
      // Hızlı / kayıpsız: akış kopyalama
      const copyArgs = (a, b, out) => {
        const args = ['-y', '-hide_banner'];
        if (a > 0) args.push('-ss', fmt(a));
        args.push('-i', input, '-t', fmt(b - a), '-map', '0:v:0', ...mapA, '-c', 'copy');
        if (!withAudio) args.push('-an');
        args.push('-avoid_negative_ts', 'make_zero', ...(MOV_LIKE.has(path.extname(out).toLowerCase()) ? ['-movflags', '+faststart'] : []), ...PROGRESS, out);
        return args;
      };
      if (segments.length === 1) {
        const [a, b] = segments[0];
        steps.push({ args: copyArgs(a, b, output), duration: b - a, label: 'Kopyalanıyor' });
      } else {
        const tmpDir = opts.tmpDir;
        const parts = segments.map((_, i) => path.join(tmpDir, `parca${i + 1}${ext || '.mp4'}`));
        segments.forEach(([a, b], i) => {
          steps.push({ args: copyArgs(a, b, parts[i]), duration: b - a, label: `Parça ${i + 1}` });
        });
        const list = path.join(tmpDir, 'liste.txt');
        const listText = parts.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n';
        const args = ['-y', '-hide_banner', '-f', 'concat', '-safe', '0', '-i', list,
          '-map', '0:v:0', ...(withAudio ? ['-map', '0:a:0?'] : []), '-c', 'copy', ...(withAudio ? [] : ['-an']), ...movflags, ...PROGRESS, output];
        steps.push({ args, duration: outDuration, label: 'Birleştiriliyor', writeFile: { path: list, content: listText } });
        tmpFiles.push(...parts, list);
      }
    }
    return { steps, tmpFiles, outDuration, outW, outH, quality };
  }

  function frameArgs({ input, time, info, crop, output, overlay }) {
    const args = ['-y', '-hide_banner', '-ss', fmt(time), '-i', input];
    if (overlay) {
      args.push('-i', overlay, '-filter_complex', overlayGraph('[0:v:0]', '[1:v]', { info, crop, resize: false }), '-map', '[v]');
    } else {
      const { vf } = videoFilter({ info, crop, resize: false });
      if (vf) args.push('-vf', vf);
    }
    args.push('-frames:v', '1', '-update', '1', output);
    return args;
  }

  // [video] → (HDR dönüşümü) → çizim bindirmesi → (kırpma, ölçek) → [v]
  function overlayGraph(vin, oin, opts) {
    const { pre, post } = videoChain(opts);
    return `${vin}${pre || 'null'}[kb];[kb]${oin}overlay=0:0:format=auto[ko];[ko]${post || 'null'}[v]`;
  }

  function thumbArgs(input, time, height) {
    return ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-ss', fmt(time), '-i', input, '-frames:v', '1',
      '-vf', `scale=-2:${height}`, '-threads', '1', '-q:v', '5', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'];
  }

  function proxyArgs(input, output, info) {
    const args = ['-y', '-hide_banner', '-i', input, '-map', '0:v:0'];
    if (info.hasAudio) args.push('-map', '0:a:0?');
    // Uzun kenarı en fazla 1280 px olan hafif bir kopya.
    const scale = "scale='if(gte(iw,ih),min(1280,iw),-2)':'if(gte(iw,ih),-2,min(1280,ih))'";
    args.push('-vf', info.hdr ? `${TONEMAP},${scale}` : scale, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26',
      '-pix_fmt', 'yuv420p', '-g', '12');
    if (info.hasAudio) args.push('-c:a', 'aac', '-b:a', '128k'); else args.push('-an');
    args.push('-movflags', '+faststart', ...PROGRESS, output);
    return args;
  }

  // ffmpeg'i çalıştırır; ilerlemeyi -progress çıktısından okur.
  function lastError(stderr) {
    const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const errs = lines.filter((l) => /error|invalid|no such|not found|failed|could not|unable/i.test(l));
    return (errs.length ? errs[errs.length - 1] : lines[lines.length - 1] || '').slice(0, 300);
  }

  // Çıkış kodundan bağımsız olarak stderr/stdout toplar (bilgi okuma ve küçük resimler için).
  const FRIENDLY = [
    [/ENOSPC|No space left on device|There is not enough space/i,
      'Diskte yer kalmadı. Biraz yer açıp tekrar dene.'],
    [/EBUSY|being used by another process|resource busy|sharing violation/i,
      'Dosya başka bir programda açık. O programı kapatıp tekrar dene.'],
    [/EACCES|EPERM|Permission denied|Access is denied|Operation not permitted|read-only file system|EROFS/i,
      'Bu klasöre yazma izni yok. Farklı kaydet ile başka bir klasör seç.'],
    [/moov atom not found|Invalid data found when processing input|could not find codec parameters|End of file|corrupt/i,
      'Video dosyası bozuk ya da tamamen inmemiş görünüyor. Dosyayı yeniden indirip tekrar dene.'],
    [/ENOENT|No such file or directory|cannot find the (file|path)/i,
      'Dosya ya da klasör bulunamadı; taşınmış ya da silinmiş olabilir.'],
    [/Could not find tag for codec|not currently supported in container|codec not supported|incorrect codec parameters|Could not write header/i,
      'Video bu dosya biçiminde kaydedilemiyor. Farklı kaydet ile .mp4 olarak kaydet.'],
    [/does not contain any stream|Output file is empty|nothing was encoded/i,
      'Çıktıda kalacak görüntü yok. Başlangıç ve bitişi kontrol et.']
  ];
  function friendlyError(err) {
    const text = [err && err.code, err && err.message, err && err.stderr].filter(Boolean).join('\n');
    for (const [re, msg] of FRIENDLY) if (re.test(text)) return msg;
    // Zaten Türkçe olan kendi mesajlarımızı olduğu gibi bırak
    if (err && err.message && /[çğıöşüİ]/i.test(err.message)) return err.message;
    const detail = (err && err.message ? err.message : String(err || '')).slice(0, 140);
    return `Video işlenemedi. Başka bir dosyayla dene ya da Farklı kaydet ile .mp4 olarak kaydet.${detail ? ` (Ayrıntı: ${detail})` : ''}`;
  }


  // Ekran kartı kodlayıcısı açılamadı mı (sürücü yok, kart desteklemiyor…)? O zaman işlemciyle yeniden denenir.
  const nvencFailed = (stderr) => /nvenc|nvcuda|cuda|OpenEncodeSession|No capable devices|Error (while )?opening encoder|Could not open encoder/i.test(stderr || '');

  return {
    nvencFailed, parseProbe, targetPlan, atempoChain, LEVELS, levelCq, buildExportPlan, smartCutEligible, packetArgs, idrArgs, markIdr, parsePackets, openGop, frameArgs, thumbArgs, proxyArgs, lastError, friendlyError,
    probeError: (stderr) => /No such file|Invalid data found|could not find codec|Permission denied/i.test(stderr) && !/Duration:/.test(stderr)
  };
});
