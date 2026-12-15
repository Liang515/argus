//! 交接後清除對話，讓新對話自動讀 HANDOFF.md。
//!
//! 使用者交接完按「清除對話」時，前端先呼叫 [`handoff_mark`] 在 `~/.argus/handoff/<分頁 id>`
//! 留一個記號，再送 `/clear`：
//! - Claude 清除後立刻觸發 SessionStart（matcher `clear`）hook，執行 `argus --handoff-context`：
//!   同一個分頁有剛留下的記號才請 Claude 先讀 HANDOFF.md，讀完就刪掉記號。
//! - agy 清除後要等使用者送出第一則訊息才觸發 SessionStart（`idle`）hook，因此 agy 的記號
//!   有效時間較長（30 分鐘），有記號時以 `injectSteps` 回傳，沒記號回傳 `{}`。
//!
//! 平常按「新對話」或自己打 `/clear` 沒有記號，什麼都不加。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::hook::TAB_ENV;

/// Claude 清除後馬上觸發；記號留太久（例如按了清除但 `/clear` 沒送出去）就不算數。
const MARK_TTL: Duration = Duration::from_secs(120);

/// agy 清除後要等使用者送出第一句話才觸發 SessionStart，因此記號保留 30 分鐘。
const AGY_MARK_TTL: Duration = Duration::from_secs(30 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MarkAgent {
    Claude,
    Agy,
}

impl MarkAgent {
    fn from_mark(content: &str) -> Self {
        if content.trim() == "agy" {
            Self::Agy
        } else {
            Self::Claude
        }
    }

    fn ttl(self) -> Duration {
        match self {
            Self::Claude => MARK_TTL,
            Self::Agy => AGY_MARK_TTL,
        }
    }
}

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
When it is written, stop without starting other work. \
Once you finish, Argus shows a \"Clear chat\" (清除對話) button in the tab bar that starts a new conversation told to read HANDOFF.md first; \
if you tell the user how to start a new conversation, point them to that button.";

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

/// 去掉開頭第一個符合的詞（英文詞後面不能緊接英數字）和後面的空白；都不符合就回傳 None。
fn strip_any<'a>(text: &'a str, words: &[&str]) -> Option<&'a str> {
    words.iter().find_map(|word| {
        let rest = if word.is_ascii() {
            strip_word(text, word)
        } else {
            text.strip_prefix(word)
        }?;
        Some(rest.trim_start())
    })
}

/// 交接前面的客氣話與動詞（「幫我更新 HANDOFF」「請交接」「update the handoff」），長的寫在前面。
const POLITE: &[&str] = &["幫我", "幫忙", "麻煩你", "麻煩", "請", "來", "please"];
const VERB: &[&str] = &["更新", "寫", "做", "整理", "update", "write"];
const VERB_TAIL: &[&str] = &["一下", "一份", "個", "the"];

fn starts_with_request(text: &str) -> bool {
    let text = strip_any(text, POLITE).unwrap_or(text);
    let text = match strip_any(text, VERB) {
        Some(rest) => strip_any(rest, VERB_TAIL).unwrap_or(rest),
        None => text,
    };
    starts_with_trigger(text)
}

