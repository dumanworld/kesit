// Windows'ta konsol penceresi açılmasın. Deneme sürümünde (tauri dev) de: sağ tıkla küçültürken
// Gezgin'in başlattığı exe bir an siyah konsol penceresi gösteriyordu.
#![cfg_attr(windows, windows_subsystem = "windows")]

fn main() {
    // Deneme sürümü günlükleri: terminalden başlatıldıysa (npm run dev) çıktı o terminale gitsin.
    #[cfg(all(windows, debug_assertions))]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn AttachConsole(pid: u32) -> i32;
        }
        unsafe {
            AttachConsole(u32::MAX); // ATTACH_PARENT_PROCESS; Gezgin'den açılınca konsol yok, bir şey olmaz
        }
    }
    kesit_lib::run()
}
