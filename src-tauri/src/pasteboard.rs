//! 剪貼簿裡的檔案路徑。
//!
//! 在 Finder 複製檔案時，剪貼簿同時有檔案 URL 和「檔案圖示」的圖片；WebView 的 paste 事件只給檔名，
//! 拿不到完整路徑，agent 讀剪貼簿圖片又只會拿到圖示。所以貼上時先問這裡有沒有檔案，有就貼完整路徑
//! （和 macOS「終端機」一樣），Claude Code 看到圖片路徑會讀出真正的圖。

/// 系統剪貼簿裡複製的檔案（完整路徑）；沒有檔案時是空的。
#[tauri::command]
pub fn clipboard_file_paths() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        mac::file_paths(&objc2_app_kit::NSPasteboard::generalPasteboard())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Vec::new()
    }
}

/// 測試用：剪貼簿測試和會 fork 子行程的 PTY 測試不能同時跑。
/// AppKit 第一次初始化時會順便初始化系統的 libnotify；這時另一個執行緒剛好 fork，
/// 子行程會繼承「初始化到一半」的狀態，在 `fork` 裡自我中止（SIGKILL，偶發測試失敗的原因）。
/// portable-pty 的 `spawn_command` 會走 fork，所以 PTY 測試在 spawn 時也要拿這把鎖。
#[cfg(all(test, unix))]
pub(crate) fn appkit_fork_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeFileURL};
    use objc2_foundation::NSURL;

    /// 每個剪貼簿項目的檔案 URL 轉成路徑（`file:///.file/id=…` 這類參照 URL 也會換成實際路徑）。
    pub fn file_paths(pasteboard: &NSPasteboard) -> Vec<String> {
        let Some(items) = pasteboard.pasteboardItems() else {
            return Vec::new();
        };
        items
            .iter()
            .filter_map(|item| {
                let url = item.stringForType(unsafe { NSPasteboardTypeFileURL })?;
                let url = NSURL::URLWithString(&url)?;
                if !url.isFileURL() {
                    return None;
                }
                Some(url.filePathURL()?.path()?.to_string())
            })
            .collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use objc2_foundation::NSString;

        /// 用獨立的剪貼簿測，不動到使用者的系統剪貼簿。
        /// 名稱自己取（行程編號＋測試名）：`pasteboardWithUniqueName` 依時間取名，
        /// 平行測試同時建立會拿到同一個剪貼簿、互相讀到對方的內容。
        fn private_pasteboard(
            test: &str,
            value: &str,
            ty: &objc2_app_kit::NSPasteboardType,
        ) -> Vec<String> {
            let _fork = crate::pasteboard::appkit_fork_lock();
            let name = format!("argus-test-{}-{test}", std::process::id());
            let pb = NSPasteboard::pasteboardWithName(&NSString::from_str(&name));
            pb.clearContents();
            assert!(pb.setString_forType(&NSString::from_str(value), ty));
            file_paths(&pb)
        }

        #[test]
        fn file_url_becomes_decoded_path() {
            let paths = private_pasteboard(
                "file-url",
                "file:///Users/me/Downloads/%E6%88%AA%E5%9C%96%202026.png",
                unsafe { NSPasteboardTypeFileURL },
            );
            assert_eq!(paths, vec!["/Users/me/Downloads/截圖 2026.png".to_string()]);
        }

        #[test]
        fn plain_text_is_not_a_file() {
            let paths = private_pasteboard("plain-text", "hello", unsafe {
                objc2_app_kit::NSPasteboardTypeString
            });
            assert!(paths.is_empty(), "純文字不該變成檔案路徑：{paths:?}");
        }
    }
}
