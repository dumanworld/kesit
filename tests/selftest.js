// Kesit'in Tauri sürümü için uçtan uca sınama. Sayfaya debug sürümünde enjekte edilir:
//   KESIT_SELFTEST=<derlenmiş betik> target/debug/kesit
// tests/run-selftest.sh betiğin başına MEDIA ve WORK değişkenlerini ekler.
(async () => {
  const { invoke } = window.__TAURI__.core;
  const results = [];
  let fail = 0;
  const report = (text, done = false) => invoke('selftest_report', { text, done });
  const ok = (name, cond, extra) => {
    if (!cond) fail++;
    results.push({ name, ok: !!cond, extra });
    return report(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`);
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 15000, step = 100) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (_) {} await sleep(step); }
    return null;
  };
  const sep = MEDIA.includes('\\') ? '\\' : '/';
  const media = (n) => MEDIA + sep + n;
  const work = (n) => WORK + sep + n;
  const copy = async (src, dst) => {
    const r = await invoke('ff_capture', { args: ['-y', '-hide_banner', '-i', src, '-map', '0', '-c', 'copy', dst], binary: false, timeoutMs: 30000 });
    if (r.code !== 0) throw new Error('kopyalanamadı ' + r.stderr.slice(-200));
  };

  try {
    await until(() => window.__kesit && window.kesit, 5000);
    const api = window.kesit;
    const K = window.__kesit;
    const P = window.KesitPath;
    const v = document.getElementById('video') || document.querySelector('video');

    // --- Yol yardımcıları ---
    await ok('pathx windows', P.join('C:\\a\\b', 'c.mp4') === 'C:\\a\\b\\c.mp4' && P.dirname('C:\\a\\b.mp4') === 'C:\\a' &&
      P.dirname('C:\\b.mp4') === 'C:\\' && P.basename('C:\\a\\b.mp4', '.mp4') === 'b' && P.extname('C:\\a.b\\c') === '' &&
      P.same('C:\\A\\x.MP4', 'c:/a/x.mp4'));
    await ok('pathx posix', P.join('/tmp/x', 'y.txt') === '/tmp/x/y.txt' && P.dirname('/a.mp4') === '/' && P.extname('/x/.gizli') === '' &&
      !P.same('/a/X.mp4', '/a/x.mp4'));

    // --- Aç, oynat, küçük resimler ---
    await copy(media('land.mp4'), work('land.mp4'));
    const probe = await api.probe(work('land.mp4'));
    await ok('probe', probe.ok && Math.abs(probe.info.duration - 10) < 0.1 && probe.info.width === 1920 && probe.size > 1000, probe.ok ? probe.url : probe.error);
    await K.openFile(work('land.mp4'));
    // Linux'taki WebKitGTK, asset:// gibi özel şemalardan video akıtamıyor (Tauri'nin bilinen kısıtı).
    // Hedef Windows (WebView2, http://asset.localhost); oynatma sınamaları orada çalışır.
    const canPlay = !/Linux/.test(navigator.userAgent) && v.canPlayType('video/mp4; codecs="avc1.640028"') !== '';
    const skip = (name, why) => report(`SKIP ${name} — ${why}`);
    if (canPlay) {
      const ready = await until(() => v.readyState >= 2 && v.videoWidth === 1920, 15000);
      await ok('video asset protokolüyle yüklendi', ready, { rs: v.readyState, w: v.videoWidth, err: v.error && v.error.code });
      v.currentTime = 7.5;
      await ok('ileri sarma', await until(() => !v.seeking && Math.abs(v.currentTime - 7.5) < 0.2 && v.readyState >= 2, 8000), v.currentTime);
    } else {
      await skip('video oynatma', 'Linux WebKitGTK özel şemadan video oynatmıyor');
    }
    // Asset protokolü parçalı istekleri (Range) desteklemeli; video ileri sarma buna dayanır.
    const rr = await fetch(probe.url, { headers: { Range: 'bytes=100-199' } });
    const rb = await rr.arrayBuffer();
    await ok('asset protokolü Range yanıtı', rr.status === 206 && rb.byteLength === 100 && /video\/mp4/.test(rr.headers.get('content-type') || ''),
      { s: rr.status, n: rb.byteLength, ct: rr.headers.get('content-type') });
    const thumbs = await until(() => [...document.querySelectorAll('#track img, .strip img')].filter((i) => i.src.startsWith('data:image/jpeg')).length >= 3, 20000);
    await ok('küçük resimler', thumbs);
    await ok('pencere başlığı', document.title.startsWith('land.mp4'), document.title);

    // --- Kaydet: orijinalin yanına yeni dosya, orijinal değişmez ---
    K.setIn(2); K.setOut(6);
    await sleep(200);
    document.getElementById('btnExport').click();
    const saved = await until(async () => {
      const t = document.getElementById('toast');
      return !t.hidden && /Kaydedildi: land_kesit\.mp4/.test(t.textContent) ? t.textContent : null;
    }, 30000);
    await ok('Kaydet (yeni dosya)', saved, saved);
    const ver = await api.probe(work('land_kesit.mp4'));
    const orig = await api.probe(work('land.mp4'));
    await ok('yeni dosya 4 sn, orijinal 10 sn', ver.ok && Math.abs(ver.info.duration - 4) < 0.15 && orig.ok && Math.abs(orig.info.duration - 10) < 0.1,
      { ver: ver.ok && ver.info.duration, orig: orig.ok && orig.info.duration });

    // --- Kaydet menüsü > Orijinalin üstüne kaydet + geri al ---
    const ow = document.getElementById('btnOverwrite');
    await ok('üstüne kaydet seçeneği açık', !ow.disabled);
    ow.click();
    const overwritten = await until(async () => {
      const t = document.getElementById('toast');
      return !t.hidden && /Kaydedildi/.test(t.textContent) && /Geri al/.test(t.textContent) ? t.textContent : null;
    }, 30000);
    await ok('Kaydet (üzerine yaz)', overwritten, overwritten);
    const after = await api.probe(work('land.mp4'));
    await ok('kaydedilen süre 4 sn', after.ok && Math.abs(after.info.duration - 4) < 0.15, after.ok && after.info.duration);
    const backups = await invoke('ff_capture', { args: ['-hide_banner', '-i', work('.land.kesit-yedek.mp4')], binary: false });
    await ok('gizli yedek duruyor', /Duration: 00:00:10/.test(backups.stderr));
    const undo = await api.undoSave();
    const back = await api.probe(work('land.mp4'));
    await ok('Geri al eski hali getirdi', undo.ok && back.ok && Math.abs(back.info.duration - 10) < 0.1, undo);
    await ok('yedek kalmadı', !(await invoke('fs_exists', { path: work('.land.kesit-yedek.mp4') })));

    // --- Farklı kaydet: kırpma + çizim katmanı ---
    const ovl = await (async () => {
      const c = document.createElement('canvas'); c.width = 1920; c.height = 1080;
      const g = c.getContext('2d'); g.strokeStyle = '#ff3b30'; g.lineWidth = 40; g.strokeRect(100, 100, 600, 400);
      return c.toDataURL('image/png');
    })();
    const out1 = work('kirpik.mp4');
    let lastP = 0;
    const offP = api.onExportProgress(({ p }) => { lastP = p; });
    const r1 = await api.exportVideo({
      input: work('land.mp4'), output: out1, overwrite: false, info: probe.info, start: 1, end: 4, mode: 'keep', quality: 'precise',
      crop: { x: 0.25, y: 0, w: 0.5, h: 1, ratio: null }, mute: false, resize: false, overlay: ovl
    });
    offP();
    const p1 = await api.probe(out1);
    await ok('kırpma + çizim dışa aktarma', r1.ok && p1.ok && p1.info.width === 960 && p1.info.height === 1080 && Math.abs(p1.info.duration - 3) < 0.15,
      r1.ok ? { w: p1.info && p1.info.width, d: p1.info && p1.info.duration } : r1.error);
    await ok('ilerleme bildirildi', lastP >= 0.99, lastP);
    // Çizimin piksel kontrolü: (100,100)+kırpma 480 → kırpılmış karede x≈0..220 kırmızı kenar
    // Paketteki küçük ffmpeg'de rawvideo yok: kareyi PNG alıp tuvalde okuyoruz.
    const px = await invoke('ff_capture', { args: ['-hide_banner', '-ss', '0.5', '-i', out1, '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], binary: true });
    const bytes = await new Promise((res) => {
      const im = new Image();
      im.onload = () => {
        const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
        const g = c.getContext('2d'); g.drawImage(im, 0, 0);
        res([...g.getImageData(20, 110, 1, 1).data]);
      };
      im.onerror = () => res([]);
      im.src = 'data:image/png;base64,' + px.stdout;
    });
    await ok('çizim videoya işlendi', bytes[0] > 200 && bytes[1] < 110 && bytes[2] < 110, [...bytes.slice(0, 3)]);

    // --- Çıkar modu (hızlı, concat listesi) ---
    const out2 = work('cikar.mp4');
    const r2 = await api.exportVideo({
      input: work('land.mp4'), output: out2, overwrite: false, info: probe.info, start: 3, end: 5, mode: 'remove', quality: 'fast',
      crop: null, mute: true, resize: false, overlay: null
    });
    const p2 = await api.probe(out2);
    await ok('çıkar + hızlı + sessiz', r2.ok && p2.ok && p2.info.duration > 7 && p2.info.duration < 9.2 && !p2.info.hasAudio, r2.ok ? p2.info && p2.info.duration : r2.error);

    // --- Aynı dosyaya farklı kaydet engeli ---
    const r3 = await api.exportVideo({ input: work('land.mp4'), output: work('land.mp4'), overwrite: false, info: probe.info, start: 0, end: 2, mode: 'keep', quality: 'fast' });
    await ok('kaynağın üzerine farklı kaydet engellendi', !r3.ok && /kaynak/.test(r3.error));

    // --- İptal ---
    const pr = api.exportVideo({ input: work('land.mp4'), output: work('iptal.mp4'), overwrite: false, info: probe.info, start: 0, end: 10, mode: 'keep', quality: 'precise', resize: true });
    await sleep(700);
    await api.cancelExport();
    const r4 = await pr;
    await ok('iptal', !r4.ok && r4.canceled && !(await invoke('fs_exists', { path: work('iptal.mp4') })), r4);

    // --- Kare kaydet ---
    const png = work('kare.png');
    const r5 = await api.saveFrame({ input: work('land.mp4'), time: 2, info: probe.info, crop: null, output: png, overlay: ovl });
    const st = await invoke('fs_stat', { path: png });
    await ok('kareyi PNG kaydet', r5.ok && st && st.size > 10000, r5.ok ? st : r5.error);

    // --- Türkçe karakterli, tırnaklı dosya adı + önizleme kopyası ---
    const tr = work("Çekim şık 'özel' #1.mov");
    await copy(media("Çekim şık 'özel' #1.mov"), tr);
    const p6 = await api.probe(tr);
    await ok('özel karakterli dosya', p6.ok && p6.name === "Çekim şık 'özel' #1.mov", p6.ok ? p6.url : p6.error);
    const pxy = await api.proxy({ file: tr, info: p6.info });
    await ok('önizleme kopyası', pxy.ok && pxy.url, pxy);
    if (pxy.ok && canPlay) {
      v.src = pxy.url; v.load();
      await ok('önizleme kopyası oynatılabiliyor', await until(() => v.readyState >= 2, 10000), v.readyState);
    }

    // --- Bilgisayardan görsel ---
    await K.openFile(work('land.mp4'));
    await until(() => K.state.file && K.state.file.endsWith('land.mp4') && K.state.annos.length === 0, 5000);
    // --- Panoya kopyala ---
    const toastHas = (re) => { const t = document.getElementById('toast'); return !t.hidden && re.test(t.textContent) ? t.textContent : null; };
    const lastClip = async () => {
      if (/Windows/.test(navigator.userAgent)) return null;
      const r = await fetch(window.__TAURI__.core.convertFileSrc('/tmp/kesit-pano-son.txt') + '?' + Date.now());
      return r.ok ? r.text() : null;
    };
    await ok('boyut tahmini', K.estimateSize() > 1e6 && K.estimateSize() < 2e7, K.estimateSize());
    await K.copyToClipboard();
    const c1 = await until(() => toastHas(/Panoya kopyalandı|kopyalanamadı/), 10000);
    const p1c = await lastClip();
    await ok('değişiklik yokken orijinal panoya', /Panoya kopyalandı/.test(c1 || '') && (p1c === null || p1c === work('land.mp4')), { c1, p1c });
    K.setIn(6);
    await sleep(200);
    await K.copyToClipboard();
    const c2 = await until(() => toastHas(/Panoya kopyalandı \(|kopyalanamadı/), 30000);
    const p2c = await lastClip();
    let d2 = null;
    if (p2c) { const pr2 = await api.probe(p2c); d2 = pr2.ok && pr2.info.duration; }
    await ok('kesilmiş hali panoya', /Panoya kopyalandı \(/.test(c2 || '') && (p2c === null || (/kesit-pano/.test(p2c) && /land_kesit\.mp4$/.test(p2c) && Math.abs(d2 - 4) < 0.2)), { c2, p2c, d2 });
    await K.openFile(work('land.mp4'));
    await until(() => K.state.annos.length === 0 && K.state.segs.length === 1 && Math.abs(K.state.segs[0][0]) < 0.01, 5000);
    await K.addImageFile(media('overlay.png'));
    await ok('bilgisayardan görsel eklendi', K.state.annos.length === 1 && K.state.annos[0].type === 'image' && /^data:image\/png/.test(K.state.annos[0].src));

    // --- Kaydedilmemiş değişiklik sorusu ---
    await copy(media('noaudio.mp4'), work('ikinci.mp4'));
    const askOpen = () => !document.getElementById('askModal').hidden;
    let pending = K.requestOpen(work('ikinci.mp4'));
    await ok('başka dosya açarken soruyor', await until(askOpen, 3000) && /land\.mp4/.test(document.getElementById('askText').textContent));
    document.getElementById('askCancel').click();
    await pending;
    await ok('Vazgeç: dosya ve değişiklik yerinde', K.state.file.endsWith('land.mp4') && K.state.annos.length === 1 && !askOpen());
    pending = K.requestOpen(work('ikinci.mp4'));
    await until(askOpen, 3000);
    document.getElementById('askDiscard').click();
    await pending;
    await until(() => K.state.file && K.state.file.endsWith('ikinci.mp4'), 5000);
    const land2 = await api.probe(work('land.mp4'));
    await ok('Kaydetme: yeni dosya açıldı, eskisi değişmedi', K.state.file.endsWith('ikinci.mp4') && land2.ok && Math.abs(land2.info.duration - 10) < 0.1);
    pending = K.requestOpen(work('land.mp4'));
    await sleep(300);
    await ok('değişiklik yoksa sormuyor', !askOpen());
    await pending;
    await until(() => K.state.file && K.state.file.endsWith('land.mp4'), 5000);
    K.setIn(0); K.setOut(5);
    await sleep(200);
    const verPath = await api.nextVersionPath({ input: work('land.mp4'), suffix: '_kesit', ext: '.mp4' });
    pending = K.requestOpen(work('ikinci.mp4'));
    await until(askOpen, 3000);
    document.getElementById('askSave').click();
    await pending;
    await until(() => K.state.file && K.state.file.endsWith('ikinci.mp4'), 30000);
    const land3 = await api.probe(verPath);
    const land3o = await api.probe(work('land.mp4'));
    await ok('Kaydet: önce kaydetti, sonra açtı', K.state.file.endsWith('ikinci.mp4') && land3.ok && Math.abs(land3.info.duration - 5) < 0.15 && land3o.ok && Math.abs(land3o.info.duration - 10) < 0.1,
      { ver: land3.ok && land3.info.duration, orig: land3o.ok && land3o.info.duration });
    await api.commitSave();

    // --- Farklı kaydet sonrası tekrar sormasın ---
    K.setIn(1);
    await sleep(200);
    await ok('değişiklik kaydedilmemiş sayılıyor', K.hasUnsaved());
    const realSaveDialog = api.saveDialog;
    api.saveDialog = async () => work('farkli.mp4');
    document.getElementById('btnSaveAs').click();
    const savedAs = await until(() => { const t = document.getElementById('toast'); return !t.hidden && /Kaydedildi: farkli\.mp4/.test(t.textContent); }, 30000);
    api.saveDialog = realSaveDialog;
    await ok('Farklı kaydet sonrası kaydedilmiş sayılıyor', savedAs && !K.hasUnsaved());
    K.setIn(1.5);
    await sleep(200);
    await ok('yeni değişiklikten sonra yine soruyor', K.hasUnsaved());
    // Sürükle bırak da aynı soruyu sormalı
    await window.__TAURI__.event.emit('tauri://drag-drop', { paths: [work('land.mp4')], position: { x: 10, y: 10 } });
    await ok('sürükle bırakta da soruyor', await until(askOpen, 3000));
    document.getElementById('askCancel').click();
    await sleep(200);

    // --- Geri al / yinele düğmeleri ---
    await sleep(400);
    const bu = document.getElementById('btnUndo'), br = document.getElementById('btnRedo');
    await ok('geri al düğmesi açık, yinele kapalı', !bu.disabled && br.disabled);
    const firstStart = () => (K.state.segs[0] || [NaN])[0];
    bu.click();
    await ok('geri al düğmesi çalışıyor', Math.abs(firstStart() - 1) < 0.05 && !br.disabled, firstStart());
    br.click();
    await ok('yinele düğmesi çalışıyor', Math.abs(firstStart() - 1.5) < 0.05, firstStart());

    // --- Menü ve videoyu kapat ---
    K.openAppMenu(false);
    const groups = [...document.querySelectorAll('#appMenu .am-parent')].map((b) => b.textContent.trim());
    await ok('menü: Dosya, Düzen, Görünüm, Sağ tık menüsü, Yardım', groups.join(',') === 'Dosya,Düzen,Görünüm,Sağ tık menüsü,Yardım', groups);
    document.querySelector('#appMenu .am-parent').click();
    const closeItem = [...document.querySelectorAll('#appMenu .am-sub .mitem')].find((b) => b.textContent.startsWith('Videoyu kapat'));
    await ok('Dosya > Videoyu kapat açık', closeItem && !closeItem.disabled);
    closeItem.click();
    await ok('kapatırken kaydedilmemiş değişikliği soruyor', await until(askOpen, 3000) && document.getElementById('appMenu').hidden);
    document.getElementById('askDiscard').click();
    await ok('video kapandı, boş ekrana döndü', await until(() => document.getElementById('app').dataset.state === 'empty' && !K.state.info && document.title === 'Kesit', 3000));
    await ok('boşken geri al kapalı', document.getElementById('btnUndo').disabled);
    await ok('geliştirme sürümünde güncelleme denetimi kapalı', (await api.checkUpdate()) === null);

    // --- Yapıştır: açık dosya yokken açar, varken fotoğrafı daire içinde ekler ---
    {
      const c = document.createElement('canvas'); c.width = 640; c.height = 480;
      const g = c.getContext('2d'); g.fillStyle = '#2a7'; g.fillRect(0, 0, 640, 480);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const pasteEvent = (file) => {
        const dt = new DataTransfer();
        if (file) dt.items.add(file);
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      };
      const close = async () => {
        const p = K.closeFile();
        if (await until(askOpen, 500)) document.getElementById('askDiscard').click();
        await p;
      };
      const realFiles = api.clipboardFiles;
      const copied = await api.copyFileToClipboard(work('land.mp4'));
      const listed = await api.clipboardFiles();
      await ok('kopyalanan dosyanın yolu panodan okundu', copied.ok && listed.length === 1 && P.same(listed[0], work('land.mp4')), listed);
      pasteEvent();
      await ok('yapıştırınca kopyalanan video açıldı', await until(() => K.state.kind === 'video' && K.state.info && K.state.file.endsWith('land.mp4'), 8000) && !K.state.pasted);
      pasteEvent();
      await ok('açık dosya varken video yapıştırılmıyor', await until(() => toastHas(/yalnız fotoğraf yapıştırılabilir/), 3000) && K.state.annos.length === 0);
      api.clipboardFiles = async () => [];
      pasteEvent(new File([blob], 'image.png', { type: 'image/png' }));
      const an = await until(() => K.state.annos[0], 5000);
      await ok('açık dosyaya yapıştırılan fotoğraf daire içinde eklendi', an && an.type === 'image' && an.shape === 'circle' && an.w === an.h && K.state.file.endsWith('land.mp4'));
      document.querySelector('.abar [data-k="square"]').click();
      pasteEvent(new File([blob], 'image.png', { type: 'image/png' }));
      const an2 = await until(() => K.state.annos[1], 5000);
      await ok('son seçilen şekil kare olsa da yapıştırılan yine daire', an.shape === 'square' && an2 && an2.shape === 'circle');
      await close();
      pasteEvent(new File([blob], 'image.png', { type: 'image/png' }));
      await ok('yapıştırılan ekran görüntüsü açıldı', await until(() => K.state.kind === 'photo' && K.state.info && K.state.info.width === 640, 8000) && K.state.pasted, K.state.file);
      const next = await api.nextVersionPath({ input: K.state.file, suffix: '_kesit', ext: '.png' });
      K.setRatio('1:1');
      await ok('ekran görüntüsü geçici klasöre kaydedilmiyor, üstüne yazma kapalı', !next.includes('kesit-pano') && document.getElementById('btnOverwrite').disabled, next);
      await close();
      await copy(media('land.mp4'), work('ikinci land.mp4'));
      api.clipboardFiles = async () => [work('ikinci land.mp4')];
      await K.paste();
      await ok('menüden yapıştırınca da açılıyor', K.state.info && K.state.file.endsWith('ikinci land.mp4'));
      await close();
      api.clipboardFiles = realFiles;
    }

    // --- Hareketli PNG: hareketsiz kaydedileceği için üstüne yazılamaz ---
    {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      c.getContext('2d').fillRect(0, 0, 40, 40);
      const b = Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]), (x) => x.charCodeAt(0));
      // IHDR'den hemen sonra (33. bayt) acTL parçası; CRC'si hesaplanır
      const body = [0x61, 0x63, 0x54, 0x4c, 0, 0, 0, 1, 0, 0, 0, 0];
      let crc = ~0;
      for (const x of body) { crc ^= x; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
      crc = ~crc >>> 0;
      const apng = [...b.slice(0, 33), 0, 0, 0, 8, ...body, crc >>> 24, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255, ...b.slice(33)];
      await invoke('fs_write_base64', { path: work('hareketli.png'), data: btoa(String.fromCharCode(...apng)) });
      await K.openFile(work('hareketli.png'));
      K.setRatio('16:9');
      await until(() => K.photoOut.val, 5000);
      await ok('hareketli PNG üstüne kaydedilemiyor', K.state.info && K.state.noOverwrite && !K.state.pasted && !document.getElementById('btnSaveVersion').disabled && document.getElementById('btnOverwrite').disabled);
      const p = K.closeFile();
      if (await until(askOpen, 500)) document.getElementById('askDiscard').click();
      await p;
    }

    // --- Fotoğraf: aç, kırp, görsel ekle, küçült, kaydet, üstüne kaydet, geri al ---
    {
      const c = document.createElement('canvas'); c.width = 1600; c.height = 1200;
      const g = c.getContext('2d');
      for (let i = 0; i < 4000; i++) { g.fillStyle = `hsl(${(i * 47) % 360} 60% ${30 + (i % 40)}%)`; g.fillRect((i * 137) % 1600, (i * 71) % 1200, 60, 40); }
      await invoke('fs_write_base64', { path: work('foto.jpg'), data: c.toDataURL('image/jpeg', 0.97).split(',')[1] });
      const size0 = (await invoke('fs_stat', { path: work('foto.jpg') })).size;
      await K.dropImage(work('foto.jpg'));
      const opened = await until(() => K.state.kind === 'photo' && K.state.info && K.state.info.width === 1600, 8000);
      await ok('fotoğraf bırakınca açıldı', opened && document.getElementById('timeline').offsetParent === null);
      const measured = (re) => until(() => { const n = document.getElementById('outOptNote').textContent; return re.test(n) && !/hesaplanıyor/.test(n) ? n : null; }, 15000);
      document.querySelector('#segLevel [data-v="medium"]').click();
      const n1 = await measured(/→/);
      const m = K.photoOut.val && K.photoOut.val.blob ? K.photoOut.val.blob.size / size0 : 9;
      await ok('fotoğraf Orta kalitede küçülüyor', n1 && m < 0.8, { n1, m });
      const realEncode = window.KesitPhoto.encode;
      window.KesitPhoto.encode = async () => { throw new Error('deneme'); };
      document.querySelector('#segLevel [data-v="low"]').click();
      await ok('kodlama olmazsa boyut boş kalmıyor', await until(() => /hesaplanamadı/.test(document.getElementById('sumBytes').textContent), 5000));
      window.KesitPhoto.encode = realEncode;
      document.getElementById('btnCopy').click();
      await ok('kodlama bir kez olmadıysa kaydederken yeniden deneniyor', await until(() => toastHas(/Panoya kopyalandı/), 15000));
      document.querySelector('#segLevel [data-v="medium"]').click();
      await measured(/→/);
      K.setRatio('1:1');
      await K.dropImage(media('overlay.png'));
      await ok('fotoğrafın üstüne görsel eklendi', K.state.annos.length === 1 && K.state.annos[0].type === 'image');
      document.querySelector('.abar [data-k="square"]').click();
      const sq = K.state.annos[0];
      await ok('görsel kare içinde, kırmızı çerçeveli', sq.shape === 'square' && sq.frame && sq.w === sq.h);
      document.getElementById('btnText').click();
      const te = document.getElementById('textEdit');
      te.value = 'Merhaba İğde'; te.dispatchEvent(new Event('input')); te.dispatchEvent(new Event('blur'));
      await ok('fotoğrafa yazı eklendi', te.hidden && K.state.annos.length === 2 && K.state.annos[1].text === 'Merhaba İğde');
      document.querySelector('.abar [data-k="stroke#000000"]').click();
      document.querySelector('.abar [data-k="box#ffd60a"]').click();
      await ok('yazıya kenarlık ve arka plan', K.state.annos[1].stroke === '#000000' && K.state.annos[1].box === '#ffd60a');
      document.querySelector('#segScale [data-v="50"]').click();
      await measured(/^600×600/);
      document.getElementById('btnSaveVersion').click();
      await ok('fotoğraf yeni dosyaya kaydedildi', await until(() => toastHas(/Kaydedildi: foto_kesit\.jpg/), 15000));
      const rp = await api.openPhoto(work('foto_kesit.jpg'));
      const im = new Image();
      if (rp.ok) { im.src = URL.createObjectURL(rp.blob); await im.decode().catch(() => {}); }
      await ok('kaydedilen fotoğraf 600×600', im.naturalWidth === 600 && im.naturalHeight === 600, [im.naturalWidth, im.naturalHeight]);
      document.getElementById('btnOverwrite').click();
      await ok('fotoğraf orijinalin üstüne kaydedildi', await until(() => toastHas(/^\s*Kaydedildi \(/) && K.state.info.width === 600, 15000));
      document.querySelector('#toastActions .toast-primary').click();
      await until(() => toastHas(/Geri alındı/), 15000);
      await ok('fotoğraf geri alındı', K.state.info.width === 1600 && (await invoke('fs_stat', { path: work('foto.jpg') })).size === size0);
      const fs1 = async (n) => { const s = await invoke('fs_stat', { path: work(n) }); return s ? s.size : 0; };
      const sc = await api.shrinkPhoto({ input: work('foto.jpg'), level: 'medium', copy: true });
      await ok('sağ tıkla küçültme: kopya', sc.ok && /foto_kucuk\.jpg$/.test(sc.output) && (await fs1('foto_kucuk.jpg')) < size0 * 0.8 && (await fs1('foto.jpg')) === size0, sc);
      const so = await api.shrinkPhoto({ input: work('foto_kucuk.jpg'), level: 'vlow' });
      await ok('sağ tıkla küçültme: üstüne', so.ok && /foto_kucuk\.jpg$/.test(so.output) && so.size < sc.size && (await fs1('foto_kucuk.jpg')) === so.size, so);
      const cp = await api.shrinkPhoto({ input: work('foto_kucuk.jpg'), format: 'png', copy: true });
      const cb = await api.openPhoto(work('foto_kucuk.png'));
      const sig = cb.ok ? [...new Uint8Array(await cb.blob.slice(0, 4).arrayBuffer())].join() : '';
      await ok('sağ tıkla uzantı değiştirme: JPG → PNG', cp.ok && /foto_kucuk\.png$/.test(cp.output) && sig === '137,80,78,71' && (await fs1('foto_kucuk.jpg')) === so.size, cp);
      const pi = await api.probe(media('land.mp4')), vi = work('kucult.mp4');
      await invoke('fs_copy', { from: media('land.mp4'), to: vi });
      const vs = await api.shrinkInPlace({ input: vi, info: pi.info, size: pi.size, level: 'low', copy: true });
      await ok('sağ tıkla küçültme: video kopyası', vs.ok && (vs.unchanged || /kucult_kucuk\.mp4$/.test(vs.output)) && (await fs1('kucult.mp4')) === pi.size, vs);
      await K.closeFile();
      await ok('fotoğraf kapandı', !K.state.info && K.state.kind === 'video');
    }

    // --- Klasik sağ tık menüsü (yalnızca Windows) ---
    if (api.isWindows) {
      const before = await api.classicMenuGet();
      const on = await api.classicMenuSet(true);
      const got1 = await api.classicMenuGet();
      const off = await api.classicMenuSet(false);
      const got2 = await api.classicMenuGet();
      if (before) await api.classicMenuSet(true);
      await ok('klasik sağ tık menüsü aç/kapat', on.ok && got1 === true && off.ok && got2 === false, { on, got1, off, got2 });
    } else {
      await report('SKIP klasik sağ tık menüsü — yalnızca Windows');
    }

    // --- Yakınlaştırma ---
    const z = await api.zoomStep(1);
    await ok('yakınlaştırma', Math.abs(z - 1.1) < 0.01 && Math.abs((await api.getZoom()) - 1.1) < 0.01, z);
    await api.zoomStep(0);

    // --- Bozuk dosya ---
    await invoke('fs_write_text', { path: work('bozuk.mp4'), text: 'bu bir video değil' });
    const p7 = await api.probe(work('bozuk.mp4'));
    await ok('bozuk dosya anlaşılır hata', !p7.ok && /okunamadı|bozuk/.test(p7.error), p7.error);
  } catch (e) {
    await ok('beklenmeyen hata', false, String(e && e.stack || e));
  }
  await report(JSON.stringify({ pass: results.filter((r) => r.ok).length, fail }), true);
})();
