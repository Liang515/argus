fn main() {
    // UserNotifications 從 macOS 10.14 才有；弱連結讓 10.13 仍能啟動（執行時再檢查類別是否存在）
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,UserNotifications");
    }
    tauri_build::build()
}
