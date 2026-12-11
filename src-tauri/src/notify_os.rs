//! 背景視窗的原生系統通知（agent 等待確認時提醒使用者切回 Argus）。
//!
//! macOS 經 `/usr/bin/osascript` 以 `argv` 傳遞文字（不拼進腳本字串，無注入風險），
//! 在背景執行緒送出、不阻塞視窗；Windows 由前端透過 Tauri 的工作列閃爍與標題未處理數提醒。

const MAX_TITLE_CHARS: usize = 100;
const MAX_BODY_CHARS: usize = 240;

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
fn dispatch(title: String, body: String) {
    // 丟到背景執行緒，osascript 偶發慢回應也不會卡住前端 IPC
    std::thread::spawn(move || {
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

#[cfg(not(target_os = "macos"))]
fn dispatch(_title: String, _body: String) {}

#[tauri::command]
pub fn send_system_notification(title: String, body: String) {
    let title = sanitize(&title, MAX_TITLE_CHARS);
    let body = sanitize(&body, MAX_BODY_CHARS);
    if title.is_empty() || body.is_empty() {
        return;
    }
    dispatch(title, body);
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
}
