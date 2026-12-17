'use strict';
// Sağ tık "Kesit ile küçült": ana pencere açılmadan çalışan küçük ilerleme çubuğu.
// Dosyalar Rust kuyruğundan (take_shrink) alınır, sırayla küçültülüp orijinalin üstüne yazılır.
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
  let done = 0, canceled = false, running = false;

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

  async function take() {
    const list = (await invoke('take_shrink').catch(() => [])) || [];
    for (const x of list) queue.push({ path: x.path, level: levelOf(x.percent || 40) });
    if (!running) run();
  }

  async function shrinkOne({ path, level }, n, total) {
    const name = baseName(path) + (total > 1 ? ` (${n}/${total})` : '');
    show({ title: `Küçültülüyor: ${LEVELS[level]} kalite`, name, note: 'Hazırlanıyor', p: null });
    const probe = await api.probe(path);
    if (!probe.ok) return { ok: false, error: probe.error };
    const r = await api.shrinkInPlace({ input: path, info: probe.info, size: probe.size, level });
    return { ...r, before: probe.size };
  }

  async function run() {
    running = true;
    let lastError = false;
    while (queue.length && !canceled) {
      const job = queue.shift();
      const total = done + 1 + queue.length;
      const r = await shrinkOne(job, done + 1, total);
      done++;
      if (canceled || r.canceled) break;
      const name = baseName(r.output || job.path);
      if (!r.ok) {
        lastError = true;
        show({ title: 'Küçültülemedi', name, note: r.error || 'Bilinmeyen bir hata oluştu.', error: true });
      } else if (r.unchanged) {
        lastError = false;
        show({ title: 'Zaten küçük', name, note: 'Daha fazla küçülmedi, dosyaya dokunulmadı', p: 1 });
      } else {
        lastError = false;
        const extra = r.backupKept ? ' · Eski dosya Geri Dönüşüm Kutusu\'na gönderilemedi, yanında duruyor' : '';
        show({ title: 'Küçültüldü', name, note: `${fmtBytes(r.before)} → ${fmtBytes(r.size)}${extra}`, p: 1 });
      }
      if (queue.length) await sleep(lastError ? 4000 : 1200);
    }
    if (canceled) show({ title: 'İptal edildi', note: 'Orijinal dosyaya dokunulmadı', p: 0 });
    $('btnCancel').title = 'Kapat';
    $('btnCancel').setAttribute('aria-label', 'Kapat');
    // Bitti: kısa süre sonucu göster, sonra kapan. Hata varsa okunabilsin diye daha uzun bekler.
    await sleep(canceled ? 1200 : lastError ? 10000 : 2500);
    running = false;
    if (!(await invoke('shrink_done').catch(() => true))) {
      // Bu arada yeni dosya geldi: devam et
      canceled = false; done = 0;
      $('btnCancel').title = 'İptal';
      $('btnCancel').setAttribute('aria-label', 'İptal');
      take();
    }
  }

  $('btnCancel').addEventListener('click', async () => {
    if (!running || canceled || $('btnCancel').title === 'Kapat') {
      queue.length = 0;
      await invoke('shrink_done').catch(() => {});
      window.__TAURI__.window.getCurrentWindow().destroy().catch(() => {});
      return;
    }
    canceled = true;
    queue.length = 0;
    await api.cancelExport();
  });

  window.__TAURI__.event.listen('shrink-files', () => take());
  take();
})();
