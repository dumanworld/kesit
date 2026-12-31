// Kesit — Tauri arka ucu.
// Bilerek küçük ve genel tutuldu: ffmpeg çalıştırma (ilerleme, iptal), dosya işlemleri, pencereler,
// Geri Dönüşüm Kutusu, tek örnek ve sağ tık menüsü. Kesim planı gibi asıl mantık ön yüzde (ffcore.js).

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

const VIDEO_EXT: &[&str] = &[
    "mp4", "mov", "m4v", "mkv", "webm", "avi", "mts", "m2ts", "ts", "3gp", "wmv", "flv", "mpg", "mpeg",
];
/// Kesit'in düzenleyebildiği fotoğraflar (src/photo.js FORMAT ile aynı)
const PHOTO_EXT: &[&str] = &["jpg", "jpeg", "jfif", "png", "webp", "bmp", "avif"];

struct AppState {
    jobs: Mutex<HashMap<u32, Arc<Mutex<Child>>>>,
    killed: Mutex<HashSet<u32>>,
    temp_root: PathBuf,
    temp_seq: AtomicU32,
    ffmpeg: PathBuf,
}

/// Windows'ta konsol penceresi açmadan süreç başlatır.
fn hidden_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

fn spawn_err(e: std::io::Error) -> String {
    if e.kind() == std::io::ErrorKind::NotFound {
        "ffmpeg bulunamadı. Uygulama klasöründeki dosyalar eksik olabilir.".into()
    } else {
        e.to_string()
    }
}

fn tail(s: String, max: usize) -> String {
    if s.len() <= max {
        return s;
    }
    let mut start = s.len() - max;
    while !s.is_char_boundary(start) {
        start += 1;
    }
    s[start..].to_string()
}

fn resolve_ffmpeg(app: &AppHandle) -> PathBuf {
    if let Ok(p) = std::env::var("KESIT_FFMPEG") {
        return PathBuf::from(p);
    }
    let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    let mut dirs = Vec::new();
    if let Ok(d) = app.path().resource_dir() {
        dirs.push(d);
    }
    if let Some(d) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
        dirs.push(d);
    }
    for d in dirs {
        let p = d.join(exe);
        if p.is_file() {
            return p;
        }
    }
    PathBuf::from(exe) // PATH üzerinden
}

fn file_from_args(args: &[String]) -> Option<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .find(|a| Path::new(a).is_file())
        .map(|a| std::fs::canonicalize(a).map(|p| simplify(&p)).unwrap_or_else(|_| a.clone()))
}

/// Sağ tık menüsündeki "Kesit ile küçült": `--kucult=40` → Orta kalite (≈%40 küçük).
fn shrink_from_args(args: &[String]) -> Option<u32> {
    args.iter()
        .skip(1)
        .find_map(|a| a.strip_prefix("--kucult="))
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|p| (1..=95).contains(p))
}

/// Sağ tık menüsündeki "Kesit ile uzantısını değiştir": `--uzanti=webp` (yalnız fotoğraf)
fn convert_from_args(args: &[String]) -> Option<String> {
    args.iter()
        .skip(1)
        .find_map(|a| a.strip_prefix("--uzanti="))
        .filter(|f| matches!(*f, "jpg" | "png" | "webp" | "bmp"))
        .map(str::to_string)
}

/// Windows'ta canonicalize'ın eklediği \\?\ önekini kaldırır.
fn simplify(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s)
}

// ---------------- ffmpeg ----------------

#[derive(Serialize)]
struct RunResult {
    code: i32,
    stderr: String,
    killed: bool,
}

/// ffmpeg'i çalıştırır; `-progress pipe:1` çıktısındaki süreyi (mikrosaniye) kanala yollar.
#[tauri::command]
async fn ff_run(
    state: State<'_, AppState>,
    args: Vec<String>,
    job: u32,
    on_progress: Channel<u64>,
) -> Result<RunResult, String> {
    let mut child = hidden_command(&state.ffmpeg)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(spawn_err)?;
    let stdout = child.stdout.take().ok_or("stdout yok")?;
    let stderr = child.stderr.take().ok_or("stderr yok")?;
    let child = Arc::new(Mutex::new(child));
    state.jobs.lock().unwrap().insert(job, child.clone());

    let err_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = BufReader::new(stderr).read_to_end(&mut buf);
        tail(String::from_utf8_lossy(&buf).to_string(), 20000)
    });
    let out_thread = std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let v = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms="));
            if let Some(n) = v.and_then(|v| v.trim().parse::<u64>().ok()) {
                let _ = on_progress.send(n);
            }
        }
    });

    let waiter = child.clone();
    let (code, stderr) = tauri::async_runtime::spawn_blocking(move || {
        let status = loop {
            if let Ok(Some(st)) = waiter.lock().unwrap().try_wait() {
                break st;
            }
            std::thread::sleep(Duration::from_millis(40));
        };
        let _ = out_thread.join();
        let stderr = err_thread.join().unwrap_or_default();
        (status.code().unwrap_or(-1), stderr)
    })
    .await
    .map_err(|e| e.to_string())?;

    state.jobs.lock().unwrap().remove(&job);
    let killed = state.killed.lock().unwrap().remove(&job);
    Ok(RunResult { code, stderr, killed })
}