/// 和前端 `src/lib/handoff.ts` 的 `isHandoffPrompt` 同一套判斷（共用案例在 `handoffPrompts.json`）：
/// `/handoff`、「交接」或「handoff」開頭，前面可以先有一句短應答詞，以及客氣話和動詞。
pub fn is_handoff_prompt(text: &str) -> bool {
    let text = text.trim_start().to_lowercase();
    starts_with_request(&text) || strip_ack(&text).is_some_and(starts_with_request)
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

fn mark_in(dir: &Path, id: &str, agent: Option<&str>) -> Result<(), String> {
    if !valid_id(id) {
        return Err("無效的分頁 id".into());
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let body = if agent == Some("agy") { "agy" } else { "" };
    fs::write(dir.join(id), body).map_err(|e| e.to_string())
}

/// 取出記號（一定刪掉），回傳它是不是同一個 agent 在有效時間內留下的。
/// 舊版空檔視為 Claude（120 秒）；內容為 `agy` 則套用 30 分鐘有效時間。
fn take_in(dir: &Path, id: &str, expected: MarkAgent, now: SystemTime) -> bool {
    if !valid_id(id) {
        return false;
    }
    let path = dir.join(id);
    let Ok(modified) = fs::metadata(&path).and_then(|m| m.modified()) else {
        return false;
    };
    let content = fs::read_to_string(&path).unwrap_or_default();
    let _ = fs::remove_file(&path);
    let stored = MarkAgent::from_mark(&content);
    if stored != expected {
        return false;
    }
    now.duration_since(modified)
        .map(|age| age <= stored.ttl())
        .unwrap_or(true)
}

/// 前端在送 `/clear` 前呼叫：記下這個分頁接下來的清除是交接後的清除。
#[tauri::command]
pub fn handoff_mark(id: String, agent: Option<String>) -> Result<(), String> {
    let dir = marks_dir().ok_or("找不到家目錄")?;
    mark_in(&dir, &id, agent.as_deref())
}

/// `argus --handoff-context [agy]`：交接後清除對話的 SessionStart hook。
/// - 無參數（Claude）：有記號就在 stdout 回傳要加進新對話的說明，沒記號什麼都不印。
/// - `agy`：有記號回傳 `injectSteps` JSON，沒記號一律回傳 `{}`。
pub fn context_main(args: &[String]) {
    match args.first().map(String::as_str) {
        None => {
            let id = std::env::var(TAB_ENV).unwrap_or_default();
            let Some(dir) = marks_dir() else { return };
            if take_in(&dir, &id, MarkAgent::Claude, SystemTime::now()) {
                print!("{}", context_json());
            }
        }
        Some("agy") => println!("{}", agy_hook_response()),
        Some(_) => {}
    }
}

/// agy SessionStart（`idle`）hook 要印到 stdout 的 JSON：有有效記號就帶 `injectSteps`，否則 `{}`。
pub fn agy_hook_response() -> String {
    let id = std::env::var(TAB_ENV).unwrap_or_default();
    let Some(dir) = marks_dir() else {
        return "{}".into();
    };
    agy_response_in(&dir, &id, SystemTime::now())
}

fn agy_response_in(dir: &Path, id: &str, now: SystemTime) -> String {
    if take_in(dir, id, MarkAgent::Agy, now) {
        agy_context_json()
    } else {
        "{}".into()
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

/// agy hook 格式嚴格：最外層只能有 `injectSteps`，`systemMessage` 必須是巢狀物件。
fn agy_context_json() -> String {
    serde_json::json!({
        "injectSteps": [{
            "systemMessage": {
                "systemMessage": CONTEXT,
            }
        }]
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
        mark_in(dir.path(), ID, None).unwrap();
        assert!(take_in(
            dir.path(),
            ID,
            MarkAgent::Claude,
            SystemTime::now()
        ));
        // 讀過就刪掉：之後一般的 /clear 不會再觸發
        assert!(!take_in(
            dir.path(),
            ID,
            MarkAgent::Claude,
            SystemTime::now()
        ));
        assert!(!dir.path().join(ID).exists());
    }

    #[test]
    fn other_tabs_and_missing_marks_do_nothing() {
        let dir = tempfile::tempdir().unwrap();
        mark_in(dir.path(), ID, None).unwrap();
        assert!(!take_in(
            dir.path(),
            "other-tab",
            MarkAgent::Claude,
            SystemTime::now()
        ));
        assert!(!take_in(
            dir.path(),
            "",
            MarkAgent::Claude,
            SystemTime::now()
        ));
        assert!(dir.path().join(ID).exists());
    }

    #[test]
    fn stale_marks_are_dropped() {
        let dir = tempfile::tempdir().unwrap();
        mark_in(dir.path(), ID, None).unwrap();
        let later = SystemTime::now() + MARK_TTL + Duration::from_secs(1);
        assert!(!take_in(dir.path(), ID, MarkAgent::Claude, later));
        assert!(!dir.path().join(ID).exists());
    }

    #[test]
    fn agy_mark_lasts_thirty_minutes_and_claude_stays_two_minutes() {
        let dir = tempfile::tempdir().unwrap();
        mark_in(dir.path(), ID, Some("agy")).unwrap();
        let after_claude_ttl = SystemTime::now() + MARK_TTL + Duration::from_secs(60);
        assert!(take_in(dir.path(), ID, MarkAgent::Agy, after_claude_ttl));
        assert!(!dir.path().join(ID).exists());

        mark_in(dir.path(), ID, Some("agy")).unwrap();
        let expired = SystemTime::now() + AGY_MARK_TTL + Duration::from_secs(1);
        assert!(!take_in(dir.path(), ID, MarkAgent::Agy, expired));
        assert!(!dir.path().join(ID).exists());

        // 舊格式（空檔）視為 Claude，超過 120 秒仍過期，也不會被當成 agy 記號
        fs::write(dir.path().join(ID), "").unwrap();
        assert!(!take_in(dir.path(), ID, MarkAgent::Agy, SystemTime::now()));
        fs::write(dir.path().join(ID), "").unwrap();
        assert!(take_in(
            dir.path(),
            ID,
            MarkAgent::Claude,
            SystemTime::now() + MARK_TTL - Duration::from_secs(1)
        ));
    }

    #[test]
    fn agy_response_is_strict_inject_steps_or_empty_object() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(agy_response_in(dir.path(), ID, SystemTime::now()), "{}");

        mark_in(dir.path(), ID, Some("agy")).unwrap();
        let out = agy_response_in(dir.path(), ID, SystemTime::now());
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        let top = v.as_object().unwrap();
        assert_eq!(top.len(), 1, "最外層只能有 injectSteps：{out}");
        let steps = top["injectSteps"].as_array().unwrap();
        assert_eq!(steps.len(), 1);
        let step = steps[0].as_object().unwrap();
        assert_eq!(step.len(), 1);
        let msg_obj = step["systemMessage"].as_object().unwrap();
        assert_eq!(msg_obj.len(), 1);
        assert!(
            msg_obj["systemMessage"]
                .as_str()
                .unwrap()
                .contains("HANDOFF.md")
        );

        // 讀完就刪掉，下一次回傳 {}
        assert_eq!(agy_response_in(dir.path(), ID, SystemTime::now()), "{}");
    }

    #[test]
    fn ids_cannot_escape_the_directory() {
        let dir = tempfile::tempdir().unwrap();
        for bad in ["../x", "a/b", "..", r"a\b", ""] {
            assert!(mark_in(dir.path(), bad, None).is_err(), "{bad}");
            assert!(
                !take_in(dir.path(), bad, MarkAgent::Claude, SystemTime::now()),
                "{bad}"
            );
            assert_eq!(agy_response_in(dir.path(), bad, SystemTime::now()), "{}");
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
        // 回覆提到「清除對話」只能以這段說明為準：有它，分頁列才一定會出現那顆鍵
        assert!(context.contains("清除對話"));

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
