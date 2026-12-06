//! 交接後清除對話，讓新對話自動讀 HANDOFF.md。
//!
//! 使用者交接完按「清除對話」時，前端先呼叫 [`handoff_mark`] 在 `~/.argus/handoff/<分頁 id>`
//! 留一個記號，再送 `/clear`。Claude 清除後觸發 SessionStart（matcher `clear`）hook，
//! 執行 `argus --handoff-context`：同一個分頁有剛留下的記號才請 Claude 先讀 HANDOFF.md，
//! 讀完就刪掉記號。平常按「新對話」或自己打 `/clear` 沒有記號，什麼都不加。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::hook::TAB_ENV;

/// 記號留太久（例如按了清除但 `/clear` 沒送出去）就不算數，免得之後隨便一次清除被當成交接。
const MARK_TTL: Duration = Duration::from_secs(120);

/// 給新對話的說明：只請它先讀，不把整份檔案塞進來（HANDOFF.md 可能很長，標題寫法也因人而異）。
const CONTEXT: &str = "This conversation was started right after a handoff (the user cleared the previous conversation in Argus). \
Before working on the user's first request, read HANDOFF.md in the project root, focusing on the next steps and any in-progress section, \
and continue from there. Reply in the user's language.";

/// 使用者送出交接指令時補給 Claude 的說明。專案沒加過交接規則時，只打「交接」的 Claude
/// 不知道有 HANDOFF.md 這個慣例，會寫進 CLAUDE.md 或自己取名（例如 `交接.md`）。
/// 已有的規則（CLAUDE.md、handoff skill）優先；只是在問交接的事就不用照做。
const PROMPT_CONTEXT: &str = "Argus: this message looks like a handoff request. \
If the user is asking you to hand off (not just asking about handoffs), follow any handoff rules from CLAUDE.md or a handoff skill first. \
Where those don't say otherwise: write the handoff to HANDOFF.md in the project root (create it if missing), not to CLAUDE.md or a file with another name. \
Write it in the user's language as a snapshot, not a log: rewrite the whole file with next steps first, then the current status and how it was verified, then the key files changed. \
Keep it under 60 lines / 6 KB: drop finished, verified items (git history has them) and move anything still worth keeping to HANDOFF.archive.md. \
When it is written, stop without starting other work.";

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// 去掉開頭的 `word`，且後面不能緊接英數字（等同 regex 的 `\b`，只看 ASCII）。
fn strip_word<'a>(text: &'a str, word: &str) -> Option<&'a str> {
    let rest = text.strip_prefix(word)?;
    (!rest.starts_with(is_word_char)).then_some(rest)
}

fn starts_with_trigger(text: &str) -> bool {
    text.starts_with("交接")
        || ["/handoff", "handoff", "hand off"]
            .iter()
            .any(|word| strip_word(text, word).is_some())
}

/// 去掉開頭的短應答詞（「好」「ok」…）和後面的空白、標點。
fn strip_ack(text: &str) -> Option<&str> {
    let rest = strip_word(text, "okay")
        .or_else(|| strip_word(text, "ok"))
        .or_else(|| text.strip_prefix("沒問題"))
        .or_else(|| text.strip_prefix("可以"))
        .or_else(|| text.strip_prefix("好的"))
        .or_else(|| {
            ["好", "嗯", "那", "行"]
                .iter()
                .find_map(|w| text.strip_prefix(w))
        })?;
    Some(rest.trim_start_matches(|c: char| c.is_whitespace() || ",，、。.!！~～".contains(c)))
}

/// 和前端 `src/lib/handoff.ts` 的 `isHandoffPrompt` 同一套判斷（共用案例在 `handoffPrompts.json`）：
/// `/handoff`、「交接」或「handoff」開頭，前面可以先有一句短應答詞。
pub fn is_handoff_prompt(text: &str) -> bool {
    let text = text.trim_start().to_lowercase();
    starts_with_trigger(&text) || strip_ack(&text).is_some_and(starts_with_trigger)
}

/// `argus --handoff-prompt`：UserPromptSubmit hook。從 stdin 讀 Claude 給的 JSON，是交接指令才印說明；
/// 其他情況（讀不到、不是交接）什麼都不印，Claude 照常處理。
pub fn prompt_main() {
    use std::io::Read;
    let mut input = String::new();
    if std::io::stdin().read_to_string(&mut input).is_err() {
        return;
    }
    if let Some(out) = prompt_output(&input) {
        print!("{out}");
    }
}

fn prompt_output(payload: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(payload).ok()?;
    let prompt = value["prompt"].as_str()?;
    is_handoff_prompt(prompt).then(|| {
        serde_json::json!({
            "hookSpecificOutput": {
                "hookEventName": "UserPromptSubmit",
                "additionalContext": PROMPT_CONTEXT,
            }
        })
        .to_string()
    })
}

fn marks_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".argus").join("handoff"))
}