#[tauri::command]
fn ff_kill(state: State<'_, AppState>, job: u32) {
    let child = state.jobs.lock().unwrap().get(&job).cloned();
    if let Some(c) = child {
        state.killed.lock().unwrap().insert(job);
        let _ = c.lock().unwrap().kill();
    }
}

#[derive(Serialize)]
struct CaptureResult {
    code: i32,
    stdout: String,
    stderr: String,
}

/// ffmpeg'i çalıştırıp çıktısını toplar (bilgi okuma, küçük resimler). `binary` ise stdout base64 döner.
#[tauri::command]
async fn ff_capture(
    state: State<'_, AppState>,
    args: Vec<String>,
    binary: bool,
    timeout_ms: Option<u64>,
) -> Result<CaptureResult, String> {
    let ffmpeg = state.ffmpeg.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut child = hidden_command(&ffmpeg)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(spawn_err)?;
        let mut so = child.stdout.take().ok_or("stdout yok")?;
        let mut se = child.stderr.take().ok_or("stderr yok")?;
        // Çıktı akışları kapanınca (ffmpeg bitince) hemen dönülür; aralıklarla yoklama yapılmaz.
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let tx2 = tx.clone();
        let t1 = std::thread::spawn(move || {
            let mut b = Vec::new();
            let _ = so.read_to_end(&mut b);
            let _ = tx.send(());
            b
        });
        let t2 = std::thread::spawn(move || {
            let mut b = Vec::new();
            let _ = se.read_to_end(&mut b);
            let _ = tx2.send(());
            b
        });
        let deadline = Instant::now() + Duration::from_millis(timeout_ms.unwrap_or(30000));
        let mut closed = 0;
        while closed < 2 {
            let left = deadline.saturating_duration_since(Instant::now());
            match rx.recv_timeout(left) {
                Ok(()) => closed += 1,
                Err(_) => break,
            }
        }
        let status = if closed < 2 {
            let _ = child.kill();
            let _ = child.wait();
            None
        } else {
            Some(child.wait().map_err(|e| e.to_string())?)
        };
        let out = t1.join().unwrap_or_default();
        let err = t2.join().unwrap_or_default();
        Ok(CaptureResult {
            code: status.and_then(|s| s.code()).unwrap_or(-1),
            stdout: if binary {
                base64::engine::general_purpose::STANDARD.encode(&out)
            } else {
                String::from_utf8_lossy(&out).to_string()
            },
            stderr: tail(String::from_utf8_lossy(&err).to_string(), 40000),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------- Dosyalar ----------------

#[derive(Serialize)]
struct Stat {
    size: u64,
    is_file: bool,
    /// Son değişiklik zamanı (ms); önizleme kopyasının hâlâ geçerli olup olmadığını anlamak için.
    modified: u64,
}

#[tauri::command]
fn fs_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[tauri::command]
fn fs_stat(path: String) -> Option<Stat> {
    std::fs::metadata(&path).ok().map(|m| Stat {
        size: m.len(),
        is_file: m.is_file(),
        modified: m
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
    })
}

#[tauri::command]
fn fs_write_base64(path: String, data: String) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
fn fs_write_text(path: String, text: String) -> Result<(), String> {
    std::fs::write(&path, text.as_bytes()).map_err(|e| e.to_string())
}

/// Windows'ta hedef varsa üzerine yazar (MoveFileEx, REPLACE_EXISTING).
#[tauri::command]
fn fs_rename(from: String, to: String) -> Result<(), String> {
    std::fs::rename(&from, &to).map_err(|e| e.to_string())
}

/// Dosyayı olduğu gibi kopyalar (zaten sıkıştırılmış video yeniden kodlanmadan kaydedilirken).
#[tauri::command]
fn fs_copy(from: String, to: String) -> Result<(), String> {
    std::fs::copy(&from, &to).map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn fs_remove(path: String) -> Result<(), String> {
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[tauri::command]
fn fs_remove_dir(path: String) -> Result<(), String> {
    match std::fs::remove_dir_all(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[tauri::command]
fn fs_mkdtemp(state: State<'_, AppState>, prefix: String) -> Result<String, String> {
    let n = state.temp_seq.fetch_add(1, Ordering::SeqCst);
    let p = state.temp_root.join(format!("{prefix}{n}"));
    std::fs::create_dir_all(&p).map_err(|e| e.to_string())?;
    Ok(p.to_string_lossy().to_string())
}

#[tauri::command]
fn temp_root(state: State<'_, AppState>) -> String {
    state.temp_root.to_string_lossy().to_string()
}

#[tauri::command]
fn trash_item(path: String) -> Result<(), String> {
    trash::delete(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_hidden(path: String, hidden: bool) {
    #[cfg(windows)]
    {
        let flag = if hidden { "+h" } else { "-h" };
        let _ = hidden_command("attrib").args([flag, path.as_str()]).status();
    }
    #[cfg(not(windows))]
    let _ = (path, hidden);
}

#[tauri::command]
fn reveal(app: AppHandle, path: String) -> Result<(), String> {
    app.opener().reveal_item_in_dir(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("yalnızca https bağlantıları açılır".into());
    }
    app.opener().open_url(&url, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_path(app: AppHandle, path: String) -> Result<(), String> {
    app.opener().open_path(&path, None::<&str>).map_err(|e| e.to_string())
}

// ---------------- Pano ----------------
// Panoya kopyalanan videolar uygulama kapandıktan sonra da yapıştırılabilsin diye ayrı bir klasörde durur;
// bir günden eski olanlar açılışta silinir.

fn clipboard_root() -> PathBuf {
    std::env::temp_dir().join("kesit-pano")
}

fn clean_clipboard_root() {
    let Ok(rd) = std::fs::read_dir(clipboard_root()) else { return };
    let day = Duration::from_secs(24 * 3600);
    for e in rd.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > day);
        if old {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

/// Panoya kopyalanacak çıktı için yeni bir klasör açar ve dosya yolunu döndürür.
#[tauri::command]
fn clipboard_target(name: String) -> Result<String, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dir = clipboard_root().join(stamp.to_string());
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe: String = name.chars().map(|c| if r#"\/:*?"<>|"#.contains(c) { '_' } else { c }).collect();
    Ok(dir.join(safe).to_string_lossy().to_string())
}

/// Dosyayı panoya "dosya" olarak koyar: Gezgin'e, WhatsApp'a, Discord'a Ctrl+V ile yapıştırılır.
#[tauri::command]
async fn clipboard_copy_file(path: String) -> Result<(), String> {
    if !Path::new(&path).is_file() {
        return Err("Dosya bulunamadı".into());
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let out = hidden_command("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", "Set-Clipboard -LiteralPath $env:KESIT_PANO"])
                .env("KESIT_PANO", &path)
                .stdin(Stdio::null())
                .output()
                .map_err(|e| e.to_string())?;
            if out.status.success() {
                Ok(())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
            }
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        // Geliştirme: Linux'ta yolu bir dosyaya yazar (sınama bunu okur)
        std::fs::write(std::env::temp_dir().join("kesit-pano-son.txt"), &path).map_err(|e| e.to_string())
    }
}

/// Panoya "dosya" olarak kopyalanmış yollar (Gezgin'de Ctrl+C); yoksa boş liste.
#[tauri::command(async)] // pano meşgulse beklerken arayüz donmasın
fn clipboard_files() -> Vec<String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        #[link(name = "user32")]
        extern "system" {
            fn OpenClipboard(hwnd: isize) -> i32;
            fn CloseClipboard() -> i32;
            fn GetClipboardData(format: u32) -> isize;
        }
        #[link(name = "shell32")]
        extern "system" {
            fn DragQueryFileW(hdrop: isize, index: u32, buf: *mut u16, len: u32) -> u32;
        }
        const CF_HDROP: u32 = 15;
        let mut out = Vec::new();
        unsafe {
            // Pano o anda başka bir programda açık olabilir: birkaç kez dener
            let mut tries = 0;
            while OpenClipboard(0) == 0 {
                tries += 1;
                if tries == 10 {
                    return out;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            let h = GetClipboardData(CF_HDROP);
            if h != 0 {
                for i in 0..DragQueryFileW(h, u32::MAX, std::ptr::null_mut(), 0) {
                    let n = DragQueryFileW(h, i, std::ptr::null_mut(), 0);
                    let mut buf = vec![0u16; n as usize + 1];
                    let n = DragQueryFileW(h, i, buf.as_mut_ptr(), n + 1) as usize;
                    out.push(std::ffi::OsString::from_wide(&buf[..n]).to_string_lossy().to_string());
                }
            }
            CloseClipboard();
        }
        out
    }
    #[cfg(not(windows))]
    {
        // Geliştirme: clipboard_copy_file'ın yazdığı dosya
        std::fs::read_to_string(std::env::temp_dir().join("kesit-pano-son.txt")).map(|p| vec![p]).unwrap_or_default()
    }
}

/// Pano klasöründeki dosyalar bir gün sonra silinir; onlardan üretilenler Resimler ya da Videolar'a kaydedilir.
/// Başka bir yerdeki dosya için None (kendi klasörüne kaydedilir).
#[tauri::command]
fn clipboard_save_dir(app: AppHandle, path: String) -> Option<String> {
    let p = Path::new(&path);
    if !p.starts_with(clipboard_root()) {
        return None;
    }
    let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let dir = if PHOTO_EXT.contains(&ext.as_str()) { app.path().picture_dir() } else { app.path().video_dir() };
    let dir = dir.or_else(|_| app.path().home_dir()).ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.to_string_lossy().to_string())
}

// ---------------- Pencereler ----------------

#[derive(Serialize, Clone)]
struct PendingFile {
    path: String,
    percent: Option<u32>,
    format: Option<String>,
}
static PENDING: Mutex<Vec<PendingFile>> = Mutex::new(Vec::new());
/// Sağ tık "Kesit ile küçült" ile gelen dosyalar: ana pencere açılmaz, küçük ilerleme çubuğu işler.
static SHRINK: Mutex<Vec<PendingFile>> = Mutex::new(Vec::new());

/// Açılış ve sonradan gelen dosyalar (ikinci örnekten). Arayüz açılışta ve "pending-files" olayında çağırır.
#[tauri::command]
fn take_pending() -> Vec<PendingFile> {
    std::mem::take(&mut *PENDING.lock().unwrap())
}

#[tauri::command]
fn take_shrink() -> Vec<PendingFile> {
    std::mem::take(&mut *SHRINK.lock().unwrap())
}

/// Küçültme çubuğu işini bitirince çağırır: sırada yeni dosya yoksa pencereyi kapatır (true).
/// Kilit altında bakıldığı için kapanırken gelen bir dosya kaybolmaz.
#[tauri::command]
fn shrink_done(window: tauri::WebviewWindow) -> bool {
    let q = SHRINK.lock().unwrap();
    if !q.is_empty() {
        return false;
    }
    let _ = window.destroy();
    true
}

/// Ana pencereyi açar (sağ tıkla küçültürken hiç açılmamış olabilir) ve öne getirir.
fn open_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.set_focus();
        return;
    }
    if let Some(cfg) = app.config().app.windows.iter().find(|w| w.label == "main") {
        if let Ok(b) = tauri::WebviewWindowBuilder::from_config(app, cfg) {
            let _ = b.build();
        }
    }
}

/// Sağ tıkla küçültmenin ilerleme çubuğu: ekranın sağ altında küçük bir pencere.
/// Odağı almaz (focused + focusable false: Windows'ta SW_SHOWNOACTIVATE ve WS_EX_NOACTIVATE),
/// görev çubuğunda görünmez, iş bitince kendini kapatır.
fn open_shrink_bar(app: &AppHandle) {
    if app.get_webview_window("kucult").is_some() {
        let _ = app.emit_to("kucult", "shrink-files", ());
        return;
    }
    let (w, h) = (360.0, 96.0);
    let mut b = tauri::WebviewWindowBuilder::new(app, "kucult", tauri::WebviewUrl::App("kucult.html".into()))
        .title("Kesit ile küçült")
        .inner_size(w, h)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .shadow(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false);
    if let Ok(Some(m)) = app.primary_monitor() {
        let s = m.scale_factor();
        let wa = m.work_area();
        let x = (wa.position.x as f64 + wa.size.width as f64) / s - w - 12.0;
        let y = (wa.position.y as f64 + wa.size.height as f64) / s - h - 12.0;
        b = b.position(x, y);
    }
    let _ = b.build();
}

/// Gezgin'den gelen dosyayı uygun kuyruğa koyar: küçült ya da uzantı değiştir → çubuk, değilse → ana pencere.
fn queue_from_args(args: &[String]) -> Option<bool> {
    let f = file_from_args(args)?;
    let (percent, format) = (shrink_from_args(args), convert_from_args(args));
    let quiet = percent.is_some() || format.is_some();
    let queue = if quiet { &SHRINK } else { &PENDING };
    queue.lock().unwrap().push(PendingFile { path: f, percent, format });
    Some(quiet)
}

#[tauri::command]
async fn pick_video(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut d = app
            .dialog()
            .file()
            .set_title("Dosya aç")
            .add_filter("Video ve fotoğraflar", &[VIDEO_EXT, PHOTO_EXT].concat())
            .add_filter("Videolar", VIDEO_EXT)
            .add_filter("Fotoğraflar", PHOTO_EXT)
            .add_filter("Tüm dosyalar", &["*"]);
        if let Some(w) = app.get_webview_window("main") {
            d = d.set_parent(&w);
        }
        d.blocking_pick_file()
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn pick_image(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut d = app
            .dialog()
            .file()
            .set_title("Görsel ekle")
            .add_filter("Görseller", &["png", "jpg", "jpeg", "webp", "gif", "bmp"]);
        if let Some(w) = app.get_webview_window("main") {
            d = d.set_parent(&w);
        }
        d.blocking_pick_file()
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn pick_save(app: AppHandle, title: String, default_path: String, filter_name: String, ext: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&default_path);
        let ext = ext.trim_start_matches('.').to_string();
        let mut d = app.dialog().file().set_title(&title).add_filter(&filter_name, &[ext.as_str()]);
        if let Some(dir) = p.parent() {
            d = d.set_directory(dir);
        }
        if let Some(name) = p.file_name() {
            d = d.set_file_name(name.to_string_lossy());
        }
        if let Some(w) = app.get_webview_window("main") {
            d = d.set_parent(&w);
        }
        d.blocking_save_file()
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

// ---------------- Ayarlar ----------------

fn settings_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("kesit"))
        .join("ayarlar.json")
}

#[tauri::command]
fn get_settings(app: AppHandle) -> serde_json::Value {
    std::fs::read_to_string(settings_path(&app))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

#[tauri::command]
fn set_settings(app: AppHandle, value: serde_json::Value) -> Result<(), String> {
    let p = settings_path(&app);
    if let Some(d) = p.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    std::fs::write(p, value.to_string()).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_zoom(window: tauri::WebviewWindow, zoom: f64) -> Result<(), String> {
    window.set_zoom(zoom).map_err(|e| e.to_string())
}

// ---------------- Başlık çubuğu (Windows 11) ----------------
// Pencerenin Windows başlık çubuğunu uygulamanın temasına uydurur: zemin, yazı ve düğmeler aynı renkte olur.
// Windows 10'da renk ayarı yok sayılır, yalnızca koyu/açık seçimi uygulanır.

#[cfg(windows)]
#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(hwnd: isize, attr: u32, value: *const std::ffi::c_void, size: u32) -> i32;
}

// Windows sürüm numarası (Acrylic sistem arka planı Windows 11 22H2 ve sonrası, derleme 22523+)
#[cfg(windows)]
fn windows_build() -> u32 {
    #[repr(C)]
    struct OsVersionInfo { size: u32, major: u32, minor: u32, build: u32, platform: u32, csd: [u16; 128] }
    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(info: *mut OsVersionInfo) -> i32;
    }
    let mut info = OsVersionInfo { size: std::mem::size_of::<OsVersionInfo>() as u32, major: 0, minor: 0, build: 0, platform: 0, csd: [0; 128] };
    if unsafe { RtlGetVersion(&mut info) } == 0 && info.major >= 10 { info.build } else { 0 }
}

// Başlık çubuğunu temaya boyar. mica (saydamlık) açıksa pencerenin arkasına Windows 11'in Acrylic zeminini koyar
// (başlık çubuğu da saydam kalsın diye renk verilmez). Dönen değer: bu Windows Acrylic'i destekliyor mu.
#[tauri::command]
fn set_titlebar(window: tauri::WebviewWindow, dark: bool, caption: u32, text: u32, mica: Option<bool>) -> Result<bool, String> {
    #[cfg(windows)]
    {
        const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
        const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
        const DWMWA_CAPTION_COLOR: u32 = 35;
        const DWMWA_TEXT_COLOR: u32 = 36;
        const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
        const DWMWA_COLOR_DEFAULT: u32 = 0xFFFF_FFFF;
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let build = windows_build();
        let supported = build >= 22523;
        let on = supported && mica.unwrap_or(false);
        let dark_flag: i32 = if dark { 1 } else { 0 };
        let (caption, text) = if on { (DWMWA_COLOR_DEFAULT, DWMWA_COLOR_DEFAULT) } else { (caption, text) };
        unsafe {
            DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark_flag as *const i32 as *const _, 4);
            if build >= 22000 {
                let round: i32 = 2; // DWMWCP_ROUND
                DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, &round as *const i32 as *const _, 4);
            }
            if supported {
                let kind: i32 = if on { 3 } else { 1 }; // 3 = Acrylic (DWMSBT_TRANSIENTWINDOW), 1 = yok
                DwmSetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, &kind as *const i32 as *const _, 4);
            }
            DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR, &caption as *const u32 as *const _, 4);
            DwmSetWindowAttribute(hwnd, DWMWA_TEXT_COLOR, &text as *const u32 as *const _, 4);
        }
        Ok(supported)
    }
    #[cfg(not(windows))]
    {
        let _ = (window, dark, caption, text, mica);
        Ok(false)
    }
}

// ---------------- Güncelleme ----------------
// GitHub'daki son sürümün latest.json dosyasına bakar; imzası doğrulanan kurulumu indirip çalıştırır.

const PREVIEW_ENDPOINT: &str = "https://github.com/dumanworld/kesit/releases/download/onizleme/latest.json";

#[derive(Default)]
struct PendingUpdate(Mutex<Option<tauri_plugin_updater::Update>>);

#[derive(Serialize)]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

#[tauri::command]
async fn update_check(app: AppHandle, pending: State<'_, PendingUpdate>, preview: Option<bool>) -> Result<Option<UpdateInfo>, String> {
    if cfg!(debug_assertions) || std::env::var_os("KESIT_GUNCELLEME_YOK").is_some() {
        return Ok(None);
    }
    // Deneme sürümleri: main dalına her gönderimde derlenen "onizleme" sürümü. Yoksa kararlı sürüme bakılır.
    let mut update = None;
    if preview.unwrap_or(false) {
        let url = tauri::Url::parse(PREVIEW_ENDPOINT).map_err(|e| e.to_string())?;
        update = app
            .updater_builder()
            .endpoints(vec![url])
            .map_err(|e| e.to_string())?
            .build()
            .map_err(|e| e.to_string())?
            .check()
            .await
            .map_err(|e| e.to_string())?;
    }
    if update.is_none() {
        update = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    }
    let info = update.as_ref().map(|u| UpdateInfo { version: u.version.clone(), notes: u.body.clone() });
    *pending.0.lock().unwrap() = update;
    Ok(info)
}

#[tauri::command]
async fn update_install(pending: State<'_, PendingUpdate>, on_progress: Channel<f64>) -> Result<(), String> {
    let update = pending.0.lock().unwrap().take().ok_or("Güncelleme bilgisi bulunamadı")?;
    let mut got: u64 = 0;
    update
        .download_and_install(
            |chunk, total| {
                got += chunk as u64;
                if let Some(t) = total.filter(|t| *t > 0) {
                    let _ = on_progress.send(got as f64 / t as f64);
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())
}

// ---------------- Sağ tık menüsü (Windows) ----------------

#[cfg(windows)]
fn menu_key(ext: &str) -> String {
    format!(r"HKEY_CURRENT_USER\Software\Classes\SystemFileAssociations\.{ext}\shell\Kesit")
}

#[cfg(windows)]
/// Kaydetme panelindeki kalite aşamalarıyla aynı: (yaklaşık küçülme yüzdesi, menü yazısı)
const SHRINK_STEPS: [(u32, &str); 4] = [(20, "Yüksek kalite (≈%20 küçük)"), (40, "Orta kalite (≈%40 küçük)"), (60, "Düşük kalite (≈%60 küçük)"), (80, "Çok düşük kalite (≈%80 küçük)")];

#[cfg(windows)]
fn shrink_key(ext: &str) -> String {
    format!(r"HKEY_CURRENT_USER\Software\Classes\SystemFileAssociations\.{ext}\shell\KesitKucult")
}

#[cfg(windows)]
fn convert_key(ext: &str) -> String {
    format!(r"HKEY_CURRENT_USER\Software\Classes\SystemFileAssociations\.{ext}\shell\KesitUzanti")
}

#[cfg(windows)]
const APP_ICON_ICO: &[u8] = include_bytes!("../icons/icon.ico");

#[cfg(windows)]
fn icon_hash(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// Uygulama ikonunu içeriğine göre adlandırılmış bir `.ico` dosyasına yazar.
/// Windows Gezgini simge önbelleğini dosya yoluna göre tuttuğu için `Kesit.exe,0`
/// yerine bu dosya kullanıldığında sağ tık menüsü yeni ikonu anında gösterir.
#[cfg(windows)]
fn ensure_versioned_icon(data_dir: &Path) -> Option<(PathBuf, bool)> {
    let name = format!("icon-{:016x}.ico", icon_hash(APP_ICON_ICO));
    let target = data_dir.join(&name);
    if std::fs::metadata(&target).map(|m| m.len() == APP_ICON_ICO.len() as u64).unwrap_or(false) {
        return Some((target, false));
    }
    std::fs::create_dir_all(data_dir).ok()?;
    if let Ok(entries) = std::fs::read_dir(data_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name();
            let s = fname.to_string_lossy();
            if s.starts_with("icon-") && s.ends_with(".ico") && s != name {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    std::fs::write(&target, APP_ICON_ICO).ok()?;
    Some((target, true))
}

#[cfg(windows)]
fn notify_shell_item_updated(path: &Path) {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "shell32")]
    extern "system" {
        fn SHChangeNotify(w_event_id: i32, u_flags: u32, dw_item1: *const u16, dw_item2: *const u16);
    }
    const SHCNE_UPDATEITEM: i32 = 0x0000_2000;
    const SHCNF_PATHW: u32 = 0x0005;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    unsafe {
        SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW, wide.as_ptr(), std::ptr::null());
    }
}

#[cfg(windows)]
fn notify_shell_assoc_changed() {
    #[link(name = "shell32")]
    extern "system" {
        fn SHChangeNotify(w_event_id: i32, u_flags: u32, dw_item1: *const u16, dw_item2: *const u16);
    }
    const SHCNE_ASSOCCHANGED: i32 = 0x0800_0000;
    const SHCNF_IDLIST: u32 = 0x0000;
    unsafe {
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, std::ptr::null(), std::ptr::null());
    }
}

/// İkon güncellendiğinde görev çubuğu, Başlat menüsü ve masaüstü kısayollarını yeni ikona yönlendirip
/// Windows simge önbelleğini yeniler.
#[cfg(windows)]
fn refresh_shell_icons(exe_path: &Path, ico_path: Option<&Path>) {
    let mut shortcuts = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let appdata = PathBuf::from(appdata);
        for rel in [
            r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Kesit.lnk",
            r"Microsoft\Windows\Start Menu\Programs\Kesit.lnk",
            r"Microsoft\Windows\Start Menu\Programs\Kesit\Kesit.lnk",
        ] {
            let p = appdata.join(rel);
            if p.exists() {
                shortcuts.push(p);
            }
        }
    }
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let p = PathBuf::from(profile).join(r"Desktop\Kesit.lnk");
        if p.exists() {
            shortcuts.push(p);
        }
    }
    if let Some(ico) = ico_path {
        if !shortcuts.is_empty() {
            let lnks = shortcuts.iter().map(|p| simplify(p)).collect::<Vec<_>>().join("\n");
            let ps = r#"$ws = New-Object -ComObject WScript.Shell
foreach ($p in ($env:KESIT_LNKS -split "`n")) {
  if ($p -and (Test-Path -LiteralPath $p)) {
    $s = $ws.CreateShortcut($p)
    if ($s.TargetPath -ieq $env:KESIT_EXE) {
      $s.IconLocation = "$env:KESIT_ICO,0"
      $s.Save()
    }
  }
}"#;
            let _ = hidden_command("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-Command", ps])
                .env("KESIT_EXE", simplify(exe_path))
                .env("KESIT_ICO", simplify(ico))
                .env("KESIT_LNKS", lnks)
                .stdin(Stdio::null())
                .status();
        }
    }
    notify_shell_item_updated(exe_path);
    for p in &shortcuts {
        notify_shell_item_updated(p);
    }
    notify_shell_assoc_changed();
    let _ = hidden_command("ie4uinit.exe").arg("-show").status();
}

/// Video ve fotoğraflara sağ tıklayınca "Kesit ile düzenle". Yönetici izni gerektirmez (HKCU).
#[cfg(windows)]
fn register_context_menu(temp_root: &Path, data_dir: Option<&Path>) {
    let Ok(exe_path) = std::env::current_exe() else { return };
    let exe = simplify(&exe_path);
    let (ico_path, icon_changed) = match data_dir.and_then(ensure_versioned_icon) {
        Some((p, changed)) => (Some(p), changed),
        None => (None, false),
    };
    let icon_val = ico_path
        .as_deref()
        .map(simplify)
        .unwrap_or_else(|| format!("{exe},0"));
    let esc = |s: &str| s.replace('\\', r"\\").replace('"', "\\\"");
    let mut txt = String::from("Windows Registry Editor Version 5.00\r\n\r\n");
    for ext in VIDEO_EXT.iter().chain(PHOTO_EXT) {
        let key = menu_key(ext);
        txt += &format!("[{key}]\r\n@=\"Kesit ile düzenle\"\r\n\"Icon\"=\"{}\"\r\n\r\n", esc(&icon_val));
        txt += &format!("[{key}\\command]\r\n@=\"{}\"\r\n\r\n", esc(&format!("\"{exe}\" \"%1\"")));
        // "Kesit ile küçült" alt menüsü: dosyayı seçilen kalitede küçültür (üstüne mi, kopya mı: uygulamadaki ayar)
        let sub = shrink_key(ext);
        txt += &format!("[{sub}]\r\n\"MUIVerb\"=\"Kesit ile küçült\"\r\n\"Icon\"=\"{}\"\r\n\"SubCommands\"=\"\"\r\n\r\n", esc(&icon_val));
        for (i, (p, label)) in SHRINK_STEPS.iter().enumerate() {
            txt += &format!("[{sub}\\shell\\{i}]\r\n\"MUIVerb\"=\"{label}\"\r\n\r\n");
            txt += &format!("[{sub}\\shell\\{i}\\command]\r\n@=\"{}\"\r\n\r\n", esc(&format!("\"{exe}\" --kucult={p} \"%1\"")));
        }
        if !PHOTO_EXT.contains(ext) {
            continue;
        }
        // "Kesit ile uzantısını değiştir" alt menüsü: fotoğrafı başka biçime çevirir (kendi biçimi listede yok)
        let conv = convert_key(ext);
        txt += &format!("[{conv}]\r\n\"MUIVerb\"=\"Kesit ile uzantısını değiştir\"\r\n\"Icon\"=\"{}\"\r\n\"SubCommands\"=\"\"\r\n\r\n", esc(&icon_val));
        for (i, (f, label)) in [("jpg", "JPG"), ("png", "PNG"), ("webp", "WebP"), ("bmp", "BMP")].iter().enumerate() {
            if f == ext || (*f == "jpg" && matches!(*ext, "jpeg" | "jfif")) {
                continue;
            }
            txt += &format!("[{conv}\\shell\\{i}]\r\n\"MUIVerb\"=\"{label}\"\r\n\r\n");
            txt += &format!("[{conv}\\shell\\{i}\\command]\r\n@=\"{}\"\r\n\r\n", esc(&format!("\"{exe}\" --uzanti={f} \"%1\"")));
        }
    }
    let file = temp_root.join("sag-tik.reg");
    let mut bytes = vec![0xFF, 0xFE];
    for u in txt.encode_utf16() {
        bytes.extend_from_slice(&u.to_le_bytes());
    }
    if std::fs::write(&file, bytes).is_ok() {
        std::thread::spawn(move || {
            let _ = hidden_command("reg").arg("import").arg(&file).status();
            if icon_changed {
                refresh_shell_icons(&exe_path, ico_path.as_deref());
            }
        });
    }
}

#[cfg(windows)]
fn unregister_context_menu() {
    for ext in VIDEO_EXT.iter().chain(PHOTO_EXT) {
        for k in [menu_key(ext), shrink_key(ext), convert_key(ext)] {
            let key = k.replacen("HKEY_CURRENT_USER", "HKCU", 1);
            let _ = hidden_command("reg").args(["delete", key.as_str(), "/f"]).status();
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let dir = PathBuf::from(local).join("com.dumanworld.kesit");
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let s = entry.file_name().to_string_lossy().to_string();
                if s.starts_with("icon-") && s.ends_with(".ico") {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }
    notify_shell_assoc_changed();
}

// ---------------- Kendi kendini sınama (yalnızca geliştirme) ----------------
// KESIT_SELFTEST=<betik.js> ile debug sürümü betiği sayfaya enjekte eder; betik sonuçları buraya yollar.

#[tauri::command]
fn selftest_report(app: AppHandle, text: String, done: bool) {
    if std::env::var_os("KESIT_SELFTEST").is_none() {
        return;
    }
    println!("{text}");
    if done {
        app.exit(if text.contains("\"fail\":0") { 0 } else { 1 });
    }
}

// ---------------- Windows 11 klasik sağ tık menüsü ----------------
// Bu anahtar varken Gezgin, Windows 10'daki tam menüyü ilk sağ tıkta açar ("Kesit ile düzenle" dahil).
// Yalnızca bu kullanıcıyı etkiler; Kesit'in menüsünden kapatılınca anahtar silinir.

#[cfg(windows)]
const CLASSIC_MENU_KEY: &str = r"HKCU\Software\Classes\CLSID\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}";

#[tauri::command]
fn classic_menu_get() -> bool {
    #[cfg(windows)]
    {
        hidden_command("reg")
            .args(["query", &format!(r"{CLASSIC_MENU_KEY}\InprocServer32")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    false
}

#[tauri::command]
fn classic_menu_set(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let sub = format!(r"{CLASSIC_MENU_KEY}\InprocServer32");
        let res = if on {
            hidden_command("reg").args(["add", sub.as_str(), "/ve", "/t", "REG_SZ", "/d", "", "/f"]).output()
        } else {
            hidden_command("reg").args(["delete", CLASSIC_MENU_KEY, "/f"]).output()
        };
        let out = res.map_err(|e| e.to_string())?;
        if out.status.success() || (!on && !classic_menu_get()) {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        Err("Yalnızca Windows'ta".into())
    }
}

/// Gezgin'i yeniden başlatır; menü değişikliği hemen görünür (açık Gezgin pencereleri kapanır).
#[tauri::command]
fn restart_explorer() -> Result<(), String> {
    #[cfg(windows)]
    {
        let _ = hidden_command("taskkill").args(["/f", "/im", "explorer.exe"]).status();
        std::thread::sleep(Duration::from_millis(800));
        Command::new("explorer.exe").spawn().map(|_| ()).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    Err("Yalnızca Windows'ta".into())
}

// ---------------- Başlangıç ----------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--sag-tik-kaldir") {
        #[cfg(windows)]
        unregister_context_menu();
        return;
    }
    let tmp_root = std::env::temp_dir().join(format!("kesit-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&tmp_root);
    // Yalnızca sağ tıkla küçültmek için açıldıysa ana pencere hiç açılmaz
    let shrink_only = queue_from_args(&args) == Some(true);
    let temp_for_exit = tmp_root.clone();
    std::thread::spawn(clean_clipboard_root);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // Birden çok dosya aynı anda gelebilir (Gezgin'de çoklu seçim); arayüz henüz dinlemiyor olabilir.
            // Kuyruğa yaz, arayüz hazır olunca ya da bu dürtmeyle take_pending / take_shrink ile alır.
            // Pencereler ayrı iş parçacığında açılır (Windows'ta olay döngüsünün içinden açmak kilitlenebilir).
            let shrink = queue_from_args(&argv);
            let app = app.clone();
            std::thread::spawn(move || {
                if shrink == Some(true) {
                    open_shrink_bar(&app); // ana pencereye dokunulmaz, öne de gelmez
                } else {
                    open_main(&app);
                    if shrink.is_some() {
                        let _ = app.emit_to("main", "pending-files", ());
                    }
                }
            });
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(PendingUpdate::default())
        .on_page_load(|webview, payload| {
            if !cfg!(debug_assertions) || webview.label() != "main" || payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            if let Some(script) = std::env::var_os("KESIT_SELFTEST").and_then(|p| std::fs::read_to_string(p).ok()) {
                let _ = webview.eval(&script);
            }
        })
        .setup(move |app| {
            let ffmpeg = resolve_ffmpeg(app.handle());
            // Deneme sürümü (tauri dev) de kaydeder: sağ tık o sürüme gider. Kurulu Kesit açılınca menü yine ona döner.
            #[cfg(windows)]
            {
                let data_dir = app.path().app_local_data_dir().ok();
                register_context_menu(&tmp_root, data_dir.as_deref());
            }
            app.manage(AppState {
                jobs: Mutex::new(HashMap::new()),
                killed: Mutex::new(HashSet::new()),
                temp_root: tmp_root.clone(),
                temp_seq: AtomicU32::new(1),
                ffmpeg,
            });
            if shrink_only {
                open_shrink_bar(app.handle());
            } else {
                open_main(app.handle());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ff_run, ff_kill, ff_capture,
            fs_exists, fs_stat, fs_write_base64, fs_write_text, fs_rename, fs_copy, fs_remove, fs_remove_dir, fs_mkdtemp, temp_root,
            trash_item, set_hidden, reveal, open_path, open_url,
            clipboard_target, clipboard_copy_file, clipboard_files, clipboard_save_dir, classic_menu_get, classic_menu_set, restart_explorer,
            take_pending, take_shrink, shrink_done, pick_video, pick_image, pick_save, update_check, update_install,
            get_settings, set_settings, set_zoom, set_titlebar, selftest_report
        ])
        .build(tauri::generate_context!())
        .expect("Kesit başlatılamadı")
        .run(move |app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app.try_state::<AppState>() {
                    for c in state.jobs.lock().unwrap().values() {
                        let _ = c.lock().unwrap().kill();
                    }
                }
                let _ = std::fs::remove_dir_all(&temp_for_exit);
            }
        });
}
