//! 側欄「回覆」：agent 每輪做完時對使用者說的話，存在 `~/.argus/replies/<專案>.jsonl`。
//!
//! 回覆可能很長（含程式碼區塊），不能像燈號一樣塞進 OSC 7777 寫到終端機，
//! 所以由 Stop hook（`argus --hook-summary`／Windows `argus --hook`）直接存檔，
//! 終端機只收到一個帶存檔 id 的 `stop` 摘要，前端再用 [`replies_list`] 讀檔。
//! 每個專案只留最近 [`MAX_REPLIES`] 則，不會越積越多；只存在本機，檔案只有使用者自己能讀。

use std::fs;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 分頁開啟時的專案目錄（PTY 寫進環境變數）：在子目錄啟動 agent 時仍歸到這個專案。
pub const PROJECT_ENV: &str = "ARGUS_PROJECT";
/// 每個專案保留幾則。
pub const MAX_REPLIES: usize = 20;
/// 一則回覆最多存多少位元組，超過就截斷。
pub const MAX_REPLY_BYTES: usize = 64 * 1024;
/// 使用者這輪的指令最多存多少位元組（可能貼了很長的內容）。
pub const MAX_PROMPT_BYTES: usize = 8 * 1024;
/// 沒有 `last_assistant_message` 時從對話紀錄找，只讀檔案最後這一段。
const TRANSCRIPT_TAIL: u64 = 4 * 1024 * 1024;
/// 分頁互審暫存檔保留時間（超過一天在下次寫入時順手清掉）。
const REVIEW_TEMP_TTL: Duration = Duration::from_secs(24 * 60 * 60);

static NEXT_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Reply {
    pub id: String,
    /// 存檔時間（Unix 毫秒）
    pub at: u64,
    pub agent: String,
    /// agent 的對話 id（之後「送回原分頁」等功能用得到）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    /// 寫這則回覆的 Argus 分頁 id（[`crate::hook::TAB_ENV`]）：送去審查時不列出原分頁，避免自我審查。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab: Option<String>,
    /// 使用者這一輪說的話；舊版存的、背景工作通知引發的回覆，或在紀錄裡找不到時沒有。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    pub text: String,
}

/// 回覆從哪個分頁來：分頁開啟時的專案目錄與分頁 id，都由 PTY 寫進環境變數。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ReplyOrigin {
    pub project: Option<String>,
    pub tab: Option<String>,
}

impl ReplyOrigin {
    /// hook 執行時從環境變數讀取；空字串視為沒有。
    pub fn from_env() -> Self {
        let var = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
        Self {
            project: var(PROJECT_ENV),
            tab: var(crate::hook::TAB_ENV),
        }
    }

    fn project(&self) -> Option<&str> {
        self.project.as_deref().filter(|p| !p.trim().is_empty())
    }

    fn tab(&self) -> Option<String> {
        self.tab.clone().filter(|t| !t.trim().is_empty())
    }
}

pub fn default_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".argus").join("replies"))
}

/// FNV-1a：檔名要在每次版本更新後都一樣，不能用 std 的 DefaultHasher。
fn fnv1a(s: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.bytes() {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

/// 同一個專案不管從哪個寫法來（`/tmp` 與 `/private/tmp`、結尾斜線、Windows 大小寫）都對到同一個檔案。
fn project_key(project: &str) -> String {
    let resolved = dunce::canonicalize(project)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| project.to_string());
    let trimmed = resolved.trim_end_matches(['/', '\\']);
    let key = if trimmed.is_empty() { "/" } else { trimmed };
    if cfg!(windows) {
        key.replace('\\', "/").to_lowercase()
    } else {
        key.to_string()
    }
}

fn file_for(dir: &Path, project: &str) -> PathBuf {
    dir.join(format!("{:016x}.jsonl", fnv1a(&project_key(project))))
}

/// 截到 `max` 位元組以內（不切斷字元），有截就加「…」。
fn clip_bytes(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut end = max.saturating_sub('…'.len_utf8());
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &s[..end])
}