/// 分頁 id 是 Argus 產生的 UUID；只收英數與連字號，不讓它變成任意路徑。
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn mark_in(dir: &Path, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("無效的分頁 id".into());
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    fs::write(dir.join(id), "").map_err(|e| e.to_string())
}

/// 取出記號（一定刪掉），回傳它是不是在有效時間內留下的。
fn take_in(dir: &Path, id: &str, now: SystemTime) -> bool {
    if !valid_id(id) {
        return false;
    }
    let path = dir.join(id);
    let Ok(modified) = fs::metadata(&path).and_then(|m| m.modified()) else {
        return false;
    };
    let _ = fs::remove_file(&path);
    now.duration_since(modified)
        .map(|age| age <= MARK_TTL)
        .unwrap_or(true)
}

/// 前端在送 `/clear` 前呼叫：記下這個分頁接下來的清除是交接後的清除。
#[tauri::command]
pub fn handoff_mark(id: String) -> Result<(), String> {
    let dir = marks_dir().ok_or("找不到家目錄")?;
    mark_in(&dir, &id)
}

/// `argus --handoff-context`：SessionStart（clear）hook。有記號就在 stdout 回傳要加進新對話的說明。
pub fn context_main() {
    let id = std::env::var(TAB_ENV).unwrap_or_default();
    let Some(dir) = marks_dir() else { return };
    if take_in(&dir, &id, SystemTime::now()) {
        print!("{}", context_json());
    }
}

fn context_json() -> String {
    serde_json::json!({
        "hookSpecificOutput": {
            "hookEventName": "SessionStart",
            "additionalContext": CONTEXT,
        }
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "27367c82-1620-4c36-a2cb-25ca42997e7f";

    #[test]
    fn mark_is_used_once() {
        let dir = tempfile::tempdir().unwrap();
        mark_in(dir.path(), ID).unwrap();
        assert!(take_in(dir.path(), ID, SystemTime::now()));
        // 讀過就刪掉：之後一般的 /clear 不會再觸發
        assert!(!take_in(dir.path(), ID, SystemTime::now()));
        assert!(!dir.path().join(ID).exists());
    }

    #[test]
    fn other_tabs_and_missing_marks_do_nothing() {
        let dir = tempfile::tempdir().unwrap();
        mark_in(dir.path(), ID).unwrap();
        assert!(!take_in(dir.path(), "other-tab", SystemTime::now()));
        assert!(!take_in(dir.path(), "", SystemTime::now()));
        assert!(dir.path().join(ID).exists());
    }

    #[test]
    fn stale_marks_are_dropped() {
        let dir = tempfile::tempdir().unwrap();
        mark_in(dir.path(), ID).unwrap();
        let later = SystemTime::now() + MARK_TTL + Duration::from_secs(1);
        assert!(!take_in(dir.path(), ID, later));
        assert!(!dir.path().join(ID).exists());
    }

    #[test]
    fn ids_cannot_escape_the_directory() {
        let dir = tempfile::tempdir().unwrap();
        for bad in ["../x", "a/b", "..", r"a\b", ""] {
            assert!(mark_in(dir.path(), bad).is_err(), "{bad}");
            assert!(!take_in(dir.path(), bad, SystemTime::now()), "{bad}");
        }
    }

    #[test]
    fn handoff_prompts_match_the_frontend() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../src/lib/handoffPrompts.json")).unwrap();
        for text in cases["match"].as_array().unwrap() {
            let text = text.as_str().unwrap();
            assert!(is_handoff_prompt(text), "應該算交接：{text:?}");
        }
        for text in cases["noMatch"].as_array().unwrap() {
            let text = text.as_str().unwrap();
            assert!(!is_handoff_prompt(text), "不該算交接：{text:?}");
        }
    }

    #[test]
    fn only_handoff_prompts_get_context() {
        let out =
            prompt_output(r#"{"hook_event_name":"UserPromptSubmit","prompt":"交接"}"#).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["hookSpecificOutput"]["hookEventName"], "UserPromptSubmit");
        let context = v["hookSpecificOutput"]["additionalContext"]
            .as_str()
            .unwrap();
        assert!(context.contains("HANDOFF.md") && context.contains("not to CLAUDE.md"));

        // 一般訊息、壞掉的輸入都不印，Claude 照常處理
        assert_eq!(prompt_output(r#"{"prompt":"修 bug"}"#), None);
        assert_eq!(
            prompt_output(r#"{"hook_event_name":"UserPromptSubmit"}"#),
            None
        );
        assert_eq!(prompt_output("not json"), None);
    }

    #[test]
    fn context_is_session_start_json() {
        let v: serde_json::Value = serde_json::from_str(&context_json()).unwrap();
        assert_eq!(v["hookSpecificOutput"]["hookEventName"], "SessionStart");
        assert!(
            v["hookSpecificOutput"]["additionalContext"]
                .as_str()
                .unwrap()
                .contains("HANDOFF.md")
        );
    }
}
