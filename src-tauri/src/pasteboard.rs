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
        fn private_pasteboard(value: &str, ty: &objc2_app_kit::NSPasteboardType) -> Vec<String> {
            let pb = NSPasteboard::pasteboardWithUniqueName();
            pb.clearContents();
            assert!(pb.setString_forType(&NSString::from_str(value), ty));
            file_paths(&pb)
        }

        #[test]
        fn file_url_becomes_decoded_path() {
            let paths = private_pasteboard(
                "file:///Users/me/Downloads/%E6%88%AA%E5%9C%96%202026.png",
                unsafe { NSPasteboardTypeFileURL },
            );
            assert_eq!(paths, vec!["/Users/me/Downloads/截圖 2026.png".to_string()]);
        }

        #[test]
        fn plain_text_is_not_a_file() {
            let paths =
                private_pasteboard("hello", unsafe { objc2_app_kit::NSPasteboardTypeString });
            assert!(paths.is_empty());
        }
    }
}