/// 讀檔案尾端（最多 [`TRANSCRIPT_TAIL`] 位元組），避免超長對話紀錄吃掉記憶體。
fn read_tail(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len > TRANSCRIPT_TAIL {
        file.seek(SeekFrom::Start(len - TRANSCRIPT_TAIL)).ok()?;
    }
    let mut buf = Vec::new();
    file.take(TRANSCRIPT_TAIL).read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

/// 對話紀錄（JSONL）最後一則有文字的 assistant 訊息（Claude Code）。
fn last_assistant_in_transcript(path: &Path) -> Option<String> {
    let text = read_tail(path)?;
    text.lines().rev().find_map(|line| {
        let v: Value = serde_json::from_str(line).ok()?;
        if v.get("type").and_then(Value::as_str) != Some("assistant") {
            return None;
        }
        let parts: Vec<&str> = v
            .pointer("/message/content")?
            .as_array()?
            .iter()
            .filter(|c| c.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|c| c.get("text").and_then(Value::as_str))
            .collect();
        let joined = parts.join("\n\n");
        (!joined.trim().is_empty()).then_some(joined)
    })
}

/// 訊息內容的文字：字串，或文字區塊陣列。工具結果不是使用者說的話，回傳 None。
fn message_text(content: &Value) -> Option<String> {
    if let Some(text) = content.as_str() {
        return Some(text.to_string());
    }
    let parts = content.as_array()?;
    let kind = |c: &Value, k: &str| c.get("type").and_then(Value::as_str) == Some(k);
    if parts.iter().any(|c| kind(c, "tool_result")) {
        return None;
    }
    let texts: Vec<&str> = parts
        .iter()
        .filter(|c| kind(c, "text"))
        .filter_map(|c| c.get("text").and_then(Value::as_str))
        .collect();
    Some(texts.join("\n"))
}

/// `<tag>內容</tag>` 裡的內容（第一組）。
fn tag_content<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    let open = format!("<{tag}>");
    let rest = &text[text.find(&open)? + open.len()..];
    Some(rest[..rest.find(&format!("</{tag}>"))?].trim())
}

/// 對話紀錄裡的一則使用者訊息還原成使用者打的字；不是使用者說的話（`!` 指令與輸出、中斷記號）回傳 None。
fn clean_claude_prompt(text: &str) -> Option<String> {
    const REMINDER: &str = "<system-reminder>";
    const REMINDER_END: &str = "</system-reminder>";
    let mut rest = text.trim();
    while rest.starts_with(REMINDER) {
        rest = rest[rest.find(REMINDER_END)? + REMINDER_END.len()..].trim_start();
    }
    if rest.starts_with("<command-name>") || rest.starts_with("<command-message>") {
        let name = tag_content(rest, "command-name")?;
        let args = tag_content(rest, "command-args").unwrap_or_default();
        return Some(format!("{name} {args}").trim().to_string());
    }
    let internal = ["<local-command-", "<bash-", "[Request interrupted"];
    (!rest.is_empty() && !internal.iter().any(|p| rest.starts_with(p))).then(|| rest.to_string())
}

