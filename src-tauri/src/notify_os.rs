//! 背景視窗的原生系統通知（agent 等待確認時提醒使用者切回 Argus）。
//!
//! macOS 打包版走 `UNUserNotificationCenter`，通知才會帶 Argus 自己的圖示，點了會切回 Argus 並跳到發通知的分頁；
//! 沒有 bundle 的開發版不能用這個 API，退回 `/usr/bin/osascript`（以 `argv` 傳遞文字，不拼進腳本
//! 字串，無注入風險）。Windows 由前端透過 Tauri 的工作列閃爍與標題未處理數提醒。

const MAX_TITLE_CHARS: usize = 100;
const MAX_BODY_CHARS: usize = 240;

/// 使用者點了通知時送給前端的事件，內容是分頁 ID。
#[cfg(target_os = "macos")]
const CLICKED_EVENT: &str = "notification-clicked";

/// 去掉換行與控制字元並裁短，避免異常文字傳給系統通知。
pub fn sanitize(text: &str, max_chars: usize) -> String {
    let cleaned: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let trimmed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if trimmed.chars().count() <= max_chars {
        trimmed
    } else {
        let cut: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
        format!("{cut}…")
    }
}

#[cfg(target_os = "macos")]
fn dispatch(title: String, body: String, tab_id: String) {
    // 丟到背景執行緒，系統偶發慢回應也不會卡住前端 IPC
    std::thread::spawn(move || {
        if native::available() {
            native::send(&title, &body, &tab_id);
            return;
        }
        let _ = std::process::Command::new("/usr/bin/osascript")
            .args([
                "-e",
                "on run argv",
                "-e",
                "display notification (item 1 of argv) with title (item 2 of argv)",
                "-e",
                "end run",
                "--",
                &body,
                &title,
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    });
}

#[cfg(target_os = "macos")]
mod native {
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{AnyThread, DefinedClass, define_class, msg_send};
    use objc2_foundation::{NSBundle, NSError, NSString, NSUUID};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest,
        UNNotificationResponse, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use tauri::{AppHandle, Emitter, Manager};

    define_class!(
        // SAFETY: NSObject 沒有子類別限制，這個類別也沒有實作 Drop
        #[unsafe(super(NSObject))]
        #[name = "ArgusNotificationDelegate"]
        #[ivars = AppHandle]
        struct ClickDelegate;

        unsafe impl NSObjectProtocol for ClickDelegate {}

        unsafe impl UNUserNotificationCenterDelegate for ClickDelegate {
            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                completion: &block2::DynBlock<dyn Fn()>,
            ) {
                let identifier = response.notification().request().identifier().to_string();
                let app = self.ivars();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                if let Some(tab_id) = super::tab_of(&identifier) {
                    let _ = app.emit(super::CLICKED_EVENT, tab_id);
                }
                completion.call(());
            }
        }
    );

    /// 登記點擊處理；要在 App 啟動完成前呼叫。
    pub fn listen_for_clicks(app: AppHandle) {
        if !available() {
            return;
        }
        let this = ClickDelegate::alloc().set_ivars(app);
        // SAFETY: NSObject 的 init 沒有額外條件
        let delegate: Retained<ClickDelegate> = unsafe { msg_send![super(this), init] };
        UNUserNotificationCenter::currentNotificationCenter()
            .setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // 通知中心只弱引用 delegate，要留到程式結束
        std::mem::forget(delegate);
    }

    /// 沒有 `.app` bundle 時呼叫 `currentNotificationCenter` 會丟例外讓程式結束，所以先檢查；
    /// macOS 10.13 沒有這個框架（`build.rs` 以弱連結載入），類別會不存在。
    pub fn available() -> bool {
        let bundle = NSBundle::mainBundle();
        bundle.bundleIdentifier().is_some()
            && bundle.bundlePath().to_string().ends_with(".app")
            && AnyClass::get(c"UNUserNotificationCenter").is_some()
    }

    /// 第一次會跳系統授權詢問，之後直接回覆既有設定；使用者不允許就不送，也不改走 osascript。
    pub fn send(title: &str, body: &str, tab_id: &str) {
        let (title, body, tab_id) = (title.to_owned(), body.to_owned(), tab_id.to_owned());
        let on_answer = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
            if granted.as_bool() {
                deliver(&title, &body, &tab_id);
            }
        });
        // 一併要求 Badge：App 登記通知後，Dock 紅點也歸通知設定管
        UNUserNotificationCenter::currentNotificationCenter()
            .requestAuthorizationWithOptions_completionHandler(
                UNAuthorizationOptions::Alert | UNAuthorizationOptions::Badge,
                &on_answer,
            );
    }

    fn deliver(title: &str, body: &str, tab_id: &str) {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&super::request_id(&NSUUID::new().to_string(), tab_id)),
            &content,
            None,
        );
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, None);
    }
}

#[cfg(not(target_os = "macos"))]
fn dispatch(_title: String, _body: String, _tab_id: String) {}

/// 通知的識別碼：前段隨機（同一分頁的通知不互相覆蓋），後段是分頁 ID，點擊時用來找回分頁。
#[cfg(target_os = "macos")]
fn request_id(unique: &str, tab_id: &str) -> String {
    format!("{unique}:{tab_id}")
}

#[cfg(target_os = "macos")]
fn tab_of(request_id: &str) -> Option<&str> {
    request_id
        .split_once(':')
        .map(|(_, tab_id)| tab_id)
        .filter(|tab_id| !tab_id.is_empty())
}

#[cfg(target_os = "macos")]
pub fn listen_for_clicks(app: tauri::AppHandle) {
    native::listen_for_clicks(app);
}

#[tauri::command]
pub fn send_system_notification(title: String, body: String, tab_id: String) {
    let title = sanitize(&title, MAX_TITLE_CHARS);
    let body = sanitize(&body, MAX_BODY_CHARS);
    if title.is_empty() || body.is_empty() {
        return;
    }
    dispatch(title, body, tab_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_control_chars_and_truncates() {
        assert_eq!(sanitize("  Argus\n\t\"demo\"  ", 100), "Argus \"demo\"");
        assert_eq!(sanitize("abcdef", 4), "abc…");
        assert_eq!(sanitize("   \n\r\0  ", 20), "");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn request_id_round_trips_the_tab() {
        assert_eq!(tab_of(&request_id("UUID", "tab:1")), Some("tab:1"));
        assert_eq!(tab_of(&request_id("UUID", "")), None);
        assert_eq!(tab_of("UUID"), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn unbundled_binary_does_not_use_notification_center() {
        assert!(!native::available());
    }
}
