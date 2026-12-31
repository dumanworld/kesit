'use strict';
(() => {
  const api = window.kesit;
  const G = window.KesitGeometry;
  const F = window.KesitPhoto;
  const $ = (id) => document.getElementById(id);

  // Tema: açık (varsayılan) ya da koyu; Görünüm menüsünden değişir, hatırlanır.
  let theme = 'light';
  try { if (localStorage.getItem('kesit.theme') === 'dark') theme = 'dark'; } catch (_) { /* depolama yok */ }
  // Windows başlık çubuğu da aynı renge boyanır (--bg zemin, --text yazı)
  const colorRef = (css) => {
    const m = /^#([0-9a-f]{6})$/i.exec(css.trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return ((n & 0xff) << 16) | (n & 0xff00) | ((n >> 16) & 0xff); // 0x00BBGGRR
  };
  // ---------- Tema renkleri: vurgu rengi ve zemin tonu (Görünüm > Tema renkleri) ----------
  // Seçilen renk her iki temada okunur kalacak şekilde koyulaştırılır / açılır (en az 4,5:1 kontrast).
  const C = {
    rgb: (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; },
    hex: (c) => '#' + c.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join(''),
    mix: (a, b, t) => C.hex(C.rgb(a).map((x, i) => x + (C.rgb(b)[i] - x) * t)),
    lum: (h) => { const [r, g, b] = C.rgb(h).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; },
    con: (a, b) => { const x = C.lum(a), y = C.lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); },
    // c'yi hedefe (siyah/beyaz) doğru, tüm zeminlerde en az `min` kontrast olana kadar kaydırır
    fit: (c, toward, against, min = 4.5) => { let t = 0, out = c; while (t < 1 && against.some((b) => C.con(out, b) < min)) { t += 0.04; out = C.mix(c, toward, t); } return out; }
  };
  const ACCENTS = [['#005fb8', 'Mavi'], ['#6b3fc4', 'Mor'], ['#b4287a', 'Pembe'], ['#c42b1c', 'Kırmızı'], ['#b85000', 'Turuncu'], ['#107c41', 'Yeşil'], ['#00788a', 'Turkuaz'], ['#4c5866', 'Grafit']];
  const TONES = { neutral: ['Nötr', null], warm: ['Sıcak', '#ff9f43'], cool: ['Soğuk', '#4a90ff'] };
  const BASE = {
    light: { bg: '#f3f3f3', stage: '#e6e6e6', surface: '#fbfbfb', raised: '#ffffff', field: '#ffffff' },
    dark: { bg: '#202020', stage: '#181818', surface: '#2d2d2d', raised: '#2c2c2c', field: '#1e1e1e' }
  };
  let colors = { accent: null, tone: 'neutral' };
  try { Object.assign(colors, JSON.parse(localStorage.getItem('kesit.colors') || '{}')); } catch (_) { /* depolama yok */ }
  function applyColors() {
    const st = document.documentElement.style, dark = theme === 'dark';
    const names = ['--accent', '--accent-hover', '--accent-soft', '--accent-ink', '--primary', '--primary-hover', '--primary-press', '--primary-ink', '--bg', '--stage', '--surface', '--raised', '--field', '--veil'];
    names.forEach((n) => st.removeProperty(n));
    const base = BASE[dark ? 'dark' : 'light'];
    const tint = TONES[colors.tone] && TONES[colors.tone][1];
    const surf = {};
    for (const [k, v] of Object.entries(base)) surf[k] = tint ? C.mix(v, tint, dark ? 0.035 : (k === 'raised' || k === 'field' ? 0.02 : 0.05)) : v;
    if (tint) {
      for (const [k, v] of Object.entries(surf)) st.setProperty('--' + k, v);
      st.setProperty('--veil', `rgba(${C.rgb(surf.bg).join(', ')}, .9)`);
    }
    if (!colors.accent || !/^#[0-9a-f]{6}$/i.test(colors.accent)) return;
    const a = colors.accent;
    if (!dark) {
      const t = C.fit(a, '#000000', ['#ffffff', surf.bg, surf.stage]);
      st.setProperty('--accent', t);
      st.setProperty('--accent-hover', C.mix(t, '#ffffff', 0.1));
      st.setProperty('--accent-soft', C.mix(t, '#ffffff', 0.9));
      st.setProperty('--accent-ink', '#ffffff');
    } else {
      const t = C.fit(a, '#ffffff', [surf.bg, surf.raised, surf.stage]);
      const fill = C.fit(a, '#000000', ['#ffffff']);
      st.setProperty('--accent', t);
      st.setProperty('--accent-hover', C.mix(t, '#000000', 0.08));
      st.setProperty('--accent-soft', `rgba(${C.rgb(t).join(', ')}, .16)`);
      st.setProperty('--accent-ink', '#000000');
      st.setProperty('--primary', fill);
      st.setProperty('--primary-hover', C.mix(fill, '#ffffff', 0.08));
      st.setProperty('--primary-press', C.mix(fill, '#000000', 0.15));
      st.setProperty('--primary-ink', '#ffffff');
    }
  }
  function saveColors() { try { localStorage.setItem('kesit.colors', JSON.stringify(colors)); } catch (_) { /* depolama yok */ } }

  const applyTheme = () => {
    document.documentElement.dataset.theme = theme;
    applyColors();
    const cs = getComputedStyle(document.documentElement);
    const bg = colorRef(cs.getPropertyValue('--bg')), fg = colorRef(cs.getPropertyValue('--text'));
    if (!api.setTitlebar || bg === null || fg === null) return;
    const ask = micaOn;
    Promise.resolve(api.setTitlebar(theme === 'dark', bg, fg, ask)).then((ok) => {
      micaSupported = ok === true;
      if (ask === micaOn) document.documentElement.classList.toggle('mica', micaSupported && micaOn);
    });
  };
  // Saydam pencere (Windows 11 Mica): pencerenin zemini masaüstü renginden hafifçe renk alır. Varsayılan açık.
  let micaOn = true, micaSupported = false;
  try { if (localStorage.getItem('kesit.mica') === '0') micaOn = false; } catch (_) { /* depolama yok */ }
  function toggleMica() {
    micaOn = !micaOn;
    try { localStorage.setItem('kesit.mica', micaOn ? '1' : '0'); } catch (_) { /* depolama yok */ }
    applyTheme();
  }
  applyTheme();
  function toggleTheme() {
    theme = theme === 'dark' ? 'light' : 'dark';
    applyTheme();
    try { localStorage.setItem('kesit.theme', theme); } catch (_) { /* depolama yok */ }
  }

  const el = {
    app: $('app'), stage: $('stage'), viewport: $('viewport'), video: $('video'),
    frameLayer: $('frameLayer'), crop: $('crop'), cropLabel: $('cropLabel'),
    stageMsg: $('stageMsg'), stageMsgBar: $('stageMsgBar'), stageMsgTitle: $('stageMsgTitle'), stageMsgText: $('stageMsgText'),
    fProxy: $('fProxy'), fastHint: $('fastHint'), optFastWrap: $('optFastWrap'), optFast: $('optFast'),
    btnMenu: $('btnMenu'), menu: $('menu'), sumFlags: $('sumFlags'),
    optMute: $('optMute'), optMuteWrap: $('optMuteWrap'), muteHint: $('muteHint'), optResize: $('optResize'),
    sumDur: $('sumDur'), sumSize: $('sumSize'), btnExport: $('btnExport'), btnSaveAs: $('btnSaveAs'), btnFrame: $('btnFrame'),
    btnPlay: $('btnPlay'), tNow: $('tNow'), tTotal: $('tTotal'),
    inTime: $('inTime'), outTime: $('outTime'),
    btnPreview: $('btnPreview'),
    ruler: $('ruler'), track: $('track'), strip: $('strip'), shadeL: $('shadeL'), shadeR: $('shadeR'),
    sel: $('sel'), hIn: $('hIn'), hOut: $('hOut'), playhead: $('playhead'),
    exportModal: $('exportModal'), exLabel: $('exLabel'), exBar: $('exBar'), exPct: $('exPct'), btnCancel: $('btnCancel'),
    toast: $('toast'), toastText: $('toastText'), toastActions: $('toastActions'), toastClose: $('toastClose'),
    btnAppMenu: $('btnAppMenu'), appMenu: $('appMenu')
  };
  const v = el.video;
  const photo = $('photo');

  const RATIOS = { orig: null, free: null, '9:16': 9 / 16, '4:5': 4 / 5, '1:1': 1, '16:9': 16 / 9 };

  const state = {
    kind: 'video', photoBlob: null, // kind: 'video' | 'photo'. Fotoğrafta resize yüzdedir (75, 50, 25)
    file: null, info: null, duration: 0, srcExt: '.mp4',
    inT: 0, outT: 0, now: 0, segs: [], cropEdit: false, cutEdit: false, // segs: kalacak parçalar [[başlangıç, bitiş], …], sıralı ve çakışmasız
    mode: 'keep', quality: 'precise', ratioKey: 'orig', crop: null, mute: false, resize: 0, level: 'orig', speed: 1, // level: Orijinal / Yüksek / Orta / Düşük / Çok düşük; resize: kısa kenar sınırı (0 = orijinal)
    proxy: false, proxyFor: null, loadToken: 0, loadTimer: null,
    drag: null, cropDrag: null, pendingSeek: null, preview: null, raf: null,
    exporting: false
  };

  // ---------- Yardımcılar ----------
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const pad = (n) => String(n).padStart(2, '0');

  function fmtTime(t) {
    if (!isFinite(t) || t < 0) t = 0;
    const cs = Math.round(t * 100);
    const total = Math.floor(cs / 100), c = cs % 100;
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    return (h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`) + `.${pad(c)}`;
  }
  function fmtShort(t, step) {
    const m = Math.floor(t / 60), s = t - m * 60;
    if (step < 1) return `${m}:${s.toFixed(1).padStart(4, '0')}`;
    return `${m}:${pad(Math.round(s))}`;
  }
  function parseTime(str) {
    const s = String(str).trim().replace(/,/g, '.');
    if (!s) return NaN;
    const parts = s.split(':');
    if (parts.length > 3 || parts.some((p) => !/^\d*\.?\d*$/.test(p) || p === '' || p === '.')) return NaN;
    return parts.reduce((acc, p) => acc * 60 + parseFloat(p), 0);
  }
  const fps = () => (state.info && state.info.fps) || 30;
  const snap = (t) => clamp(Math.round(t * fps()) / fps(), 0, state.duration);
  const minGap = () => 1 / fps();
  const isPhoto = () => state.kind === 'photo';
  const extOf = (p) => (/\.[^./\\]+$/.exec(p) || [''])[0].toLowerCase();

  function videoDims() {
    if (isPhoto()) return { vw: state.info.width, vh: state.info.height, va: state.info.width / state.info.height };
    const vw = v.videoWidth || (state.info && state.info.width) || 16;
    const vh = v.videoHeight || (state.info && state.info.height) || 9;
    return { vw, vh, va: vw / vh };
  }
  const compressed = () => state.level !== 'orig';
  const sped = () => state.speed !== 1; // önizlemede playbackRate, kayıtta setpts + atempo
  const fmtSpeed = (x) => `${String(x).replace('.', ',')}×`;
  const LEVEL_NAMES = { orig: 'Orijinal', high: 'Yüksek', medium: 'Orta', low: 'Düşük', vlow: 'Çok düşük' };
  const LEVEL_RATIO = { orig: 1, high: 0.8, medium: 0.6, low: 0.4, vlow: 0.2 };
  function effectiveQuality() {
    return state.crop || state.resize || compressed() || sped() || (state.annos && state.annos.length) ? 'precise' : state.quality;
  }
  // Kaydet'in yapacak bir işi var mı? (değişmemiş dosyayı yeniden kodlayıp üzerine yazmasın)
  function hasEdits() {
    if (!state.info) return false;
    const half = 0.5 / fps();
    const sg = state.segs;
    const trimmed = !(sg.length === 1 && sg[0][0] <= half && sg[0][1] >= state.duration - half);
    return trimmed || !!state.crop || !!state.resize || compressed() || sped() || state.annos.length > 0 || (state.mute && state.info.hasAudio);
  }
  function outputDuration() {
    return state.segs.reduce((s, [a, b]) => s + (b - a), 0);
  }
  // Parça listesini düzenler: sıralar, sınırlar, çakışan ya da bitişik parçaları birleştirir, çok kısaları atar.
  function normSegs(list) {
    const D = state.duration, g = minGap();
    const xs = list.map(([a, b]) => [clamp(Math.min(a, b), 0, D), clamp(Math.max(a, b), 0, D)])
      .filter(([a, b]) => b - a >= g).sort((p, q) => p[0] - q[0]);
    const out = [];
    for (const [a, b] of xs) {
      const last = out[out.length - 1];
      if (last && a <= last[1] + g / 2) last[1] = Math.max(last[1], b);
      else out.push([a, b]);
    }
    return out;
  }
  const segAt = (t) => state.segs.findIndex(([a, b]) => t >= a && t < b);
  // Bir aralığı tutulan parçalardan çıkarır
  function subtractRange(lo, hi) {
    const out = [];
    for (const [a, b] of state.segs) {
      if (hi <= a || lo >= b) { out.push([a, b]); continue; }
      if (lo > a) out.push([a, lo]);
      if (hi < b) out.push([hi, b]);
    }
    state.segs = normSegs(out);
  }
  function addRange(lo, hi) { state.segs = normSegs([...state.segs, [lo, hi]]); }

  // ---------- Bildirim ----------
  let toastTimer = null;
  let toastOnHide = null; // bildirim kapanınca bir kez çağrılır: (neden) => {}
  function hideToast(reason) {
    clearTimeout(toastTimer);
    el.toast.hidden = true;
    const fn = toastOnHide;
    toastOnHide = null;
    if (fn) fn(reason);
  }
  function toast(msg, kind = 'ok', actions = [], ms, onHide) {
    hideToast('replaced');
    el.toastText.textContent = msg;
    el.toast.classList.toggle('error', kind === 'error');
    el.toastActions.innerHTML = '';
    for (const a of actions) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn ghost small'; b.textContent = a.label;
      b.addEventListener('click', () => { a.fn(); });
      if (a.primary) b.classList.add('toast-primary');
      el.toastActions.appendChild(b);
    }
    el.toast.hidden = false;
    toastOnHide = onHide || null;
    toastTimer = setTimeout(() => hideToast('timeout'), ms || (kind === 'error' ? 12000 : actions.length ? 10000 : 4000));
  }
  el.toastClose.addEventListener('click', () => hideToast('closed'));

  // ---------- Dosya açma ----------
  async function openDialog() {
    if (state.exporting || asking) return;
    const p = await api.openDialog();
    if (p) requestOpen(p);
  }

  // ---------- Kaydedilmemiş değişiklikler ----------
  // Başka dosya açılırken ya da pencere kapanırken sorar. Sonuç: devam edilsin mi?
  let asking = null; // açık sorunun çözücüsü
  function askSave() {
    return new Promise((resolve) => {
      const name = (state.file || '').split(/[\\/]/).pop();
      $('askText').textContent = `"${name}" üzerindeki değişiklikler kaydedilmedi. Kaydet, aynı klasöre yeni bir dosya olarak kaydeder; orijinal değişmez.`;
      const before = document.activeElement;
      $('askModal').hidden = false;
      setBackgroundInert(true);
      $('askSave').focus();
      asking = (choice) => {
        asking = null;
        $('askModal').hidden = true;
        setBackgroundInert(false);
        if (choice === 'cancel' && before && document.contains(before)) before.focus({ preventScroll: true });
        resolve(choice);
      };
    });
  }
  $('askSave').addEventListener('click', () => asking && asking('save'));
  $('askDiscard').addEventListener('click', () => asking && asking('discard'));
  $('askCancel').addEventListener('click', () => asking && asking('cancel'));
  $('askModal').addEventListener('pointerdown', (e) => { if (e.target === e.currentTarget && asking) asking('cancel'); });

  async function confirmLeave() {
    if (asking) return false;
    commitText();
    if (state.exporting) { toast('Kaydetme sürüyor. Bitmesini bekle ya da iptal et'); return false; }
    if (!hasUnsaved()) return true;
    v.pause();
    const choice = await askSave();
    if (choice === 'cancel') return false;
    if (choice === 'save') return !!(await doExport('version'));
    return true;
  }
  async function requestOpen(file) {
    if (file && (await confirmLeave())) openFile(file);
  }

  async function openFile(file) {
    if (!file || state.exporting) return;
    const token = ++state.loadToken;
    const ext0 = extOf(file);
    if (F.isPhoto(ext0)) return openPhoto(file, ext0, token);
    if (F.isHeic(ext0)) { toast('HEIC fotoğraflar açılamıyor. Önce JPG yapıp tekrar dene', 'error'); return; }
    if (ext0 === '.gif') { toast('GIF dosyaları açılamıyor', 'error'); return; }
    const r = await api.probe(file);
    if (token !== state.loadToken) return;
    if (!r.ok) { toast(r.error, 'error'); return; }

    api.cancelProxy();
    state.proxyFor = null;
    hideStageMsg();
    cancelPreview();
    setKind('video');
    state.file = r.file;
    setPasted(r.pasted);
    state.info = r.info;
    state.fileSize = r.size || 0;
    state.duration = r.info.duration;
    const m = r.file.match(/(\.[^./\\]+)$/);
    state.srcExt = m ? m[1].toLowerCase() : '.mp4';
    state.inT = 0;
    state.outT = state.duration;
    state.segs = [[0, state.duration]];
    state.now = 0;
    clearAnnos();

    el.app.dataset.state = 'loaded';
    document.querySelectorAll('.fb-center').forEach((n) => { n.inert = false; });
    [el.btnPlay, el.inTime, el.outTime, el.btnFrame, el.btnPreview, el.optResize, $('btnMute'), $('btnSpeed'), ...TRANSPORT()]
      .forEach((n) => { n.disabled = false; });
    el.tTotal.textContent = fmtTime(r.info.duration);
    $('fHdr').hidden = !r.info.hdr;
    document.title = `${r.name} – Kesit`;

    const hasAudio = r.info.hasAudio;
    el.optMute.disabled = !hasAudio;
    el.optMuteWrap.classList.toggle('disabled', !hasAudio);
    el.muteHint.textContent = 'Bu videoda ses yok';
    el.muteHint.hidden = hasAudio;
    if (!hasAudio) { el.optMute.checked = false; state.mute = false; }

    loadVideo(r.url, false);
    // Seçili kadraj oranı dosyalar arasında korunur.
    setRatio(state.ratioKey, false);
    renderAll();
    resetHistory();
    requestThumbs(token);
  }

  // Video ile fotoğraf arasında geçerken ayarlar taşınmaz (çözünürlük birinde piksel, öbüründe yüzde).
  function setKind(kind) {
    dropPhoto();
    if (state.kind === kind) return;
    state.kind = kind;
    el.app.dataset.kind = kind;
    setCutEdit(false);
    Object.assign(state, { resize: 0, level: 'orig', speed: 1, mute: false, quality: 'precise', ratioKey: 'orig', crop: null });
    el.optMute.checked = false;
  }
  // Yapıştırılan görsel geçici bir dosyadan açılır: üstüne kaydedilmez, yeni dosya Resimler'e (videoysa Videolar'a) gider
  // Hareketli görsel hareketsiz kaydedildiği için onun da üstüne yazılmaz
  function setPasted(on, animated = false) {
    state.pasted = !!on;
    state.noOverwrite = !!on || animated;
    if (state.noOverwrite && saveMode === 'overwrite') saveMode = 'version';
    renderSaveMode();
    $('btnSaveVersion').querySelector('small').textContent = !on ? 'Aynı klasöre, orijinal değişmez' : isPhoto() ? 'Resimler klasörüne' : 'Videolar klasörüne';
  }
  function dropPhoto() {
    if (photo.src) URL.revokeObjectURL(photo.src);
    photo.removeAttribute('src');
    photo.hidden = true;
    state.photoBlob = null;
    clearTimeout(photoOut.timer);
    Object.assign(photoOut, { key: null, promise: null, val: null });
  }
  async function openPhoto(file, ext, token) {
    const r = await api.openPhoto(file);
    if (token !== state.loadToken) return;
    if (!r.ok) { toast(r.error, 'error'); return; }
    const url = URL.createObjectURL(r.blob);
    const probe = new Image();
    probe.src = url;
    try { await probe.decode(); } catch (_) { /* aşağıda boyuttan anlaşılır */ }
    if (token !== state.loadToken || !probe.naturalWidth) {
      URL.revokeObjectURL(url);
      if (token === state.loadToken) toast('Fotoğraf açılamadı. Dosya bozuk olabilir', 'error');
      return;
    }
    api.cancelProxy();
    state.proxyFor = null;
    clearTimeout(state.loadTimer);
    hideStageMsg();
    cancelPreview();
    v.pause();
    v.removeAttribute('src');
    v.load();
    setKind('photo');
    setPasted(r.pasted, r.animated);
    photo.src = url;
    photo.hidden = false;
    // duration 1: fotoğraf tek parçalı 1 saniyelik video gibi durur; süreye bakan ortak kod (parçalar, Kaydet) değişmeden çalışır
    Object.assign(state, {
      file: r.file, photoBlob: r.blob, fileSize: r.blob.size, srcExt: ext, proxy: false,
      info: { width: probe.naturalWidth, height: probe.naturalHeight, sar: 1, fps: 30, duration: 1, hdr: false, hasVideo: false, hasAudio: false },
      duration: 1, inT: 0, outT: 1, segs: [[0, 1]], now: 0
    });
    clearAnnos();
    el.app.dataset.state = 'loaded';
    document.querySelectorAll('.fb-center').forEach((n) => { n.inert = false; });
    $('fHdr').hidden = true; el.fProxy.hidden = true;
    document.title = `${r.name} – Kesit`;
    setRatio(state.ratioKey, false);
    renderAll();
    resetHistory();
  }

  function loadVideo(url, isProxy) {
    clearTimeout(state.loadTimer);
    v.pause();
    state.proxy = isProxy;
    el.fProxy.hidden = !isProxy;
    v.src = url;
    v.load();
    applySpeed();
    if (!isProxy) {
      const token = state.loadToken;
      state.loadTimer = setTimeout(() => {
        if (token === state.loadToken && !state.proxy && v.readyState < 2) startProxy();
      }, 8000);
    }
  }

  async function startProxy() {
    const token = state.loadToken;
    if (state.proxy || state.proxyFor === token || !state.file) return;
    state.proxyFor = token;
    clearTimeout(state.loadTimer);
    v.removeAttribute('src');
    v.load();
    showStageMsg(0);
    const r = await api.proxy({ file: state.file, info: state.info });
    if (state.proxyFor === token) state.proxyFor = null;
    if (token !== state.loadToken) return;
    hideStageMsg();
    if (r.ok) loadVideo(r.url, true);
    else if (!r.canceled) toast(`Önizleme oluşturulamadı. ${r.error}`, 'error');
  }
  function showStageMsg(p) {
    el.stageMsg.hidden = false;
    el.stageMsgBar.style.transform = `scaleX(${clamp(p, 0, 1)})`;
  }
  function hideStageMsg() { el.stageMsg.hidden = true; }
  api.onProxyProgress((p) => { if (!el.stageMsg.hidden) showStageMsg(p); });

  v.addEventListener('loadedmetadata', () => {
    if (!state.proxy && state.info && state.info.hasVideo && v.videoWidth === 0) { startProxy(); return; }
    // Kadraj kutusu tarayıcının gördüğü en-boy oranına göre yeniden hesaplanır.
    if (state.crop) state.crop = clampCrop(state.crop);
    v.currentTime = state.now;
    layoutFrame();
  });
  v.addEventListener('loadeddata', () => { clearTimeout(state.loadTimer); });
  v.addEventListener('error', () => {
    if (!v.getAttribute('src')) return;
    if (!state.proxy) startProxy();
    else toast('Bu video önizlenemiyor, kaydetmeyi yine de deneyebilirsin', 'error');
  });

  async function requestThumbs(token) {
    el.strip.innerHTML = '';
    const info = state.info;
    const trackW = el.track.clientWidth || 800;
    const thumbW = el.track.clientHeight * (info.width / info.height);
    const count = clamp(Math.ceil(trackW / Math.max(24, thumbW)), 4, 40);
    // Önce yer tutucular konur; her küçük resim hazır olunca kendi yerine geçer.
    const slots = [];
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const ph = document.createElement('div');
      ph.className = 'ph';
      slots.push(ph);
      frag.appendChild(ph);
    }
    el.strip.appendChild(frag);
    await api.thumbs({
      file: state.file, duration: state.duration, count, height: 120,
      onThumb: (i, src) => {
        if (token !== state.loadToken || !slots[i].isConnected) return;
        const img = document.createElement('img');
        img.src = src; img.alt = ''; img.draggable = false;
        slots[i].replaceWith(img);
        slots[i] = img;
      }
    });
  }

  // ---------- Oynatma ----------
  function updatePlayBtn() {
    const playing = !v.paused && !v.ended;
    el.btnPlay.classList.toggle('playing', playing);
    el.btnPlay.setAttribute('aria-label', playing ? 'Durdur' : 'Oynat');
  }
  // Oynat düğmesi kesilmiş hâli oynatır: yalnızca tutulan parçalar, aradaki boşluklar atlanır.
  function playResult(from) {
    if (!state.info || isPhoto() || !state.segs.length) return;
    const sg = state.segs, end = 0.03;
    let start = from;
    const inSeg = sg.find(([a, b]) => start >= a && start < b - end);
    if (!inSeg) {
      const next = sg.find(([a]) => a > start);
      start = next ? next[0] : sg[0][0];
    }
    seekTo(start);
    const pv = { segs: sg.map((x) => x.slice()) };
    state.preview = pv;
    v.play().then(() => { state.preview = pv; }).catch(() => {});
  }
  function togglePlay() {
    if (!state.info || isPhoto()) return;
    if (v.paused || v.ended) playResult(state.now);
    else v.pause();
  }
  // Oynat'ın yanındaki düğmeler: başa / sona (kesilmiş sonucun başı ve sonu), 5 sn geri / ileri
  const TRANSPORT = () => ['btnToStart', 'btnBack', 'btnFwd', 'btnToEnd'].map($);
  const resultStart = () => (state.segs.length ? state.segs[0][0] : 0);
  const resultEnd = () => (state.segs.length ? state.segs[state.segs.length - 1][1] : 0);
  const blurClick = (id, fn) => $(id).addEventListener('click', (e) => { if (e.detail > 0) e.currentTarget.blur(); if (state.info) fn(); });
  blurClick('btnToStart', () => seekTo(resultStart()));
  blurClick('btnToEnd', () => { v.pause(); seekTo(resultEnd()); });
  blurClick('btnBack', () => seekTo(snap(state.now - 5)));
  blurClick('btnFwd', () => seekTo(snap(state.now + 5)));

  // Önizleme ses düzeyi: yalnızca editörde dinlerken; kaydedilen dosyayı etkilemez.
  const volume = $('volume');
  try { const sv = localStorage.getItem('kesit.volume'); if (sv != null) volume.value = sv; } catch (_) { /* depolama yok */ }
  const applyVolume = () => {
    v.volume = volume.value / 100;
    volume.style.setProperty('--fill', `${volume.value}%`);
    const wrap = volume.closest('.volume');
    wrap.classList.toggle('silent', +volume.value === 0);
    wrap.classList.toggle('low', +volume.value > 0 && +volume.value < 50);
    $('btnVol').setAttribute('aria-label', +volume.value === 0 ? 'Önizleme sesini aç' : 'Önizleme sesini kapat');
  };
  applyVolume();
  volume.addEventListener('input', applyVolume);
  volume.addEventListener('change', () => { try { localStorage.setItem('kesit.volume', volume.value); } catch (_) { /* depolama yok */ } volume.blur(); });
  volume.addEventListener('keydown', (e) => e.stopPropagation());
  // Hoparlör simgesi: önizleme sesini kapatır / eski düzeye döndürür
  let lastVolume = +volume.value || 100;
  $('btnVol').addEventListener('click', (e) => {
    if (e.detail > 0) e.currentTarget.blur();
    if (+volume.value > 0) { lastVolume = +volume.value; volume.value = 0; } else volume.value = lastVolume || 100;
    applyVolume();
    try { localStorage.setItem('kesit.volume', volume.value); } catch (_) { /* depolama yok */ }
  });
  volume.addEventListener('input', () => { if (+volume.value > 0) lastVolume = +volume.value; });

  // Videodaki konumu, kesilmiş sonuçtaki konuma çevirir (saatte gösterilir).
  function resultTime(t) {
    return state.segs.reduce((s, [a, b]) => s + clamp(t - a, 0, b - a), 0);
  }
  function tick() {
    state.raf = null;
    if (v.paused) return;
    const t = v.currentTime;
    const pv = state.preview;
    if (pv) {
      const i = pv.segs.findIndex(([, b]) => t < b - 0.03);
      if (i < 0) {
        const stop = pv.segs[pv.segs.length - 1][1];
        state.preview = null;
        v.pause();
        seekTo(stop);
      } else if (t < pv.segs[i][0] - 0.03) {
        v.currentTime = pv.segs[i][0];
      }
    }
    if (!state.drag) state.now = v.currentTime;
    renderPlayhead();
    state.raf = requestAnimationFrame(tick);
  }
  v.addEventListener('play', () => { updatePlayBtn(); if (!state.raf) state.raf = requestAnimationFrame(tick); });
  v.addEventListener('pause', () => { updatePlayBtn(); state.preview = null; });
  v.addEventListener('ended', updatePlayBtn);
  v.addEventListener('seeked', () => {
    if (state.pendingSeek != null) {
      const t = state.pendingSeek;
      state.pendingSeek = null;
      v.currentTime = t;
      return;
    }
    if (!state.drag && v.paused) { state.now = v.currentTime; renderPlayhead(); }
  });

  function seekTo(t) {
    t = clamp(t, 0, state.duration);
    state.now = t;
    if (v.readyState >= 1) {
      if (v.seeking) state.pendingSeek = t;
      else v.currentTime = t;
    }
    renderPlayhead();
  }
  function cancelPreview() { state.preview = null; }

  function previewResult() { if (state.info) playResult(resultStart()); }

  // ---------- Başlangıç / bitiş ----------
  // I: oynatma noktasındaki parçanın başını buraya alır (boşluktaysa sonraki parçayı buraya kadar uzatır).
  function setIn(t = state.now) {
    t = snap(t);
    const sg = state.segs.map((x) => x.slice());
    const i = sg.findIndex(([a, b]) => t >= a && t < b);
    if (i >= 0) sg[i][0] = Math.min(t, sg[i][1] - minGap());
    else {
      const j = sg.findIndex(([a]) => a > t);
      if (j >= 0) sg[j][0] = t; else sg.push([t, state.duration]);
    }
    state.segs = normSegs(sg);
    renderAll();
  }
  // O: oynatma noktasındaki parçanın sonunu buraya alır (boşluktaysa önceki parçayı buraya kadar uzatır).
  function setOut(t = state.now) {
    t = snap(t);
    const sg = state.segs.map((x) => x.slice());
    const i = sg.findIndex(([a, b]) => t > a && t <= b);
    if (i >= 0) sg[i][1] = Math.max(t, sg[i][0] + minGap());
    else {
      let j = -1;
      sg.forEach(([, b], k) => { if (b < t) j = k; });
      if (j >= 0) sg[j][1] = t; else sg.unshift([0, t]);
    }
    state.segs = normSegs(sg);
    renderAll();
  }
  function bindTimeInput(input, which) {
    const apply = () => {
      const t = parseTime(input.value);
      if (!isFinite(t) || t < 0 || t > state.duration + 0.01) {
        input.classList.remove('invalid'); void input.offsetWidth; input.classList.add('invalid');
        renderMarks();
        return;
      }
      input.classList.remove('invalid');
      if (which === 'in') setIn(t); else setOut(t);
      seekTo(t);
    };
    input.addEventListener('change', apply);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); apply(); input.blur(); }
      if (e.key === 'Escape') { renderMarks(); input.blur(); }
    });
    input.addEventListener('focus', () => input.select());
  }
  bindTimeInput(el.inTime, 'in');
  bindTimeInput(el.outTime, 'out');

  // ---------- Zaman çizelgesi ----------
  const pct = (t) => `${(state.duration ? (t / state.duration) * 100 : 0).toFixed(4)}%`;

  function setSliderAria(node, value, max) {
    node.setAttribute('aria-valuemax', max.toFixed(2));
    node.setAttribute('aria-valuenow', value.toFixed(2));
    node.setAttribute('aria-valuetext', fmtTime(value));
  }
  // Oynatırken her karede çağrılır: sayfa ölçüsünü yeniden hesaplatmasın diye şerit genişliği ve balon
  // genişliği önbellekte tutulur (rakamlar eşit genişlikte, balon genişliği yalnız yazının uzunluğuyla değişir).
  const phPill = $('phTime');
  const phCache = { trackW: 0, len: -1, half: 0, shift: null };
  const resetPlayheadCache = () => { phCache.trackW = 0; phCache.len = -1; phCache.shift = null; };
  function renderPlayhead() {
    el.playhead.style.left = pct(state.now);
    const tn = fmtTime(resultTime(state.now));
    if (el.tNow.textContent !== tn) el.tNow.textContent = tn;
    const txt = fmtTime(state.now);
    if (phPill.textContent !== txt) phPill.textContent = txt;
    if (!phCache.trackW) phCache.trackW = el.track.clientWidth;
    if (phCache.len !== txt.length) {
      phCache.half = phPill.offsetWidth / 2;
      phCache.len = phCache.half ? txt.length : -1; // görünmüyorsa ölçü sayılmaz
    }
    // Başta ve sonda balon şeridin dışına taşmasın: yarı genişliği kadar içeri kaydır
    const tw = phCache.trackW, x = tw * (state.duration ? state.now / state.duration : 0), half = phCache.half;
    const shift = tw ? Math.max(half - x, 0) - Math.max(x + half - tw, 0) : 0;
    if (shift !== phCache.shift) {
      phCache.shift = shift;
      phPill.style.transform = `translateX(calc(-50% + ${shift}px))`;
    }
    // Ekran okuyucu değerleri oynarken her karede değil, durunca güncellenir
    if (v.paused || state.drag) setSliderAria(el.playhead, state.now, state.duration);
  }
  // Film şeridi: tutulan parçalar açık, atılan aralıklar soluk; her parçanın iki ucunda tutamaç
  function renderMarks() {
    const D = state.duration;
    const box = $('segs');
    // Aynı sayıda parça ve boşluk varsa (ör. bir ucu sürüklerken) öğeler yeniden kurulmaz, yalnızca yerleri güncellenir.
    const want = [];
    let p0 = 0;
    state.segs.forEach(([a, b]) => { if (a - p0 > 0) want.push('gap'); want.push('handle', 'handle'); p0 = b; });
    if (D - p0 > 0) want.push('gap');
    const kids = box.children;
    if (kids.length === want.length && want.every((k, j) => kids[j].classList.contains(k))) {
      let j = 0, prev = 0;
      const place = (node, prop, val) => { if (node.style[prop] !== val) node.style[prop] = val; };
      const gapAt = (a, b) => {
        if (b - a <= 0) return;
        const g = kids[j++];
        place(g, 'left', pct(a)); place(g, 'width', pct(b - a));
      };
      state.segs.forEach(([a, b]) => {
        gapAt(prev, a);
        prev = b;
        for (const t of [a, b]) {
          const h = kids[j++];
          place(h, 'left', pct(t));
          setSliderAria(h, t, D);
        }
      });
      gapAt(prev, D);
      return;
    }
    const frag = document.createDocumentFragment();
    let prev = 0;
    const gap = (a, b) => {
      if (b - a <= 0) return;
      const g = document.createElement('div');
      g.className = 'gap';
      g.style.left = pct(a); g.style.width = pct(b - a);
      frag.appendChild(g);
    };
    state.segs.forEach(([a, b], i) => {
      gap(prev, a);
      prev = b;
      for (const side of ['in', 'out']) {
        const h = document.createElement('div');
        h.className = `handle ${side}`;
        h.dataset.i = i; h.dataset.side = side;
        h.style.left = pct(side === 'in' ? a : b);
        h.tabIndex = 0;
        h.setAttribute('role', 'slider');
        h.setAttribute('aria-label', `${i + 1}. parça ${side === 'in' ? 'başı' : 'sonu'}`);
        setSliderAria(h, side === 'in' ? a : b, D);
        h.title = side === 'in' ? 'Parçanın başı (sürükle)' : 'Parçanın sonu (sürükle)';
        h.appendChild(document.createElement('i'));
        frag.appendChild(h);
      }
    });
    gap(prev, D);
    box.replaceChildren(frag);
  }
  function renderRuler() {
    const D = state.duration;
    const w = el.track.clientWidth;
    if (!D || !w) { el.ruler.replaceChildren($('rulerHover')); return; }
    const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
    const step = steps.find((s) => (s / D) * w >= 72) || 3600;
    const frag = document.createDocumentFragment();
    for (let t = 0; t <= D - step * 0.4; t += step) {
      const s = document.createElement('span');
      s.style.left = `${((t / D) * 100).toFixed(3)}%`;
      s.textContent = fmtShort(t, step);
      frag.appendChild(s);
    }
    el.ruler.replaceChildren(frag, $('rulerHover'));
  }
  const photoOut = { key: null, promise: null, val: null, timer: null };
  const SAVE_MODES = {
    version: { item: 'btnSaveVersion', run: () => doExport('version'), title: 'Yeni dosya olarak kaydet: aynı klasöre, orijinal değişmez (Ctrl S)' },
    overwrite: { item: 'btnOverwrite', run: () => doExport(true), title: 'Orijinalin üstüne kaydet: kaydettikten hemen sonra geri alınabilir' },
    saveas: { item: 'btnSaveAs', run: () => doExport(false), title: 'Farklı kaydet: yeri ve adı sen seç (Ctrl Shift S)' }
  };
  let saveMode = 'version'; // her açılışta yeni dosya olarak kaydetle başlar; yalnız bu oturumda hatırlanır
  try { localStorage.removeItem('kesit.saveMode'); } catch (_) { /* depolama yok */ }
  function setSaveMode(m) {
    if (!SAVE_MODES[m]) return;
    saveMode = m;
    renderSaveMode();
    renderSummary();
  }
  function renderSaveMode() {
    const ico = document.querySelector(`#${SAVE_MODES[saveMode].item} .mi-ico`);
    $('btnExportIcon').replaceChildren(ico ? ico.cloneNode(true) : '');
    el.btnExport.title = state.pasted && saveMode === 'version' ? `Yeni dosya olarak kaydet: ${isPhoto() ? 'Resimler' : 'Videolar'} klasörüne (Ctrl S)` : SAVE_MODES[saveMode].title;
    Object.entries(SAVE_MODES).forEach(([k, m]) => $(m.item).classList.toggle('current', k === saveMode));
  }
  renderSaveMode();
  // Kaydet menüsündeki çözünürlük ve kalite seçimi
  function baseArea() {
    const b = G.videoFilter({ info: { ...state.info, hdr: false }, crop: state.crop, resize: 0 });
    return b.outW * b.outH;
  }
  function renderOutOpts(est) {
    const b = G.videoFilter({ info: { ...state.info, hdr: false }, crop: state.crop, resize: 0 });
    const ratio = state.crop && state.crop.ratio ? state.crop.ratio : (b.outW * (state.info.sar || 1)) / b.outH;
    const short = Math.min(b.outH * ratio, b.outH);
    document.querySelectorAll('#segRes button').forEach((btn) => {
      const n = +btn.dataset.v;
      const usable = !n || short > n + 1; // yalnız küçültür; büyütmez
      btn.disabled = !usable;
      btn.title = usable ? '' : 'Video zaten bu boyutta ya da daha küçük';
      btn.setAttribute('aria-checked', String(n === (state.resize && short > state.resize + 1 ? state.resize : 0)));
    });
    document.querySelectorAll('#segLevel button').forEach((btn) => btn.setAttribute('aria-checked', String(btn.dataset.v === state.level)));
    const resOn = state.resize && short > state.resize + 1;
    const vf = G.videoFilter({ info: state.info, crop: state.crop, resize: state.resize });
    const busy = measuring();
    // Zaten çok sıkıştırılmış videoda yeniden kodlamak dosyayı büyütür: söyle
    const srcPart = state.fileSize * (outputDuration() / (state.duration || 1));
    const grows = !busy && compressed() && est > srcPart * 1.05;
    // Düşük ve Çok düşükte çözünürlüğü (elle seçilmediyse) Kesit seçer: ölçümden gelen değer gösterilir
    let dims = `${vf.outW}×${vf.outH}`, worse = '';
    if (compressed() && !busy && sample.resize && !resOn) {
      const t = G.videoFilter({ info: state.info, crop: state.crop, resize: sample.resize });
      dims = `${t.outW}×${t.outH}`;
    }
    const picture = !!(state.crop || state.resize || state.annos.length || sped());
    const spd = sped() ? ` · süre ${fmtTime(outputDuration() / state.speed)}` : '';
    if (compressed() && !busy && sample.keep && !picture) worse = ' · Video zaten sıkıştırılmış, orijinal kalitede kaydedilecek';
    else if (compressed() && !busy && !grows && sample.short) worse = ' · Video zaten sıkıştırılmış, daha az küçülecek';
    $('outOptNote').textContent = `${dims}${spd}${busy ? ' · boyut hesaplanıyor…' : est ? ` · ≈ ${fmtBytes(est)}` : ''}${grows ? ' · Bu video zaten küçük, sıkıştırmak büyütür' : ''}${worse}`;
  }
  // ---------- Fotoğraf: sonuç arka planda gerçekten kodlanır; gösterilen boyut kaydedilecek dosyanın boyutudur ----------
  const photoKey = () => JSON.stringify([state.loadToken, state.crop, state.resize, state.level, state.annos]);
  function encodePhoto(format) {
    const annos = state.annos.map((a) => ({ ...a })), key = photoKey();
    return Promise.all(annos.filter((a) => a.src).map((a) => getImg(a.src).decode().catch(() => {}))).then(() => F.encode({
      img: photo, blob: state.photoBlob, src: F.FORMAT[state.srcExt], ext: state.srcExt, info: state.info,
      crop: state.crop, scale: state.resize, level: state.level, draw: annos.length ? (ctx) => drawScene(ctx, annos) : null,
      format, stop: () => !format && photoOut.key !== key
    }));
  }
  function photoResult() {
    const key = photoKey();
    if (photoOut.key === key && photoOut.promise && !(photoOut.val && photoOut.val.failed)) return photoOut.promise;
    clearTimeout(photoOut.timer);
    Object.assign(photoOut, { key, val: null });
    const p = photoOut.promise = encodePhoto();
    const done = (val) => { if (photoOut.promise === p) { photoOut.val = val; renderSummary(); } };
    p.then(done, () => done({ failed: true }));
    return p;
  }
  function renderPhotoSummary() {
    const edits = hasEdits(), key = photoKey();
    const res = edits && photoOut.key === key ? photoOut.val : null;
    if (edits && photoOut.key !== key) {
      clearTimeout(photoOut.timer);
      photoOut.timer = setTimeout(function go() {
        if (state.cropDrag || state.adrag) { photoOut.timer = setTimeout(go, 300); return; }
        if (isPhoto() && state.info && hasEdits() && !state.exporting) photoResult();
      }, 350);
    }
    const src = F.FORMAT[state.srcExt];
    // Üstüne yazmak için çıktı aynı biçimde kalmalı (ölçüm gelene kadar tahmin)
    const over = !state.noOverwrite && src === (res && res.format ? res.format : F.outFormat(src, state.level, false));
    if (res && !over && saveMode === 'overwrite') { saveMode = 'version'; renderSaveMode(); }
    const d = F.dims(state.info, state.crop, state.resize);
    const size = !edits ? state.fileSize : res && res.blob ? res.blob.size : 0;
    const busy = edits && !res;
    const bytes = busy ? 'boyut hesaplanıyor…' : res && res.failed ? 'boyut hesaplanamadı' : size ? fmtBytes(size) : '';
    el.sumSize.textContent = `${d.w}×${d.h}`;
    $('sumBytes').textContent = bytes;
    $('sumState').textContent = ''; el.sumFlags.textContent = '';
    $('btnExportLabel').textContent = 'Kaydet';
    el.btnExport.disabled = (saveMode !== 'saveas' && !edits) || (saveMode === 'overwrite' && !over);
    el.btnSaveAs.disabled = $('btnSaveMenu').disabled = $('btnCopy').disabled = false;
    $('btnCopy').title = 'Panoya kopyala (Ctrl Shift C)';
    $('btnSaveVersion').disabled = !edits;
    $('btnOverwrite').disabled = !edits || !over;
    $('btnOverwrite').title = over || state.noOverwrite ? '' : `${state.srcExt.slice(1).toUpperCase()} başka biçimde kaydedilecek, orijinalin üstüne yazılamaz`;
    document.querySelectorAll('#segScale button').forEach((b) => { b.disabled = false; b.setAttribute('aria-checked', String(+b.dataset.v === state.resize)); });
    document.querySelectorAll('#segLevel button').forEach((b) => { b.disabled = false; b.setAttribute('aria-checked', String(b.dataset.v === state.level)); });
    const change = res && res.blob && !res.kept ? `${fmtBytes(state.fileSize)} → ${bytes}` : bytes;
    const extra = res && res.kept && src === 'png' ? ' · Bu PNG kalite düşürerek küçülmüyor, çözünürlüğünü düşür'
      : res && res.kept ? ' · Fotoğraf zaten sıkıştırılmış, daha fazla küçülmüyor'
      : res && res.blob && res.format !== src ? ` · ${res.format.toUpperCase()} olarak kaydedilir` : '';
    $('outOptNote').textContent = `${d.w}×${d.h}${change ? ` · ${change}` : ''}${extra}`;
    scheduleCommit();
  }
  function renderSummary() {
    if (!state.info) return;
    if (isPhoto()) { renderPhotoSummary(); return; }
    const q = effectiveQuality();
    const dur = outputDuration();
    el.sumDur.textContent = (q === 'fast' ? '≈ ' : '') + fmtTime(dur);
    el.tTotal.textContent = el.sumDur.textContent;
    const vf = G.videoFilter({ info: state.info, crop: state.crop, resize: state.resize });
    el.sumSize.textContent = `${vf.outW}×${vf.outH}`;
    const edits = hasEdits();
    el.btnExport.disabled = dur < 0.05 || (saveMode !== 'saveas' && !edits);
    $('btnExportLabel').textContent = 'Kaydet';
    $('sumState').textContent = ''; // Kaan: "Değişiklik yok" yazmasın (pasif Kaydet zaten belli ediyor)
    el.btnSaveAs.disabled = dur < 0.05;
    $('btnSaveMenu').disabled = dur < 0.05;
    $('btnSaveVersion').disabled = dur < 0.05 || !edits;
    $('btnOverwrite').disabled = $('btnSaveVersion').disabled || state.noOverwrite;
    scheduleSample();
    const est = estimateSize();
    const busy = measuring();
    const tooBig = est > CLIP_MAX;
    $('sumBytes').textContent = busy ? 'boyut hesaplanıyor…' : est ? `≈ ${fmtBytes(est)}` : '';
    $('btnCopy').disabled = dur < 0.05 || tooBig;
    $('btnCopy').title = tooBig
      ? `Panoya kopyalamak için çok büyük (≈ ${fmtBytes(est)}). Kısalt ya da küçült`
      : `Panoya kopyala, ≈ ${fmtBytes(est)} (Ctrl Shift C)`;
    // Açık seçenekler kaydetmeden önce görünür kalsın (menü kapalıyken bile)
    const flags = [];
    if (q === 'fast') flags.push('Hızlı');
    if (sped()) flags.push(`${fmtSpeed(state.speed)} hız, ${fmtTime(dur / state.speed)}`);
    // Ses, çözünürlük, kalite ve dosya boyutu sol üstteki düğmelerde görünüyor
    renderOutOpts(est);
    el.sumFlags.textContent = flags.map((f, i) => (i ? f.toLocaleLowerCase('tr') : f)).join(', ');
    scheduleCommit(); // her düzenleme sonunda geçmişe yazılır (sürüklerken değil)
  }
  function renderOptions() {
    document.querySelectorAll('.ratio').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.ratio === state.ratioKey)));
    const cropped = !!state.crop;
    $('ratioLabel').textContent = cropped && !['free', 'orig'].includes(state.ratioKey) ? state.ratioKey : 'Kırp';
    $('btnCrop').classList.toggle('active', state.cropEdit);
    $('btnCrop').classList.toggle('cropped', cropped && !state.cropEdit);
    $('btnRatio').classList.toggle('active', state.cropEdit);
    $('btnRatio').hidden = !state.cropEdit; // oran oku yalnız kırparken görünür
    if (!state.cropEdit) closeRatioMenu(false);
    $('btnCrop').setAttribute('aria-pressed', String(state.cropEdit));
    $('btnCrop').title = state.cropEdit ? 'Kırpmayı bitir' : 'Kırp: kırpma çerçevesini düzenle';
    $('btnCut').classList.toggle('active', state.cutEdit);
    $('btnCut').setAttribute('aria-pressed', String(state.cutEdit));
    $('btnCut').title = state.cutEdit ? 'Kesmeyi bitir' : 'Kes: film şeridinde sürükleyerek aralık kes ya da geri ekle';
    const muted = state.mute && state.info && state.info.hasAudio;
    $('btnMute').classList.toggle('muted', !!muted);
    $('btnMute').setAttribute('aria-pressed', String(!!muted));
    $('btnMute').setAttribute('aria-label', muted ? 'Kaydederken ses kaldırılacak' : 'Ses kaydedilecek');
    $('btnMute').title = !state.info || state.info.hasAudio
      ? (muted ? 'Ses kaldırılacak: tıkla, ses kalsın' : 'Ses açık: tıkla, kaydederken ses kaldırılsın')
      : 'Bu videoda ses yok';
    const forced = !!(state.crop || state.resize || compressed() || sped() || state.annos.length);
    el.optFast.disabled = forced;
    el.optFast.checked = effectiveQuality() === 'fast';
    el.optFastWrap.classList.toggle('disabled', forced);
    el.fastHint.textContent = forced
      ? 'Kırpma, hız, çözünürlük, kalite ya da çizim varken kullanılamaz'
      : 'Yeniden kodlamaz; kesim birkaç kare kayabilir';
  }
  // Hız: önizleme aynı hızda oynar (ses perdesi korunur), kayıtta da aynısı uygulanır
  function applySpeed() {
    v.defaultPlaybackRate = v.playbackRate = state.speed;
    v.preservesPitch = true;
    $('speedLabel').textContent = fmtSpeed(state.speed);
    $('btnSpeed').classList.toggle('on', sped());
    $('btnSpeed').setAttribute('aria-label', `Hız: ${state.speed === 1 ? 'normal' : fmtSpeed(state.speed)}`);
    document.querySelectorAll('#speedMenu .spd').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.v === state.speed)));
  }
  function renderAll() {
    applySpeed();
    renderRuler();
    renderMarks();
    renderPlayhead();
    renderSummary();
    renderOptions();
    layoutFrame();
  }

  function xToTime(clientX) {
    const r = el.track.getBoundingClientRect();
    return clamp((clientX - r.left) / r.width, 0, 1) * state.duration;
  }
  // Film şeridinde sürükleme:
  //  - tutulan bir parçanın içinden sürüklemek o aralığı keser,
  //  - atılmış (soluk) bir aralıktan sürüklemek yeni bir parça açar,
  //  - tutamaçlar parçanın ucunu taşır, sürüklemeden tıklamak oynatma noktasını oraya alır.
  // Üstteki saniye cetveli videoda gezmek içindir.
  const pending = $('pending');
  el.track.addEventListener('pointerdown', (e) => {
    if (!state.info || e.button !== 0) return;
    const h = e.target.closest('.handle');
    const t0 = xToTime(e.clientX);
    if (h && h.dataset.i != null) {
      state.drag = { kind: 'edge', i: +h.dataset.i, side: h.dataset.side }; // uç tutamaçları Kes kapalıyken de çalışır
    } else if (!state.cutEdit) {
      state.drag = { kind: 'seek' }; // Kes kapalıyken şeridin geri kalanı videoda gezer
    } else {
      state.drag = { kind: 'range', t0, x0: e.clientX, keep: segAt(t0) >= 0, moved: false };
    }
    state.dragWasPlaying = !v.paused;
    cancelPreview();
    v.pause();
    el.track.setPointerCapture(e.pointerId);
    el.track.parentElement.classList.add('scrubbing');
    if (state.drag.kind !== 'range') applyDrag(e.clientX);
  });
  el.ruler.addEventListener('pointerdown', (e) => {
    if (!state.info || e.button !== 0) return;
    state.drag = { kind: 'seek' };
    state.dragWasPlaying = !v.paused;
    cancelPreview();
    v.pause();
    el.ruler.setPointerCapture(e.pointerId);
    el.track.parentElement.classList.add('scrubbing');
    applyDrag(e.clientX);
  });
  const rulerHover = $('rulerHover');
  el.ruler.addEventListener('pointermove', (e) => {
    if (state.drag && state.drag.kind === 'seek') applyDrag(e.clientX);
    if (!state.info) return;
    const t = xToTime(e.clientX);
    // Sürüklerken ya da oynatma başının hemen yanındayken tek balon yeter: imleç etiketi gizlenir
    const near = Math.abs(e.clientX - el.playhead.getBoundingClientRect().left) < 44;
    rulerHover.hidden = !!state.drag || near;
    if (rulerHover.hidden) return;
    rulerHover.style.left = pct(t);
    rulerHover.firstChild.textContent = fmtTime(t);
  });
  el.ruler.addEventListener('pointerleave', () => { rulerHover.hidden = true; });
  el.track.addEventListener('pointermove', (e) => { if (state.drag) applyDrag(e.clientX); });
  const endDrag = (e) => {
    const d = state.drag;
    if (!d) return;
    state.drag = null;
    el.track.parentElement.classList.remove('scrubbing');
    if (!el.track.matches(':hover')) el.track.classList.remove('peek');
    pending.hidden = true;
    $('edgeTip').hidden = true;
    if (d.kind === 'range') {
      if (d.moved) {
        const t1 = xToTime(e.clientX);
        const lo = snap(Math.min(d.t0, t1)), hi = snap(Math.max(d.t0, t1));
        if (d.keep) subtractRange(lo, hi); else addRange(lo, hi);
        renderAll();
      } else {
        seekTo(d.t0);
      }
    } else if (d.kind === 'edge') {
      state.segs = normSegs(state.segs);
      renderAll();
    }
    if (d.kind !== 'seek' && (d.kind !== 'range' || d.moved)) scheduleCommit();
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (_) {}
    if ((d.kind === 'seek' || (d.kind === 'range' && !d.moved)) && state.dragWasPlaying) togglePlay();
    if (document.activeElement && document.activeElement.classList.contains('handle')) document.activeElement.blur();
  };
  el.track.addEventListener('pointerup', endDrag);
  el.track.addEventListener('pointercancel', endDrag);
  el.ruler.addEventListener('pointerup', endDrag);
  el.ruler.addEventListener('pointercancel', endDrag);

  // Parça uçları klavyeyle: oklar bir kare, Shift ya da Page tuşları bir saniye.
  $('segs').addEventListener('keydown', (e) => {
    const h = e.target.closest('.handle');
    if (!h || !state.info) return;
    const i = +h.dataset.i, side = h.dataset.side;
    const fr = 1 / fps(), big = e.shiftKey ? 1 : fr;
    const seg = state.segs[i];
    let t = side === 'in' ? seg[0] : seg[1];
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') t -= big;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') t += big;
    else if (e.key === 'PageDown') t -= 1;
    else if (e.key === 'PageUp') t += 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    cancelPreview();
    v.pause();
    moveEdge(i, side, t);
    seekTo(side === 'in' ? state.segs[i][0] : state.segs[i][1]);
    renderMarks();
    renderSummary();
    const again = $('segs').querySelector(`.handle[data-i="${i}"][data-side="${side}"]`);
    if (again) again.focus();
  });
  // Bir parçanın ucunu taşır; komşu parçanın üstüne geçemez.
  function moveEdge(i, side, t) {
    const sg = state.segs, g = minGap();
    const [a, b] = sg[i];
    if (side === 'in') {
      const lo = i > 0 ? sg[i - 1][1] : 0;
      sg[i][0] = clamp(snap(t), lo, b - g);
    } else {
      const hi = i < sg.length - 1 ? sg[i + 1][0] : state.duration;
      sg[i][1] = clamp(snap(t), a + g, hi);
    }
  }

  function applyDrag(clientX) {
    const d = state.drag;
    const t = xToTime(clientX);
    if (d.kind === 'edge') {
      moveEdge(d.i, d.side, t);
      const et = d.side === 'in' ? state.segs[d.i][0] : state.segs[d.i][1];
      seekTo(et);
      const tip = $('edgeTip');
      tip.hidden = false;
      tip.className = `edge-tip ${d.side}`;
      tip.style.left = pct(et);
      tip.textContent = `${d.side === 'in' ? 'Baş' : 'Son'} ${fmtTime(et)}`;
    } else if (d.kind === 'range') {
      if (!d.moved && Math.abs(clientX - d.x0) < 4) return;
      d.moved = true;
      const lo = Math.min(d.t0, t), hi = Math.max(d.t0, t);
      pending.hidden = false;
      pending.className = `pending ${d.keep ? 'cut' : 'add'}`;
      pending.style.left = pct(lo);
      pending.style.width = pct(hi - lo);
      seekTo(t);
      return;
    } else {
      seekTo(t);
    }
    renderMarks();
    renderSummary();
  }

  // ---------- Kadraj ----------
  const FULL = { x: 0, y: 0, w: 1, h: 1, ratio: null };
  const MIN = 0.05; // en küçük kadraj, video boyutunun %5'i

  function defaultCrop(r) {
    if (!r) return { x: 0.1, y: 0.1, w: 0.8, h: 0.8, ratio: null };
    const { va } = videoDims();
    let w, h;
    if (va > r) { h = 1; w = r / va; } else { w = 1; h = va / r; }
    return { x: (1 - w) / 2, y: (1 - h) / 2, w, h, ratio: r };
  }
  function clampCrop(c) {
    if (!c) return c;
    let w = Math.min(1, c.w), h = Math.min(1, c.h);
    if (c.ratio) {
      const k = videoDims().va / c.ratio; // h = w * k
      h = w * k;
      if (h > 1) { h = 1; w = h / k; }
      if (w > 1) { w = 1; h = w * k; }
    }
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    return { ratio: c.ratio, w, h, x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h) };
  }
  let lastRatio = 'free';
  function setRatio(key, keepExisting) {
    const prevKey = state.ratioKey;
    if (key !== 'orig') lastRatio = key;
    state.ratioKey = key;
    const r = RATIOS[key];
    if (key === 'orig') state.crop = null;
    else if (key === 'free') {
      // Bir orandan Serbest'e geçince mevcut çerçeve korunur.
      state.crop = state.crop && prevKey !== 'orig' ? { ...state.crop, ratio: null } : defaultCrop(null);
    } else if (!(keepExisting && state.crop && state.crop.ratio === r)) state.crop = defaultCrop(r);
    else state.crop = clampCrop(state.crop);
    if (!state.info) return;
    renderAll();
  }
  function layoutFrame() {
    if (!state.info) { el.frameLayer.hidden = true; return; }
    const W = el.viewport.clientWidth, H = el.viewport.clientHeight;
    const { va } = videoDims();
    let w, h, left, top;
    // "Yalnız kırpılan alan": kırpma varken ve düzenlenmiyorken kırpılan kısım pencereyi doldurur
    const focus = !!(state.cropView && state.crop && !state.cropEdit);
    if (focus) {
      const c0 = state.crop;
      const s = Math.min(W / (c0.w * va), H / c0.h);
      w = va * s; h = s;
      left = (W - c0.w * w) / 2 - c0.x * w; top = (H - c0.h * h) / 2 - c0.y * h;
    } else {
      if (W / H > va) { h = H; w = h * va; } else { w = W; h = w / va; }
      left = (W - w) / 2; top = (H - h) / 2;
    }
    el.viewport.classList.toggle('crop-focus', focus);
    if (focus) {
      const c0 = state.crop, x0 = (W - c0.w * w) / 2, y0 = (H - c0.h * h) / 2;
      el.viewport.style.clipPath = `inset(${y0}px ${W - x0 - c0.w * w}px ${H - y0 - c0.h * h}px ${x0}px round 2px)`;
    } else el.viewport.style.clipPath = '';
    for (const media of [v, photo]) Object.assign(media.style, focus
      ? { left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px` }
      : { left: '', top: '', width: '', height: '' });
    Object.assign(el.frameLayer.style, {
      left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px`
    });
    el.frameLayer.hidden = false;
    positionAnno(left, top, w, h);
    const cv = $('btnCropView');
    cv.disabled = !state.crop;
    cv.setAttribute('aria-pressed', String(!!state.cropView));
    cv.classList.toggle('active', !!state.cropView);
    // Kırp düğmesi yalnızca düzenlemeyi açar: açıkken tutamaçlar ve ızgara görünür.
    // Kapalıyken kırpma (varsa) karartmayla gösterilir ama çerçeve tıklamaları videoya bırakır.
    const ghost = !state.crop;
    const c = state.crop || FULL;
    const edit = state.cropEdit;
    el.crop.classList.toggle('ghost', ghost);
    el.crop.classList.toggle('locked', !edit);
    const peek = !edit && !!state.cropPeek && !state.tool; // "yalnız kırpılan alan" açıkken de görünür
    el.crop.classList.toggle('peek', peek);
    el.crop.hidden = false; // tutamaçlar CSS geçişiyle belirip kaybolur
    el.crop.tabIndex = edit && !ghost ? 0 : -1;
    $('btnCropReset').hidden = ghost;
    const P = (n) => `${n * 100}%`;
    Object.assign(el.crop.style, { left: P(c.x), top: P(c.y), width: P(c.w), height: P(c.h) });
    Object.assign($('dimT').style, { left: 0, top: 0, width: '100%', height: P(c.y) });
    Object.assign($('dimB').style, { left: 0, top: P(c.y + c.h), width: '100%', bottom: 0 });
    Object.assign($('dimL').style, { left: 0, top: P(c.y), width: P(c.x), height: P(c.h) });
    Object.assign($('dimR').style, { left: P(c.x + c.w), top: P(c.y), right: 0, height: P(c.h) });
    if (ghost) return;
    const vf = G.videoFilter({ info: state.info, crop: c, resize: false });
    const b = document.createElement('b'); b.textContent = state.ratioKey === 'free' ? 'Serbest' : state.ratioKey;
    const s = document.createElement('span'); s.textContent = `${vf.outW}×${vf.outH}`;
    el.cropLabel.replaceChildren(b, s);
    el.crop.setAttribute('aria-label', `Kadraj ${b.textContent}, ${vf.outW}×${vf.outH}`);
  }

  el.crop.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !state.info) return;
    const handle = e.target.dataset.corner || e.target.dataset.edge || null;
    if (!state.crop && !handle) return; // kadraj yokken yalnızca tutamaçlar çalışır
    // Üstüne gelince görünen tutamaçlardan biri tutulunca kırpma açılır
    const viaPeek = !!handle && !state.cropEdit;
    if (viaPeek) setCropEdit(true);
    // Çizim aracı seçiliyken ya da bir çizimin üstündeyken kadrajın içi çizime bırakılır
    if (!handle && (state.tool || hitTest(toVideo(e)))) return;
    e.stopPropagation();
    const r = el.frameLayer.getBoundingClientRect();
    state.cropDrag = {
      handle,
      sx: e.clientX, sy: e.clientY, o: { ...(state.crop || FULL) },
      left: r.left, top: r.top, rw: r.width, rh: r.height, moved: false, viaPeek
    };
    el.crop.setPointerCapture(e.pointerId);
  });

  // Serbest boyutlandırma: tutulan kenarlar imleci izler, diğerleri sabit kalır.
  function resizeFree(o, handle, px, py) {
    let x1 = o.x, y1 = o.y, x2 = o.x + o.w, y2 = o.y + o.h;
    if (handle.includes('w')) x1 = clamp(px, 0, x2 - MIN);
    if (handle.includes('e')) x2 = clamp(px, x1 + MIN, 1);
    if (handle.includes('n')) y1 = clamp(py, 0, y2 - MIN);
    if (handle.includes('s')) y2 = clamp(py, y1 + MIN, 1);
    return { ratio: null, x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }
  // Oranlı boyutlandırma: karşı kenar/köşe sabit, oran korunur.
  function resizeLocked(o, handle, px, py) {
    const k = videoDims().va / o.ratio; // h = w * k
    const west = handle.includes('w'), east = handle.includes('e');
    const north = handle.includes('n'), south = handle.includes('s');
    if ((west || east) && (north || south)) {
      const ax = west ? o.x + o.w : o.x, ay = north ? o.y + o.h : o.y;
      let w = Math.max(0, west ? ax - px : px - ax);
      let h = Math.max(0, north ? ay - py : py - ay);
      if (h > w * k) w = h / k; else h = w * k;
      const maxW = west ? ax : 1 - ax, maxH = north ? ay : 1 - ay;
      if (w > maxW) { w = maxW; h = w * k; }
      if (h > maxH) { h = maxH; w = h / k; }
      const minW = Math.min(0.1, maxW);
      if (w < minW && minW * k <= maxH) { w = minW; h = minW * k; }
      return { ratio: o.ratio, w, h, x: west ? ax - w : ax, y: north ? ay - h : ay };
    }
    if (west || east) {
      const ax = west ? o.x + o.w : o.x, cy = o.y + o.h / 2;
      let w = Math.max(0, west ? ax - px : px - ax);
      w = clamp(w, Math.min(0.1, 1 / k), Math.min(west ? ax : 1 - ax, 1 / k));
      const h = w * k;
      return { ratio: o.ratio, w, h, x: west ? ax - w : ax, y: clamp(cy - h / 2, 0, 1 - h) };
    }
    const ay = north ? o.y + o.h : o.y, cx = o.x + o.w / 2;
    let h = Math.max(0, north ? ay - py : py - ay);
    h = clamp(h, Math.min(0.1, k), Math.min(north ? ay : 1 - ay, k));
    const w = h / k;
    return { ratio: o.ratio, w, h, x: clamp(cx - w / 2, 0, 1 - w), y: north ? ay - h : ay };
  }

  el.crop.addEventListener('pointermove', (e) => {
    const d = state.cropDrag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 2) return;
    if (!d.moved && !state.crop) {
      // Kadraj yokken kenardan sürüklemek serbest kırpmayı başlatır.
      state.ratioKey = 'free';
      state.crop = { ...FULL };
      renderOptions();
      renderSummary();
    }
    d.moved = true;
    const o = d.o;
    const px = (e.clientX - d.left) / d.rw, py = (e.clientY - d.top) / d.rh;
    if (!d.handle) {
      const dx = (e.clientX - d.sx) / d.rw, dy = (e.clientY - d.sy) / d.rh;
      state.crop = { ...o, x: clamp(o.x + dx, 0, 1 - o.w), y: clamp(o.y + dy, 0, 1 - o.h) };
    } else {
      state.crop = o.ratio ? resizeLocked(o, d.handle, px, py) : resizeFree(o, d.handle, px, py);
    }
    layoutFrame();
    renderSummary();
  });
  const endCrop = (e) => {
    if (!state.cropDrag) return;
    state.cropMoved = state.cropDrag.moved;
    const viaPeek = state.cropDrag.viaPeek;
    state.cropDrag = null;
    // Kırp düğmesine basmadan tutamaçtan kırpıldıysa bırakınca kırpma modunda kalmaz
    if (viaPeek) setCropEdit(false);
    scheduleCommit();
    if (document.activeElement === el.crop) el.crop.blur();
    try { el.crop.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  el.crop.addEventListener('pointerup', endCrop);
  el.crop.addEventListener('pointercancel', endCrop);
  // Kadrajın içine sürüklemeden tıklamak oynat/durdur olarak videoya geçer; sürükleme sonrası tıklama yutulur.
  el.crop.addEventListener('click', (e) => {
    if (state.cropMoved || e.target !== el.crop) e.stopPropagation();
    state.cropMoved = false;
  });
  function resetCrop() {
    if (!state.crop) return;
    state.crop = defaultCrop(state.crop.ratio);
    if (!state.crop.ratio) state.crop = { ...FULL };
    renderAll();
  }
  el.crop.addEventListener('dblclick', (e) => {
    if (!state.crop) return;
    e.stopPropagation();
    resetCrop();
  });
  $('btnCropReset').addEventListener('click', (e) => { if (e.detail > 0) e.currentTarget.blur(); resetCrop(); closeRatioMenu(e.detail === 0); });

  // Klavyeyle kadraj: oklar taşır (Shift 10 px), Alt + oklar boyutlandırır.
  el.crop.addEventListener('keydown', (e) => {
    if (!state.crop || !state.info) return;
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    const W = state.info.width, H = state.info.height;
    const step = e.shiftKey ? 10 : 1;
    const c = state.crop;
    if (!e.altKey) {
      state.crop = { ...c, x: clamp(c.x + (dir[0] * step) / W, 0, 1 - c.w), y: clamp(c.y + (dir[1] * step) / H, 0, 1 - c.h) };
    } else if (c.ratio) {
      // Oranlı: sağ/aşağı büyütür, sol/yukarı küçültür; merkez korunur.
      const k = videoDims().va / c.ratio;
      const grow = dir[0] + dir[1] > 0 ? 1 : -1;
      const maxW = Math.min(1, 1 / k);
      const w = clamp(c.w + (grow * step * 2) / W, Math.min(0.1, maxW), maxW);
      const h = w * k;
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
      state.crop = { ratio: c.ratio, w, h, x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h) };
    } else {
      // Serbest: sol/sağ genişliği, yukarı/aşağı yüksekliği değiştirir (sol üst köşe sabit).
      const w = clamp(c.w + (dir[0] * step) / W, MIN, 1 - c.x);
      const h = clamp(c.h + (dir[1] * step) / H, MIN, 1 - c.y);
      state.crop = { ...c, w, h };
    }
    layoutFrame();
    renderSummary();
  });
  el.viewport.addEventListener('click', () => {
    if (state.annoClickGuard) { state.annoClickGuard = false; return; } // çizim/taşıma sonrası oynatma
    if (state.info) togglePlay();
  });

  // ---------- Panel ----------
  document.querySelectorAll('.ratio').forEach((b) => b.addEventListener('click', () => { setRatio(b.dataset.ratio, false); setCropEdit(b.dataset.ratio !== 'orig'); closeRatioMenu(b.matches(':focus-visible')); }));

  // Kırp düğmesi kırpmayı açıp kapatır; yanındaki ok oranları açar.
  // Düğmelere ek olarak, fare üstüne gelince tutamaçlar hemen görünür:
  //  - film şeridinde parçaların uç tutamaçları (sürükleyince ucu taşır; tıklamak yine oynatma noktasını alır,
  //    aralık kesme / ekleme yalnızca Kes açıkken çalışır),
  //  - videonun görüntüsünün üstünde kırpma tutamaçları (tutup sürükleyince kırpma açılır).
  el.track.addEventListener('pointerenter', () => el.track.classList.add('peek'));
  el.track.addEventListener('pointerleave', () => { if (!state.drag) el.track.classList.remove('peek'); });
  const stageEl = $('stage');
  const setPeek = (on) => { if (state.cropPeek !== on) { state.cropPeek = on; layoutFrame(); } };
  const PEEK_PAD = 10; // tutamaçlar görüntünün kenarından biraz taşar
  stageEl.addEventListener('pointermove', (e) => {
    if (state.cropDrag) return;
    const r = el.frameLayer.getBoundingClientRect();
    setPeek(!el.frameLayer.hidden && e.clientX >= r.left - PEEK_PAD && e.clientX <= r.right + PEEK_PAD && e.clientY >= r.top - PEEK_PAD && e.clientY <= r.bottom + PEEK_PAD);
  });
  stageEl.addEventListener('pointerleave', () => { if (!state.cropDrag) setPeek(false); });
  function toggleCropView() {
    state.cropView = !state.cropView;
    try { localStorage.setItem('kesit.cropView', state.cropView ? '1' : '0'); } catch {}
    layoutFrame();
  }
  try { state.cropView = localStorage.getItem('kesit.cropView') === '1'; } catch {}
  $('btnCropView').addEventListener('click', (e) => { if (e.detail > 0) e.currentTarget.blur(); toggleCropView(); });
  function setCropEdit(on) {
    on = !!on && !!state.info;
    if (state.cropEdit === on) return;
    state.cropEdit = on;
    if (on && state.tool) setTool(state.tool); // kırparken çizim aracı kapanır
    if (on) setCutEdit(false);
    renderOptions();
    layoutFrame();
  }
  function setCutEdit(on) {
    on = !!on && !!state.info && !isPhoto();
    if (state.cutEdit === on) return;
    state.cutEdit = on;
    if (on && state.tool) setTool(state.tool);
    if (on) setCropEdit(false);
    el.track.classList.toggle('cutting', on);
    renderOptions();
  }
  $('btnCut').addEventListener('click', (e) => {
    if (e.detail > 0) e.currentTarget.blur();
    setCutEdit(!state.cutEdit);
  });
  // Kesme açıkken film şeridi dışına tıklamak onu kapatır (cetvel ve oynatma düğmeleri hariç).
  document.addEventListener('pointerdown', (e) => {
    if (!state.cutEdit) return;
    if (e.target.closest('.timeline, #btnCut, .appmenu-wrap, .modal, .toast')) return;
    if (e.target.closest('.viewport')) state.annoClickGuard = true;
    setCutEdit(false);
  }, true);
  $('btnCrop').addEventListener('click', (e) => {
    if (e.detail > 0) e.currentTarget.blur();
    setCropEdit(!state.cropEdit);
  });
  // Kırpma düzenlenirken başka bir yere tıklamak düzenlemeyi kapatır (kırpma ayarı korunur).
  document.addEventListener('pointerdown', (e) => {
    if (!state.cropEdit) return;
    if (e.target.closest('.crop, .ratio-wrap, .appmenu-wrap, .modal, .toast')) return;
    if (e.target.closest('.viewport')) state.annoClickGuard = true; // bu tıklama oynatmayı başlatmasın
    setCropEdit(false);
  }, true);
  // Ses düğmesi: kaydederken sesi kaldır / bırak
  $('btnMute').addEventListener('click', (e) => {
    if (e.detail > 0) e.currentTarget.blur();
    if (!state.info || !state.info.hasAudio) return;
    el.optMute.checked = !el.optMute.checked;
    el.optMute.dispatchEvent(new Event('change'));
  });
  // Kadraj seçici: üstte tek düğme, oranlar tıklayınca açılan menüde
  const ratioMenu = $('ratioMenu'), btnRatio = $('btnRatio');
  // Oran oku yalnız kırpma açıkken Kırp'ın yanında görünür; oranlar açılır menüde
  function openRatioMenu(focus) {
    ratioMenu.hidden = false;
    btnRatio.setAttribute('aria-expanded', 'true');
    if (focus) (ratioMenu.querySelector('.ratio[aria-checked="true"]') || ratioMenu.querySelector('.ratio')).focus();
  }
  function closeRatioMenu(returnFocus) {
    if (ratioMenu.hidden) return;
    ratioMenu.hidden = true;
    btnRatio.setAttribute('aria-expanded', 'false');
    if (returnFocus && !btnRatio.hidden) btnRatio.focus();
  }
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.ratio-wrap')) closeRatioMenu(false); });
  ratioMenu.addEventListener('focusout', (e) => { if (e.relatedTarget && !e.relatedTarget.closest('.ratio-wrap')) closeRatioMenu(false); });
  btnRatio.addEventListener('click', (e) => {
    if (ratioMenu.hidden) openRatioMenu(e.detail === 0); else closeRatioMenu(e.detail === 0);
    if (e.detail > 0) btnRatio.blur();
  });
  ratioMenu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeRatioMenu(true); return; }
    if (['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(e.key)) {
      const items = [...ratioMenu.querySelectorAll('button:not([hidden])')];
      const i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length].focus();
      e.preventDefault();
    }
    if (e.key !== 'Tab') e.stopPropagation();
  });

  const speedMenu = $('speedMenu'), btnSpeed = $('btnSpeed');
  function closeSpeedMenu(returnFocus) {
    if (speedMenu.hidden) return;
    speedMenu.hidden = true;
    btnSpeed.setAttribute('aria-expanded', 'false');
    if (returnFocus) btnSpeed.focus();
  }
  btnSpeed.addEventListener('click', (e) => {
    if (speedMenu.hidden) {
      speedMenu.hidden = false;
      btnSpeed.setAttribute('aria-expanded', 'true');
      if (e.detail === 0) (speedMenu.querySelector('[aria-checked="true"]') || speedMenu.querySelector('.spd')).focus();
    } else closeSpeedMenu(e.detail === 0);
    if (e.detail > 0) btnSpeed.blur();
  });
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.speed-wrap')) closeSpeedMenu(false); });
  speedMenu.addEventListener('focusout', (e) => { if (e.relatedTarget && !e.relatedTarget.closest('.speed-wrap')) closeSpeedMenu(false); });
  speedMenu.addEventListener('click', (e) => {
    const b = e.target.closest('.spd');
    if (!b || !state.info) return;
    state.speed = +b.dataset.v;
    renderAll();
    closeSpeedMenu(b.matches(':focus-visible'));
  });
  speedMenu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSpeedMenu(true); return; }
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      const items = [...speedMenu.querySelectorAll('.spd')];
      const i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
      e.preventDefault();
    }
    if (e.key !== 'Tab') e.stopPropagation();
  });

  el.optFast.addEventListener('change', () => { state.quality = el.optFast.checked ? 'fast' : 'precise'; renderAll(); });
  el.optMute.addEventListener('change', () => { state.mute = el.optMute.checked; renderAll(); });


  // ---------- Çizimler: ok, daire, dikdörtgen, yapıştırılan yuvarlak görsel ----------
  // Koordinatlar videonun piksel uzayında tutulur (state.info.width × height); böylece kaydederken
  // aynı çizim fonksiyonu tam çözünürlükte saydam bir PNG üretir ve ffmpeg bunu kareye bindirir.
  const RED = '#ff3b30';
  const imgCache = new Map();
  const annoCanvas = $('annoCanvas'), annoHandles = $('annoHandles');
  let annoSeq = 0;
  let editing = null; // düzenlenen yazının kopyası
  state.annos = [];
  state.sel = null;
  state.tool = null;
  state.adrag = null;

  const vdim = () => ({ W: state.info.width, H: state.info.height });
  const strokeW = () => { const { W, H } = vdim(); return Math.max(4, Math.round(Math.min(W, H) * 0.008)); };
  function getImg(src) {
    let im = imgCache.get(src);
    if (!im) { im = new Image(); im.onload = () => drawAnnos(); im.src = src; imgCache.set(src, im); }
    return im;
  }

  function drawArrow(ctx, a, sw) {
    const dx = a.x2 - a.x1, dy = a.y2 - a.y1, len = Math.hypot(dx, dy);
    if (len < 1) return;
    const ux = dx / len, uy = dy / len;
    const head = Math.min(len * 0.6, sw * 4.5), hw = head * 0.72;
    const bx = a.x2 - ux * head, by = a.y2 - uy * head;
    ctx.strokeStyle = RED; ctx.fillStyle = RED; ctx.lineWidth = sw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(a.x1, a.y1); ctx.lineTo(bx + ux, by + uy); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(a.x2, a.y2); ctx.lineTo(bx - uy * hw, by + ux * hw); ctx.lineTo(bx + uy * hw, by - ux * hw); ctx.closePath();
    ctx.fill(); ctx.lineWidth = Math.max(1, sw / 3); ctx.stroke();
  }
  function drawEllipse(ctx, a, sw) {
    const rx = Math.abs(a.x2 - a.x1) / 2, ry = Math.abs(a.y2 - a.y1) / 2;
    if (rx < 1 || ry < 1) return;
    ctx.strokeStyle = RED; ctx.lineWidth = sw;
    ctx.beginPath(); ctx.ellipse((a.x1 + a.x2) / 2, (a.y1 + a.y2) / 2, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
  }
  function drawRect(ctx, a, sw) {
    ctx.strokeStyle = RED; ctx.lineWidth = sw; ctx.lineJoin = 'round';
    ctx.strokeRect(Math.min(a.x1, a.x2), Math.min(a.y1, a.y2), Math.abs(a.x2 - a.x1), Math.abs(a.y2 - a.y1));
  }
  // Görsel: shape 'orig' (kendi şekli) | 'square' | 'circle'; frame: kırmızı çerçeve. Kare ve dairede görsel ortadan kırpılıp doldurulur.
  function drawImageAnno(ctx, a, sw) {
    const im = getImg(a.src), circle = a.shape === 'circle';
    const x = a.cx - a.w / 2, y = a.cy - a.h / 2;
    const path = (d) => {
      ctx.beginPath();
      if (circle) ctx.arc(a.cx, a.cy, a.w / 2 - d, 0, Math.PI * 2); else ctx.rect(x + d, y + d, a.w - 2 * d, a.h - 2 * d);
    };
    ctx.imageSmoothingQuality = 'high';
    ctx.save();
    if (a.shape !== 'orig') { path(0); ctx.clip(); }
    if (im.complete && im.naturalWidth) {
      const s = Math.max(a.w / im.naturalWidth, a.h / im.naturalHeight);
      const w = im.naturalWidth * s, h = im.naturalHeight * s;
      ctx.drawImage(im, a.cx - w / 2, a.cy - h / 2, w, h);
    }
    ctx.restore();
    if (!a.frame) return;
    const bw = Math.min(Math.max(sw, Math.round(Math.min(a.w, a.h) * 0.03)), Math.min(a.w, a.h) / 4);
    ctx.strokeStyle = RED; ctx.lineWidth = bw; ctx.lineJoin = 'miter';
    path(bw / 2); ctx.stroke();
  }
  // Yazı: Arial, satırlar ortalı, (cx, cy) yazının ortası. stroke: kenarlık rengi, box: arka plan rengi (yoksa null)
  const TEXT_LINE = 1.2, TEXT_STROKE = 0.16, TEXT_RADIUS = 0.18; // yazı boyunun katı; kenarlığın yarısı harfin altında kalır
  const textFont = (a) => `${a.bold ? '700' : '400'} ${a.size}px Arial, "Liberation Sans", sans-serif`;
  const textCtx = document.createElement('canvas').getContext('2d');
  function textBox(a) {
    const lines = a.text.split('\n');
    textCtx.font = textFont(a);
    const tw = Math.max(a.size * 0.3, ...lines.map((l) => textCtx.measureText(l).width)), th = lines.length * a.size * TEXT_LINE;
    const lw = a.stroke ? a.size * TEXT_STROKE : 0, px = a.box ? a.size * 0.35 : 0, py = a.box ? a.size * 0.12 : 0;
    return { lines, tw, th, py, w: tw + lw + px * 2, h: th + py * 2 };
  }
  function drawText(ctx, a) {
    const { lines, w, h } = textBox(a);
    const each = (draw) => lines.forEach((l, i) => draw(l, a.cx, a.cy + (i - (lines.length - 1) / 2) * a.size * TEXT_LINE));
    if (a.box) { ctx.fillStyle = a.box; ctx.beginPath(); ctx.roundRect(a.cx - w / 2, a.cy - h / 2, w, h, a.size * TEXT_RADIUS); ctx.fill(); }
    ctx.font = textFont(a); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    // Önce bütün kenarlıklar: alt satırınki üst satırın harflerini örtmesin
    if (a.stroke) { ctx.strokeStyle = a.stroke; ctx.lineWidth = a.size * TEXT_STROKE; ctx.lineJoin = 'round'; each((l, x, y) => ctx.strokeText(l, x, y)); }
    ctx.fillStyle = a.color; each((l, x, y) => ctx.fillText(l, x, y));
  }
  function drawScene(ctx, list) {
    const sw = strokeW();
    for (const a of list) {
      ctx.save();
      if (a.type === 'arrow') drawArrow(ctx, a, sw);
      else if (a.type === 'ellipse') drawEllipse(ctx, a, sw);
      else if (a.type === 'rect') drawRect(ctx, a, sw);
      else if (a.type === 'image') drawImageAnno(ctx, a, sw);
      else if (a.type === 'text') drawText(ctx, a);
      ctx.restore();
    }
  }

  // Tuvali ve tutamaç katmanını videonun ekrandaki dikdörtgenine yerleştirir
  function positionAnno(left, top, w, h) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const n of [annoCanvas, annoHandles]) Object.assign(n.style, { left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px` });
    const cw = Math.max(1, Math.round(w * dpr)), ch = Math.max(1, Math.round(h * dpr));
    if (annoCanvas.width !== cw || annoCanvas.height !== ch) { annoCanvas.width = cw; annoCanvas.height = ch; }
    annoCanvas.hidden = false;
    annoHandles.hidden = false;
    drawAnnos();
  }
  function drawAnnos() {
    const ctx = annoCanvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, annoCanvas.width, annoCanvas.height);
    if (!state.info) return;
    const s = annoCanvas.width / state.info.width;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    drawScene(ctx, editing ? state.annos.filter((a) => a.id !== editing.id) : state.annos); // düzenlenen yazı kutuda görünür
    renderHandles();
    placeTextEdit();
  }

  function bbox(a) {
    if (a.type === 'image' || a.type === 'text') {
      const { w, h } = a.type === 'text' ? textBox(a) : a;
      return { x1: a.cx - w / 2, y1: a.cy - h / 2, x2: a.cx + w / 2, y2: a.cy + h / 2 };
    }
    return { x1: Math.min(a.x1, a.x2), y1: Math.min(a.y1, a.y2), x2: Math.max(a.x1, a.x2), y2: Math.max(a.y1, a.y2) };
  }
  function renderHandles() {
    const act = document.activeElement, focused = act && act.closest('.abar') ? act.dataset.k : null; // klavyeyle basılan düğmede odak kalsın
    annoHandles.replaceChildren();
    const a = state.annos.find((x) => x.id === state.sel);
    if (!a || !state.info) return;
    const { W } = vdim();
    const k = annoHandles.clientWidth / W; // video pikseli → ekran pikseli
    const put = (cls, x, y, h) => {
      const n = document.createElement(cls === 'adel' ? 'button' : 'div');
      n.className = cls;
      n.style.left = `${x * k}px`; n.style.top = `${y * k}px`;
      if (h) n.dataset.h = h;
      annoHandles.appendChild(n);
      return n;
    };
    const b = bbox(a);
    if (a.type !== 'arrow') {
      const box = document.createElement('div');
      box.className = 'abox';
      Object.assign(box.style, { left: `${b.x1 * k}px`, top: `${b.y1 * k}px`, width: `${(b.x2 - b.x1) * k}px`, height: `${(b.y2 - b.y1) * k}px` });
      annoHandles.appendChild(box);
    }
    if (a.type === 'arrow') { put('ahandle', a.x1, a.y1, 'p1'); put('ahandle', a.x2, a.y2, 'p2'); }
    else { put('ahandle', b.x1, b.y1, 'nw'); put('ahandle', b.x2, b.y1, 'ne'); put('ahandle', b.x1, b.y2, 'sw'); put('ahandle', b.x2, b.y2, 'se'); }
    const del = put('adel', b.x2 + 14 / k, b.y1 - 14 / k);
    del.type = 'button'; del.textContent = '×'; del.title = 'Sil (Delete)'; del.setAttribute('aria-label', a.type === 'image' ? 'Görseli sil' : a.type === 'text' ? 'Yazıyı sil' : 'Çizimi sil');
    if ((a.type === 'image' || a.type === 'text') && !state.adrag) renderAnnoBar(a, b, k, focused);
  }

  // ---------- Seçili görselin ve yazının altındaki küçük seçenek çubuğu ----------
  const SHAPES = [['orig', 'Orijinal', 'Kendi şekli'], ['square', 'Kare', 'Kare içinde'], ['circle', 'Daire', 'Daire içinde']];
  const TEXT_COLORS = [['#ffffff', 'Beyaz'], ['#000000', 'Siyah'], [RED, 'Kırmızı'], ['#ffd60a', 'Sarı'], ['#0a84ff', 'Mavi']];
  // Son seçilen biçim yeni eklenenlerde de kullanılır
  const annoPrefs = { shape: 'circle', frame: true, color: '#ffffff', bold: false, stroke: null, box: null };
  try { Object.assign(annoPrefs, JSON.parse(localStorage.getItem('kesit.anno') || '{}')); } catch (_) { /* depolama yok */ }
  function setAnnoPref(a, patch) {
    if (patch.shape && patch.shape !== a.shape) Object.assign(a, shapeSize(a.src, patch.shape, Math.min(a.w, a.h)));
    Object.assign(a, patch);
    Object.assign(annoPrefs, patch);
    try { localStorage.setItem('kesit.anno', JSON.stringify(annoPrefs)); } catch (_) { /* depolama yok */ }
    annosChanged();
  }
  // Kısa kenar aynı kalır; çok uzun görsel kareye sığacak kadar küçülür
  function shapeSize(src, shape, side) {
    if (shape !== 'orig') return { w: side, h: side };
    const im = getImg(src), ar = im.naturalWidth / im.naturalHeight || 1, { W, H } = vdim();
    const w = ar >= 1 ? side * ar : side, h = ar >= 1 ? side : side / ar;
    const k = Math.min(1, (W * 0.9) / w, (H * 0.9) / h);
    return { w: w * k, h: h * k };
  }
  function renderAnnoBar(a, b, k, focused) {
    const bar = document.createElement('div');
    bar.className = 'abar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', a.type === 'image' ? 'Görsel seçenekleri' : 'Yazı seçenekleri');
    let row = bar;
    const add = (key, label, title, on, run, cls) => {
      const n = document.createElement('button');
      n.type = 'button'; n.dataset.k = key; n.title = title;
      if (cls) { n.className = cls; n.style.setProperty('--sw', label); n.setAttribute('aria-label', title); } else n.textContent = label;
      if (on !== null) n.setAttribute('aria-pressed', String(on));
      n.addEventListener('click', (e) => { if (e.detail > 0) n.blur(); run(); });
      row.append(n);
    };
    const sep = () => row.append(document.createElement('i'));
    if (a.type === 'image') {
      for (const [v0, label, title] of SHAPES) add(v0, label, title, a.shape === v0, () => setAnnoPref(a, { shape: v0 }));
      sep();
      add('frame', 'Kırmızı çerçeve', 'Kırmızı çerçeveyi aç ya da kapat', !!a.frame, () => setAnnoPref(a, { frame: !a.frame }));
    } else {
      // Üç satır: yazının, kenarlığın ve arka planın rengi
      bar.classList.add('rows');
      const colors = (prop, label) => {
        row = document.createElement('div');
        const s = document.createElement('span');
        s.textContent = label; row.append(s); bar.append(row);
        for (const [hex, name] of TEXT_COLORS) add(prop + hex, hex, `${label}: ${name}`, a[prop] === hex, () => setAnnoPref(a, { [prop]: hex }), 'asw');
        sep();
        if (prop !== 'color') add(`${prop}-yok`, 'Yok', `${label}: Yok`, !a[prop], () => setAnnoPref(a, { [prop]: null }));
      };
      colors('stroke', 'Kenarlık');
      colors('box', 'Arka plan');
      colors('color', 'Yazı');
      bar.prepend(row);
      add('bold', 'Kalın', 'Kalın yazı', !!a.bold, () => setAnnoPref(a, { bold: !a.bold }));
      add('edit', 'Düzenle', 'Yazıyı değiştir (çift tıkla)', null, () => editText(a));
    }
    annoHandles.append(bar);
    // Altta yer yoksa üste, orada da yoksa görünen alanın içine
    const hr = annoHandles.getBoundingClientRect(), vr = el.viewport.getBoundingClientRect(), z = hr.width / annoHandles.clientWidth || 1;
    let L = (vr.left - hr.left) / z, T = (vr.top - hr.top) / z, R = (vr.right - hr.left) / z, B = (vr.bottom - hr.top) / z;
    if (el.viewport.classList.contains('crop-focus')) {
      const c = state.crop, cw = annoHandles.clientWidth, ch = annoHandles.clientHeight;
      L = Math.max(L, c.x * cw); T = Math.max(T, c.y * ch); R = Math.min(R, (c.x + c.w) * cw); B = Math.min(B, (c.y + c.h) * ch);
    }
    const w = bar.offsetWidth, h = bar.offsetHeight, gap = 12;
    let y = b.y2 * k + gap;
    if (y + h > B) y = b.y1 * k - gap - h;
    if (y < T) y = B - h - 4;
    bar.style.left = `${Math.max(L, Math.min(R - w, ((b.x1 + b.x2) / 2) * k - w / 2))}px`;
    bar.style.top = `${y}px`;
    if (focused) { const n = [...bar.querySelectorAll('button')].find((x) => x.dataset.k === focused); if (n) n.focus({ preventScroll: true }); }
  }

  // ---------- Yazı düzenleme: kutu, yazının tam üstünde aynı boyda durur ----------
  const textEdit = $('textEdit');
  function placeTextEdit() {
    if (!editing || !state.info) return;
    const a = { ...editing, text: textEdit.value }, k = annoCanvas.clientWidth / vdim().W, t = textBox(a);
    Object.assign(textEdit.style, {
      left: `${parseFloat(annoCanvas.style.left) + a.cx * k}px`, top: `${parseFloat(annoCanvas.style.top) + a.cy * k}px`,
      width: `${t.tw * k + a.size * k * 0.7 + 8}px`, height: `${t.th * k}px`, padding: `${t.py * k}px 0`,
      background: a.box || '', borderRadius: a.box ? `${a.size * k * TEXT_RADIUS}px` : '',
      webkitTextStroke: a.stroke ? `${a.size * k * TEXT_STROKE}px ${a.stroke}` : '',
      fontSize: `${a.size * k}px`, fontWeight: a.bold ? 700 : 400, lineHeight: TEXT_LINE, color: a.color
    });
  }
  function editText(a) { // a: var olan yazı ya da yeni taslak (henüz listede değil)
    commitText();
    commitHistory(); // yazı değişikliği kendi başına bir geri alma adımı olsun
    editing = { ...a };
    state.sel = null;
    textEdit.value = a.text;
    textEdit.hidden = false;
    drawAnnos();
    textEdit.focus({ preventScroll: true });
    textEdit.select();
  }
  function addText() {
    if (!state.info || state.exporting) return;
    if (state.tool) setTool(state.tool);
    setCropEdit(false);
    v.pause();
    const c = F.dims(state.info, state.crop, 0).c;
    editText({ id: ++annoSeq, type: 'text', text: '', cx: c.x + c.w / 2, cy: c.y + c.h / 2, size: Math.max(12, Math.round(Math.min(c.w, c.h) * 0.09)), color: annoPrefs.color, bold: annoPrefs.bold, stroke: annoPrefs.stroke, box: annoPrefs.box });
  }
  function commitText(cancel) {
    if (!editing) return;
    const a = { ...editing, text: textEdit.value.replace(/\s+$/, '') };
    editing = null;
    textEdit.hidden = true;
    if (!cancel) {
      const i = state.annos.findIndex((x) => x.id === a.id);
      if (!a.text.trim()) { if (i >= 0) state.annos.splice(i, 1); }
      else if (i >= 0) state.annos[i] = a; else state.annos.push(a);
    }
    state.sel = state.annos.some((x) => x.id === a.id) ? a.id : null;
    if (state.info) { annosChanged(); if (!cancel) commitHistory(); }
  }
  textEdit.addEventListener('input', placeTextEdit);
  textEdit.addEventListener('blur', () => commitText());
  textEdit.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); commitText(); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { commitText(); return; } // yazı bitsin, kaydetme kısayolu çalışsın
    e.stopPropagation();
  });
  for (const t of ['paste', 'click', 'dblclick', 'pointerdown']) textEdit.addEventListener(t, (e) => e.stopPropagation());
  $('btnText').addEventListener('click', (e) => { if (e.detail > 0) e.currentTarget.blur(); addText(); });
  el.viewport.addEventListener('dblclick', (e) => {
    if (!state.info || e.target.closest('.abar, .adel, .ahandle')) return;
    const hit = hitTest(toVideo(e));
    if (hit && hit.type === 'text') { e.stopPropagation(); editText(hit); }
  }, true);

  function toVideo(e) {
    const r = annoCanvas.getBoundingClientRect();
    const { W, H } = vdim();
    return {
      x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H,
      inside: e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom,
      tol: (10 * W) / r.width // 10 ekran pikseli
    };
  }
  function hitTest(p) {
    for (let i = state.annos.length - 1; i >= 0; i--) {
      const a = state.annos[i];
      if (a.type === 'arrow') {
        const dx = a.x2 - a.x1, dy = a.y2 - a.y1, l2 = dx * dx + dy * dy || 1;
        const t = clamp(((p.x - a.x1) * dx + (p.y - a.y1) * dy) / l2, 0, 1);
        if (Math.hypot(p.x - (a.x1 + t * dx), p.y - (a.y1 + t * dy)) <= Math.max(p.tol, strokeW() * 1.5)) return a;
      } else if (a.type === 'ellipse') {
        const b = bbox(a), rx = (b.x2 - b.x1) / 2 + p.tol, ry = (b.y2 - b.y1) / 2 + p.tol;
        const nx = (p.x - (b.x1 + b.x2) / 2) / rx, ny = (p.y - (b.y1 + b.y2) / 2) / ry;
        if (nx * nx + ny * ny <= 1) return a;
      } else if (a.type === 'rect') {
        const b = bbox(a);
        if (p.x >= b.x1 - p.tol && p.x <= b.x2 + p.tol && p.y >= b.y1 - p.tol && p.y <= b.y2 + p.tol) return a;
      } else if (a.type === 'text' || (a.type === 'image' && a.shape !== 'circle')) {
        const b = bbox(a);
        if (p.x >= b.x1 && p.x <= b.x2 && p.y >= b.y1 && p.y <= b.y2) return a;
      } else if (Math.hypot(p.x - a.cx, p.y - a.cy) <= a.w / 2) return a;
    }
    return null;
  }

  function annosChanged() { drawAnnos(); renderSummary(); renderOptions(); }
  function selectAnno(id) { state.sel = id; drawAnnos(); }
  function deleteSelected() {
    if (!state.sel) return false;
    state.annos = state.annos.filter((a) => a.id !== state.sel);
    state.sel = null;
    annosChanged();
    return true;
  }
  function setTool(t) {
    state.tool = state.tool === t ? null : t;
    if (state.tool && state.cropEdit) { state.cropEdit = false; renderOptions(); layoutFrame(); }
    if (state.tool && state.cutEdit) { state.cutEdit = false; el.track.classList.remove('cutting'); renderOptions(); }
    document.querySelectorAll('.tool[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === state.tool)));
    el.app.classList.toggle('drawing', !!state.tool);
    if (state.tool) { state.sel = null; drawAnnos(); }
  }
  // Görseli en fazla 1600 px'e küçültüp PNG veri adresine çevirir
  function blobToDataUrl(blob) {
    if (isPhoto()) return Promise.resolve(URL.createObjectURL(blob)); // fotoğrafta tam çözünürlük gerekir
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const im = new Image();
      im.onload = () => {
        const k = Math.min(1, 1600 / Math.max(im.naturalWidth, im.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/png'));
      };
      im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Görsel okunamadı')); };
      im.src = url;
    });
  }
  // Menüden yapıştırınca panodaki görseli okur (Ctrl+V'de görsel yapıştırma olayından gelir)
  async function readClipboardImage() {
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const type = it.types.find((t) => t.startsWith('image/'));
        if (type) return await it.getType(type);
      }
    } catch (_) { /* izin yok ya da görsel yok */ }
    return null;
  }
  async function addImage(src, shape = annoPrefs.shape) {
    const token = state.loadToken, im = getImg(src);
    try { await im.decode(); } catch (_) { /* aşağıda boyuttan anlaşılır */ }
    if (!im.naturalWidth) throw new Error('Görsel okunamadı');
    if (token !== state.loadToken) return;
    commitText();
    // Görünen alanın (kırpma varsa onun) ortasına
    const c = F.dims(state.info, state.crop, 0).c, { frame } = annoPrefs;
    const a = { id: ++annoSeq, type: 'image', cx: c.x + c.w / 2, cy: c.y + c.h / 2, ...shapeSize(src, shape, Math.min(c.w, c.h) * 0.32), shape, frame, src };
    state.annos.push(a);
    state.sel = a.id;
    if (state.tool) setTool(state.tool);
    annosChanged();
  }
  // Yapıştır: açık dosya yoksa kopyalanan video ya da fotoğraf açılır, varsa fotoğraf daire içinde üstüne eklenir.
  async function paste(blob = null) {
    if (state.exporting || asking || updating) return;
    const token = state.loadToken, open = !!state.info;
    const path = ((await api.clipboardFiles().catch(() => [])) || [])[0];
    if (!path && !blob) blob = await readClipboardImage();
    if (token !== state.loadToken || state.exporting || asking) return; // bu arada başka dosya açıldı
    if (!path && !blob) { toast(open ? 'Kopyalanmış fotoğraf yok. Bir fotoğrafı kopyalayıp tekrar dene' : 'Kopyalanmış video ya da fotoğraf yok. Birini kopyalayıp tekrar dene', 'error'); return; }
    if (!open) {
      try { await openFile(path || await api.saveClipboardImage(blob)); }
      catch (_) { toast('Kopyalanan fotoğraf açılamadı', 'error'); }
      return;
    }
    if (path && !blob && !F.isPhoto(extOf(path))) { toast('Açık dosyanın üstüne yalnız fotoğraf yapıştırılabilir. Kopyaladığın videoyu açmak için önce bunu kapat (Ctrl W)', 'error'); return; }
    try { await addImage(await blobToDataUrl(blob || await api.readImage(path)), 'circle'); }
    catch (_) { toast('Kopyalanan fotoğraf eklenemedi', 'error'); }
  }
  // Ctrl+V: tarayıcının yapıştırma olayı (izin gerektirmez, ekran görüntüleri dahil)
  document.addEventListener('paste', (e) => {
    if (e.target && e.target.tagName === 'INPUT' && e.target.type === 'text') return; // süre kutusuna metin yapıştırma
    e.preventDefault();
    const item = [...((e.clipboardData && e.clipboardData.items) || [])].find((i) => i.kind === 'file' && i.type.startsWith('image/'));
    paste(item ? item.getAsFile() : null);
  });
  function clearAnnos() { commitText(true); state.annos = []; state.sel = null; state.adrag = null; if (state.tool) setTool(state.tool); drawAnnos(); }

  document.querySelectorAll('.tool[data-tool]').forEach((b) => b.addEventListener('click', (e) => { if (e.detail > 0) b.blur(); setTool(b.dataset.tool); }));
  // Bilgisayardan görsel: Görsel düğmesi ya da görsel dosyasını pencereye bırakmak
  async function addImageFile(path) {
    if (state.exporting) return;
    if (!state.info) { toast('Görsel eklemek için önce bir video ya da fotoğraf aç', 'error'); return; }
    try { await addImage(await blobToDataUrl(await api.readImage(path))); }
    catch (_) { toast('Görsel açılamadı. PNG, JPG ya da WebP bir dosya dene', 'error'); }
  }
  async function pickImage() {
    if (!state.info || state.exporting) return;
    const p = await api.pickImage();
    if (p) addImageFile(p);
  }
  // Pencereye bırakılan görsel: hiçbir şey açık değilse fotoğraf olarak açılır, açıksa üstüne eklenir (tek tıkla fotoğraf olarak açılabilir)
  async function dropImage(path) {
    if (state.exporting || asking) return;
    if (!state.info) { requestOpen(path); return; }
    const n = state.annos.length;
    await addImageFile(path);
    if (state.annos.length <= n || !F.isPhoto(extOf(path))) return;
    const id = state.annos[state.annos.length - 1].id;
    toast('Görsel üstüne eklendi', 'ok', [{ label: 'Eklemek yerine aç', fn: () => {
      hideToast('closed');
      if (state.annos.some((a) => a.id === id)) { state.sel = id; deleteSelected(); }
      requestOpen(path);
    } }]);
  }
  $('btnPaste').addEventListener('click', (e) => { if (e.detail > 0) e.currentTarget.blur(); setCropEdit(false); pickImage(); });

  // Videonun üzerindeki basışlar: önce çizim katmanı bakar (yakalama evresi); işi yoksa kadraja / oynatmaya geçer.
  el.viewport.addEventListener('pointerdown', (e) => {
    if (!state.info || e.button !== 0 || e.target.closest('.ahandle, .adel, .abar, .textedit')) return;
    if (editing) { // yazı kutusunun dışına basmak yalnızca yazıyı bitirir
      commitText();
      state.annoClickGuard = true;
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    const p = toVideo(e);
    if (!p.inside) return;
    if (state.tool) {
      const a = { id: ++annoSeq, type: state.tool, x1: p.x, y1: p.y, x2: p.x, y2: p.y };
      state.annos.push(a);
      state.sel = null;
      state.adrag = { mode: 'draw', id: a.id };
    } else {
      const hit = hitTest(p);
      if (!hit) { if (state.sel) selectAnno(null); return; }
      state.sel = hit.id;
      state.adrag = { mode: 'move', id: hit.id, sx: p.x, sy: p.y, o: { ...hit } };
      drawAnnos();
    }
    e.stopPropagation();
    e.preventDefault();
    state.annoClickGuard = true;
    el.viewport.setPointerCapture(e.pointerId);
  }, true);

  annoHandles.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('.ahandle');
    if (!h || e.button !== 0) return;
    const a = state.annos.find((x) => x.id === state.sel);
    if (!a) return;
    e.stopPropagation();
    e.preventDefault();
    state.annoClickGuard = true;
    state.adrag = { mode: 'handle', id: a.id, h: h.dataset.h, o: { ...a } };
    el.viewport.setPointerCapture(e.pointerId);
  });
  annoHandles.addEventListener('click', (e) => {
    e.stopPropagation(); // tutamaç ve çubuk tıklamaları videoyu oynatmasın
    if (e.target.closest('.adel')) deleteSelected();
  });

  el.viewport.addEventListener('pointermove', (e) => {
    const d = state.adrag;
    if (!d) return;
    const a = state.annos.find((x) => x.id === d.id);
    if (!a) return;
    const p = toVideo(e);
    const { W, H } = vdim();
    const cx = clamp(p.x, 0, W), cy = clamp(p.y, 0, H);
    if (d.mode === 'draw') {
      a.x2 = cx; a.y2 = cy;
      if (a.type !== 'arrow' && e.shiftKey) { // tam daire ya da kare
        const s = Math.max(Math.abs(a.x2 - a.x1), Math.abs(a.y2 - a.y1));
        a.x2 = a.x1 + Math.sign(a.x2 - a.x1 || 1) * s; a.y2 = a.y1 + Math.sign(a.y2 - a.y1 || 1) * s;
      }
    } else if (d.mode === 'move') {
      const dx = p.x - d.sx, dy = p.y - d.sy, o = d.o;
      if (a.type === 'image' || a.type === 'text') { a.cx = clamp(o.cx + dx, 0, W); a.cy = clamp(o.cy + dy, 0, H); }
      else { a.x1 = o.x1 + dx; a.x2 = o.x2 + dx; a.y1 = o.y1 + dy; a.y2 = o.y2 + dy; }
    } else if (d.mode === 'handle') {
      const o = d.o;
      if (a.type === 'arrow') { if (d.h === 'p1') { a.x1 = cx; a.y1 = cy; } else { a.x2 = cx; a.y2 = cy; } }
      else if (a.type === 'image' || a.type === 'text') { // karşı köşe sabit, oran korunur
        const b = bbox(o), w0 = b.x2 - b.x1, h0 = b.y2 - b.y1;
        const sx = d.h.includes('w') ? -1 : 1, sy = d.h.includes('n') ? -1 : 1;
        const ax = sx < 0 ? b.x2 : b.x1, ay = sy < 0 ? b.y2 : b.y1;
        const k = Math.max(((p.x - ax) * sx) / w0, ((p.y - ay) * sy) / h0, (p.tol * 1.5) / Math.min(w0, h0));
        a.cx = ax + (sx * w0 * k) / 2; a.cy = ay + (sy * h0 * k) / 2;
        if (a.type === 'text') a.size = o.size * k; else { a.w = o.w * k; a.h = o.h * k; }
      }
      else {
        const b = bbox(o);
        let x1 = b.x1, y1 = b.y1, x2 = b.x2, y2 = b.y2;
        if (d.h.includes('w')) x1 = cx; else x2 = cx;
        if (d.h.includes('n')) y1 = cy; else y2 = cy;
        if (e.shiftKey) { // karşı köşe sabit, tam daire ya da kare
          const s = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
          if (d.h.includes('w')) x1 = x2 - s; else x2 = x1 + s;
          if (d.h.includes('n')) y1 = y2 - s; else y2 = y1 + s;
        }
        Object.assign(a, { x1, y1, x2, y2 });
      }
    }
    drawAnnos();
  });
  const endAnnoDrag = (e) => {
    const d = state.adrag;
    if (!d) return;
    state.adrag = null;
    try { el.viewport.releasePointerCapture(e.pointerId); } catch (_) {}
    const a = state.annos.find((x) => x.id === d.id);
    if (d.mode === 'draw' && a) {
      const tiny = strokeW() * 2;
      const small = a.type === 'arrow' ? Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < tiny * 2
        : Math.abs(a.x2 - a.x1) < tiny || Math.abs(a.y2 - a.y1) < tiny;
      if (small) state.annos = state.annos.filter((x) => x !== a);
      else {
        if (a.type !== 'arrow') Object.assign(a, bbox(a));
        state.sel = a.id;
      }
      setTool(state.tool); // tek seferlik: çizimden sonra seçim kipine dön
    }
    annosChanged();
  };
  el.viewport.addEventListener('pointerup', endAnnoDrag);
  el.viewport.addEventListener('pointercancel', endAnnoDrag);

  // Kaydetme için tam çözünürlükte saydam PNG
  async function annoPng() {
    if (!state.annos.length) return null;
    await Promise.all(state.annos.filter((a) => a.type === 'image').map((a) => getImg(a.src).decode().catch(() => {})));
    const { W, H } = vdim();
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    drawScene(c.getContext('2d'), state.annos);
    return c.toDataURL('image/png');
  }


  // ---------- Geri al / yinele (Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z) ----------
  // Düzenlenebilir durumun anlık görüntüleri tutulur. Bir sürükleme ya da tuş dizisi tek adım sayılır.
  const hist = { stack: [], i: -1, timer: null, restoring: false };
  function snapshot() {
    return {
      segs: state.segs.map((x) => x.slice()), ratioKey: state.ratioKey,
      crop: state.crop ? { ...state.crop } : null, annos: (state.annos || []).map((a) => ({ ...a })),
      mute: state.mute, resize: state.resize, level: state.level, speed: state.speed, quality: state.quality
    };
  }
  const snapKey = (s) => JSON.stringify({ ...s, annos: s.annos.map((a) => ({ ...a, src: a.src ? `${a.id}:${a.src.length}` : undefined })) });
  function commitHistory() {
    clearTimeout(hist.timer);
    hist.timer = null;
    if (!state.info || hist.restoring) return;
    const s = snapshot(), k = snapKey(s);
    if (hist.i >= 0 && hist.stack[hist.i].k === k) return;
    hist.stack = hist.stack.slice(0, hist.i + 1);
    hist.stack.push({ s, k });
    if (hist.stack.length > 100) hist.stack.shift();
    hist.i = hist.stack.length - 1;
    renderHistoryButtons();
  }
  function scheduleCommit() {
    if (hist.restoring || state.drag || state.cropDrag || state.adrag) return;
    clearTimeout(hist.timer);
    hist.timer = setTimeout(commitHistory, 300);
    renderHistoryButtons();
  }
  function resetHistory() { clearTimeout(hist.timer); hist.timer = null; hist.stack = []; hist.i = -1; savedKey = null; commitHistory(); renderHistoryButtons(); }
  const canUndo = () => !!state.info && (hist.i > 0 || (!!hist.timer && hist.i >= 0 && snapKey(snapshot()) !== hist.stack[hist.i].k));
  const canRedo = () => !!state.info && hist.i < hist.stack.length - 1;
  function renderHistoryButtons() {
    $('btnUndo').disabled = !canUndo();
    $('btnRedo').disabled = !canRedo();
  }
  // Farklı kaydet sonrası aynı düzenleme "kaydedilmiş" sayılır; yeni bir değişiklik yapılana kadar sorulmaz.
  let savedKey = null;
  const markSaved = () => { savedKey = snapKey(snapshot()); };
  const hasUnsaved = () => hasEdits() && snapKey(snapshot()) !== savedKey;
  function restoreSnapshot(s) {
    hist.restoring = true;
    Object.assign(state, {
      segs: s.segs.map((x) => x.slice()), ratioKey: s.ratioKey,
      crop: s.crop ? { ...s.crop } : null, annos: s.annos.map((a) => ({ ...a })),
      mute: s.mute, resize: s.resize, level: s.level || 'orig', speed: s.speed || 1, quality: s.quality
    });
    if (!state.annos.some((a) => a.id === state.sel)) state.sel = null;
    el.optMute.checked = state.mute;
    renderAll();
    drawAnnos();
    hist.restoring = false;
  }
  function undo() {
    if (state.drag || state.cropDrag || state.adrag) return;
    commitHistory(); // bekleyen son değişiklik kaybolmasın
    if (hist.i <= 0) { toast('Geri alınacak değişiklik yok', 'ok', [], 1600); return; }
    hist.i--;
    restoreSnapshot(hist.stack[hist.i].s);
    renderHistoryButtons();
  }
  function redo() {
    if (state.drag || state.cropDrag || state.adrag) return;
    commitHistory();
    if (hist.i >= hist.stack.length - 1) return;
    hist.i++;
    restoreSnapshot(hist.stack[hist.i].s);
    renderHistoryButtons();
  }

  // ---------- Panoya kopyalama için boyut tahmini ----------
  // Tahmini boyut. Yeniden kodlanacaksa seçili ayarlarla videonun üç yerinden kısa örnekler kodlanıp ölçülür
  // (bridge.sampleBitrate); ölçüm gelene kadar kaynağın bit hızından kaba bir tahmin gösterilir.
  const CLIP_MAX = 500 * 1024 * 1024;
  const sample = { key: null, base: null, bps: 0, resize: 0, short: false, timer: null, pending: false };
  const reencodes = () => effectiveQuality() === 'precise' && !!(state.crop || state.resize || compressed() || sped() || state.annos.length);
  // Üstüne kaydetmede çıktı kaynağın uzantısını alır (.m4v vb. H.264 kalır); diğerleri .mp4.
  const sampleExt = () => (saveMode === 'overwrite' ? state.srcExt : '.mp4');
  // Ayarlar değişince eski ölçüm geçersiz; yalnız kesim değişince eski ölçüm yeni ölçüm gelene kadar kullanılır.
  const baseKey = () => JSON.stringify([state.file, state.crop, state.resize, state.level, state.mute, state.speed, sampleExt()]);
  const sampleKey = () => JSON.stringify([baseKey(), state.segs]);
  const measuring = () => reencodes() && sample.base !== baseKey();
  function scheduleSample() {
    if (!state.info || state.exporting || !reencodes() || sample.key === sampleKey()) return;
    clearTimeout(sample.timer);
    sample.pending = true;
    sample.timer = setTimeout(async () => {
      const key = sampleKey(), base = baseKey();
      const o = { input: state.file, info: state.info, segments: state.segs.map((x) => x.slice()), crop: state.crop, resize: state.resize, mute: state.mute, speed: state.speed, ext: sampleExt() };
      // Aşama seçiliyse ayar (cq, çözünürlük) de burada bulunur; Kaydet aynı sonucu yeniden kullanır
      const r = compressed()
        ? await api.resolveLevel({ ...o, level: state.level, size: state.fileSize })
        : await api.sampleBitrate({ ...o, compress: 'high' });
      if (key !== sampleKey() || (r && r.stale)) return; // ayar bu arada değişti; yeni ölçüm sırada
      sample.pending = false;
      sample.key = key; sample.base = base;
      sample.bps = r && (r.ok || r.cq) ? r.bps || 0 : 0; // ölçülemedi: kaba tahminde kal
      sample.resize = r && r.resize ? r.resize : 0;
      sample.short = !!(r && r.short);
      sample.keep = !!(r && r.keep);
      renderSummary();
    }, 450);
  }
  function estimateSize() {
    if (isPhoto()) return state.fileSize || 0;
    if (!state.info || !state.fileSize || !state.duration) return 0;
    const picture = !!(state.crop || state.resize || state.annos.length || sped());
    if (compressed() && !measuring() && sample.keep && !picture) return state.fileSize * (outputDuration() / state.duration); // orijinal kalitede kalır
    if (reencodes() && !measuring() && sample.bps) return sample.bps * outputDuration();
    let est = state.fileSize * (outputDuration() / state.duration);
    if (effectiveQuality() === 'precise' && (state.crop || state.resize)) {
      const vf = G.videoFilter({ info: state.info, crop: state.crop, resize: state.resize });
      est *= Math.min(1, (vf.outW * vf.outH) / (state.info.width * state.info.height || 1));
    }
    est *= LEVEL_RATIO[state.level] || 1;
    if (state.speed > 1) est /= state.speed; // ölçüm gelene kadar kaba tahmin
    return est;
  }
  function fmtBytes(n) {
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    const mb = n / 1024 / 1024;
    return mb < 1000 ? `${mb.toLocaleString('tr', { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB` : `${(mb / 1024).toLocaleString('tr', { maximumFractionDigits: 1 })} GB`;
  }
  // Videoyu panoya dosya olarak koyar; değişiklik yoksa orijinali, varsa geçici bir çıktıyı.
  async function copyToClipboard() {
    if (!state.info || state.exporting) return;
    if (estimateSize() > CLIP_MAX) { toast(`Panoya kopyalamak için çok büyük (≈ ${fmtBytes(estimateSize())}). Kısalt ya da küçült`, 'error'); return; }
    if (!hasEdits()) return finishCopy(state.file);
    return doExport('clipboard');
  }
  async function finishCopy(path) {
    const c = await api.copyFileToClipboard(path);
    if (!c.ok) { toast(`Panoya kopyalanamadı. ${c.error}`, 'error'); return false; }
    const size = await api.fileSize(path).catch(() => 0);
    toast(`Panoya kopyalandı${size ? ` (${fmtBytes(size)})` : ''}. Ctrl+V ile yapıştırabilirsin`);
    return true;
  }

  // ---------- Dışa aktarma ----------
  // Kaydetme penceresi açıkken arkadaki her şey odak ve ekran okuyucu dışında kalır.
  const BACKGROUND = () => [document.querySelector('.framebar'), document.querySelector('.stage'), document.querySelector('.transport')];
  function setBackgroundInert(on) { BACKGROUND().forEach((n) => { n.inert = on; }); }
  // Odak, pencere açılmadan önce neredeyse oraya döner (fareyle tıklandıysa hiçbir yere: Boşluk yine oynatsın).
  let focusBeforeSave = null;
  function restoreFocusAfterSave() {
    const t = focusBeforeSave;
    focusBeforeSave = null;
    if (t && t !== document.body && document.contains(t) && !t.disabled) t.focus({ preventScroll: true });
    else if (document.activeElement) document.activeElement.blur();
  }

  async function doExport(overwrite) {
    // overwrite: true = üzerine yaz, false = Farklı kaydet, 'clipboard' = panoya, 'version' = yanına yeni sürüm
    const toClipboard = overwrite === 'clipboard';
    const asVersion = overwrite === 'version';
    if (toClipboard || asVersion) overwrite = false;
    commitText();
    if (!state.info || state.exporting) return;
    if (overwrite && state.noOverwrite) overwrite = false; // yerini sorar
    if (isPhoto()) return savePhoto(toClipboard ? 'clipboard' : asVersion ? 'version' : overwrite ? 'overwrite' : 'saveas');
    if ((overwrite || asVersion) && !hasEdits()) { toast('Kaydedilecek değişiklik yok'); return; }
    if (outputDuration() < 0.05) { toast('Çıktıda kalacak bir bölüm yok, başlangıç ve bitişi kontrol et', 'error'); return; }
    const quality = effectiveQuality();
    v.pause();
    let output = null;
    if (!overwrite) {
      const ext = quality === 'fast' ? state.srcExt : '.mp4';
      output = toClipboard
        ? await api.clipboardTarget({ input: state.file, ext })
        : asVersion
          ? await api.nextVersionPath({ input: state.file, suffix: '_kesit', ext })
          : await api.saveDialog({ input: state.file, suffix: '_kesit', ext, kind: 'video' });
      if (!output) return;
    }
    const file = state.file;
    if (overwrite) {
      // Windows dosyayı açıkken değiştirmeye izin vermez: önizlemeyi bırak.
      api.cancelProxy();
      state.proxyFor = null;
      clearTimeout(state.loadTimer);
      v.removeAttribute('src');
      v.load();
    }
    state.exporting = true;
    el.exBar.style.transform = 'scaleX(0)';
    el.exPct.textContent = '%0';
    el.exLabel.textContent = 'Hazırlanıyor';
    $('exTitle').textContent = toClipboard ? 'Panoya hazırlanıyor' : 'Kaydediliyor';
    el.btnCancel.hidden = false;
    focusBeforeSave = document.activeElement;
    el.exportModal.hidden = false;
    setBackgroundInert(true);
    el.btnCancel.disabled = false;
    el.btnCancel.focus();
    const overlay = await annoPng();
    const xo = {
      input: file, output, overwrite, info: state.info,
      segments: state.segs.map((x) => x.slice()), quality,
      crop: state.crop, mute: state.mute, resize: state.resize, speed: state.speed, compress: 'high', overlay,
      h264: toClipboard // panodan yapıştırılan her yerde açılsın (WhatsApp HEVC 10 biti kabul etmiyor)
    };
    let r;
    if (compressed()) r = await api.exportLevel({ ...xo, level: state.level, size: state.fileSize });
    else r = await api.exportVideo(xo);
    state.exporting = false;
    el.exportModal.hidden = true;
    setBackgroundInert(false);
    restoreFocusAfterSave();
    if (overwrite) {
      // Kaydedilen (ya da değişmeyen) dosyayı yeniden aç.
      await openFile(file);
      if (r.ok && r.unchanged) {
        state.level = 'orig'; state.speed = 1;
        renderAll();
        toast('Video zaten sıkıştırılmış, orijinal değişmedi');
        return true;
      }
      if (r.ok) {
        // Aynı ayarla bir daha kaydetmek videoyu yeniden sıkıştırır (her seferinde yarıya iner) ya da hızı ikinci kez uygular: sıfırla
        state.level = 'orig'; state.speed = 1;
        renderAll();
        toast('Kaydedildi', 'ok', [
          { label: 'Geri al', primary: true, fn: () => undoSave(file) },
          { label: 'Klasörde göster', fn: () => api.showInFolder(file) }
        ], 15000, (reason) => commitSave(reason));
      } else if (r.canceled) {
        toast('Kaydetme iptal edildi, dosya değişmedi');
      } else {
        toast(`Kaydedilemedi. ${r.error}`, 'error');
      }
      return !!r.ok;
    }
    if (toClipboard) {
      if (r.ok) return finishCopy(output);
      if (r.canceled) toast('Kopyalama iptal edildi');
      else toast(`Panoya kopyalanamadı. ${r.error}`, 'error');
      return false;
    }
    if (r.ok) {
      markSaved();
      const name = output.split(/[\\/]/).pop();
      toast(`Kaydedildi: ${name}`, 'ok', [
        { label: 'Klasörde göster', fn: () => api.showInFolder(output) },
        { label: 'Aç', fn: () => api.openPath(output) }
      ]);
    } else if (r.canceled) {
      toast('Kaydetme iptal edildi');
    } else {
      toast(`Kaydedilemedi. ${r.error}`, 'error');
    }
    return !!r.ok;
  }
  // mode: 'version' | 'overwrite' | 'saveas' | 'clipboard'
  async function savePhoto(mode) {
    const file = state.file, edits = hasEdits();
    if ((mode === 'version' || mode === 'overwrite') && !edits) { toast('Kaydedilecek değişiklik yok'); return false; }
    state.exporting = true;
    $('exTitle').textContent = mode === 'clipboard' ? 'Panoya hazırlanıyor' : 'Kaydediliyor';
    el.exLabel.textContent = 'Hazırlanıyor'; el.exPct.textContent = ''; el.exBar.style.transform = 'scaleX(1)';
    el.btnCancel.hidden = true;
    focusBeforeSave = document.activeElement;
    el.exportModal.hidden = false;
    setBackgroundInert(true);
    let r = null, out = null, error = null;
    try {
      // Değişiklik yoksa orijinal dosya; WebP, AVIF ve BMP yine de JPG ya da PNG'ye çevrilir
      out = edits || !F.canKeep(F.FORMAT[state.srcExt]) ? await photoResult() : { blob: state.photoBlob, ext: state.srcExt, kept: true };
      if (mode === 'overwrite' && F.FORMAT[out.ext] !== F.FORMAT[state.srcExt]) throw new Error('Bu fotoğraf başka biçimde kaydedilecek, orijinalin üstüne yazılamaz. Yeni dosya olarak kaydet.');
      let output = file;
      if (mode === 'clipboard') output = await api.clipboardTarget({ input: file, ext: out.ext });
      else if (mode === 'version') output = await api.nextVersionPath({ input: file, suffix: '_kesit', ext: out.ext });
      else if (mode === 'saveas') {
        output = await api.saveDialog({ input: file, suffix: '_kesit', ext: out.ext, kind: 'photo' });
        // Elle başka bir uzantı yazıldıysa dosya gerçekten o biçimde kaydedilir
        const ext = output ? extOf(output) : '', f = F.FORMAT[ext];
        if (output && f !== F.FORMAT[out.ext]) {
          if (F.canKeep(f)) out = await encodePhoto(f);
          else output = await api.nextVersionPath({ input: f ? output : `${output}.x`, suffix: '', ext: out.ext }); // .webp yazılsa da JPG/PNG; var olan dosyanın üstüne yazmaz
        }
      }
      if (!output) r = { canceled: true };
      else if (mode === 'overwrite' && out.kept) r = { ok: true, unchanged: true };
      else r = await api.savePhoto({ blob: out.blob, input: file, output, overwrite: mode === 'overwrite' });
    } catch (e) { error = (e && e.message) || String(e); }
    state.exporting = false;
    el.exportModal.hidden = true;
    el.btnCancel.hidden = false;
    setBackgroundInert(false);
    restoreFocusAfterSave();
    if (r && r.canceled) return false;
    if (error || !r.ok) { toast(`Kaydedilemedi. ${error || r.error}`, 'error'); return false; }
    if (mode === 'clipboard') return finishCopy(r.output);
    if (r.unchanged) {
      state.level = 'orig';
      renderAll();
      toast('Fotoğraf zaten sıkıştırılmış, orijinal değişmedi');
      return true;
    }
    const size = fmtBytes(out.blob.size);
    if (mode === 'overwrite') {
      state.level = 'orig'; state.resize = 0; state.ratioKey = 'orig'; // aynı küçültme ve kırpma ikinci kez uygulanmasın
      await openFile(file);
      toast(`Kaydedildi (${size})`, 'ok', [
        { label: 'Geri al', primary: true, fn: () => undoSave(file) },
        { label: 'Klasörde göster', fn: () => api.showInFolder(file) }
      ], 15000, (reason) => commitSave(reason));
      return true;
    }
    markSaved();
    toast(`Kaydedildi: ${r.output.split(/[\\/]/).pop()} (${size})`, 'ok', [
      { label: 'Klasörde göster', fn: () => api.showInFolder(r.output) },
      { label: 'Aç', fn: () => api.openPath(r.output) }
    ]);
    return true;
  }
  api.onExportProgress(({ p, label }) => {
    const n = Math.round(clamp(p, 0, 1) * 100);
    el.exBar.style.transform = `scaleX(${n / 100})`;
    el.exPct.textContent = `%${n}`;
    if (label) el.exLabel.textContent = label === 'Bitti' ? 'Tamamlanıyor' : label;
  });
  el.btnCancel.addEventListener('click', () => {
    el.btnCancel.disabled = true;
    el.exLabel.textContent = 'İptal ediliyor';
    api.cancelExport();
  });

  // Bildirim kapanınca yedek Geri Dönüşüm Kutusu'na gider; artık geri alınamaz.
  async function commitSave(reason) {
    // Bildirimi başka bir bildirim kapattıysa yedeğe dokunma: yeni bir üstüne kaydetme olabilir (onun yedeğini
    // çöpe atardı). Bekleyen yedeği bir sonraki üstüne kaydetme ya da kapanış Geri Dönüşüm Kutusu'na gönderir.
    if (reason === 'replaced') return;
    const r = await api.commitSave();
    if (r && r.backupKept) {
      toast(`Eski hali Geri Dönüşüm Kutusu'na gönderilemedi, şurada duruyor: ${r.backupKept.split(/[\\/]/).pop()}`, 'ok', [
        { label: 'Klasörde göster', fn: () => api.showInFolder(r.backupKept) }
      ]);
    }
  }

  async function undoSave(file) {
    toastOnHide = null; // geri alırken yedeği çöpe atma
    hideToast('undo');
    if (state.file === file) {
      // Windows açık dosyanın yerini değiştirmeye izin vermez: önizlemeyi bırak.
      api.cancelProxy();
      state.proxyFor = null;
      clearTimeout(state.loadTimer);
      v.removeAttribute('src');
      v.load();
    }
    await api.stopThumbs(); // film şeridi resimleri dosyayı açık tutmasın
    const r = await api.undoSave();
    await openFile(file);
    if (r.ok) toast('Geri alındı, orijinal dosya yerinde');
    else toast(`Geri alınamadı. ${r.error}`, 'error', r.retry ? [{ label: 'Tekrar dene', primary: true, fn: () => undoSave(file) }] : []);
  }

  async function saveFrame() {
    if (!state.info || state.exporting) return;
    v.pause();
    const t = state.now;
    const stamp = fmtTime(t).replace(/[:.]/g, '-');
    const output = await api.saveDialog({ input: state.file, suffix: `_kare_${stamp}`, ext: '.png', kind: 'png' });
    if (!output) return;
    const r = await api.saveFrame({ input: state.file, time: t, info: state.info, crop: state.crop, output, overlay: await annoPng() });
    if (r.ok) {
      toast(`Kare kaydedildi: ${output.split(/[\\/]/).pop()}`, 'ok', [
        { label: 'Klasörde göster', fn: () => api.showInFolder(output) },
        { label: 'Aç', fn: () => api.openPath(output) }
      ]);
    } else {
      toast(`Kare kaydedilemedi. ${r.error}`, 'error');
    }
  }

  // ---------- Butonlar ----------
  const onClick = (btn, fn) => btn.addEventListener('click', (e) => {
    if (e.detail > 0) btn.blur(); // fareyle tıklandıysa Boşluk tuşu oynatmaya kalsın
    fn();
  });
  onClick($('mOpen'), () => { closeMenu(); openDialog(); });
  onClick($('btnOpen2'), openDialog);
  onClick(el.btnPlay, togglePlay);
  onClick(el.btnPreview, () => { closeMenu(); previewResult(); });
  // Kaydet düğmesi menüde en son seçilen kaydetme biçimini yapar ve onun simgesini gösterir.
  onClick(el.btnExport, () => SAVE_MODES[saveMode].run());
  onClick(el.btnSaveAs, () => { setSaveMode('saveas'); doExport(false); });
  // Kaydet'in yanındaki ok: yeni dosya / orijinalin üstüne / farklı kaydet
  const saveMenu = $('saveMenu'), btnSaveMenu = $('btnSaveMenu');
  function openSaveMenu(focus) {
    saveMenu.hidden = false;
    btnSaveMenu.setAttribute('aria-expanded', 'true');
    renderSummary();
    if (focus) { const f = saveMenu.querySelector('.mitem:not(:disabled)'); if (f) f.focus(); }
  }
  function closeSaveMenu(returnFocus) {
    if (saveMenu.hidden) return;
    saveMenu.hidden = true;
    btnSaveMenu.setAttribute('aria-expanded', 'false');
    if (returnFocus) btnSaveMenu.focus();
  }
  btnSaveMenu.addEventListener('click', (e) => {
    if (saveMenu.hidden) openSaveMenu(e.detail === 0); else closeSaveMenu(e.detail === 0);
    if (e.detail > 0) btnSaveMenu.blur();
  });
  saveMenu.addEventListener('click', (e) => { if (e.target.closest('.mitem')) closeSaveMenu(false); }, true);
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.save-wrap')) closeSaveMenu(false); });
  saveMenu.addEventListener('keydown', (e) => {
    const items = [...saveMenu.querySelectorAll('.mitem:not(:disabled), .seg button[aria-checked="true"]')].filter((n) => n.offsetParent);
    const seg = document.activeElement && document.activeElement.closest('.seg');
    const i = items.indexOf(seg ? seg.querySelector('[aria-checked="true"]') : document.activeElement);
    if (seg && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      const bs = [...seg.querySelectorAll('button:not(:disabled)')];
      const n = bs[bs.indexOf(document.activeElement) + (e.key === 'ArrowRight' ? 1 : -1)];
      if (n) n.click();
    } else if (e.key === 'Escape') { e.preventDefault(); closeSaveMenu(true); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]; if (n) n.focus();
    } else if (e.key === 'Tab') closeSaveMenu(false);
    e.stopPropagation();
  });
  // Fareyle açılmış menüler Esc ile de kapansın (odak menüde olmasa bile)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!saveMenu.hidden) { e.preventDefault(); e.stopPropagation(); closeSaveMenu(false); }
    else if (!ratioMenu.hidden) { e.preventDefault(); e.stopPropagation(); closeRatioMenu(false); }
  }, true);
  onClick($('btnSaveVersion'), () => { setSaveMode('version'); doExport('version'); });
  onClick($('btnOverwrite'), () => { setSaveMode('overwrite'); doExport(true); });
  for (const [id, key, conv] of [['segRes', 'resize', Number], ['segScale', 'resize', Number], ['segLevel', 'level', String]]) {
    $(id).addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled || !state.info) return;
      state[key] = conv(b.dataset.v);
      renderAll();
      b.focus();
    });
  }
  onClick(el.btnFrame, () => { closeMenu(); saveFrame(); });
  document.querySelectorAll('.ratio').forEach((b) => b.addEventListener('mouseup', () => b.blur()));
  document.querySelectorAll('.mcheck').forEach((l) => l.addEventListener('mouseup', () => setTimeout(() => document.activeElement && document.activeElement.blur(), 0)));

  // ---------- "Diğer" menüsü ----------
  function openMenu(focusFirst) {
    el.menu.hidden = false;
    el.btnMenu.setAttribute('aria-expanded', 'true');
    if (focusFirst) el.menu.querySelector('button, input:not(:disabled)').focus();
  }
  function closeMenu(returnFocus) {
    if (el.menu.hidden) return;
    el.menu.hidden = true;
    el.btnMenu.setAttribute('aria-expanded', 'false');
    if (returnFocus) el.btnMenu.focus();
  }
  el.btnMenu.addEventListener('click', (e) => {
    if (el.menu.hidden) openMenu(e.detail === 0); else closeMenu(e.detail === 0);
    if (e.detail > 0) el.btnMenu.blur();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!el.menu.hidden && !e.target.closest('.menu-wrap')) closeMenu(false);
  });
  el.menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); return; }
    // Menü içindeyken oklar ve harfler videoyu etkilemesin; Tab ile gezilir
    if (e.key !== 'Tab') e.stopPropagation();
  });
  el.menu.addEventListener('focusout', (e) => {
    if (!el.menu.hidden && e.relatedTarget && !e.relatedTarget.closest('.menu-wrap')) closeMenu(false);
  });

  // ---------- Klavye ----------
  document.addEventListener('keydown', (e) => {
    const tag = e.target.tagName;
    const typing = tag === 'INPUT' && e.target.type === 'text';
    const onControl = tag === 'BUTTON' || tag === 'INPUT';
    const ctrl = e.ctrlKey || e.metaKey;
    const k = (e.key || '').toLocaleLowerCase('tr');

    if (asking) { // soru açıkken yalnızca pencerenin düğmeleri çalışır
      if (e.key === 'Escape') { e.preventDefault(); asking('cancel'); }
      return;
    }
    if (updating) { e.preventDefault(); return; }
    if (!el.appMenu.hidden) return; // menü kendi tuşlarını işler
    if (!$('infoModal').hidden) return;
    if (e.key === 'F10') { e.preventDefault(); openAppMenu(true); return; }
    if (ctrl && (k === 'w' || e.code === 'KeyW')) { e.preventDefault(); closeFile(); return; }
    if (ctrl && (k === 'o' || e.code === 'KeyO')) { e.preventDefault(); openDialog(); return; }
    // Yakınlaştırma (yazı yazarken de çalışır)
    if (ctrl && !e.altKey) {
      const step = (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') ? 1
        : (e.key === '-' || e.code === 'NumpadSubtract') ? -1
        : (e.key === '0' || e.code === 'Numpad0') ? 0 : null;
      if (step !== null) { e.preventDefault(); api.zoomStep(step); return; }
    }
    if (typing) return;
    if (!state.info || state.exporting) {
      if (e.key === 'Escape' && state.exporting) api.cancelExport();
      return;
    }
    if (ctrl && (k === 's' || e.code === 'KeyS')) {
      e.preventDefault();
      if (e.altKey) doExport(true);
      else doExport(e.shiftKey ? false : 'version');
      return;
    }
    if (ctrl && e.shiftKey && (k === 'c' || e.code === 'KeyC')) { e.preventDefault(); copyToClipboard(); return; }
    if (ctrl && !e.altKey && (k === 'z' || e.code === 'KeyZ')) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (ctrl && !e.altKey && (k === 'y' || e.code === 'KeyY')) { e.preventDefault(); redo(); return; }
    if (ctrl || e.altKey) return;
    // Fotoğrafta oynatma, gezinme ve kesme tuşları işlemez
    if (isPhoto() && !['Delete', 'Backspace', 'Escape'].includes(e.key)) return;

    if (e.key === ' ' || e.key === 'Enter') {
      if (onControl) return; // odaklanmış butonu çalıştır
      if (e.key === ' ') { e.preventDefault(); togglePlay(); }
      return;
    }
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !(tag === 'INPUT')) {
      e.preventDefault();
      cancelPreview();
      v.pause();
      const step = e.shiftKey ? 1 : 1 / fps();
      seekTo(snap(state.now + (e.key === 'ArrowLeft' ? -step : step)));
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && state.sel) { e.preventDefault(); deleteSelected(); return; }
    if (e.key === 'Escape' && state.cropEdit) { e.preventDefault(); setCropEdit(false); return; }
    if (e.key === 'Escape' && state.cutEdit) { e.preventDefault(); setCutEdit(false); return; }
    if (e.key === 'Escape' && (state.tool || state.sel)) {
      if (state.tool) setTool(state.tool); else selectAnno(null);
      return;
    }
    if (e.key === 'Home') { e.preventDefault(); seekTo(0); return; }
    if (e.key === 'End') { e.preventDefault(); seekTo(state.duration); return; }
    if (k === 'i' || k === 'ı') { e.preventDefault(); setIn(); return; }
    if (k === 'o') { e.preventDefault(); setOut(); return; }
    if (k === 'p') { e.preventDefault(); previewResult(); return; }
    if (e.key === 'Escape' && !el.toast.hidden) hideToast('closed');
  });

  // ---------- Sürükle bırak ----------
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
  window.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    if (api.nativeDrop) return; // Tauri: dosya yolu yerel sürükle-bırak olayından gelir
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    const p = api.pathForFile(f);
    if (p) openFile(p); else toast('Bu öğe açılamadı, bir video ya da fotoğraf sürükle', 'error');
  });

  // ---------- Pencere ----------
  let resizeRaf = null;
  const ro = new ResizeObserver(() => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => { resizeRaf = null; resetPlayheadCache(); layoutFrame(); renderRuler(); renderPlayhead(); });
  });
  ro.observe(el.viewport);
  ro.observe(el.track);

  api.onOpenFile((p) => requestOpen(p));
  api.onOpenImage((p) => dropImage(p));
  api.onBeforeClose(() => confirmLeave());
  api.onZoomChanged((z) => toast(`Yakınlaştırma %${Math.round(z * 100)}`, 'ok', [], 1600));
  // Gezgin'den gelen dosyalar (açılışta ve Kesit açıkken): Rust kuyruğundan alınır, hiçbiri kaybolmaz
  let firstPending = true;
  async function takePending() {
    const list = (await api.takePending().catch(() => [])) || [];
    const open = list.pop();
    if (open) { if (firstPending) openFile(open.path); else requestOpen(open.path); }
    firstPending = false;
  }
  api.onPendingFiles(() => takePending());
  takePending();

  // Sağ tıkla küçültme ana pencerede değil, ayrı bir küçük ilerleme çubuğunda yapılır (kucult.js).

  // ---------- Videoyu kapat ----------
  async function closeFile() {
    if (!state.info || !(await confirmLeave())) return;
    hideToast('closed'); // bekleyen "Geri al" yedeği Geri Dönüşüm Kutusu'na gider
    state.loadToken++;
    api.cancelProxy();
    state.proxyFor = null;
    clearTimeout(state.loadTimer);
    cancelPreview();
    v.pause();
    v.removeAttribute('src');
    v.load();
    hideStageMsg();
    if (state.tool) setTool(state.tool);
    clearAnnos();
    setKind('video');
    Object.assign(state, { file: null, info: null, duration: 0, inT: 0, outT: 0, segs: [], cropEdit: false, cutEdit: false, now: 0, crop: null, mode: 'keep', proxy: false });
    el.track.classList.remove('cutting');
    el.app.dataset.state = 'empty';
    document.querySelectorAll('.fb-center').forEach((n) => { n.inert = true; });
    el.strip.innerHTML = '';
    [el.btnPlay, el.inTime, el.outTime, el.btnFrame, el.btnPreview, el.optResize, el.optMute, el.btnExport, el.btnSaveAs, $('btnSaveMenu'), $('btnCopy'), $('btnMute'), $('btnSpeed'), ...TRANSPORT(),
      ...document.querySelectorAll('.seg button')].forEach((n) => { n.disabled = true; });
    el.inTime.value = el.outTime.value = fmtTime(0);
    el.tNow.textContent = el.tTotal.textContent = fmtTime(0);
    el.sumDur.textContent = '–'; el.sumSize.textContent = ''; el.sumFlags.textContent = ''; $('sumBytes').textContent = ''; $('sumState').textContent = '';
    $('btnExportLabel').textContent = 'Kaydet';
    $('fHdr').hidden = true; el.fProxy.hidden = true;
    document.title = 'Kesit';
    resetHistory();
    $('btnOpen2').focus({ preventScroll: true });
  }

  // ---------- Bilgi penceresi (kısayollar, hakkında) ----------
  let infoReturn = null;
  function showInfo(title, body) {
    $('infoTitle').textContent = title;
    $('infoBody').replaceChildren(body);
    infoReturn = document.activeElement;
    $('infoModal').hidden = false;
    setBackgroundInert(true);
    $('infoClose').focus();
  }
  function hideInfo() {
    if ($('infoModal').hidden) return;
    $('infoModal').hidden = true;
    setBackgroundInert(false);
    if (infoReturn && document.contains(infoReturn)) infoReturn.focus({ preventScroll: true });
  }
  $('infoClose').addEventListener('click', hideInfo);
  $('infoModal').addEventListener('pointerdown', (e) => { if (e.target === e.currentTarget) hideInfo(); });
  $('infoModal').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideInfo(); } });
  function showColors() {
    const wrap = document.createElement('div');
    wrap.className = 'colors';
    const section = (title) => { const h = document.createElement('div'); h.className = 'colors-h'; h.textContent = title; wrap.append(h); const row = document.createElement('div'); row.className = 'swatches'; wrap.append(row); return row; };
    const refresh = () => {
      wrap.querySelectorAll('[data-accent]').forEach((b) => b.setAttribute('aria-checked', String((colors.accent || '#005fb8').toLowerCase() === b.dataset.accent)));
      wrap.querySelectorAll('[data-tone]').forEach((b) => b.setAttribute('aria-checked', String(colors.tone === b.dataset.tone)));
      const custom = !ACCENTS.some(([h]) => h === (colors.accent || '#005fb8').toLowerCase());
      pick.setAttribute('aria-checked', String(custom));
      pick.style.setProperty('--sw', colors.accent && custom ? colors.accent : 'transparent');
    };
    const set = (patch) => { Object.assign(colors, patch); if (colors.accent === '#005fb8') colors.accent = null; saveColors(); applyTheme(); refresh(); };
    const acc = section('Vurgu rengi');
    acc.setAttribute('role', 'radiogroup'); acc.setAttribute('aria-label', 'Vurgu rengi');
    for (const [hex, name] of ACCENTS) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'swatch'; b.dataset.accent = hex; b.setAttribute('role', 'radio');
      b.title = name; b.setAttribute('aria-label', name); b.style.setProperty('--sw', hex);
      b.addEventListener('click', () => set({ accent: hex }));
      acc.append(b);
    }
    const pick = document.createElement('label');
    pick.className = 'swatch custom'; pick.title = 'Başka bir renk seç'; pick.setAttribute('role', 'radio');
    const input = document.createElement('input');
    input.type = 'color'; input.value = colors.accent || '#005fb8'; input.setAttribute('aria-label', 'Başka bir renk seç');
    input.addEventListener('input', () => set({ accent: input.value.toLowerCase() }));
    pick.append(input);
    acc.append(pick);
    const tone = section('Zemin tonu');
    tone.classList.add('tones'); tone.setAttribute('role', 'radiogroup'); tone.setAttribute('aria-label', 'Zemin tonu');
    for (const [key, [name, tint]] of Object.entries(TONES)) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'tone'; b.dataset.tone = key; b.setAttribute('role', 'radio');
      const dot = document.createElement('i'); dot.style.setProperty('--sw', tint ? C.mix(BASE[theme === 'dark' ? 'dark' : 'light'].bg, tint, 0.35) : 'var(--bg)');
      b.append(dot, name);
      b.addEventListener('click', () => set({ tone: key }));
      tone.append(b);
    }
    const reset = document.createElement('button');
    reset.type = 'button'; reset.className = 'btn quiet colors-reset'; reset.textContent = 'Varsayılana dön';
    reset.addEventListener('click', () => { input.value = '#005fb8'; set({ accent: null, tone: 'neutral' }); });
    wrap.append(reset);
    refresh();
    showInfo('Tema renkleri', wrap);
  }
  function showKeys() {
    const dl = document.createElement('dl');
    dl.className = 'mkeys';
    for (const [what, keys] of [
      ['Oynat, durdur', 'Boşluk'], ['Parçanın başı, sonu', 'I  O'], ['Bir kare, bir saniye', '←  →  Shift'],
      ['Başa, sona', 'Home  End'], ['Sonucu önizle', 'P'], ['Geri al, yinele', 'Ctrl Z  Ctrl Y'],
      ['Dosya aç, kapat', 'Ctrl O  Ctrl W'], ['Kaydet, farklı kaydet', 'Ctrl S  Ctrl Shift S'],
      ['Panoya kopyala', 'Ctrl Shift C'], ['Yapıştır', 'Ctrl V'], ['Seçili çizimi sil', 'Delete'], ['Yakınlaştır, uzaklaştır', 'Ctrl +  Ctrl −  Ctrl 0'],
      ['Menü', 'Alt  F10']
    ]) {
      const dt = document.createElement('dt'); dt.textContent = what;
      const dd = document.createElement('dd');
      keys.split('  ').forEach((k, i) => { if (i) dd.append(' '); const kb = document.createElement('kbd'); kb.textContent = k; dd.append(kb); });
      dl.append(dt, dd);
    }
    showInfo('Klavye kısayolları', dl);
  }
  async function showAbout() {
    const ver = await api.appVersion().catch(() => '');
    const box = document.createElement('div');
    const p1 = document.createElement('p'); p1.textContent = `Sürüm ${ver}. Videoyu hızlıca kes, kırp, üzerine çiz. Fotoğrafı kırp, küçült, üstüne görsel ekle.`;
    const p2 = document.createElement('p'); p2.textContent = 'Video işleme için FFmpeg (GPL) kullanılır.';
    box.append(p1, p2);
    showInfo('Kesit', box);
  }

  // ---------- Windows 11 klasik sağ tık menüsü ----------
  let classicMenu = false;
  if (api.isWindows) api.classicMenuGet().then((on) => { classicMenu = !!on; }).catch(() => {});
  async function toggleClassicMenu() {
    const on = !classicMenu;
    const r = await api.classicMenuSet(on);
    if (!r.ok) { toast(`Ayar değiştirilemedi. ${r.error}`, 'error'); return; }
    classicMenu = on;
    toast(on
      ? 'Klasik menü açıldı. Görünmesi için Gezgin yeniden başlamalı (açık klasör pencereleri kapanır)'
      : 'Windows 11 menüsüne dönüldü. Görünmesi için Gezgin yeniden başlamalı (açık klasör pencereleri kapanır)', 'ok', [
      { label: 'Şimdi yeniden başlat', primary: true, fn: () => { hideToast('closed'); api.restartExplorer(); } },
      { label: 'Sonra', fn: () => hideToast('closed') }
    ], 20000);
  }

  // ---------- Sağ tık menüsü (küçült, uzantısını değiştir): orijinalin üstüne mi, kopya mı? ----------
  // Küçültme çubuğu (kucult.js) aynı depolamadan okur
  const shrinkCopy = () => { try { return localStorage.getItem('kesit.kucult') === 'copy'; } catch (_) { return false; } };
  function setShrinkCopy(on) {
    try { localStorage.setItem('kesit.kucult', on ? 'copy' : 'overwrite'); } catch (_) { toast('Ayar kaydedilemedi', 'error'); return; }
    toast(on ? 'Sağ tık menüsü artık kopyasını oluşturacak, orijinal değişmeyecek' : 'Sağ tık menüsü artık orijinalin üstüne kaydedecek', 'ok');
  }

  // ---------- Uygulama menüsü (sol üst) ----------
  const hasFile = () => !!state.info && !state.exporting;
  const MENU = [
    { label: 'Dosya', items: [
      { label: 'Dosya aç…', keys: 'Ctrl O', run: openDialog },
      { label: 'Kaydet', keys: 'Ctrl S', run: () => doExport('version'), on: () => hasFile() && hasEdits() && outputDuration() >= 0.05 },
      { label: 'Orijinalin üstüne kaydet', keys: 'Ctrl Alt S', run: () => doExport(true), on: () => hasFile() && !state.noOverwrite && hasEdits() && outputDuration() >= 0.05 },
      { label: 'Farklı kaydet…', keys: 'Ctrl Shift S', run: () => doExport(false), on: () => hasFile() && outputDuration() >= 0.05 },
      { label: 'Panoya kopyala', keys: 'Ctrl Shift C', run: copyToClipboard, on: () => hasFile() && outputDuration() >= 0.05 && estimateSize() <= CLIP_MAX },
      { video: true, label: 'Bu kareyi PNG olarak kaydet…', run: saveFrame, on: hasFile },
      '-',
      { label: 'Klasörde göster', run: () => api.showInFolder(state.file), on: hasFile },
      { label: 'Videoyu kapat', photoLabel: 'Fotoğrafı kapat', keys: 'Ctrl W', run: closeFile, on: hasFile },
      '-',
      { label: 'Çıkış', keys: 'Alt F4', run: () => api.quit() }
    ] },
    { label: 'Düzen', items: [
      { label: 'Geri al', keys: 'Ctrl Z', run: undo, on: () => hasFile() && canUndo() },
      { label: 'Yinele', keys: 'Ctrl Y', run: redo, on: () => hasFile() && canRedo() },
      '-',
      { video: true, label: 'Parçanın başını buraya al', keys: 'I', run: () => setIn(), on: hasFile },
      { video: true, label: 'Parçanın sonunu buraya al', keys: 'O', run: () => setOut(), on: hasFile },
      { video: true, label: 'Kesimleri sıfırla', run: () => { state.segs = [[0, state.duration]]; renderAll(); }, on: () => hasFile() && !(state.segs.length === 1 && state.segs[0][0] === 0 && state.segs[0][1] === state.duration) },
      '-',
      { video: true, label: 'Hızlı ve kayıpsız kaydet', check: () => effectiveQuality() === 'fast', on: () => hasFile() && !el.optFast.disabled,
        hint: 'Yeniden kodlamaz; kesim birkaç kare kayabilir. Kırpma, çözünürlük, kalite ya da çizim varken kullanılamaz',
        run: () => { el.optFast.checked = !el.optFast.checked; el.optFast.dispatchEvent(new Event('change')); } },
      '-',
      { label: 'Görsel ekle…', run: pickImage, on: hasFile },
      { label: 'Yazı ekle', run: addText, on: hasFile },
      { label: 'Yapıştır', keys: 'Ctrl V', run: () => paste(), on: () => !state.exporting },
      { label: 'Kırpmayı sıfırla', run: resetCrop, on: () => hasFile() && !!state.crop },
      { label: 'Çizimleri temizle', run: () => { clearAnnos(); annosChanged(); }, on: () => hasFile() && state.annos.length > 0 }
    ] },
    { label: 'Görünüm', items: [
      { label: 'Yakınlaştır', keys: 'Ctrl +', run: () => api.zoomStep(1) },
      { label: 'Uzaklaştır', keys: 'Ctrl −', run: () => api.zoomStep(-1) },
      { label: 'Gerçek boyut', keys: 'Ctrl 0', run: () => api.zoomStep(0) },
      '-',
      { label: 'Koyu tema', check: () => theme === 'dark', run: toggleTheme },
      { label: 'Tema renkleri…', run: showColors, hint: 'Vurgu rengi ve zemin tonu' },
      ...(api.isWindows ? [{ label: 'Saydam pencere', check: () => micaOn && micaSupported, on: () => micaSupported, run: toggleMica, hint: "Pencere zemini Windows 11 akrilik bulanıklığıyla yarı saydam olur (yalnız Windows 11)" }] : []),
      { label: 'Yalnız kırpılan alanı göster', check: () => !!state.cropView, on: () => hasFile() && !!state.crop, run: toggleCropView, hint: 'Kırpılan kısım pencereyi doldurur' },
      '-',
      { video: true, label: 'Sonucu önizle', keys: 'P', run: previewResult, on: hasFile },
      ...(api.isWindows ? ['-', { label: 'Klasik sağ tık menüsü', check: () => classicMenu, run: toggleClassicMenu }] : [])
    ] },
    { label: 'Sağ tık menüsü', items: [
      { label: 'Orijinalin üstüne kaydet', check: () => !shrinkCopy(), run: () => setShrinkCopy(false), hint: "Eski dosya Geri Dönüşüm Kutusu'na gider" },
      { label: 'Kopyasını oluştur', check: shrinkCopy, run: () => setShrinkCopy(true), hint: 'Aynı klasöre yeni dosya kaydedilir, orijinal değişmez' }
    ] },
    { label: 'Yardım', items: [
      { label: 'Klavye kısayolları', run: showKeys },
      { label: 'Güncellemeleri denetle', run: () => checkUpdate(true) },
      { label: 'Deneme sürümlerini al', check: () => previewChannel, run: togglePreview,
        hint: 'Yayınlanmamış en son değişiklikler de güncelleme olarak gelir. Kararsız olabilir' },
      { label: 'GitHub sayfası', run: () => api.openUrl('https://github.com/dumanworld/kesit') },
      '-',
      { label: 'Kesit hakkında', run: showAbout }
    ] }
  ];
  const CHEVRON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5L8 6l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function buildAppMenu() {
    const root = el.appMenu;
    root.replaceChildren();
    for (const group of MENU) {
      const g = document.createElement('div');
      g.className = 'am-group';
      const parent = document.createElement('button');
      parent.type = 'button'; parent.className = 'mitem am-parent';
      parent.setAttribute('role', 'menuitem'); parent.setAttribute('aria-haspopup', 'menu'); parent.setAttribute('aria-expanded', 'false');
      parent.innerHTML = CHEVRON;
      parent.prepend(group.label);
      const sub = document.createElement('div');
      sub.className = 'appmenu am-sub'; sub.setAttribute('role', 'menu'); sub.setAttribute('aria-label', group.label); sub.hidden = true;
      for (const it of group.items) {
        if (it === '-') { const sep = document.createElement('div'); sep.className = 'msep'; sep.setAttribute('role', 'separator'); sub.append(sep); continue; }
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'mitem'; b.setAttribute('role', it.check ? 'menuitemcheckbox' : 'menuitem');
        b.textContent = it.label;
        if (it.check) b.title = it.hint || "Windows 11'de videoya ilk sağ tıklamada \"Kesit ile düzenle\" görünsün. Tüm sağ tık menüleri Windows 10'daki gibi açılır";
        if (it.keys) { const k = document.createElement('span'); k.className = 'am-keys'; k.textContent = it.keys; b.append(k); }
        b.addEventListener('click', () => { closeAppMenu(false); it.run(); });
        b._item = it;
        sub.append(b);
      }
      parent.addEventListener('click', () => openSub(g, true));
      parent.addEventListener('pointerenter', () => openSub(g, false));
      g.append(parent, sub);
      root.append(g);
    }
  }
  function openSub(g, focusFirst) {
    for (const other of el.appMenu.querySelectorAll('.am-group')) {
      const on = other === g;
      other.querySelector('.am-sub').hidden = !on;
      other.querySelector('.am-parent').setAttribute('aria-expanded', String(on));
    }
    const sub = g.querySelector('.am-sub');
    sub.querySelectorAll('.mitem').forEach((b) => {
      b.disabled = !!(b._item.on && !b._item.on());
      b.hidden = !!b._item.video && isPhoto();
      b.firstChild.textContent = (isPhoto() && b._item.photoLabel) || b._item.label;
      if (b._item.check) b.setAttribute('aria-checked', String(!!b._item.check()));
    });
    // Gizlenen öğelerin arkasında art arda ya da sonda ayraç kalmasın
    let sep = null, any = false;
    for (const n of sub.children) {
      if (n.classList.contains('msep')) { n.hidden = true; if (any) sep = n; } else if (!n.hidden) { if (sep) sep.hidden = false; sep = null; any = true; }
    }
    if (focusFirst) { const f = sub.querySelector('.mitem:not(:disabled):not([hidden])'); if (f) f.focus(); }
  }
  function closeSubs() {
    el.appMenu.querySelectorAll('.am-sub').forEach((x) => { x.hidden = true; });
    el.appMenu.querySelectorAll('.am-parent').forEach((x) => x.setAttribute('aria-expanded', 'false'));
  }
  function openAppMenu(focusFirst) {
    if (asking || updating || state.exporting || !$('infoModal').hidden) return;
    closeMenu(false);
    if (!el.appMenu.childElementCount) buildAppMenu();
    closeSubs();
    el.appMenu.hidden = false;
    el.btnAppMenu.setAttribute('aria-expanded', 'true');
    if (focusFirst) el.appMenu.querySelector('.am-parent').focus();
  }
  function closeAppMenu(returnFocus) {
    if (el.appMenu.hidden) return;
    closeSubs();
    el.appMenu.hidden = true;
    el.btnAppMenu.setAttribute('aria-expanded', 'false');
    if (returnFocus) el.btnAppMenu.focus(); else if (el.appMenu.contains(document.activeElement)) document.activeElement.blur();
  }
  el.btnAppMenu.addEventListener('click', (e) => {
    if (el.appMenu.hidden) openAppMenu(e.detail === 0); else closeAppMenu(e.detail === 0);
    if (e.detail > 0) el.btnAppMenu.blur();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!el.appMenu.hidden && !e.target.closest('.appmenu-wrap')) closeAppMenu(false);
  });
  el.appMenu.addEventListener('keydown', (e) => {
    const cur = document.activeElement;
    const inSub = cur && cur.closest('.am-sub');
    const list = [...(inSub ? inSub : el.appMenu).querySelectorAll(inSub ? '.mitem:not(:disabled):not([hidden])' : '.am-parent')];
    const i = list.indexOf(cur);
    const move = (d) => { const n = list[(i + d + list.length) % list.length]; if (n) n.focus(); };
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Home') { e.preventDefault(); list[0] && list[0].focus(); }
    else if (e.key === 'End') { e.preventDefault(); list[list.length - 1] && list[list.length - 1].focus(); }
    else if (e.key === 'ArrowRight' && !inSub && cur.classList.contains('am-parent')) { e.preventDefault(); openSub(cur.parentElement, true); }
    else if ((e.key === 'ArrowLeft' || e.key === 'Escape') && inSub) {
      e.preventDefault(); e.stopPropagation();
      const g = inSub.parentElement; closeSubs(); g.querySelector('.am-parent').focus();
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAppMenu(true); }
    else if (e.key === 'Tab') { closeAppMenu(false); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.altKey) {
      // Harfle atla: "D" Dosya / Düzen arasında gezer
      const ch = e.key.toLocaleLowerCase('tr');
      const order = [...list.slice(i + 1), ...list.slice(0, i + 1)];
      const hit = order.find((b) => b.textContent.trim().toLocaleLowerCase('tr').startsWith(ch));
      if (hit) { e.preventDefault(); hit.focus(); }
    }
  });
  // Windows alışkanlığı: Alt'a tek başına basıp bırakınca menü açılır
  let altAlone = false;
  document.addEventListener('keydown', (e) => { altAlone = e.key === 'Alt' && !e.repeat ? true : (e.key === 'Alt' && altAlone); }, true);
  document.addEventListener('keyup', (e) => {
    if (e.key !== 'Alt' || !altAlone) return;
    altAlone = false;
    e.preventDefault();
    if (el.appMenu.hidden) openAppMenu(true); else closeAppMenu(true);
  });
  window.addEventListener('blur', () => { altAlone = false; });
  $('btnCopy').addEventListener('click', (e) => { if (e.detail > 0) e.currentTarget.blur(); copyToClipboard(); });
  el.btnUndo = $('btnUndo'); el.btnRedo = $('btnRedo');
  el.btnUndo.addEventListener('click', (e) => { if (e.detail > 0) e.currentTarget.blur(); undo(); });
  el.btnRedo.addEventListener('click', (e) => { if (e.detail > 0) e.currentTarget.blur(); redo(); });

  // ---------- Güncelleme ----------
  let updating = false;
  let previewChannel = false;
  api.getPreview().then((on) => { previewChannel = on; }).catch(() => {});
  async function togglePreview() {
    previewChannel = !previewChannel;
    await api.setPreview(previewChannel);
    if (previewChannel) checkUpdate(true);
    else toast('Deneme sürümleri kapatıldı. Bir sonraki kararlı sürüm normal güncelleme olarak gelir');
  }
  async function checkUpdate(manual) {
    let u = null;
    try { u = await api.checkUpdate(); }
    catch (e) { if (manual) toast(`Güncelleme denetlenemedi. İnternet bağlantını kontrol et. (${String(e).slice(0, 120)})`, 'error'); return; }
    if (!u && manual) { toast(`Kesit güncel (sürüm ${await api.appVersion().catch(() => '?')})`); return; }
    if (!u || updating) return;
    toast(`Kesit ${u.version} hazır`, 'ok', [
      { label: 'Güncelle', primary: true, fn: installUpdate },
      { label: 'Sonra', fn: () => hideToast('closed') }
    ], 30000);
  }
  async function installUpdate() {
    hideToast('update');
    if (updating || !(await confirmLeave())) return;
    updating = true;
    await api.commitSave().catch(() => {});
    cancelPreview();
    v.pause();
    $('exTitle').textContent = 'Güncelleniyor';
    el.exLabel.textContent = 'İndiriliyor';
    el.exBar.style.transform = 'scaleX(0)';
    el.exPct.textContent = '%0';
    el.btnCancel.hidden = true;
    el.exportModal.hidden = false;
    setBackgroundInert(true);
    const r = await api.installUpdate((p) => {
      const n = Math.round(clamp(p, 0, 1) * 100);
      el.exBar.style.transform = `scaleX(${n / 100})`;
      el.exPct.textContent = `%${n}`;
      if (n >= 100) el.exLabel.textContent = 'Kuruluyor, Kesit yeniden açılacak';
    });
    // Windows'ta kurulum başlayınca uygulama kapanır; buraya yalnızca hata olursa gelinir.
    updating = false;
    el.exportModal.hidden = true;
    el.btnCancel.hidden = false;
    setBackgroundInert(false);
    if (!r.ok) toast(`Güncellenemedi. ${r.error}`, 'error');
  }
  setTimeout(() => checkUpdate(false), 4000);

  // Test kancası (yalnızca geliştirme sırasında kullanılır)
  window.__kesit = { state, paste, copyToClipboard, estimateSize, addText, openFile, requestOpen, addImageFile, dropImage, photoOut, hasUnsaved, closeFile, openAppMenu, setIn, setOut, seekTo, setRatio };
})();