/// Claude Code 對話紀錄裡這一輪使用者說的話：往回找到開始這一輪的訊息，執行中補送的訊息接在後面。
/// 這一輪若是背景工作通知引發的，只算補送的訊息，避免把更早的指令掛到這則回覆上。
fn claude_prompt_in_transcript(path: &Path) -> Option<String> {
    let text = read_tail(path)?;
    let mut parts = Vec::new();
    for line in text.lines().rev() {
        // 對話紀錄可能有好幾 MB，先用字串篩掉不相干的行再解析
        if !line.contains("\"user\"") && !line.contains("\"queued_command\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let flag = |key: &str| v.get(key).and_then(Value::as_bool) == Some(true);
        if flag("isMeta") || flag("isSidechain") || flag("isCompactSummary") {
            continue;
        }
        let kind = |p: &str| v.pointer(p).and_then(Value::as_str);
        let (content, starts_turn) = match kind("/type") {
            Some("user") => (v.pointer("/message/content"), true),
            Some("attachment") if kind("/attachment/type") == Some("queued_command") => {
                (v.pointer("/attachment/prompt"), false)
            }
            _ => continue,
        };
        let Some(raw) = content.and_then(message_text) else {
            continue;
        };
        let typed = crate::activity::typed_prompt(&raw);
        if let Some(prompt) = clean_claude_prompt(typed) {
            parts.push(prompt);
        } else if !(typed.is_empty() && raw.contains("<task-notification>")) {
            continue;
        }
        if starts_turn {
            break;
        }
    }
    parts.reverse();
    (!parts.is_empty()).then(|| parts.join("\n\n"))
}

/// agy 把使用者的話包在 `<USER_REQUEST>` 裡，後面接環境資訊；沒有包的就是原文。
fn clean_agy_prompt(content: &str) -> Option<String> {
    let text = match content.find("<USER_REQUEST>") {
        Some(_) => tag_content(content, "USER_REQUEST")?,
        None => content.trim(),
    };
    (!text.is_empty() && !text.starts_with("<ADDITIONAL_METADATA>")).then(|| text.to_string())
}

/// agy 對話紀錄（`transcript_full.jsonl`／`transcript.jsonl`）本輪最後一則有文字的回覆。
/// 若傳入精簡版 `transcript.jsonl`，優先改讀同目錄未截斷的 `transcript_full.jsonl`；
/// 往回掃到 `USER_INPUT` 就停，避免本輪沒回覆時重複存到上一輪的話。
/// 回傳（回覆, 使用者這輪說的話）。
fn last_agy_reply_in_transcript(path: &Path) -> Option<(String, Option<String>)> {
    let target = if path.file_name().and_then(|n| n.to_str()) == Some("transcript.jsonl") {
        let full = path.with_file_name("transcript_full.jsonl");
        if full.is_file() {
            full
        } else {
            path.to_path_buf()
        }
    } else {
        path.to_path_buf()
    };
    let text = read_tail(&target)?;
    let mut reply = None;
    for line in text.lines().rev() {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        match v.get("type").and_then(Value::as_str) {
            Some("USER_INPUT") => {
                let prompt = v.get("content").and_then(Value::as_str);
                return reply.map(|r| (r, prompt.and_then(clean_agy_prompt)));
            }
            Some("PLANNER_RESPONSE") if reply.is_none() => {
                if let Some(content) = v.get("content").and_then(Value::as_str)
                    && !content.trim().is_empty()
                {
                    reply = Some(content.to_string());
                }
            }
            _ => {}
        }
    }
    reply.map(|r| (r, None))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn next_id(at: u64) -> String {
    let seq = NEXT_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{at:x}-{:x}-{seq:x}", std::process::id())
}

/// 存一則回覆到專案的 JSONL，回傳存檔 id；內容為空或存不了就是 None。
fn save_reply(
    dir: &Path,
    project: &str,
    tab: Option<String>,
    agent: &str,
    session: Option<String>,
    prompt: Option<String>,
    text: &str,
) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let at = now_ms();
    let reply = Reply {
        id: next_id(at),
        at,
        agent: agent.into(),
        session,
        tab,
        prompt: prompt
            .map(|p| clip_bytes(p.trim(), MAX_PROMPT_BYTES))
            .filter(|p| !p.is_empty()),
        text: clip_bytes(trimmed, MAX_REPLY_BYTES),
    };
    append(dir, project, &reply).ok()?;
    Some(reply.id)
}

/// 從已解析的 Stop hook 資料存一則回覆，回傳存檔 id；不是 Stop、沒有回覆內容或存不了就是 None。
/// 同時支援 Claude Code（snake_case）與 agy（camelCase＋`transcriptPath`）。
/// `origin.project` 是分頁開啟時的專案路徑（[`PROJECT_ENV`]），優先使用它讓在子目錄執行的 agent
/// 仍歸到同一個分頁的專案；`origin.tab` 記下寫這則回覆的分頁。
pub fn record_from_value(dir: &Path, v: &Value, origin: &ReplyOrigin) -> Option<String> {
    let project = origin
        .project()
        .or_else(|| v.get("cwd").and_then(Value::as_str))?;
    if v.get("hookEventName").and_then(Value::as_str) == Some("Stop") {
        if v.get("terminationReason").and_then(Value::as_str) == Some("USER_CANCELED") {
            return None;
        }
        let transcript = v.get("transcriptPath").and_then(Value::as_str)?;
        let (text, prompt) = last_agy_reply_in_transcript(Path::new(transcript))?;
        let session = v
            .get("conversationId")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string);
        return save_reply(dir, project, origin.tab(), "agy", session, prompt, &text);
    }
    if v.get("hook_event_name").and_then(Value::as_str) != Some("Stop") {
        return None;
    }
    let text = v
        .get("last_assistant_message")
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|t| !t.trim().is_empty())
        .or_else(|| {
            let transcript = v.get("transcript_path").and_then(Value::as_str)?;
            last_assistant_in_transcript(Path::new(transcript))
        })?;
    let session = v
        .get("session_id")
        .and_then(Value::as_str)
        .map(str::to_string);
    let prompt = v
        .get("transcript_path")
        .and_then(Value::as_str)
        .and_then(|p| claude_prompt_in_transcript(Path::new(p)));
    save_reply(dir, project, origin.tab(), "claude", session, prompt, &text)
}

