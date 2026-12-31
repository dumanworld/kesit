'use strict';
// Tauri köprüsü: arayüzün kullandığı window.kesit API'sini Tauri komutlarıyla sağlar.
// Electron sürümündeki main.js mantığının karşılığı. Kesim planları ffcore.js'te (ortak).
(function () {
  const T = window.__TAURI__;
  const { invoke, Channel, convertFileSrc } = T.core;
  const P = window.KesitPath;
  const C = window.KesitCore;
  const appWindow = T.window.getCurrentWindow();

  const VIDEO_ERR_UNREADABLE = 'Bu dosya okunamadı. Bir video dosyası olduğundan emin ol.';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fileUrl = (p) => convertFileSrc(p);

  // ---- Basit olay yayıncısı ----
  const subs = {};
  const on = (name) => (cb) => {
    (subs[name] = subs[name] || new Set()).add(cb);
    return () => subs[name].delete(cb);
  };
  const emit = (name, ...a) => { for (const cb of subs[name] || []) { try { cb(...a); } catch (e) { console.error(e); } } };

  // ---- ffmpeg ----
  let jobSeq = 1;

  // ffmpeg'i çalıştırır; hata olursa Node sürümündeki gibi { message, stderr, killed } taşıyan Error fırlatır.
  async function run(args, { duration = 0, onProgress, onJob } = {}) {
    const job = jobSeq++;
    if (onJob) onJob(job);
    const ch = new Channel();
    ch.onmessage = (us) => { if (onProgress && duration > 0) onProgress(Math.min(1, us / 1e6 / duration)); };
    const r = await invoke('ff_run', { args, job, onProgress: ch });
    if (r.code !== 0) {
      const err = new Error(C.lastError(r.stderr) || `ffmpeg hata kodu ${r.code}`);
      err.killed = r.killed;
      err.stderr = r.stderr;
      throw err;
    }
    return r;
  }
  const kill = (job) => (job ? invoke('ff_kill', { job }).catch(() => {}) : Promise.resolve());
  const capture = (args, { binary = false, timeoutMs = 30000 } = {}) =>
    invoke('ff_capture', { args, binary, timeoutMs });

  async function probeInfo(file) {
    const { stderr } = await capture(['-hide_banner', '-i', file]);
    if (C.probeError(stderr)) throw new Error(VIDEO_ERR_UNREADABLE);
    const info = C.parseProbe(stderr);
    if (!info.hasVideo) throw new Error('Bu dosyada video bulunamadı.');
    return info;
  }

  // ---- Dosya yardımcıları ----
  const exists = (p) => invoke('fs_exists', { path: p });
  const rename = (from, to) => invoke('fs_rename', { from, to });
  const remove = (p) => invoke('fs_remove', { path: p }).catch(() => {});
  const setHidden = (p, hidden) => invoke('set_hidden', { path: p, hidden }).catch(() => {});
  const trash = (p) => invoke('trash_item', { path: p });
  const mkdtemp = (prefix) => invoke('fs_mkdtemp', { prefix });
  const errObj = (e) => (e instanceof Error ? e : new Error(String(e)));

  async function uniquePath(dir, base, ext) {
    let p = P.join(dir, `${base}${ext}`);
    let i = 2;
    while (await exists(p)) p = P.join(dir, `${base}_${i++}${ext}`);
    return p;
  }

  // Windows'ta dosya kısa süre kilitli kalabilir; birkaç kez dener.
  async function retry(fn, tries = 15, wait = 200) {
    for (let i = 0; ; i++) {
      try { return await fn(); } catch (e) {
        if (i >= tries - 1) throw errObj(e);
        await sleep(wait);
      }
    }
  }

  // Çizim katmanı (saydam PNG, data URL) ffmpeg'e dosya olarak verilir.
  async function writeOverlay(dataUrl, dir) {
    const m = /^data:image\/png;base64,(.+)$/.exec(dataUrl || '');
    if (!m) throw new Error('Çizim katmanı okunamadı.');
    const p = P.join(dir, 'cizimler.png');
    await invoke('fs_write_base64', { path: p, data: m[1] });
    return p;
  }

  // ---- Geri alınabilir kaydetme (main.js ile aynı akış) ----
  let pendingBackup = null; // { original, backup }
  let thumbStop = 0, thumbsRunning = Promise.resolve();

  async function commitBackup() {
    const pb = pendingBackup;
    pendingBackup = null;
    if (!pb) return { backupKept: null };
    try {
      await retry(() => trash(pb.backup), 5);
      return { backupKept: null };
    } catch (_) {
      await setHidden(pb.backup, false);
      return { backupKept: pb.backup };
    }
  }

  async function replaceOriginal(original, temp) {
    await commitBackup();
    const dir = P.dirname(original), ext = P.extname(original);
    const backup = await uniquePath(dir, `.${P.basename(original, ext)}.kesit-yedek`, ext);
    await retry(() => rename(original, backup));
    try {
      await retry(() => rename(temp, original), 5);
    } catch (e) {
      await rename(backup, original).catch(() => {});
      throw e;
    }
    await setHidden(backup, true);
    pendingBackup = { original, backup };
  }

  async function undoSave() {
    const pb = pendingBackup;
    if (!pb || !(await exists(pb.backup))) return { ok: false, error: 'Geri alınacak bir kaydetme yok.' };
    const ext = P.extname(pb.original);
    const edited = await uniquePath(P.dirname(pb.original), `.${P.basename(pb.original, ext)}.kesit-duzenlenen`, ext);
    try {
      await retry(() => rename(pb.original, edited));
      try {
        await retry(() => rename(pb.backup, pb.original), 5);
      } catch (e) {
        await rename(edited, pb.original).catch(() => {});
        throw e;
      }
    } catch (e) {
      return { ok: false, retry: true, error: C.friendlyError(errObj(e)) }; // yedek duruyor: tekrar denenebilir
    }
    pendingBackup = null;
    await setHidden(pb.original, false);
    try { await retry(() => trash(edited), 5); } catch (_) { await remove(edited); }
    return { ok: true, file: pb.original };
  }

  // ---- Önizleme kopyası ----
  let proxyJob = 0;
  let proxyToken = 0;
  const proxyCache = new Map(); // dosya yolu → { key: 'boyut:zaman', out }

  // ---- Dışa aktarma ----
  let exportJob = 0;
  let exportCanceled = false;

  // NVIDIA ekran kartıyla kodlama: null = henüz denenmedi, true = çalışıyor, false = yok (işlemci kullanılır)
  let nvencOk = null;
  async function exportVideo(opts) {
    const overwrite = !!opts.overwrite;
    if (overwrite) {
      const ext = P.extname(opts.input).toLowerCase();
      const q = opts.crop || opts.resize || opts.target || opts.level || (opts.speed && opts.speed !== 1) || (opts.compress && opts.compress !== 'high') ? 'precise' : opts.quality;
      if (q === 'precise' && ext === '.webm') {
        return { ok: false, error: 'WebM dosyasının üzerine hassas modda yazılamıyor. Farklı kaydet ile MP4 olarak kaydet.' };
      }
      const base = P.basename(opts.input, P.extname(opts.input));
      opts = { ...opts, output: P.join(P.dirname(opts.input), `.${base}.kesit-gecici-${Date.now()}${P.extname(opts.input)}`) };
    } else if (P.same(opts.output, opts.input)) {
      return { ok: false, error: 'Farklı kaydette kaynak dosya seçilemez. Üzerine yazmak için Kaydet\'i kullan.' };
    }
    sampleSeq++; kill(sampleJob); // boyut ölçümü kaydı yavaşlatmasın
    const tmpDir = await mkdtemp('is-');
    exportCanceled = false;
    let plan;
    try {
      if (opts.overlay) opts = { ...opts, overlay: await writeOverlay(opts.overlay, tmpDir) };
      opts = { ...opts, canRotate: true }; // paketteki ffmpeg 8: -display_rotation var
      if (C.smartCutEligible(opts)) {
        // Akıllı kesim için anahtar kareleri oku (yalnız paket başlıkları; uzun videoda da birkaç saniye)
        emit('export-progress', { p: 0, label: 'Anahtar kareler okunuyor' });
        try {
          const r = await capture(C.packetArgs(opts.input), { timeoutMs: 180000 });
          const r2 = r.code === 0 ? await capture(C.idrArgs(opts.input), { timeoutMs: 180000 }) : null;
          const packets = r2 && r2.code === 0 ? C.markIdr(C.parsePackets(r.stdout || ''), C.parsePackets(r2.stdout || '')) : null;
          if (packets) opts = { ...opts, packets };
        } catch (_) { /* olmazsa tamamı kodlanır */ }
      }
      plan = C.buildExportPlan({ ...opts, tmpDir, encoder: nvencOk === false ? 'x264' : 'nvenc' });
    } catch (e) {
      invoke('fs_remove_dir', { path: tmpDir }).catch(() => {});
      return { ok: false, error: errObj(e).message };
    }
    const runPlan = async () => {
      const total = plan.steps.reduce((s, x) => s + x.duration, 0) || 1;
      let done = 0;
      for (const step of plan.steps) {
        if (exportCanceled) throw Object.assign(new Error('İptal edildi'), { killed: true });
        if (step.writeFile) await invoke('fs_write_text', { path: step.writeFile.path, text: step.writeFile.content });
        // gpu: bu adım videoyu ekran kartıyla mı kodluyor (NVENC); null = kodlama yok (kopyalama)
        const gpu = step.args.includes('-c:v') ? step.args.some((x) => /_nvenc$/.test(x)) : null;
        emit('export-progress', { p: done / total, label: step.label, gpu });
        await run(step.args, {
          duration: step.duration,
          onProgress: (p) => emit('export-progress', { p: (done + p * step.duration) / total, label: step.label, gpu }),
          onJob: (j) => { exportJob = j; }
        });
        done += step.duration;
      }
    };
    try {
      // NVIDIA kartı ya da sürücüsü yoksa aynı kaydı işlemciyle (x264) baştan yap ve bu oturumda bir daha deneme.
      const runWithFallback = async () => {
        const usesNvenc = plan.steps.some((st) => st.args.some((x) => /_nvenc$/.test(x)));
        try {
          await runPlan();
          if (usesNvenc) nvencOk = true;
        } catch (e) {
          if (plan.quality === 'gpu' || !usesNvenc || exportCanceled || (e && e.killed) || !C.nvencFailed(e && e.stderr)) throw e; // kart yolu dışarıda normal NVENC yoluna döner
          if (!nvencOk) nvencOk = false; // daha önce çalıştıysa yalnız bu kayıt için (ör. kartın kabul etmediği boyut) işlemciye geç
          await remove(opts.output);
          plan = C.buildExportPlan({ ...opts, tmpDir, encoder: 'x264' });
          await runPlan();
        }
      };
      try {
        await runWithFallback();
        if (plan.quality === 'smart') {
          // Denetim: çıktıdaki kare sayısı beklenenden belirgin farklıysa (eksik kare) tam kodlamayla yeniden yap
          emit('export-progress', { p: 1, label: 'Denetleniyor' });
          const r = await capture(C.packetArgs(opts.output), { timeoutMs: 180000 });
          const got = r.code === 0 ? C.parsePackets(r.stdout || '') : null;
          if (!got || Math.abs(got.pts.length - plan.expectedFrames) > 2 * plan.steps.length) throw new Error('akıllı kesim denetimi');
        }
      } catch (e) {
        // Akıllı kesim ya da tamamen kartta küçültme bu dosyada olmadıysa normal yoldan baştan yap.
        if (!['smart', 'gpu'].includes(plan.quality) || exportCanceled || (e && e.killed)) throw e;
        await remove(opts.output);
        opts = { ...opts, packets: null, noGpuScale: true };
        plan = C.buildExportPlan({ ...opts, tmpDir, encoder: nvencOk === false ? 'x264' : 'nvenc' });
        await runWithFallback();
      }
      emit('export-progress', { p: 1, label: 'Bitti' });
      if (overwrite) {
        emit('export-progress', { p: 1, label: 'Dosya değiştiriliyor' });
        try {
          await replaceOriginal(opts.input, opts.output);
          return { ok: true, output: opts.input, overwritten: true, undoable: true, outW: plan.outW, outH: plan.outH, duration: plan.outDuration };
        } catch (e) {
          return { ok: false, error: `${C.friendlyError(errObj(e))} Yeni video hazır, şurada duruyor: ${opts.output}`, keepOutput: true };
        }
      }
      return { ok: true, output: opts.output, outW: plan.outW, outH: plan.outH, duration: plan.outDuration };
    } catch (e) {
      await remove(opts.output);
      if (exportCanceled || (e && e.killed)) return { ok: false, canceled: true };
      return { ok: false, error: C.friendlyError(errObj(e)) };
    } finally {
      exportJob = 0;
      invoke('fs_remove_dir', { path: tmpDir }).catch(() => {});
    }
  }

  // ---- Tahmini boyut: seçili ayarlarla videonun üç yerinden 2'şer saniye gerçekten kodlanır ----
  // Kaynağın bit hızından tahmin, kalite düşünce hiç tutmuyordu; kodlayıcının bu videoda ne yaptığını ölçmek gerekiyor.
  let sampleJob = 0, sampleSeq = 0;
  async function sampleBitrate(o) {
    const seq = ++sampleSeq;
    await kill(sampleJob);
    // Örnekler kalan parçalardan alınır: çıktının %25, %50 ve %75'ine denk gelen kaynak anları
    const kept = (o.segments && o.segments.length ? o.segments : [[0, o.info.duration]]).filter(([a, b]) => b > a);
    const total = kept.reduce((s, [a, b]) => s + (b - a), 0);
    const at = (x) => { for (const [a, b] of kept) { if (x <= b - a) return [a, b, a + x]; x -= b - a; } const l = kept[kept.length - 1]; return [l[0], l[1], l[1]]; };
    const segs = total <= 8 ? kept.map((x) => x.slice()) : [0.25, 0.5, 0.75].map((f) => {
      const [a, b, t] = at(total * f);
      const s0 = Math.max(a, Math.min(t - 1, b - 2));
      return [s0, Math.min(b, s0 + 2)];
    });
    const secs = segs.reduce((s, [a, b]) => s + (b - a), 0);
    const dir = await mkdtemp('olcum-');
    const out = P.join(dir, 'ornek' + (/^\.[a-z0-9]+$/i.test(o.ext || '') ? o.ext : '.mp4'));
    try {
      const attempt = async (noGpuScale) => {
        const plan = C.buildExportPlan({ input: o.input, output: out, info: o.info, segments: segs, quality: 'precise',
          crop: o.crop, resize: o.resize, compress: o.compress, level: o.level, cq: o.cq, mute: o.mute, speed: o.speed, canRotate: true, noGpuScale,
          encoder: nvencOk === false ? 'x264' : 'nvenc', tmpDir: dir });
        for (const st of plan.steps) {
          if (seq !== sampleSeq) throw Object.assign(new Error('eski'), { stale: true });
          if (st.writeFile) await invoke('fs_write_text', { path: st.writeFile.path, text: st.writeFile.content });
          await run(st.args, { onJob: (j) => { sampleJob = j; } });
        }
        return plan.quality;
      };
      // Kayıttaki gibi: kart yolu bu videoda açılmazsa normal yoldan ölç
      try { await attempt(false); } catch (e) { if (e.stale) return { ok: false, stale: true }; await attempt(true); }
      const st = await invoke('fs_stat', { path: out });
      if (!st || !st.size) return { ok: false };
      return { ok: true, bps: st.size / secs };
    } catch (e) {
      return { ok: false };
    } finally {
      sampleJob = 0;
      invoke('fs_remove_dir', { path: dir }).catch(() => {});
    }
  }

  // ---- Kalite aşamaları: ölç, cq'yu yaklaşık hedefe kaydır ----
  // o: { input, info, size (kaynak bayt), segments, crop, resize (elle, 0 = yok), level, mute, ext }
  // Döner: { cq, resize, bps (tahmini bayt/sn), target, short (hedefe varılamadı: video zaten sıkıştırılmış) }
  const G = window.KesitGeometry;
  let levelCache = { key: null, val: null };
  async function resolveLevel(o) {
    const L = C.LEVELS[o.level];
    if (!L) return null;
    const key = JSON.stringify([o.input, o.size, o.segments, o.crop, o.resize, o.level, o.mute, o.ext, o.speed || 1, nvencOk === false]);
    if (levelCache.key === key) return levelCache.val;
    const info = o.info, D = info.duration || 1;
    const kept = (o.segments && o.segments.length ? o.segments : [[0, D]]);
    const outDur = kept.reduce((s, [a, b]) => s + Math.max(0, Math.min(b, D) - a), 0) || D;
    const base = G.videoFilter({ info: { ...info, hdr: false }, crop: o.crop, resize: 0 });
    const manual = G.videoFilter({ info: { ...info, hdr: false }, crop: o.crop, resize: o.resize || 0 });
    // Kırpılan ya da elle küçültülen videoda hedef de piksel payıyla iner (aşama yine benzer kalite demek)
    const pf = Math.min(1, (manual.outW * manual.outH) / ((info.width * info.height) || 1)) ** 0.75;
    // Hızlandırılan videoda kareler atlanır, dosya da o kadar küçülür; yavaşlatılanda tekrarlanan kareler neredeyse yer kaplamaz
    const sf = o.speed > 1 ? 1 / o.speed : 1;
    const target = (o.size || 0) * (outDur / D) * L.ratio * pf * sf;
    const resize = o.resize || 0; // çözünürlük kendiliğinden düşürülmez (ölçümde çoğu videoda daha kötüydü)
    const sample = (cq) => sampleBitrate({ input: o.input, info, segments: kept, crop: o.crop, resize, mute: o.mute, speed: o.speed, ext: o.ext, level: o.level, cq });
    let cq = L.start, bps = 0;
    const r0 = await sample(cq);
    if (r0.stale) return { stale: true };
    if (r0.ok) {
      bps = r0.bps;
      const next = C.levelCq(o.level, bps * outDur, target);
      if (next !== cq) {
        const r1 = await sample(next);
        if (r1.stale) return { stale: true };
        cq = next;
        if (r1.ok) bps = r1.bps;
        else bps *= (1 - 0.11) ** (next - L.start);
      }
    }
    // keep: video zaten sıkıştırılmış, en düşük kalitede bile kaynağın ~%95'inden küçük çıkmıyor.
    // Görüntüye dokunulmadıysa yeniden kodlanmaz (orijinal kalitede kaydedilir); dokunulduysa yine kodlanır.
    const srcShare = target / L.ratio;
    const val = { cq, resize, bps, target, short: !!bps && bps * outDur > target * 1.3, keep: !!bps && bps * outDur > srcShare * 0.95 };
    levelCache = { key, val };
    return val;
  }
  // Kaydet: aşama seçiliyse önce ayarı bul (panel açıkken ölçülmüşse hazırdır), sonra kodla
  async function exportLevel(opts) {
    emit('export-progress', { p: 0, label: 'Kalite ayarlanıyor' });
    const lv = await resolveLevel({ ...opts, ext: P.extname(opts.overwrite ? opts.input : opts.output).toLowerCase() || '.mp4' });
    const L = C.LEVELS[opts.level];
    const ok = lv && !lv.stale;
    const kept = ok && lv.keep && !opts.crop && !opts.resize && !opts.overlay && !(opts.speed && opts.speed !== 1);
    const D = opts.info.duration || 0;
    const whole = (opts.segments || []).length === 1 && opts.segments[0][0] <= 0.05 && opts.segments[0][1] >= D - 0.05 && !(opts.mute && opts.info.hasAudio);
    const sameKind = (a, b) => { const k = (x) => (/^\.(mp4|mov|m4v)$/i.test(x) ? 'mov' : x.toLowerCase()); return k(P.extname(a)) === k(P.extname(b)); };
    if (kept && whole) {
      // Videonun tamamı kalıyor: dosyayı olduğu gibi kopyala (kopyalama yolu kaynağın düzenleme listesini
      // uygulamıyordu: başta kesilmiş saniyeler geri geliyordu). Üstüne kaydetmede yapılacak bir şey yok.
      if (opts.overwrite || opts.inPlace) return { ok: true, unchanged: true, output: opts.input, size: opts.size, kept: true };
      if (sameKind(opts.input, opts.output)) {
        try {
          await invoke('fs_copy', { from: opts.input, to: opts.output });
          emit('export-progress', { p: 1, label: 'Bitti' });
          return { ok: true, output: opts.output, size: opts.size, kept: true };
        } catch (_) { /* kopyalanamadıysa aşağıdaki yoldan */ }
      }
    }
    const r = kept
      ? await exportVideo({ ...opts, compress: 'high', level: null }) // akıllı kesim / kopya: kalite kaybı yok
      : await exportVideo({ ...opts, compress: 'high', level: opts.level, cq: ok ? lv.cq : L.start, resize: opts.resize || 0 });
    if (!r.ok) return r;
    const st = await invoke('fs_stat', { path: r.output }).catch(() => null);
    return { ...r, size: st && st.size ? st.size : 0, short: !!(ok && lv.short), kept };
  }
  // Sağ tık menüsü: tüm video küçültülür; orijinalin üstüne yazılır ya da (copy) yanına ad_kucuk olarak kaydedilir.
  // Güvenli sıra: önce aynı klasörde geçici dosyaya kodlanır; başarılı ve gerçekten küçükse orijinalle yer değiştirir,
  // orijinal Geri Dönüşüm Kutusu'na gider (yanlışlıkla seçilirse geri alınabilsin). Küçülmediyse orijinale dokunulmaz.
  // MP4/MOV/M4V/MKV aynı uzantıda kalır; diğerleri (AVI, WMV …) küçülürse aynı adla .mp4 olur
  // (zaten sıkıştırılmış olduğu için yeniden kodlanmayan dosya eski biçiminde kalır).
  async function shrinkInPlace({ input, info, size, level, copy = false, stop = () => false }) {
    const ext = P.extname(input).toLowerCase();
    const outExt = ['.mp4', '.mov', '.m4v', '.mkv'].includes(ext) ? ext : '.mp4';
    const temp = shrinkTemp(input, outExt);
    const r = await exportLevel({ input, output: temp, info, size, level, segments: [[0, info.duration]], quality: 'precise', inPlace: true });
    if (!r.ok) return r;
    if (r.unchanged) return { ok: true, unchanged: true, output: input, size };
    if (!(r.size > 0) || r.size >= size * 0.98) {
      await remove(temp);
      return { ok: true, unchanged: true, output: input, size };
    }
    if (exportCanceled || stop()) { // kodlama bittikten sonra İptal'e basıldı: orijinal yerinde kalsın
      await remove(temp);
      return { ok: false, canceled: true };
    }
    return placeShrunk({ input, temp, outExt, size: r.size, copy });
  }
  const shrinkTemp = (input, ext) => P.join(P.dirname(input), `.${P.basename(input, P.extname(input))}.kesit-gecici-${Date.now()}${ext}`);
  // Küçültülmüş geçici dosyayı yerine koyar (video ve fotoğraf). Kopyada orijinale hiç dokunulmaz.
  async function placeShrunk({ input, temp, outExt, size, copy, suffix = '_kucuk' }) {
    const dir = P.dirname(input), base = P.basename(input, P.extname(input));
    emit('export-progress', { p: 1, label: copy ? 'Kopyası kaydediliyor' : 'Dosya değiştiriliyor' });
    try {
      if (copy) {
        const output = await uniquePath(dir, base + suffix, outExt);
        await retry(() => rename(temp, output), 5);
        return { ok: true, output, size };
      }
      if (outExt.toLowerCase() === P.extname(input).toLowerCase()) {
        await replaceOriginal(input, temp);
        const { backupKept } = await commitBackup(); // orijinal Geri Dönüşüm Kutusu'na
        return { ok: true, output: input, size, backupKept };
      }
      const output = await uniquePath(dir, base, outExt);
      await retry(() => rename(temp, output), 5);
      let backupKept = null;
      try { await retry(() => trash(input), 5); } catch (_) { backupKept = input; }
      return { ok: true, output, size, backupKept };
    } catch (e) {
      return { ok: false, error: `${C.friendlyError(errObj(e))} Yeni dosya şurada duruyor: ${temp}` };
    }
  }

  // ---- Fotoğraf ----
  const blobBase64 = (blob) => new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(',')[1] || '');
    fr.onerror = () => rej(new Error('Fotoğraf okunamadı.'));
    fr.readAsDataURL(blob);
  });
  const readBlob = async (p) => {
    const r = await fetch(fileUrl(p), { cache: 'no-store' });
    if (!r.ok) throw new Error('Görsel okunamadı');
    return r.blob();
  };
  const photoError = (e) => {
    const msg = C.friendlyError(errObj(e));
    return /^Video işlenemedi/.test(msg) ? `Fotoğraf dosyası okunamadı ya da yazılamadı. (Ayrıntı: ${String(errObj(e).message).slice(0, 140)})` : msg;
  };
  // Panodan gelen (geçici klasördeki) dosyanın kaydedileceği klasör; diğer dosyalarda null
  const pasteDir = (file) => invoke('clipboard_save_dir', { path: file }).catch(() => null);
  const saveDir = async (file) => (await pasteDir(file)) || P.dirname(file);
  async function openPhoto(file) {
    try {
      const st = await invoke('fs_stat', { path: file });
      if (!st) throw new Error('Dosya bulunamadı; taşınmış ya da silinmiş olabilir.');
      const blob = await readBlob(file);
      const animated = window.KesitPhoto.isAnimated(new Uint8Array(await blob.arrayBuffer()));
      return { ok: true, file, name: P.basename(file), blob, animated, pasted: !!(await pasteDir(file)) };
    } catch (e) {
      return { ok: false, error: photoError(e) };
    }
  }
  // Önce aynı klasörde gizli geçici dosyaya yazılır, sonra yerine konur: yarım kalan yazma hiçbir dosyayı bozmaz.
  async function savePhoto({ blob, input, output, overwrite }) {
    if (!overwrite && P.same(output, input)) return { ok: false, error: 'Farklı kaydette kaynak dosya seçilemez. Üzerine yazmak için Orijinalin üstüne kaydet\'i kullan.' };
    const target = overwrite ? input : output;
    const temp = P.join(P.dirname(target), `.${P.basename(target, P.extname(target))}.kesit-gecici-${Date.now()}${P.extname(target)}`);
    try {
      await invoke('fs_write_base64', { path: temp, data: await blobBase64(blob) });
      if (overwrite) await replaceOriginal(input, temp);
      else await retry(() => rename(temp, output), 5);
      return { ok: true, output: target };
    } catch (e) {
      await remove(temp);
      return { ok: false, error: photoError(e) };
    }
  }

  // Sağ tık menüsü: fotoğraf. Videodaki kurallar geçerli: ≥%2 küçülmediyse orijinale dokunulmaz.
  // format ('jpg' | 'png' | 'webp' | 'bmp') verilirse küçültmek yerine uzantısını değiştirir; kopya aynı adla, yeni uzantıyla kaydedilir.
  async function shrinkPhoto({ input, level, format = null, copy = false, stop = () => false }) {
    const F = window.KesitPhoto;
    const ext = P.extname(input);
    let url = null, temp = null;
    try {
      const st = await invoke('fs_stat', { path: input });
      if (!st) throw new Error('Dosya bulunamadı; taşınmış ya da silinmiş olabilir.');
      const blob = await readBlob(input), before = blob.size;
      if (F.isAnimated(new Uint8Array(await blob.arrayBuffer()))) return { ok: false, error: format ? 'Hareketli görsellerin uzantısı değiştirilemiyor.' : 'Hareketli görseller küçültülemiyor.' };
      url = URL.createObjectURL(blob);
      const img = new Image();
      img.src = url;
      try { await img.decode(); } catch (_) { return { ok: false, error: 'Fotoğraf açılamadı. Dosya bozuk olabilir.' }; }
      if (stop()) return { ok: false, canceled: true };
      const src = F.FORMAT[ext.toLowerCase()];
      if (format && src === format) return { ok: true, unchanged: true, output: input, size: before, before, note: `Zaten ${format.toUpperCase()}` };
      const r = await F.encode({ img, blob, src, ext, info: { width: img.naturalWidth, height: img.naturalHeight }, crop: null, scale: 0, level: format ? 'orig' : level, format, draw: null, stop });
      if (stop()) return { ok: false, canceled: true };
      if (!format && (r.kept || r.blob.size >= before * 0.98)) {
        return { ok: true, unchanged: true, output: input, size: before, before, note: src === 'png' && r.format === 'png' ? 'Saydam PNG kalite düşürerek küçülmüyor' : null };
      }
      temp = shrinkTemp(input, r.ext);
      await invoke('fs_write_base64', { path: temp, data: await blobBase64(r.blob) });
      if (stop()) { await remove(temp); return { ok: false, canceled: true }; }
      return { ...(await placeShrunk({ input, temp, outExt: r.ext, size: r.blob.size, copy, suffix: format ? '' : undefined })), before };
    } catch (e) {
      if (temp) await remove(temp);
      return stop() ? { ok: false, canceled: true } : { ok: false, error: photoError(e) };
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  // ---- Yakınlaştırma ----
  const ZOOM_MIN = 0.8, ZOOM_MAX = 1.5;
  let settings = {};
  const settingsReady = invoke('get_settings').then((s) => { settings = s || {}; }).catch(() => {});
  async function applyZoom(z, announce) {
    z = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) * 10) / 10;
    await invoke('set_zoom', { zoom: z }).catch(() => {});
    if (settings.zoom !== z) {
      settings.zoom = z;
      invoke('set_settings', { value: settings }).catch(() => {});
    }
    if (announce) emit('zoom-changed', z);
    return z;
  }
  settingsReady.then(() => { if (appWindow.label === 'main' && settings.zoom && settings.zoom !== 1) applyZoom(settings.zoom, false); });

  // ---- Pencere başlığı ve özel başlık çubuğu ----
  const syncTitle = () => {
    const title = document.title || 'Kesit';
    const tb = document.getElementById('tbTitle');
    if (tb) tb.textContent = title;
    appWindow.setTitle(title).catch(() => {});
  };
  document.addEventListener('DOMContentLoaded', () => {
    const t = document.querySelector('title');
    if (t) new MutationObserver(syncTitle).observe(t, { childList: true, characterData: true, subtree: true });
    syncTitle();
    const bMin = document.getElementById('btnWinMin');
    const bMax = document.getElementById('btnWinMax');
    const bClose = document.getElementById('btnWinClose');
    if (bMin) bMin.addEventListener('click', () => appWindow.minimize().catch(() => {}));
    if (bMax) bMax.addEventListener('click', () => appWindow.toggleMaximize().catch(() => {}));
    if (bClose) bClose.addEventListener('click', () => appWindow.close().catch(() => {}));
    const syncMax = () => appWindow.isMaximized().then((m) => {
      if (!bMax) return;
      bMax.classList.toggle('maximized', m);
      bMax.title = m ? 'Önceki boyut' : 'Ekranı kapla';
      bMax.setAttribute('aria-label', bMax.title);
    }).catch(() => {});
    syncMax();
    appWindow.onResized(syncMax).catch(() => {});
    window.addEventListener('blur', () => document.documentElement.classList.add('unfocused'));
    window.addEventListener('focus', () => document.documentElement.classList.remove('unfocused'));
  });

  // ---- Sürükle bırak (dosya yolu yalnızca yerel olaydan gelir) ----
  T.event.listen('tauri://drag-enter', () => document.body.classList.add('dragging'));
  T.event.listen('tauri://drag-leave', () => document.body.classList.remove('dragging'));
  const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.jfif', '.webp', '.gif', '.bmp', '.avif']);
  T.event.listen('tauri://drag-drop', (e) => {
    document.body.classList.remove('dragging');
    const p = ((e.payload && e.payload.paths) || [])[0];
    if (!p) return;
    emit(IMAGE_EXT.has(P.extname(p).toLowerCase()) ? 'open-image' : 'open-file', p);
  });
  T.event.listen('open-file', (e) => { if (e.payload) emit('open-file', e.payload); });
  T.event.listen('pending-files', () => emit('pending-files'));

  // ---- Kapanırken bekleyen yedeği Geri Dönüşüm Kutusu'na gönder ----
  let beforeClose = null; // arayüz: kaydedilmemiş değişiklikleri sorar, false dönerse kapanmaz
  appWindow.onCloseRequested(async (event) => {
    if (beforeClose && !(await beforeClose())) { event.preventDefault(); return; }
    if (exportJob) await kill(exportJob);
    if (proxyJob) await kill(proxyJob);
    if (pendingBackup) await commitBackup();
  });

  window.kesit = {
    nativeDrop: true,
    takePending: () => invoke('take_pending'),
    openDialog: () => invoke('pick_video'),

    probe: async (file) => {
      try {
        const info = await probeInfo(file);
        const st = await invoke('fs_stat', { path: file });
        if (!st) throw new Error('Dosya bulunamadı; taşınmış ya da silinmiş olabilir.');
        return { ok: true, info, file, name: P.basename(file), size: st.size, url: fileUrl(file), pasted: !!(await pasteDir(file)) };
      } catch (e) {
        return { ok: false, error: C.friendlyError(errObj(e)) };
      }
    },

    // Küçük resimler hazır oldukça onThumb(i, src) ile tek tek verilir; şerit hepsini beklemeden dolar.
    // Geri almadan önce: küçük resim çıkaran ffmpeg'ler dosyayı açık tutar, Windows yerini değiştirtmez
    stopThumbs: async () => { thumbStop++; await thumbsRunning.catch(() => {}); },
    thumbs: async ({ file, duration, count, height, onThumb }) => {
      const stopAt = thumbStop;
      const times = Array.from({ length: count }, (_, i) => Math.min(duration - 0.05, ((i + 0.5) / count) * duration));
      const out = new Array(count).fill(null);
      let next = 0;
      const worker = async () => {
        while (next < count && stopAt === thumbStop) {
          const i = next++;
          try {
            const { stdout } = await capture(C.thumbArgs(file, Math.max(0, times[i]), height), { binary: true, timeoutMs: 20000 });
            if (stdout.length > 140) out[i] = 'data:image/jpeg;base64,' + stdout;
          } catch (_) { /* bu kareyi atla */ }
          if (out[i] && onThumb) onThumb(i, out[i]);
        }
      };
      // Her ffmpeg tek iş parçacığıyla çalışır; birkaçı aynı anda koşunca toplamda daha çabuk biter.
      const n = Math.max(2, Math.min(6, Math.floor((navigator.hardwareConcurrency || 4) / 2) + 1));
      const all = Promise.all(Array.from({ length: n }, worker));
      thumbsRunning = all;
      await all;
      return out;
    },

    proxy: async ({ file, info }) => {
      await kill(proxyJob);
      const token = ++proxyToken;
      // Aynı dosya (aynı boyut ve değişiklik zamanı) bu oturumda zaten hazırlandıysa o kopya kullanılır:
      // üzerine kaydettikten sonra geri alınca ya da dosyayı yeniden açınca baştan kodlanmaz.
      const st = await invoke('fs_stat', { path: file }).catch(() => null);
      const key = st ? `${st.size}:${st.modified}` : null;
      const hit = key && proxyCache.get(file);
      if (hit && hit.key === key && (await exists(hit.out))) return { ok: true, url: fileUrl(hit.out) };
      if (token !== proxyToken) return { ok: false, canceled: true };
      const root = await invoke('temp_root');
      const out = P.join(root, `onizleme-${token}.mp4`);
      try {
        await run(C.proxyArgs(file, out, info), {
          duration: info.duration,
          onProgress: (p) => { if (token === proxyToken) emit('proxy-progress', p); },
          onJob: (j) => { proxyJob = j; }
        });
        if (token !== proxyToken) return { ok: false, canceled: true };
        if (key) proxyCache.set(file, { key, out });
        return { ok: true, url: fileUrl(out) };
      } catch (e) {
        return { ok: false, canceled: token !== proxyToken || !!(e && e.killed), error: C.friendlyError(errObj(e)) };
      }
    },
    cancelProxy: async () => { proxyToken++; await kill(proxyJob); },

    openPhoto,
    savePhoto,
    saveDialog: async ({ input, suffix, ext, kind }) => {
      const dir = await saveDir(input);
      const base = P.basename(input, P.extname(input)) + suffix;
      const png = kind === 'png';
      let p = await invoke('pick_save', {
        title: png ? 'Kareyi kaydet' : kind === 'photo' ? 'Fotoğrafı kaydet' : 'Videoyu dışa aktar',
        defaultPath: await uniquePath(dir, base, ext),
        filterName: png ? 'PNG görseli' : kind === 'photo' ? 'Fotoğraf' : 'Video',
        ext
      });
      if (!p) return null;
      if (!P.extname(p)) p += ext;
      return p;
    },

    // Kaydet: orijinalin yanına yeni bir sürüm (ad_kesit.mp4, ad_kesit_2.mp4 …); pencere açmaz.
    nextVersionPath: async ({ input, suffix, ext }) =>
      uniquePath(await saveDir(input), P.basename(input, P.extname(input)) + suffix, ext),

    exportVideo,
    shrinkInPlace,
    shrinkPhoto,
    exportLevel,
    resolveLevel,
    sampleBitrate,
    cancelExport: async () => { exportCanceled = true; await kill(exportJob); },

    saveFrame: async (opts) => {
      let dir = null;
      try {
        if (opts.overlay) { dir = await mkdtemp('kare-'); opts = { ...opts, overlay: await writeOverlay(opts.overlay, dir) }; }
        await run(C.frameArgs(opts));
        return { ok: true, output: opts.output };
      } catch (e) {
        return { ok: false, error: C.friendlyError(errObj(e)) };
      } finally {
        if (dir) invoke('fs_remove_dir', { path: dir }).catch(() => {});
      }
    },

    undoSave,
    commitSave: () => commitBackup(),
    clipboardFiles: () => invoke('clipboard_files'),
    // Panodaki görsel (ör. ekran görüntüsü) dosya değildir: açılabilsin diye geçici klasöre yazılır
    saveClipboardImage: async (blob) => {
      const ext = { 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/bmp': '.bmp' }[blob.type] || '.png';
      const path = await invoke('clipboard_target', { name: `Yapıştırılan fotoğraf${ext}` });
      await invoke('fs_write_base64', { path, data: await blobBase64(blob) });
      return path;
    },
    showInFolder: (p) => invoke('reveal', { path: p }).catch(() => {}),
    openPath: (p) => invoke('open_path', { path: p }).then(() => '', (e) => String(e)),
    pathForFile: () => '',

    onOpenFile: on('open-file'),
    onPendingFiles: on('pending-files'),
    onOpenImage: on('open-image'),
    onBeforeClose: (fn) => { beforeClose = fn; },
    pickImage: () => invoke('pick_image'),
    readImage: readBlob,
    clipboardTarget: ({ input, ext }) => invoke('clipboard_target', { name: P.basename(input, P.extname(input)) + '_kesit' + ext }),
    copyFileToClipboard: (path) => invoke('clipboard_copy_file', { path }).then(() => ({ ok: true }), (e) => ({ ok: false, error: String(e) })),
    fileSize: async (path) => { const st = await invoke('fs_stat', { path }); return st ? st.size : 0; },
    isWindows: /Windows/.test(navigator.userAgent),
    classicMenuGet: () => invoke('classic_menu_get'),
    classicMenuSet: (on) => invoke('classic_menu_set', { on }).then(() => ({ ok: true }), (e) => ({ ok: false, error: String(e) })),
    restartExplorer: () => invoke('restart_explorer').catch(() => {}),
    appVersion: () => T.app.getVersion(),
    quit: () => appWindow.close(),
    openUrl: (url) => invoke('open_url', { url }).catch(() => {}),
    checkUpdate: async () => { await settingsReady; return invoke('update_check', { preview: !!settings.preview }); },
    getPreview: async () => { await settingsReady; return !!settings.preview; },
    setPreview: async (on) => { await settingsReady; settings.preview = !!on; await invoke('set_settings', { value: settings }).catch(() => {}); },
    installUpdate: async (onProgress) => {
      const ch = new Channel();
      ch.onmessage = (p) => onProgress && onProgress(p);
      try { await invoke('update_install', { onProgress: ch }); return { ok: true }; }
      catch (e) { return { ok: false, error: `İnternet bağlantını kontrol edip tekrar dene. (Ayrıntı: ${String(e).slice(0, 140)})` }; }
    },
    onZoomChanged: on('zoom-changed'),
    getZoom: async () => { await settingsReady; return settings.zoom || 1; },
    zoomStep: async (step) => { await settingsReady; return applyZoom(step === 0 ? 1 : (settings.zoom || 1) + step * 0.1, true); },
    // Windows başlık çubuğunu temaya uydurur (renkler 0x00BBGGRR)
    setTitlebar: (dark, caption, text, mica) => invoke('set_titlebar', { dark, caption, text, mica }).catch(() => false),
    onExportProgress: on('export-progress'),
    onProxyProgress: on('proxy-progress')
  };
})();
