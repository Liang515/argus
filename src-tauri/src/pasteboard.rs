//! 剪貼簿裡的檔案路徑。
//!
//! 在 Finder 複製檔案時，剪貼簿同時有檔案 URL 和「檔案圖示」的圖片；WebView 的 paste 事件只給檔名，
//! 拿不到完整路徑，agent 讀剪貼簿圖片又只會拿到圖示。所以貼上時先問這裡有沒有檔案，有就貼完整路徑
//! （和 macOS「終端機」一樣），Claude Code 看到圖片路徑會讀出真正的圖。
//! Windows 的檔案總管也一樣：複製檔案時放的是 `CF_HDROP` 檔案清單，WebView2 不給完整路徑。

/// 系統剪貼簿裡複製的檔案（完整路徑）；沒有檔案時是空的。
#[tauri::command]
pub fn clipboard_file_paths() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        mac::file_paths(&objc2_app_kit::NSPasteboard::generalPasteboard())
    }
    #[cfg(windows)]
    {
        win::file_paths()
    }
    #[cfg(not(any(target_os = "macos", windows)))]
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

#[cfg(windows)]
mod win {
    use std::time::Duration;
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    };
    use windows_sys::Win32::System::Ole::CF_HDROP;
    use windows_sys::Win32::UI::Shell::{DragQueryFileW, HDROP};

    /// 別的程式（剪貼簿歷程記錄等）可能正開著剪貼簿，稍等再試幾次。
    const OPEN_RETRIES: u32 = 5;
    const OPEN_RETRY_DELAY: Duration = Duration::from_millis(10);

    /// 開著的剪貼簿；離開範圍就關掉，不會一直占住讓別的程式不能用。
    struct OpenedClipboard;

    impl OpenedClipboard {
        fn open() -> Option<Self> {
            for attempt in 0..OPEN_RETRIES {
                if attempt > 0 {
                    std::thread::sleep(OPEN_RETRY_DELAY);
                }
                if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
                    return Some(Self);
                }
            }
            None
        }
    }

    impl Drop for OpenedClipboard {
        fn drop(&mut self) {
            unsafe { CloseClipboard() };
        }
    }

    pub fn file_paths() -> Vec<String> {
        // 沒有檔案（最常見：貼文字）就不必打開剪貼簿
        if unsafe { IsClipboardFormatAvailable(u32::from(CF_HDROP)) } == 0 {
            return Vec::new();
        }
        let Some(_clipboard) = OpenedClipboard::open() else {
            return Vec::new();
        };
        // 這個 handle 屬於剪貼簿，不能釋放，也只在剪貼簿開著時有效
        let drop = unsafe { GetClipboardData(u32::from(CF_HDROP)) };
        if drop.is_null() {
            return Vec::new();
        }
        unsafe { dropped_paths(drop) }
    }

    /// 讀出檔案清單裡的完整路徑。
    ///
    /// # Safety
    /// `drop` 必須是有效的 `HDROP`。
    unsafe fn dropped_paths(drop: HDROP) -> Vec<String> {
        let count = unsafe { DragQueryFileW(drop, u32::MAX, std::ptr::null_mut(), 0) };
        (0..count)
            .filter_map(|i| {
                // 先問長度（不含結尾的 0），路徑可能超過 MAX_PATH
                let len = unsafe { DragQueryFileW(drop, i, std::ptr::null_mut(), 0) };
                let mut buf = vec![0u16; len as usize + 1];
                let written =
                    unsafe { DragQueryFileW(drop, i, buf.as_mut_ptr(), buf.len() as u32) };
                (written > 0).then(|| String::from_utf16_lossy(&buf[..written as usize]))
            })
            .collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows_sys::Win32::Foundation::GlobalFree;
        use windows_sys::Win32::System::Memory::{
            GMEM_MOVEABLE, GMEM_ZEROINIT, GlobalAlloc, GlobalLock, GlobalUnlock,
        };
        use windows_sys::Win32::UI::Shell::DROPFILES;

        /// 照檔案總管的格式組出檔案清單（表頭＋以 0 分隔、連續兩個 0 結尾的 UTF-16 路徑），
        /// 不經過系統剪貼簿，才不會動到使用者的內容。
        fn read_back(paths: &[&str]) -> Vec<String> {
            let mut names: Vec<u16> = Vec::new();
            for path in paths {
                names.extend(path.encode_utf16());
                names.push(0);
            }
            names.push(0);
            let header = std::mem::size_of::<DROPFILES>();
            unsafe {
                let mem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, header + names.len() * 2);
                assert!(!mem.is_null());
                let base = GlobalLock(mem).cast::<u8>();
                assert!(!base.is_null());
                let info = DROPFILES {
                    pFiles: header as u32,
                    fWide: 1,
                    ..Default::default()
                };
                base.cast::<DROPFILES>().write_unaligned(info);
                std::ptr::copy_nonoverlapping(
                    names.as_ptr().cast::<u8>(),
                    base.add(header),
                    names.len() * 2,
                );
                GlobalUnlock(mem);
                let read = dropped_paths(mem);
                GlobalFree(mem);
                read
            }
        }

        #[test]
        fn reads_every_copied_file() {
            let paths = [r"C:\Users\me\下載\截圖 2026.png", r"D:\a.txt"];
            assert_eq!(read_back(&paths), paths);
        }

        #[test]
        fn reads_paths_longer_than_max_path() {
            let long = format!(r"C:\{}\a.txt", "x".repeat(400));
            assert_eq!(read_back(&[&long]), [long]);
        }
    }
}