/// 從 Codex `notify` 的 `agent-turn-complete` 資料存一則回覆。
pub fn record_codex_value(dir: &Path, v: &Value, origin: &ReplyOrigin) -> Option<String> {
    if v.get("type").and_then(Value::as_str) != Some("agent-turn-complete") {
        return None;
    }
    let project = origin
        .project()
        .or_else(|| v.get("cwd").and_then(Value::as_str))?;
    let text = v.get("last-assistant-message").and_then(Value::as_str)?;
    let session = v
        .get("thread-id")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string);
    let prompt = crate::activity::codex_prompt_text(v);
    save_reply(dir, project, origin.tab(), "codex", session, prompt, text)
}

#[cfg(test)]
pub fn record_from_payload(dir: &Path, payload: &str) -> Option<String> {
    let v: Value = serde_json::from_str(payload).ok()?;
    record_from_value(dir, &v, &ReplyOrigin::default())
}

fn read_all(file: &Path) -> Vec<Reply> {
    fs::read_to_string(file)
        .map(|s| {
            s.lines()
                .filter_map(|l| serde_json::from_str(l).ok())
                .collect()
        })
        .unwrap_or_default()
}

/// 加到檔尾，只留最後 [`MAX_REPLIES`] 則。
/// 先拿專案鎖再讀改寫，避免同專案多個分頁同時結束互相覆蓋；先寫暫存檔再改名，前端不會讀到寫一半的檔案。
fn append(dir: &Path, project: &str, reply: &Reply) -> io::Result<()> {
    create_private_dir(dir)?;
    let file = file_for(dir, project);
    let lock_file = open_lock(&file.with_extension("lock"))?;
    lock_file.lock()?;
    let mut all = read_all(&file);
    all.push(reply.clone());
    let skip = all.len().saturating_sub(MAX_REPLIES);
    let mut out = String::new();
    for r in &all[skip..] {
        out.push_str(&serde_json::to_string(r).map_err(io::Error::other)?);
        out.push('\n');
    }
    let tmp = file.with_extension(format!("tmp-{}", reply.id));
    if let Err(err) = write_private(&tmp, &out).and_then(|()| fs::rename(&tmp, &file)) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

#[cfg(unix)]
fn open_lock(path: &Path) -> io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(path)
}

#[cfg(not(unix))]
fn open_lock(path: &Path) -> io::Result<fs::File> {
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
}

#[cfg(unix)]
fn create_private_dir(dir: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
}

#[cfg(not(unix))]
fn create_private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)
}

#[cfg(unix)]
fn write_private(path: &Path, content: &str) -> io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?;
    f.write_all(content.as_bytes())
}

#[cfg(not(unix))]
fn write_private(path: &Path, content: &str) -> io::Result<()> {
    fs::write(path, content)
}

#[cfg(unix)]
fn write_new_private(path: &Path, content: &str) -> io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    f.write_all(content.as_bytes())
}

#[cfg(not(unix))]
fn write_new_private(path: &Path, content: &str) -> io::Result<()> {
    use std::io::Write;
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    f.write_all(content.as_bytes())
}

fn review_temp_dir() -> PathBuf {
    std::env::temp_dir().join("argus-review")
}

fn prune_old_temp_files(dir: &Path, ttl: Duration) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !name.starts_with("review-") || !name.ends_with(".md") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        if meta
            .modified()
            .ok()
            .and_then(|m| now.duration_since(m).ok())
            .is_some_and(|age| age >= ttl)
        {
            let _ = fs::remove_file(path);
        }
    }
}

