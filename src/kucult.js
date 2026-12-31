'use strict';
// Sağ tık "Kesit ile küçült" ve "Kesit ile uzantısını değiştir": ana pencere açılmadan çalışan küçük ilerleme çubuğu.
// Dosyalar Rust kuyruğundan (take_shrink) alınır, sırayla küçültülür. Orijinalin üstüne mi yazılacağı,
// kopyasının mı oluşturulacağı ana penceredeki ayardan gelir (localStorage kesit.kucult).
// Pencere odağı almaz; iş bitince kendini kapatır (shrink_done).
(() => {
  const api = window.kesit;
  const { invoke } = window.__TAURI__.core;
  const $ = (id) => document.getElementById(id);
  const bar = document.querySelector('.bar');

  // Ana penceredeki tema ve vurgu rengi
  try {
    if (localStorage.getItem('kesit.theme') === 'dark') document.documentElement.dataset.theme = 'dark';
    const c = JSON.parse(localStorage.getItem('kesit.colors') || '{}');
    if (c.accent && /^#[0-9a-f]{6}$/i.test(c.accent)) document.documentElement.style.setProperty('--accent', c.accent);
  } catch (_) { /* depolama yok */ }

  const LEVELS = { high: 'Yüksek', medium: 'Orta', low: 'Düşük', vlow: 'Çok düşük' };
  // --kucult=N: 20/40/60/80 → Yüksek/Orta/Düşük/Çok düşük (eski menüdeki 25/50/75 de en yakına)
  const levelOf = (percent) => (percent <= 30 ? 'high' : percent <= 50 ? 'medium' : percent <= 70 ? 'low' : 'vlow');
  const baseName = (p) => p.split(/[\\/]/).pop();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function fmtBytes(n) {
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    const mb = n / 1024 / 1024;
    return mb < 1000 ? `${mb.toLocaleString('tr', { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB` : `${(mb / 1024).toLocaleString('tr', { maximumFractionDigits: 1 })} GB`;
  }

  const queue = [];
  let done = 0, canceled = false, running = false, finished = false;

  function show({ title, name, note, p = null, error = false }) {
    if (title != null) $('title').textContent = title;
    if (name != null) { $('name').textContent = name; $('name').title = name; }
    if (note != null) { $('note').textContent = note; $('note').title = note; }
    bar.classList.toggle('error', error);
    bar.classList.toggle('busy', p == null && !error);
    $('fill').style.transform = `scaleX(${p == null ? 0 : Math.max(0, Math.min(1, p))})`;
    $('pct').textContent = p == null || error ? '' : `%${Math.floor(Math.max(0, Math.min(1, p)) * 100)}`;
  }

  api.onExportProgress(({ p, label, gpu }) => {
    // Kodlarken hangi donanımın kullanıldığı yazılır (ekran kartı mı, işlemci mi)
    const how = label === 'Kodlanıyor' && gpu != null ? (gpu ? 'Ekran kartıyla kodlanıyor' : 'İşlemciyle kodlanıyor') : label;
    show({ note: how, p: label === 'Kalite ayarlanıyor' ? null : p });
  });

  const addAll = (list) => { for (const x of list || []) queue.push({ path: x.path, level: levelOf(x.percent || 40), format: x.format || null }); };
  // Yeni dosyaları kuyruğa alır; iş sürüyorsa (son bekleme dahil) o döngü bunları da işler.
  async function take() {
    addAll(await invoke('take_shrink').catch(() => []));
    if (!running) run();
  }

  async function shrinkOne({ path, level, format }, n, total) {
    const name = baseName(path) + (total > 1 ? ` (${n}/${total})` : '');
    show({ title: format ? `${format === 'webp' ? 'WebP' : format.toUpperCase()} yapılıyor` : `Küçültülüyor: ${LEVELS[level]} kalite`, name, note: 'Hazırlanıyor', p: null });
    // Ayar her dosyada yeniden okunur: çubuk açıkken değişirse sıradaki dosyada geçerli olur
    let copy = false;
    try { copy = localStorage.getItem('kesit.kucult') === 'copy'; } catch (_) { /* depolama yok */ }
    const stop = () => canceled;
    try {
      if (window.KesitPhoto.isPhoto((/\.[^.\\/]+$/.exec(path) || [''])[0])) return await api.shrinkPhoto({ input: path, level, format, copy, stop });
      if (format) return { ok: false, error: 'Yalnız fotoğrafların uzantısı değiştirilebiliyor.' };
      const probe = await api.probe(path);
      if (!probe.ok) return { ok: false, error: probe.error };
      if (canceled) return { ok: false, canceled: true };
      const r = await api.shrinkInPlace({ input: path, info: probe.info, size: probe.size, level, copy, stop });
      return { ...r, before: probe.size };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  function setCloseLabel(close) {
    $('btnCancel').title = close ? 'Kapat' : 'İptal';
    $('btnCancel').setAttribute('aria-label', $('btnCancel').title);
  }

  // Tek döngü: kuyruk boşalınca sonucu gösterir, bu sırada gelen dosyaları da işler, en son pencereyi kapatır.
  async function run() {
    if (running) return;
    running = true;
    try {
      for (;;) {
        canceled = false; finished = false; done = 0;
        setCloseLabel(false);
        let lastError = false;
        while (queue.length && !canceled) {
          const job = queue.shift();
          const total = done + 1 + queue.length;
          const r = await shrinkOne(job, done + 1, total);
          done++;
          if (canceled || r.canceled) break;
          const name = baseName(r.output || job.path);
          lastError = !r.ok;
          if (!r.ok) {
            show({ title: job.format ? 'Uzantı değiştirilemedi' : 'Küçültülemedi', name, note: r.error || 'Bilinmeyen bir hata oluştu.', error: true });
          } else if (r.unchanged) {
            show({ title: job.format ? 'Değişiklik yok' : 'Zaten küçük', name, note: r.note || 'Daha fazla küçülmedi, dosyaya dokunulmadı', p: 1 });
          } else {
            const extra = r.backupKept ? ' · Eski dosya Geri Dönüşüm Kutusu\'na gönderilemedi, yanında duruyor' : '';
            show({ title: job.format ? 'Uzantı değiştirildi' : 'Küçültüldü', name, note: `${fmtBytes(r.before)} → ${fmtBytes(r.size)}${extra}`, p: 1 });
          }
          if (queue.length) await sleep(lastError ? 4000 : 1200);
        }
        if (canceled) {
          queue.length = 0;
          show({ title: 'İptal edildi', note: 'Orijinal dosyaya dokunulmadı', p: 0 });
        }
        finished = true;
        setCloseLabel(true);
        // Sonucu kısa süre göster, sonra kapan. Hata varsa okunabilsin diye daha uzun bekler.
        await sleep(canceled ? 1200 : lastError ? 10000 : 2500);
        if (queue.length) continue; // beklerken yeni dosya geldi
        if (await invoke('shrink_done').catch(() => true)) return; // pencere kapandı
        addAll(await invoke('take_shrink').catch(() => []));
      }
    } finally {
      running = false;
    }
  }

  $('btnCancel').addEventListener('click', async () => {
    if (finished || !running) {
      // Sonuç gösteriliyor: hemen kapat
      queue.length = 0;
      await invoke('shrink_done').catch(() => {});
      window.__TAURI__.window.getCurrentWindow().destroy().catch(() => {});
      return;
    }
    if (canceled) return; // iptal sürüyor, ikinci tık bir şey yapmaz
    canceled = true;
    queue.length = 0;
    show({ note: 'İptal ediliyor' });
    // Kalite ölçülürken basıldıysa kodlama sonradan başlar: bitene kadar durdurmayı sürdür
    while (running && !finished) { await api.cancelExport(); await sleep(400); }
  });

  window.__TAURI__.event.listen('shrink-files', () => take());
  take();
})();
