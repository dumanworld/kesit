'use strict';
// Çekirdek ffmpeg mantığını gerçek dosyalarla test eder.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const F = require('./helpers/ffnode');

const FF = process.env.KESIT_FFMPEG || 'ffmpeg';
const M = path.join(__dirname, 'media');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'kesit-test-'));

function ffprobe(file) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]).toString());
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  return { dur: parseFloat(j.format.duration), w: v && v.width, h: v && v.height, codec: v && v.codec_name, audio: !!a, side: v && v.side_data_list };
}

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ok  ', name); }
  catch (e) { fail++; console.log('  FAIL', name, '\n       ', e.message); }
}

(async () => {
  const land = await F.probe(FF, path.join(M, 'land.mp4'));
  const rot = await F.probe(FF, path.join(M, 'rot.mp4'));
  const hevc = await F.probe(FF, path.join(M, 'hevc.mp4'));
  const tr = path.join(M, "Çekim şık 'özel' #1.mov");
  const prores = await F.probe(FF, tr);
  const noa = await F.probe(FF, path.join(M, 'noaudio.mp4'));

  await t('probe: yatay', () => {
    assert.strictEqual(land.width, 1920); assert.strictEqual(land.height, 1080);
    assert.strictEqual(land.fps, 30); assert(Math.abs(land.duration - 10) < 0.05);
    assert(land.hasAudio); assert.strictEqual(land.rotation, 0);
  });
  await t('probe: döndürülmüş (90°) boyutları çevirir', () => {
    assert.strictEqual(rot.rotation, 270); assert.strictEqual(rot.width, 1080); assert.strictEqual(rot.height, 1920);
  });
  await t('probe: HEVC / ProRes / sessiz', () => {
    assert.strictEqual(hevc.videoCodec, 'hevc');
    assert.strictEqual(prores.videoCodec, 'prores'); assert.strictEqual(prores.width, 640);
    assert.strictEqual(noa.hasAudio, false); assert.strictEqual(noa.fps, 25);
  });
  await t('probe: eski "rotate:" etiketi ve -90 displaymatrix', () => {
    const a = F.parseProbe('  Duration: 00:00:05.00, start: 0\n  Stream #0:0(und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1920x1080, 29.97 fps\n    Metadata:\n      rotate          : 90\n    Side data:\n      displaymatrix: rotation of -90.00 degrees\n  Stream #0:1(und): Audio: aac\n');
    assert.strictEqual(a.rotation, 90); assert.strictEqual(a.width, 1080); assert.strictEqual(a.fps, 29.97);
    const b = F.parseProbe('  Duration: 00:00:05.00\n  Stream #0:0: Video: mjpeg, yuvj420p, 600x600, 90k tbr (attached pic)\n  Stream #0:1: Video: h264, yuv420p, 640x360, 25 fps\n');
    assert.strictEqual(b.width, 640);
  });
  await t('probe: video olmayan dosyayı reddeder', async () => {
    const txt = path.join(OUT, 'x.txt'); fs.writeFileSync(txt, 'merhaba');
    await assert.rejects(F.probe(FF, txt));
  });
  await t('kırpma: 9:16 tam oran ve 1080x1920 ölçek', () => {
    const r = 9 / 16;
    const h = 1, w = r * 1080 / 1920; // yatay videoda en büyük 9:16
    const v = F.videoFilter({ info: land, crop: { x: (1 - w) / 2, y: 0, w, h, ratio: r }, resize: true });
    assert.match(v.vf, /^crop=608:1080:\d+:0/);
    // 608 < 1080 → ölçek yok
    assert.strictEqual(v.outW, 608);
    const v2 = F.videoFilter({ info: rot, crop: { x: 0, y: (1 - 1080 / 1920 * 16 / 9 * 9 / 16) / 2, w: 1, h: 1, ratio: r }, resize: true });
    assert.strictEqual(v2.outW, 1080); assert.strictEqual(v2.outH, 1920);
  });

  const run = async (name, opts, expect) => {
    await t(name, async () => {
      const tmpDir = fs.mkdtempSync(path.join(OUT, 'tmp-'));
      const plan = F.buildExportPlan({ tmpDir, ...opts });
      let last = 0;
      for (const s of plan.steps) {
        if (s.writeFile) fs.writeFileSync(s.writeFile.path, s.writeFile.content);
        await F.run(FF, s.args, { duration: s.duration, onProgress: (p) => { last = p; } });
      }
      const p = ffprobe(opts.output);
      if (expect.dur != null) assert(Math.abs(p.dur - expect.dur) <= (expect.tol || 0.12), `süre ${p.dur} beklenen ${expect.dur}`);
      if (expect.w) assert.strictEqual(p.w, expect.w, `genişlik ${p.w}`);
      if (expect.h) assert.strictEqual(p.h, expect.h, `yükseklik ${p.h}`);
      if (expect.audio != null) assert.strictEqual(p.audio, expect.audio, 'ses');
      if (expect.codec) assert.strictEqual(p.codec, expect.codec);
      if (expect.progress) assert(last > 0.9, `ilerleme ${last}`);
      assert(Math.abs(plan.outDuration - (expect.dur ?? plan.outDuration)) < 0.01 || expect.fastTol);
    });
  };
  const o = (n) => path.join(OUT, n);
  const L = path.join(M, 'land.mp4');

  await run('hassas: tut 2.5–7.0', { input: L, output: o('a.mp4'), info: land, start: 2.5, end: 7, mode: 'keep', quality: 'precise' }, { dur: 4.5, w: 1920, h: 1080, audio: true, codec: 'h264', progress: true });
  await run('hassas: çıkar 3–6 (iki parça birleşir)', { input: L, output: o('b.mp4'), info: land, start: 3, end: 6, mode: 'remove', quality: 'precise' }, { dur: 7, audio: true, progress: true });
  await run('hassas: üç parça (film şeridinden)', { input: L, output: o('b3.mp4'), info: land, segments: [[6, 7.5], [0.5, 2], [2, 3]], quality: 'precise' }, { dur: 4, audio: true });
  await run('hızlı: iki parça', { input: L, output: o('b4.mp4'), info: land, segments: [[0, 2], [5, 8]], quality: 'fast' }, { dur: 5, tol: 2.1, fastTol: true });
  await run('hassas: çıkar baştan (tek parça kalır)', { input: L, output: o('b2.mp4'), info: land, start: 0, end: 4, mode: 'remove', quality: 'precise' }, { dur: 6 });
  await run('hassas: 9:16 kırp + sesi kaldır', { input: L, output: o('c.mp4'), info: land, start: 1, end: 3, mode: 'keep', quality: 'precise', mute: true, crop: { x: 0.3, y: 0, w: 0.31640625, h: 1, ratio: 9 / 16 } }, { dur: 2, w: 608, h: 1080, audio: false });
  await run('hassas: çıkar + 4:5 kırp + 1080 ölçek', { input: L, output: o('d.mp4'), info: land, start: 2, end: 4, mode: 'remove', quality: 'precise', resize: true, crop: { x: 0.2, y: 0, w: 0.46875, h: 1, ratio: 4 / 5 } }, { dur: 8, w: 864, h: 1080, audio: true });
  await run('döndürülmüş: 1:1 kırp + ölçek → 1080x1080', { input: path.join(M, 'rot.mp4'), output: o('e.mp4'), info: rot, start: 0, end: 4, mode: 'keep', quality: 'precise', resize: true, crop: { x: 0, y: 0.2, w: 1, h: 1080 / 1920, ratio: 1 } }, { dur: 4, w: 1080, h: 1080 });
  await t('çözünürlük: kısa kenar sınırı (720p, 480p), büyütmez', () => {
    let v = F.videoFilter({ info: land, crop: null, resize: 720 });
    assert.strictEqual(v.outW, 1280); assert.strictEqual(v.outH, 720);
    v = F.videoFilter({ info: rot, crop: null, resize: 480 });
    assert.strictEqual(v.outW, 480); assert.strictEqual(v.outH, 852);
    v = F.videoFilter({ info: land, crop: null, resize: 1080 });
    assert.strictEqual(v.outW, 1920); assert(!/scale/.test(v.vf));
  });
  await t('kalite: orta ve düşük CRF ile yeniden kodlar', () => {
    const m = F.buildExportPlan({ input: L, output: o('q.mp4'), info: land, segments: [[0, land.duration]], quality: 'fast', compress: 'medium', tmpDir: OUT });
    assert.strictEqual(m.quality, 'precise');
    assert.strictEqual(m.steps[0].args[m.steps[0].args.indexOf('-crf') + 1], '23');
    const l = F.buildExportPlan({ input: L, output: o('q.mp4'), info: land, segments: [[0, 2]], quality: 'precise', compress: 'low', tmpDir: OUT });
    assert.strictEqual(l.steps[0].args[l.steps[0].args.indexOf('-crf') + 1], '28');
  });
  await t('hedef boyut: bit hızı süreden hesaplanır, az bitte çözünürlük düşer, çıktı hedefe yakın', () => {
    const info = { ...land, duration: 100, width: 1920, height: 1080, fps: 30, hasAudio: true };
    const big = F.targetPlan(info, 100 * 1e6, { encoder: 'nvenc' }); // 8 Mb/sn: 1080p kalır
    assert.strictEqual(big.resize, 0); assert.strictEqual(big.target.a, 128); assert(Math.abs(big.target.v - (8000 * 0.97 - 128)) < 2);
    const mid = F.targetPlan(info, 20 * 1e6, { encoder: 'nvenc' }); // ~1,5 Mb/sn → 1080p'de piksel başına bit az
    assert(mid.resize === 720 || mid.resize === 1080 || mid.resize === 540, String(mid.resize));
    assert(!big.lowQuality);
    const tiny = F.targetPlan(info, 2 * 1e6, { encoder: 'nvenc' });
    assert.strictEqual(tiny.resize, 480, 'en az 480p'); assert.strictEqual(tiny.target.a, 64); assert(tiny.lowQuality);
    assert.strictEqual(F.targetPlan({ ...info, width: 640, height: 360 }, 1e6, { encoder: 'nvenc' }).resize, 0, '480p altı video büyütülmez');
    // uygulama içi: kırpılmış boyut ve kesilmiş süre kullanılır; elle seçilen çözünürlük korunur
    const crop = F.targetPlan(info, 2 * 1e6, { encoder: 'nvenc', width: 640, height: 640, duration: 10 });
    assert.strictEqual(crop.resize, 0, '10 sn, 640×640, 1,6 Mb/sn yeter'); assert(!crop.lowQuality);
    assert.strictEqual(F.targetPlan(info, 2 * 1e6, { encoder: 'nvenc', resize: 360 }).resize, 360, 'elle 360p korunur');
    assert.strictEqual(F.targetPlan(info, 100 * 1e6, { encoder: 'nvenc', resize: 720 }).resize, 720);
    const cpu = F.targetPlan(info, 20 * 1e6, { encoder: 'x264' });
    assert(cpu.resize <= (mid.resize || 1080), 'işlemcide (H.264) daha erken küçülür');
    const a = F.buildExportPlan({ input: L, output: o('h.mp4'), info: land, segments: [[0, land.duration]], quality: 'precise', target: { v: 1500, a: 96 }, encoder: 'nvenc', hevc: true, tmpDir: OUT }).steps[0].args;
    assert(a.includes('hevc_nvenc') && a[a.indexOf('-b:v') + 1] === '1500k' && a.includes('-maxrate') && !a.includes('-cq'));
    assert.strictEqual(a[a.indexOf('-b:a') + 1], '96k');
    assert(!F.smartCutEligible({ info: land, output: o('h.mp4'), target: { v: 1, a: 1 }, canRotate: true }));
    // gerçek kodlama (x264): 10 sn'lik videoda hedefin ±%20'si
    const size = fs.statSync(L).size, target = size * 0.25;
    const tp = F.targetPlan(land, target, { encoder: 'x264' });
    const out = o('hedef.mp4');
    const pl = F.buildExportPlan({ input: L, output: out, info: land, segments: [[0, land.duration]], quality: 'precise', resize: tp.resize, target: tp.target, encoder: 'x264', tmpDir: OUT });
    for (const st of pl.steps) execFileSync(FF, st.args, { stdio: 'ignore' });
    const got = fs.statSync(out).size;
    assert(got < target * 1.2 && got > target * 0.5, `hedef ${target}, çıktı ${got}`);
  });
  await t('akıllı kesim: düzenleme listesi olan dosyada kullanılmaz (görüntü sesten kayıyordu)', () => {
    const el = o('editlist.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', L, '-ss', '2.7', '-c', 'copy', el]);
    const probeText = (() => { try { execFileSync('ffmpeg', ['-hide_banner', '-i', el], { stdio: 'pipe' }); } catch (e) { return e.stderr.toString(); } return ''; })();
    const info = F.parseProbe(probeText);
    const pk = F.markIdr(F.parsePackets(execFileSync('ffmpeg', F.packetArgs(el)).toString()), F.parsePackets(execFileSync('ffmpeg', F.idrArgs(el)).toString()));
    const pl = F.buildExportPlan({ input: el, output: o('el-out.mp4'), info, segments: [[1, 5]], quality: 'precise', packets: pk, canRotate: true, tmpDir: OUT });
    assert.notStrictEqual(pl.quality, 'smart');
    const lp = F.markIdr(F.parsePackets(execFileSync('ffmpeg', F.packetArgs(L)).toString()), F.parsePackets(execFileSync('ffmpeg', F.idrArgs(L)).toString()));
    assert.strictEqual(Math.abs(lp.p0 - (land.start || 0)) < 0.05, true, 'normal dosyada başlangıç örtüşür');
  });
  await t('kalite aşamaları: ölçülen boyuta göre cq hedefe kayar, aralık dışına çıkmaz', () => {
    const LV = F.LEVELS.medium;
    assert.strictEqual(F.levelCq('medium', 100, 100), LV.start);
    assert(F.levelCq('medium', 200, 100) > LV.start, 'büyük çıktı: cq artar');
    assert(F.levelCq('medium', 50, 100) < LV.start, 'küçük çıktı: cq azalır (kalite artar)');
    assert.strictEqual(F.levelCq('medium', 1e9, 1), LV.hi, 'zaten sıkıştırılmış: en düşük kalitede kalır');
    assert.strictEqual(F.levelCq('medium', 1, 1e9), LV.lo, 'şişkin: en yüksek kalitede kalır');
    const a = F.buildExportPlan({ input: L, output: o('lv.mp4'), info: land, segments: [[0, 2]], quality: 'precise', level: 'low', cq: 37, encoder: 'nvenc', hevc: true, tmpDir: OUT }).steps[0].args;
    assert(a.includes('hevc_nvenc') && a[a.indexOf('-cq') + 1] === '37' && a[a.indexOf('-b:a') + 1] === '128k');
    const h = F.buildExportPlan({ input: L, output: o('lv.m4v'), info: land, segments: [[0, 2]], quality: 'precise', level: 'low', cq: 37, encoder: 'nvenc', hevc: true, tmpDir: OUT }).steps[0].args;
    assert(h.includes('h264_nvenc') && h[h.indexOf('-cq') + 1] === '35', 'm4v: H.264, cq − 2');
    const x = F.buildExportPlan({ input: L, output: o('lv.mp4'), info: land, segments: [[0, 2]], quality: 'precise', level: 'medium', cq: 34, encoder: 'x264', tmpDir: OUT }).steps[0].args;
    assert.strictEqual(x[x.indexOf('-crf') + 1], '23');
    assert(!F.smartCutEligible({ info: land, output: o('lv.mp4'), level: 'high', canRotate: true }));
  });
  await t('ekran kartı (NVENC) seçilince h264_nvenc ve cq kullanılır; hata metni tanınır', () => {
    const n = F.buildExportPlan({ input: L, output: o('n.mp4'), info: land, segments: [[0, 2]], quality: 'precise', compress: 'medium', encoder: 'nvenc', hevc: true, tmpDir: OUT });
    const a = n.steps[0].args;
    assert(a.includes('hevc_nvenc') && a.includes('hvc1')); assert.strictEqual(a[a.indexOf('-cq') + 1], '36'); assert(!a.includes('-crf')); assert.strictEqual(a[a.indexOf('-pix_fmt') + 1], 'p010le');
    assert(F.buildExportPlan({ input: L, output: o('n.m4v'), info: land, segments: [[0, 2]], quality: 'precise', compress: 'medium', encoder: 'nvenc', tmpDir: OUT }).steps[0].args.includes('h264_nvenc'), 'm4v H.264 kalır');
    assert(F.buildExportPlan({ input: L, output: o('n.mp4'), info: land, segments: [[0, 2]], quality: 'precise', crop: { x: 0, y: 0, w: 0.5, h: 1, ratio: null }, encoder: 'nvenc', tmpDir: OUT }).steps[0].args.includes('h264_nvenc'), 'Yüksek kalite H.264 kalır');
    assert.strictEqual(a[a.indexOf('-preset') + 1], 'p1'); assert(!a.includes('-hwaccel')); // 1080p H.264: işlemcide çözmek daha hızlı
    const hv = F.buildExportPlan({ input: L, output: o('n.mp4'), info: { ...land, videoCodec: 'hevc' }, segments: [[0, 2]], quality: 'precise', encoder: 'nvenc', tmpDir: OUT }).steps[0].args;
    assert.strictEqual(hv[hv.indexOf('-hwaccel') + 1], 'cuda');
    const k = F.buildExportPlan({ input: L, output: o('n.mp4'), info: { ...land, videoCodec: 'hevc' }, segments: [[0, 2], [3, 4]], quality: 'precise', resize: 720, encoder: 'nvenc', noGpuScale: true, tmpDir: OUT }).steps[0].args;
    assert.strictEqual(k[k.indexOf('-preset') + 1], 'p4'); assert.strictEqual(k.filter((x) => x === '-hwaccel').length, 2);
    const x = F.buildExportPlan({ input: L, output: o('n.mp4'), info: land, segments: [[0, 2]], quality: 'precise', resize: 720, tmpDir: OUT }).steps[0].args;
    assert(!x.includes('-hwaccel'));
    // Küçültmede her şey kartta: scale_cuda, döndürülmüşte çevirme küçük karede işlemcide
    const g1 = F.buildExportPlan({ input: L, output: o('n.mp4'), info: land, segments: [[0, 2]], quality: 'precise', resize: 720, encoder: 'nvenc', tmpDir: OUT });
    assert.strictEqual(g1.quality, 'gpu'); const ga = g1.steps[0].args;
    assert(ga.join(' ').includes('scale_cuda=1280:720')); assert(!ga.includes('-pix_fmt')); assert.strictEqual(ga[ga.indexOf('-preset') + 1], 'p1');
    const g2 = F.buildExportPlan({ input: L, output: o('n.mp4'), info: rot, segments: [[0, 2]], quality: 'precise', resize: 720, encoder: 'nvenc', tmpDir: OUT }).steps[0].args.join(' ');
    assert(g2.includes('scale_cuda=1280:720') && g2.includes('hwdownload') && g2.includes('transpose=') && g2.includes('-noautorotate'));
    assert(g2.includes('-display_rotation 0 -noautorotate'), 'döndürme etiketi çıktıda kalmamalı');
    assert(!ga.includes('-display_rotation')); assert.strictEqual(ga[ga.indexOf('-cq') + 1], '26');
    // HEVC: orijinal boyutta cq 36/39, küçültmede 34/37 (kart yolu da normal yol da)
    const cqOf = (x) => { const r = F.buildExportPlan({ input: L, output: o('n.mp4'), info: land, segments: [[0, 2]], quality: 'precise', encoder: 'nvenc', hevc: true, tmpDir: OUT, ...x }).steps[0].args; return r[r.indexOf('-cq') + 1]; };
    assert.strictEqual(cqOf({ compress: 'low' }), '39'); assert.strictEqual(cqOf({ compress: 'medium', resize: 720 }), '34');
    assert.strictEqual(cqOf({ compress: 'low', resize: 720 }), '37'); assert.strictEqual(cqOf({ compress: 'medium', resize: 720, noGpuScale: true }), '34');
    assert.notStrictEqual(F.buildExportPlan({ input: L, output: o('n.mp4'), info: land, segments: [[0, 2]], quality: 'precise', resize: 720, encoder: 'nvenc', noGpuScale: true, tmpDir: OUT }).quality, 'gpu');
    assert.notStrictEqual(F.buildExportPlan({ input: L, output: o('n.mp4'), info: land, segments: [[0, 2]], quality: 'precise', resize: 720, crop: { x: 0, y: 0, w: 0.5, h: 1, ratio: null }, encoder: 'nvenc', tmpDir: OUT }).quality, 'gpu');
    assert(F.nvencFailed('[h264_nvenc @ 0x1] Cannot load nvcuda.dll'));
    assert(!F.nvencFailed('No such file or directory'));
  });
  // Akıllı kesim: 2 sn'de bir anahtar kare, B-kareli 20 sn'lik bir video üretilir
  const GOP = o('gop.mp4');
  // Üretim ve karşılaştırma sistemdeki ffmpeg ile (paketteki exe'de lavfi ve ssim yok)
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '20', '-c:v', 'libx264', '-preset', 'veryfast', '-g', '60', '-bf', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', GOP]);
  const gop = await F.probe(FF, GOP);
  const gopPackets = F.markIdr(F.parsePackets(execFileSync(FF, F.packetArgs(GOP)).toString()), F.parsePackets(execFileSync(FF, F.idrArgs(GOP)).toString()));
  const frames = (f) => +execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', f]).toString().trim();
  await t('akıllı kesim: paket listesi ve uygunluk', () => {
    assert.strictEqual(gop.videoProfile, 'High'); assert.strictEqual(gop.pixFmt, 'yuv420p');
    assert.strictEqual(gopPackets.key.filter(Boolean).length, 10);
    assert(F.smartCutEligible({ info: gop, output: 'x.mp4', quality: 'precise' }));
    assert(!F.smartCutEligible({ info: gop, output: 'x.mp4', quality: 'precise', resize: 720 }));
    assert(!F.smartCutEligible({ info: gop, output: 'x.mp4', quality: 'precise', compress: 'low' }));
    assert(!F.smartCutEligible({ info: { ...gop, rotation: 90 }, output: 'x.mp4', quality: 'precise' }));
  });
  await t('akıllı kesim: açık GOP videoda kullanılmaz, uzun paket listesi okunur', () => {
    const og = o('opengop.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', '8', '-c:v', 'libx264', '-preset', 'veryfast',
      '-g', '60', '-bf', '3', '-x264-params', 'open-gop=1:scenecut=0', '-pix_fmt', 'yuv420p', og]);
    const pk = F.parsePackets(execFileSync(FF, F.packetArgs(og)).toString());
    assert(F.openGop(pk)); assert(!F.openGop(gopPackets));
    assert(F.openGop(F.markIdr(pk, F.parsePackets(execFileSync(FF, F.idrArgs(og)).toString()))), 'IDR süzmesinden sonra da açık GOP tanınmalı');
    const plan = F.buildExportPlan({ input: og, output: o('x.mp4'), info: { ...gop, duration: 8 }, segments: [[1, 7]], quality: 'precise', packets: pk, tmpDir: OUT });
    assert.notStrictEqual(plan.quality, 'smart');
    const big = ['#tb 0: 1/30'].concat(Array.from({ length: 200000 }, (_, i) => `0, ${i}, ${i}, 1, 100, 0x0${i % 30 ? ', F=0x0' : ''}`)).join('\n');
    assert.strictEqual(F.parsePackets(big).pts.length, 200000);
  });
  await run('akıllı kesim: intra-refresh videoda (anahtar kare işaretli ama IDR değil) kare eksilmez', (() => {
    const ir = o('intrarefresh.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', '12', '-c:v', 'libx264', '-preset', 'veryfast',
      '-g', '30', '-bf', '0', '-x264-params', 'intra-refresh=1', '-pix_fmt', 'yuv420p', ir]);
    const raw = F.parsePackets(execFileSync(FF, F.packetArgs(ir)).toString());
    const pk = F.markIdr(raw, F.parsePackets(execFileSync(FF, F.idrArgs(ir)).toString()));
    assert(pk.key.filter(Boolean).length < raw.key.filter(Boolean).length, 'IDR olmayan anahtar kareler ayıklanmalı');
    // tek IDR var: kopyalanacak gövde yok, normal yola gider
    assert.notStrictEqual(F.buildExportPlan({ input: ir, output: o('x.mp4'), info: { ...gop, duration: 12, hasAudio: false }, segments: [[2.5, 10.2]], quality: 'precise', packets: pk, tmpDir: OUT }).quality, 'smart');
    return { input: ir, output: o('ir.mp4'), info: { ...gop, duration: 12, hasAudio: false }, segments: [[2.5, 10.2]], quality: 'precise', packets: pk };
  })(), { dur: 7.7 });
  await t('akıllı kesim: intra-refresh çıktısı hassas kayıtla aynı sayıda kare', async () => {
    // Not: girişte aramayla bu türde ffmpeg ilk birkaç kareyi hassas kayıtta da atar; önemli olan akıllı kesimin daha fazla kaybetmemesi
    const pr = o('irp.mp4');
    for (const st of F.buildExportPlan({ input: o('intrarefresh.mp4'), output: pr, info: { ...gop, duration: 12, hasAudio: false }, segments: [[2.5, 10.2]], quality: 'precise', tmpDir: OUT }).steps) await F.run(FF, st.args, { duration: st.duration });
    assert.strictEqual(frames(o('ir.mp4')), frames(pr));
  });
  for (const [name, segs] of [['tek parça', [[3.4, 15.5]]], ['üç parça', [[0.5, 4.1], [6, 13.3], [15.2, 19]]]]) {
    await run(`akıllı kesim: ${name}, kare sayısı tam`, { input: GOP, output: o(`ak-${segs.length}.mp4`), info: gop, segments: segs, quality: 'precise', packets: gopPackets }, { audio: true });
    await t(`akıllı kesim: ${name}, gövde kopyalandı ve kareler hizalı`, async () => {
      const plan = F.buildExportPlan({ input: GOP, output: o('x.mp4'), info: gop, segments: segs, quality: 'precise', packets: gopPackets, tmpDir: OUT });
      assert.strictEqual(plan.quality, 'smart');
      assert(plan.steps.some((st) => st.args.includes('copy')));
      const want = Math.round(segs.reduce((s, [a, b]) => s + (b - a), 0) * 30);
      assert.strictEqual(frames(o(`ak-${segs.length}.mp4`)), want);
      // Hassas kayıtla kare kare aynı görüntü (kayma olsaydı benzerlik düşerdi)
      const pr = o(`akp-${segs.length}.mp4`);
      const tmpDir = fs.mkdtempSync(path.join(OUT, 'tmp-'));
      for (const st of F.buildExportPlan({ input: GOP, output: pr, info: gop, segments: segs, quality: 'precise', tmpDir }).steps) await F.run(FF, st.args, { duration: st.duration });
      require('child_process').spawnSync('ffmpeg', ['-hide_banner', '-i', o(`ak-${segs.length}.mp4`), '-i', pr, '-lavfi', 'ssim=stats_file=ss.txt', '-f', 'null', '-'], { cwd: OUT });
      const min = Math.min(...fs.readFileSync(o('ss.txt'), 'utf8').trim().split('\n').map((l) => +l.match(/All:([0-9.]+)/)[1]));
      assert(min > 0.98, `en düşük kare benzerliği ${min}`);
    });
  }
  await run('hassas: 720p + düşük kalite', { input: L, output: o('k.mp4'), info: land, start: 1, end: 4, mode: 'keep', quality: 'precise', resize: 720, compress: 'low' }, { dur: 3, w: 1280, h: 720, audio: true });
  await run('HEVC kaynak: hassas tut', { input: path.join(M, 'hevc.mp4'), output: o('f.mp4'), info: hevc, start: 1, end: 3, mode: 'keep', quality: 'precise' }, { dur: 2, codec: 'h264' });
  await run('ProRes + Türkçe/tırnaklı ad: hassas', { input: tr, output: o("çıktı 'özel' #1.mp4"), info: prores, start: 0.5, end: 2.5, mode: 'keep', quality: 'precise' }, { dur: 2, w: 640 });
  await run('sessiz kaynak: çıkar', { input: path.join(M, 'noaudio.mp4'), output: o('g.mp4'), info: noa, start: 1, end: 2, mode: 'remove', quality: 'precise' }, { dur: 4, audio: false });
  await run('hızlı: tut (kayıpsız)', { input: L, output: o('h.mp4'), info: land, start: 2, end: 6, mode: 'keep', quality: 'fast' }, { dur: 4, tol: 2.1, codec: 'h264', audio: true, fastTol: true });
  await run('hızlı: çıkar (parçala + birleştir)', { input: L, output: o('i.mp4'), info: land, start: 4, end: 6, mode: 'remove', quality: 'fast' }, { dur: 8, tol: 2.1, audio: true, fastTol: true });
  await run('hızlı: ProRes .mov çıkar, Türkçe ad', { input: tr, output: o("hızlı 'ş'.mov"), info: prores, start: 1, end: 2, mode: 'remove', quality: 'fast' }, { dur: 2, tol: 0.3, fastTol: true });
  await t('tamamı kalıyor ve yalnız ses kaldırılıyorsa yeniden kodlamaz', () => {
    const plan = F.buildExportPlan({ input: L, output: o('m.mp4'), info: land, segments: [[0, land.duration]], quality: 'precise', mute: true, tmpDir: OUT });
    assert.strictEqual(plan.quality, 'fast');
    assert(plan.steps[0].args.includes('copy'));
    // HDR (SDR'ye çevrilir) ya da ProRes kaynakta yine kodlanır
    const pr = F.buildExportPlan({ input: tr, output: o('m2.mp4'), info: prores, segments: [[0, prores.duration]], quality: 'precise', mute: true, tmpDir: OUT });
    assert.strictEqual(pr.quality, 'precise');
    const cut = F.buildExportPlan({ input: L, output: o('m3.mp4'), info: land, segments: [[1, land.duration]], quality: 'precise', mute: true, tmpDir: OUT });
    assert.strictEqual(cut.quality, 'precise');
  });
  await run('yalnız ses kaldır: kayıpsız kopya, süre tam', { input: L, output: o('m4.mp4'), info: land, segments: [[0, land.duration]], quality: 'precise', mute: true }, { dur: 10, w: 1920, h: 1080, audio: false, codec: 'h264' });
  await run('döndürülmüş, yalnız ses kaldır: kopya döndürmeyi korur', { input: path.join(M, 'rot.mp4'), output: o('m5.mp4'), info: rot, segments: [[0, rot.duration]], quality: 'precise', mute: true }, { audio: false });
  await t('kopyada döndürme bilgisi duruyor', () => {
    const side = ffprobe(o('m5.mp4')).side || [];
    assert(side.some((d) => Math.abs(d.rotation) === 90), JSON.stringify(side));
  });
  await run('hızlı istense de kırpma varsa hassasa geçer', { input: L, output: o('j.mp4'), info: land, start: 0, end: 2, mode: 'keep', quality: 'fast', crop: { x: 0, y: 0, w: 0.5625, h: 1, ratio: 1 } }, { dur: 2, w: 1080, h: 1080 });

  await t('kare: PNG + kırpma', async () => {
    const out = o('kare.png');
    await F.run(FF, F.frameArgs({ input: L, time: 3.2, info: land, crop: { x: 0.2, y: 0, w: 0.5625, h: 1, ratio: 1 }, output: out }));
    const p = ffprobe(out); assert.strictEqual(p.w, 1080); assert.strictEqual(p.h, 1080);
  });
  await t('küçük resim: JPEG baytları', async () => {
    const { stdout } = await F.capture(FF, F.thumbArgs(path.join(M, 'hevc.mp4'), 2, 72), { binary: true });
    assert(stdout.length > 1000 && stdout[0] === 0xff && stdout[1] === 0xd8);
  });
  await t('önizleme kopyası: HEVC → 720p H.264, döndürme uygulanmış', async () => {
    const out = o('proxy.mp4'); let last = 0;
    await F.run(FF, F.proxyArgs(path.join(M, 'rot.mp4'), out, rot), { duration: rot.duration, onProgress: (p) => (last = p) });
    const p = ffprobe(out); assert.strictEqual(p.w, 720); assert.strictEqual(p.h, 1280); assert(last > 0.9);
  });
  const hdr = await F.probe(FF, path.join(M, 'hdr_hlg.mov'));
  await t('probe: HDR (HLG) algılanır', () => { assert.strictEqual(hdr.hdr, true); assert.strictEqual(land.hdr, false); });
  await run('HDR: hassas → SDR bt709 H.264', { input: path.join(M, 'hdr_hlg.mov'), output: o('hdr.mp4'), info: hdr, start: 0.5, end: 2.5, mode: 'keep', quality: 'precise', crop: { x: 0.3, y: 0, w: 0.3, h: 1, ratio: 9 / 16 } }, { dur: 2, w: 608, h: 1080, codec: 'h264' });
  await t('HDR çıktı renk etiketi bt709', () => {
    const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_transfer,pix_fmt', '-of', 'json', o('hdr.mp4')]).toString());
    assert.strictEqual(j.streams[0].color_transfer, 'bt709'); assert.strictEqual(j.streams[0].pix_fmt, 'yuv420p');
  });
  await t('hata mesajları Türkçe ve yol gösterici', () => {
    const fe = F.friendlyError;
    assert.match(fe({ message: 'x', stderr: 'av_interleaved_write_frame(): No space left on device' }), /Diskte yer kalmadı/);
    assert.match(fe(Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' })), /başka bir programda açık/);
    assert.match(fe({ message: 'Error opening output file C:\\x.mp4', stderr: 'Permission denied' }), /yazma izni yok/);
    assert.match(fe({ message: 'x', stderr: 'moov atom not found' }), /bozuk/);
    assert.match(fe({ message: 'x', stderr: '/nope/x.mp4: No such file or directory' }), /bulunamadı/);
    assert.match(fe({ message: 'x', stderr: 'Could not find tag for codec h264 in stream #0' }), /\.mp4 olarak kaydet/);
    assert.strictEqual(fe(new Error('Çıktıda kalacak bir bölüm yok.')), 'Çıktıda kalacak bir bölüm yok.');
    assert.match(fe(new Error('weird internal failure')), /Video işlenemedi.*Ayrıntı: weird/);
  });
  await t('gerçek ffmpeg hatası: olmayan klasöre yazma', async () => {
    const err = await F.run(FF, ['-y', '-v', 'error', '-i', L, '-t', '0.2', '-c', 'copy', '/olmayan/klasor/x.mp4']).catch((e) => e);
    assert.match(F.friendlyError(err), /bulunamadı/);
  });
  // Çizim bindirmesi: kırmızı kutunun ortasındaki piksel çıktıda kırmızı olmalı
  const pixel = (file, x, y, t = 0.5) => {
    const buf = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `crop=2:2:${x}:${y},format=rgb24`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    return [buf[0], buf[1], buf[2]];
  };
  const isRed = ([r, g, b]) => r > 180 && g < 90 && b < 90;
  const OV = path.join(M, 'overlay.png');
  await run('bindirme: hassas tut', { input: L, output: o('ov1.mp4'), info: land, start: 1, end: 3, mode: 'keep', quality: 'fast', overlay: OV }, { dur: 2, w: 1920, h: 1080, codec: 'h264' });
  await t('bindirme: kırmızı kutu çıktıda (hızlı istense de hassasa geçer)', () => { assert(isRed(pixel(o('ov1.mp4'), 960, 540)), String(pixel(o('ov1.mp4'), 960, 540))); assert(!isRed(pixel(o('ov1.mp4'), 1700, 200))); });
  await run('bindirme + 9:16 kırp + çıkar', { input: L, output: o('ov2.mp4'), info: land, start: 3, end: 5, mode: 'remove', quality: 'precise', overlay: OV, crop: { x: (960 - 304) / 1920, y: 0, w: 0.31640625, h: 1, ratio: 9 / 16 } }, { dur: 8, w: 608, h: 1080 });
  await t('bindirme kırpmadan önce uygulanır (kutu kırpılmış karede doğru yerde)', () => { assert(isRed(pixel(o('ov2.mp4'), 960 - 656, 540)), String(pixel(o('ov2.mp4'), 304, 540))); });
  const hdrOv = await F.probe(FF, path.join(M, 'hdr_hlg.mov'));
  await run('bindirme + HDR (renk dönüşümünden sonra)', { input: path.join(M, 'hdr_hlg.mov'), output: o('ov3.mp4'), info: hdrOv, start: 0, end: 2, mode: 'keep', quality: 'precise', overlay: OV }, { dur: 2 });
  await t('HDR\'de kırmızı soluklaşmıyor', () => { assert(isRed(pixel(o('ov3.mp4'), 960, 540)), String(pixel(o('ov3.mp4'), 960, 540))); });
  await run('bindirme + döndürülmüş video', { input: path.join(M, 'rot.mp4'), output: o('ov4.mp4'), info: rot, start: 0, end: 2, mode: 'keep', quality: 'precise', overlay: path.join(M, 'overlay-rot.png') }, { dur: 2, w: 1080, h: 1920 });
  await t('döndürülmüş videoda kutu dik karede doğru yerde', () => { assert(isRed(pixel(o('ov4.mp4'), 540, 960))); });
  await run('döndürülmüş: iki parça birleşir (dik kalır)', { input: path.join(M, 'rot.mp4'), output: o('r2.mp4'), info: rot, segments: [[0, 1], [2, 3]], quality: 'precise' }, { dur: 2, w: 1080, h: 1920 });
  await t('yeniden kodlanan döndürülmüş videoda döndürme etiketi kalmaz (oynatıcı ikinci kez çevirmesin)', () => {
    for (const f of ['e.mp4', 'ov4.mp4', 'r2.mp4']) {
      const side = ffprobe(o(f)).side || [];
      assert(!side.some((d) => d.rotation && Math.abs(d.rotation) % 360), `${f}: ${JSON.stringify(side)}`);
    }
  });
  await t('kare: bindirmeli PNG', async () => {
    const out = o('kare-ov.png');
    await F.run(FF, F.frameArgs({ input: L, time: 1, info: land, crop: null, output: out, overlay: OV }));
    const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', out, '-vf', 'crop=2:2:960:540,format=rgb24', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    assert(isRed([buf[0], buf[1], buf[2]]));
  });
  // Hız: kayıtta uygulanır (setpts + atempo); kare hızı kaynağınki kalır, ses görüntüyle aynı uzunlukta
  const streams = (f) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', f]).toString()).streams;
  const avSync = (f) => {
    const st = streams(f), v = st.find((x) => x.codec_type === 'video'), a = st.find((x) => x.codec_type === 'audio');
    return { fps: eval(v.avg_frame_rate), vd: +v.duration, ad: a ? +a.duration : null };
  };
  await t('hız: atempo zinciri 0,5–2 aralığında', () => {
    assert.strictEqual(F.atempoChain(2), 'atempo=2');
    assert.strictEqual(F.atempoChain(4), 'atempo=2,atempo=2');
    assert.strictEqual(F.atempoChain(0.25), 'atempo=0.5,atempo=0.5');
    assert.strictEqual(F.atempoChain(1.5), 'atempo=1.5');
    assert.strictEqual(F.atempoChain(0.75), 'atempo=0.75');
  });
  await t('hız: akıllı kesim ve kopyalama kullanılmaz', () => {
    assert.strictEqual(F.smartCutEligible({ info: land, output: 'x.mp4', quality: 'precise', speed: 2 }), false);
    const pl = F.buildExportPlan({ input: L, output: o('sp0.mp4'), info: land, segments: [[0, 10]], quality: 'fast', speed: 2, tmpDir: OUT });
    assert.strictEqual(pl.quality, 'precise'); assert(Math.abs(pl.outDuration - 5) < 0.01);
  });
  await run('hız 2×: tek parça', { input: L, output: o('sp1.mp4'), info: land, segments: [[1, 5]], quality: 'precise', speed: 2 }, { dur: 2, audio: true });
  await t('hız 2×: 30 fps kalır, ses görüntüyle aynı uzunlukta', () => {
    const r = avSync(o('sp1.mp4'));
    assert(Math.abs(r.fps - 30) < 0.5, `fps ${r.fps}`); assert(Math.abs(r.vd - r.ad) < 0.1, JSON.stringify(r));
  });
  await run('hız 0,5×: iki parça birleşir', { input: L, output: o('sp2.mp4'), info: land, segments: [[0, 1], [3, 4]], quality: 'precise', speed: 0.5 }, { dur: 4, audio: true });
  await t('hız 0,5×: ses uzunluğu tutuyor', () => { const r = avSync(o('sp2.mp4')); assert(Math.abs(r.vd - r.ad) < 0.12, JSON.stringify(r)); });
  await run('hız 4× + 9:16 kırp + çizim', { input: L, output: o('sp3.mp4'), info: land, segments: [[0, 8]], quality: 'precise', speed: 4, overlay: OV, crop: { x: (960 - 304) / 1920, y: 0, w: 0.31640625, h: 1, ratio: 9 / 16 } }, { dur: 2, w: 608, h: 1080 });
  await run('hız 0,25× + iki parça + çizim + sessiz', { input: L, output: o('sp4.mp4'), info: land, segments: [[0, 0.5], [2, 2.5]], quality: 'precise', speed: 0.25, overlay: OV, mute: true }, { dur: 4, audio: false });
  await run('hız 1,5× + 720p + Orta', { input: L, output: o('sp5.mp4'), info: land, segments: [[0, 6]], quality: 'precise', speed: 1.5, resize: 720, level: 'medium' }, { dur: 4, h: 720 });
  await t('varsayılan ve panoya kopya H.264; HEVC yalnız istenirse', () => {
    const args = (h264, resize) => F.buildExportPlan({ input: L, output: o('h.mp4'), info: land, segments: [[0, 4]], quality: 'precise', level: 'low', cq: 35, resize, encoder: 'nvenc', h264, hevc: !h264, tmpDir: OUT }).steps[0].args.join(' ');
    assert(/hevc_nvenc/.test(args(false, 0)));
    assert(/h264_nvenc/.test(F.buildExportPlan({ input: L, output: o('h.mp4'), info: land, segments: [[0, 4]], quality: 'precise', level: 'low', cq: 35, encoder: 'nvenc', tmpDir: OUT }).steps[0].args.join(' ')), 'varsayılan H.264');
    for (const r of [0, 720]) { assert(/h264_nvenc/.test(args(true, r)), args(true, r)); assert(!/p010le|hevc/.test(args(true, r))); }
  });
  await t('boş seçim hatası', () => {
    assert.throws(() => F.buildExportPlan({ input: L, output: o('z.mp4'), info: land, start: 0, end: 10, mode: 'remove', quality: 'precise' }), /kalacak/);
  });

  // ---- Fotoğraf ----
  const PH = require('../src/photo.js');
  await t('fotoğraf: biçim seçimi', () => {
    assert.strictEqual(PH.outFormat('jpg', 'low', false), 'jpg');
    assert.strictEqual(PH.outFormat('png', 'orig', true), 'png');
    assert.strictEqual(PH.outFormat('png', 'medium', false), 'jpg');
    assert.strictEqual(PH.outFormat('png', 'medium', true), 'png');
    for (const src of ['jpg', 'png', 'webp', 'bmp', 'avif']) for (const l of ['orig', 'low']) for (const al of [true, false]) assert(['jpg', 'png'].includes(PH.outFormat(src, l, al)), 'WebP kaydedilmez');
    assert.strictEqual(PH.outFormat('webp', 'orig', false), 'jpg');
    assert.strictEqual(PH.outFormat('bmp', 'orig', false), 'png');
    assert.strictEqual(PH.outFormat('avif', 'orig', false), 'jpg');
    assert(PH.isPhoto('.JPG') && !PH.isPhoto('.gif') && PH.isHeic('.HEIC'));
    const bm = PH.bmpBytes(Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 255]), 1, 2); // üst kırmızı, alt yeşil
    assert.deepStrictEqual([bm.length, ...bm.subarray(54)], [62, 0, 255, 0, 0, 0, 0, 255, 0]);
    const an = (s) => PH.isAnimated(Uint8Array.from(Buffer.from(s, 'latin1')));
    assert(an('RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x02') && !an('RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x10') && !an('RIFF\0\0\0\0WEBPVP8 \x0a\0\0\0\x02'));
    assert(an('\x89PNG\r\n\x1a\n\0\0\0\0IHDRcrc_\0\0\0\x08acTL') && !an('\x89PNG\r\n\x1a\n\0\0\0\0IHDRcrc_\0\0\0\0IDAT'));
    assert(PH.canKeep('jpg') && PH.canKeep('png') && !PH.canKeep('webp') && !PH.canKeep('bmp'));
  });
  await t('fotoğraf: kırpma ve yüzde ile çıktı boyutu', () => {
    const info = { width: 4031, height: 3023, sar: 1 };
    assert.deepStrictEqual((({ w, h }) => [w, h])(PH.dims(info, null, 0)), [4031, 3023]);
    assert.deepStrictEqual((({ w, h }) => [w, h])(PH.dims(info, null, 50)), [2016, 1512]);
    const d = PH.dims({ width: 4000, height: 3000, sar: 1 }, { x: 0.125, y: 0, w: 0.75, h: 1, ratio: 1 }, 50);
    assert.deepStrictEqual([d.c.w, d.c.h, d.c.x, d.w, d.h], [3000, 3000, 500, 1500, 1500]);
  });
  await t('fotoğraf: kalite hedefe sığan en yüksek değerde, aralığın dışına çıkmaz', async () => {
    const enc = async (q) => ({ q, size: q * 10 });
    assert.strictEqual((await PH.pickQuality([70, 80], 900, enc)).q, 80); // hedef bol: en iyi kalite
    assert.strictEqual((await PH.pickQuality([70, 80], 100, enc)).q, 70); // hedef imkânsız: kalite korunur
    const r = await PH.pickQuality([70, 80], 750, enc);
    assert(r.q >= 73 && r.q <= 75, `q ${r.q}`);
  });
  await t('fotoğraf: EXIF taşınır, yön 1 olur, boyut yenilenir', () => {
    for (const le of [true, false]) {
      const tiff = new DataView(new ArrayBuffer(8 + 2 + 24 + 4 + 2 + 24 + 4));
      tiff.setUint16(0, le ? 0x4949 : 0x4d4d); tiff.setUint16(2, 42, le); tiff.setUint32(4, 8, le);
      const ent = (o, tag, type, val) => { tiff.setUint16(o, tag, le); tiff.setUint16(o + 2, type, le); tiff.setUint32(o + 4, 1, le); if (type === 3) tiff.setUint16(o + 8, val, le); else tiff.setUint32(o + 8, val, le); };
      tiff.setUint16(8, 2, le); ent(10, 0x0112, 3, 6); ent(22, 0x8769, 4, 38); tiff.setUint32(34, 999, le);
      tiff.setUint16(38, 2, le); ent(40, 0xa002, 4, 4000); ent(52, 0xa003, 3, 3000);
      const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...new Uint8Array(tiff.buffer)], len = body.length + 2;
      const src = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...body, 0xff, 0xda, 0, 2]);
      const seg = PH.readExif(src);
      assert.strictEqual(seg.length, len + 2);
      const plain = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xdb, 0, 2, 0xff, 0xda, 0, 2]);
      const out = PH.insertExif(plain, PH.fixExif(seg, 800, 600));
      assert.deepStrictEqual([...out.slice(0, 8)], [...plain.slice(0, 8)]);
      assert.deepStrictEqual([...out.slice(-8)], [...plain.slice(-8)]);
      const d = new DataView(PH.readExif(out).slice(10).buffer);
      assert.strictEqual(d.getUint16(18, le), 1); assert.strictEqual(d.getUint32(34, le), 0);
      assert.strictEqual(d.getUint32(48, le), 800); assert.strictEqual(d.getUint16(60, le), 600);
    }
    assert.strictEqual(PH.readExif(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2])), null);
    assert.strictEqual(PH.fixExif(Uint8Array.from([0xff, 0xe1, 0, 9, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x49]), 1, 1), null);
  });

  console.log(`\n${pass} geçti, ${fail} başarısız`);
  process.exit(fail ? 1 : 0);
})();