/// 把一則回覆寫成系統暫存資料夾裡的 Markdown 檔，不進專案目錄也不動 git status。
fn write_temp_in(dir: &Path, text: &str, ttl: Duration) -> io::Result<PathBuf> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "empty reply"));
    }
    create_private_dir(dir)?;
    prune_old_temp_files(dir, ttl);
    let path = dir.join(format!("review-{}.md", next_id(now_ms())));
    let content = clip_bytes(trimmed, MAX_REPLY_BYTES);
    write_new_private(&path, &content)?;
    Ok(path)
}

/// 某個專案的回覆，新的在前。
pub fn list(dir: &Path, project: &str) -> Vec<Reply> {
    let mut all = read_all(&file_for(dir, project));
    all.reverse();
    all
}

#[tauri::command]
pub fn replies_list(path: String) -> Vec<Reply> {
    default_dir()
        .map(|dir| list(&dir, &path))
        .unwrap_or_default()
}

/// 分頁互審：把回覆全文存到系統暫存資料夾，回傳完整路徑讓前端填進目標分頁的輸入框。
#[tauri::command]
pub fn reply_write_temp(text: String) -> Result<String, String> {
    write_temp_in(&review_temp_dir(), &text, REVIEW_TEMP_TTL)
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn stop(cwd: &Path, message: Value) -> String {
        json!({
            "hook_event_name": "Stop",
            "cwd": cwd,
            "session_id": "s1",
            "last_assistant_message": message,
        })
        .to_string()
    }

    #[test]
    fn stores_the_reply_and_lists_newest_first() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let store = dir.path().join("replies");
        let a = record_from_payload(&store, &stop(project.path(), json!("第一則"))).unwrap();
        let b = record_from_payload(&store, &stop(project.path(), json!("第二則"))).unwrap();
        assert_ne!(a, b);
        let listed = list(&store, &project.path().to_string_lossy());
        assert_eq!(
            listed.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            [b.as_str(), a.as_str()]
        );
        assert_eq!(listed[0].text, "第二則");
        assert_eq!(listed[0].agent, "claude");
        assert_eq!(listed[0].session.as_deref(), Some("s1"));
        // 沒有分頁 id 時不寫 tab 欄位，舊版存的回覆也能照常讀
        assert_eq!(listed[0].tab, None);
    }

    #[test]
    fn project_override_groups_subdir_replies_with_tab_project() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let subdir = project.path().join("packages").join("app");
        fs::create_dir_all(&subdir).unwrap();
        let v: Value = serde_json::from_str(&stop(&subdir, json!("從子目錄回覆"))).unwrap();
        let origin = ReplyOrigin {
            project: Some(project.path().to_string_lossy().into_owned()),
            tab: Some("tab-a".into()),
        };
        record_from_value(dir.path(), &v, &origin).unwrap();
        let listed = list(dir.path(), &project.path().to_string_lossy());
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].text, "從子目錄回覆");
        assert_eq!(listed[0].tab.as_deref(), Some("tab-a"));
        assert!(list(dir.path(), &subdir.to_string_lossy()).is_empty());
    }

    #[test]
    fn concurrent_appends_do_not_drop_replies_or_collide_ids() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let store = dir.path().to_path_buf();
        let proj = project.path().to_path_buf();
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let store = store.clone();
                let proj = proj.clone();
                std::thread::spawn(move || {
                    record_from_payload(&store, &stop(&proj, json!(format!("reply-{i}")))).unwrap()
                })
            })
            .collect();
        let ids: std::collections::HashSet<_> =
            handles.into_iter().map(|h| h.join().unwrap()).collect();
        assert_eq!(ids.len(), 8);
        let listed = list(&store, &proj.to_string_lossy());
        assert_eq!(listed.len(), 8);
    }

    #[test]
    fn same_project_with_trailing_slash_shares_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        record_from_payload(dir.path(), &stop(project.path(), json!("hi"))).unwrap();
        let with_slash = format!("{}/", project.path().to_string_lossy());
        assert_eq!(list(dir.path(), &with_slash).len(), 1);
        let other = tempfile::tempdir().unwrap();
        assert!(list(dir.path(), &other.path().to_string_lossy()).is_empty());
    }

    #[test]
    fn keeps_only_the_latest_replies() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        for i in 0..MAX_REPLIES + 5 {
            record_from_payload(dir.path(), &stop(project.path(), json!(format!("#{i}")))).unwrap();
        }
        let listed = list(dir.path(), &project.path().to_string_lossy());
        assert_eq!(listed.len(), MAX_REPLIES);
        assert_eq!(listed[0].text, format!("#{}", MAX_REPLIES + 4));
    }

    #[test]
    fn clips_long_replies_without_splitting_characters() {
        let long = "字".repeat(MAX_REPLY_BYTES);
        let clipped = clip_bytes(&long, MAX_REPLY_BYTES);
        assert!(clipped.len() <= MAX_REPLY_BYTES);
        assert!(clipped.ends_with('…'));
    }

    #[test]
    fn falls_back_to_the_transcript() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let transcript = dir.path().join("t.jsonl");
        let lines = [
            json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "舊的"}]}}),
            json!({"type": "user", "message": {"content": "問題"}}),
            json!({"type": "assistant", "message": {"content": [
                {"type": "tool_use", "name": "Bash"},
                {"type": "text", "text": "新的回覆"}
            ]}}),
            json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Read"}]}}),
        ];
        fs::write(
            &transcript,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        let payload = json!({
            "hook_event_name": "Stop",
            "cwd": project.path(),
            "transcript_path": transcript,
        })
        .to_string();
        let store = dir.path().join("replies");
        record_from_payload(&store, &payload).unwrap();
        assert_eq!(
            list(&store, &project.path().to_string_lossy())[0].text,
            "新的回覆"
        );
    }

    fn claude_prompt(lines: &[Value]) -> Option<String> {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.jsonl");
        let text: Vec<String> = lines.iter().map(Value::to_string).collect();
        fs::write(&path, text.join("\n")).unwrap();
        claude_prompt_in_transcript(&path)
    }

    fn user(content: impl Into<Value>) -> Value {
        json!({"type": "user", "message": {"role": "user", "content": content.into()}})
    }

    fn queued(prompt: &str) -> Value {
        json!({"type": "attachment", "attachment": {"type": "queued_command", "prompt": prompt}})
    }

    const NOTE: &str = "<task-notification>\n<task-id>x</task-id>\n</task-notification>";

    #[test]
    fn claude_prompt_skips_what_the_user_did_not_type() {
        let tool_result = user(json!([{"type": "tool_result", "content": "輸出"}]));
        let mut meta = user("系統說明");
        meta["isMeta"] = json!(true);
        let mut side = user("子代理任務");
        side["isSidechain"] = json!(true);
        let mut summary = user("This session is being continued");
        summary["isCompactSummary"] = json!(true);
        let lines = [
            user("舊問題"),
            user(json!([{"type": "image"}, {"type": "text", "text": "[Image #1] 新問題"}])),
            tool_result,
            meta,
            side,
            summary,
            user("<bash-input>cat secret</bash-input>"),
            user("<bash-stdout>secret</bash-stdout>"),
            user("<local-command-stdout>ok</local-command-stdout>"),
            queued(NOTE),
        ];
        assert_eq!(claude_prompt(&lines).as_deref(), Some("[Image #1] 新問題"));
        assert_eq!(claude_prompt(&lines[2..]), None);
    }

    #[test]
    fn claude_prompt_includes_messages_sent_while_working() {
        let lines = [
            user("舊的"),
            user("先做 A"),
            queued("再做 B"),
            queued("還有 C"),
        ];
        assert_eq!(
            claude_prompt(&lines).as_deref(),
            Some("先做 A\n\n再做 B\n\n還有 C")
        );
    }

    #[test]
    fn claude_prompt_is_empty_for_background_notifications() {
        assert_eq!(claude_prompt(&[user("舊問題"), user(NOTE)]), None);
        assert_eq!(
            claude_prompt(&[user("舊問題"), user(NOTE), queued("補一句")]).as_deref(),
            Some("補一句")
        );
        assert_eq!(
            claude_prompt(&[user(format!("{NOTE}\n繼續做"))]).as_deref(),
            Some("繼續做")
        );
    }

    #[test]
    fn claude_prompt_restores_slash_commands() {
        let goal = "<command-name>/goal</command-name>\n  <command-message>goal</command-message>\n  <command-args>全部做完</command-args>";
        assert_eq!(
            claude_prompt(&[user(goal)]).as_deref(),
            Some("/goal 全部做完")
        );
        let review = "<command-message>cross-review</command-message>\n<command-name>/cross-review</command-name>";
        assert_eq!(
            claude_prompt(&[user(review)]).as_deref(),
            Some("/cross-review")
        );
        let wrapped = "<system-reminder>\n說明\n</system-reminder>\n你好";
        assert_eq!(claude_prompt(&[user(wrapped)]).as_deref(), Some("你好"));
    }

    #[test]
    fn stores_the_prompt_with_the_reply_and_reads_old_files() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let path = project.path().to_string_lossy().into_owned();
        let transcript = dir.path().join("t.jsonl");
        let long = "字".repeat(MAX_PROMPT_BYTES);
        fs::write(&transcript, user(long).to_string()).unwrap();
        let store = dir.path().join("replies");
        create_private_dir(&store).unwrap();
        fs::write(
            file_for(&store, &path),
            "{\"id\":\"old\",\"at\":1,\"agent\":\"claude\",\"text\":\"舊版存的\"}\n",
        )
        .unwrap();
        let payload = json!({
            "hook_event_name": "Stop",
            "cwd": project.path(),
            "transcript_path": transcript,
            "last_assistant_message": "好",
        });
        record_from_payload(&store, &payload.to_string()).unwrap();
        let listed = list(&store, &path);
        let prompt = listed[0].prompt.as_deref().unwrap();
        assert!(prompt.len() <= MAX_PROMPT_BYTES && prompt.ends_with('…'));
        assert_eq!(listed[1].text, "舊版存的");
        assert_eq!(listed[1].prompt, None);
    }

    #[test]
    fn ignores_other_events_and_empty_replies() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        assert!(record_from_payload(dir.path(), &stop(project.path(), json!("  "))).is_none());
        let prompt = json!({"hook_event_name": "UserPromptSubmit", "cwd": project.path(), "last_assistant_message": "x"});
        assert!(record_from_payload(dir.path(), &prompt.to_string()).is_none());
        let agy = json!({"hookEventName": "Stop", "cwd": project.path()});
        assert!(record_from_payload(dir.path(), &agy.to_string()).is_none());
        assert!(record_from_payload(dir.path(), "not json").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn only_the_user_can_read_the_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let store = dir.path().join("replies");
        record_from_payload(&store, &stop(project.path(), json!("secret"))).unwrap();
        let file = file_for(&store, &project.path().to_string_lossy());
        assert_eq!(
            fs::metadata(file).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata(&store).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }

    #[test]
    fn writes_unique_review_temp_files_and_prunes_stale_ones() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("argus-review");
        assert!(write_temp_in(&store, "   ", REVIEW_TEMP_TTL).is_err());

        let a = write_temp_in(&store, "  第一份回覆  ", REVIEW_TEMP_TTL).unwrap();
        let b = write_temp_in(&store, "第二份回覆", REVIEW_TEMP_TTL).unwrap();
        assert_ne!(a, b);
        assert!(a.starts_with(&store));
        assert_eq!(a.extension().and_then(|e| e.to_str()), Some("md"));
        assert_eq!(fs::read_to_string(&a).unwrap(), "第一份回覆");
        assert_eq!(fs::read_to_string(&b).unwrap(), "第二份回覆");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&a).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(&store).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }

        // ttl = 0 時下次寫入會清掉舊的 review-*.md，但不碰其他檔案
        let keep = store.join("other.txt");
        fs::write(&keep, "keep").unwrap();
        let c = write_temp_in(&store, "第三份", Duration::ZERO).unwrap();
        assert!(!a.exists());
        assert!(!b.exists());
        assert!(c.exists());
        assert!(keep.exists());
    }

    #[test]
    fn stores_codex_turn_complete_replies() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let subdir = project.path().join("sub");
        fs::create_dir_all(&subdir).unwrap();
        let store = dir.path().join("replies");
        let payload = json!({
            "type": "agent-turn-complete",
            "thread-id": "thr-42",
            "turn-id": "turn-1",
            "cwd": subdir,
            "input-messages": ["幫我看一下"],
            "last-assistant-message": "已經修好了。",
        });
        let origin = ReplyOrigin {
            project: Some(project.path().to_string_lossy().into_owned()),
            tab: Some("tab-c".into()),
        };
        let id = record_codex_value(&store, &payload, &origin).unwrap();
        let listed = list(&store, &project.path().to_string_lossy());
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, id);
        assert_eq!(listed[0].agent, "codex");
        assert_eq!(listed[0].session.as_deref(), Some("thr-42"));
        assert_eq!(listed[0].text, "已經修好了。");
        assert_eq!(listed[0].prompt.as_deref(), Some("幫我看一下"));
        assert_eq!(listed[0].tab.as_deref(), Some("tab-c"));

        // 其他事件或空白回覆不存
        let other = json!({
            "type": "other-event",
            "cwd": project.path(),
            "last-assistant-message": "ignored",
        });
        assert!(record_codex_value(&store, &other, &ReplyOrigin::default()).is_none());
        let empty = json!({
            "type": "agent-turn-complete",
            "cwd": project.path(),
            "last-assistant-message": "   ",
        });
        assert!(record_codex_value(&store, &empty, &ReplyOrigin::default()).is_none());
    }

    #[test]
    fn stores_agy_stop_replies_from_transcript() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let logs = dir.path().join("logs");
        fs::create_dir_all(&logs).unwrap();

        let compact = logs.join("transcript.jsonl");
        let full = logs.join("transcript_full.jsonl");
        let lines = [
            json!({"step_index": 0, "type": "USER_INPUT", "content": "第一題"}),
            json!({"step_index": 1, "type": "PLANNER_RESPONSE", "content": "第一題回覆"}),
            json!({"step_index": 2, "type": "USER_INPUT", "content": "<USER_REQUEST>\n第二題\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n時間\n</ADDITIONAL_METADATA>"}),
            json!({"step_index": 3, "type": "PLANNER_RESPONSE", "tool_calls": [{"name": "read_file"}]}),
            json!({"step_index": 4, "type": "GENERIC", "content": "tool output"}),
            json!({"step_index": 5, "type": "PLANNER_RESPONSE", "content": "第二題完整回覆"}),
        ];
        fs::write(
            &full,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        // 精簡版內容刻意不同，確認傳入 transcript.jsonl 時會優先讀未截斷的 transcript_full.jsonl
        fs::write(
            &compact,
            json!({"step_index": 5, "type": "PLANNER_RESPONSE", "content": "截斷版"}).to_string(),
        )
        .unwrap();

        let store = dir.path().join("replies");
        let payload = json!({
            "hookEventName": "Stop",
            "conversationId": "conv-1",
            "cwd": project.path(),
            "terminationReason": "NO_TOOL_CALL",
            "transcriptPath": compact,
        });
        let id = record_from_value(&store, &payload, &ReplyOrigin::default()).unwrap();
        let listed = list(&store, &project.path().to_string_lossy());
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, id);
        assert_eq!(listed[0].agent, "agy");
        assert_eq!(listed[0].session.as_deref(), Some("conv-1"));
        assert_eq!(listed[0].text, "第二題完整回覆");
        assert_eq!(listed[0].prompt.as_deref(), Some("第二題"));

        // 使用者取消的回合不存
        let canceled = json!({
            "hookEventName": "Stop",
            "conversationId": "conv-1",
            "cwd": project.path(),
            "terminationReason": "USER_CANCELED",
            "transcriptPath": full,
        });
        assert!(record_from_value(&store, &canceled, &ReplyOrigin::default()).is_none());

        // 本輪沒有回覆（最後是 USER_INPUT + tool）時，不應重複存上一輪的回覆
        let no_reply = logs.join("no_reply.jsonl");
        fs::write(
            &no_reply,
            [
                json!({"step_index": 0, "type": "PLANNER_RESPONSE", "content": "舊回覆"}),
                json!({"step_index": 1, "type": "USER_INPUT", "content": "新問題"}),
                json!({"step_index": 2, "type": "PLANNER_RESPONSE", "tool_calls": [{"name": "run_command"}]}),
            ]
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n"),
        )
        .unwrap();
        let stopped_empty = json!({
            "hookEventName": "Stop",
            "cwd": project.path(),
            "terminationReason": "ERROR",
            "transcriptPath": no_reply,
        });
        assert!(record_from_value(&store, &stopped_empty, &ReplyOrigin::default()).is_none());
    }
}
