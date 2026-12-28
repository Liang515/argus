//! Windows 的狀態回報：hook 呼叫 `argus.exe --hook <狀態> [agent]`，經 named pipe 送回執行中的 Argus。
//!
//! macOS 的 hook 是 shell 腳本，把 OSC 7777 寫進分頁的終端機裝置；Windows（ConPTY）沒有
//! 終端機裝置可寫，所以改由 Argus 執行檔自己整理狀態與活動摘要，交給 Argus 開的 pipe，
//! 再以 `argus-hook` 事件送給前端，前端照處理 OSC 7777 的方式處理（訊息內容完全相同）。

// pipe 的接收端只有 Windows 用得到；macOS 照樣編譯與測試訊息格式
#![cfg_attr(not(windows), allow(dead_code))]

use serde::{Deserialize, Serialize};

use crate::activity;
use crate::replies::ReplyOrigin;

/// pipe 名稱與分頁 id 由 Argus 開分頁時放進環境變數，hook 從 agent 繼承。
pub const PIPE_ENV: &str = "ARGUS_PIPE";
pub const TAB_ENV: &str = "ARGUS_TAB_ID";

/// 一則訊息的上限；活動摘要已經裁短過，正常遠小於這個大小。
pub const MAX_MESSAGE: usize = 256 * 1024;

/// hook 送給 Argus 的一則訊息：哪個分頁、依序要處理的 OSC 7777 內容（不含 `7777;`）。
#[derive(Debug, PartialEq, Serialize, Deserialize, Clone)]
pub struct HookMessage {
    pub id: String,
    pub osc: Vec<String>,
}

/// Claude 只是告知、不需要使用者回應的通知類型：不改燈號。登入成功（`auth_success`）若當成
/// 等你確認，按 Enter 關掉登入畫面後會變成執行中，之後沒有 hook 就一直卡在黃燈。
/// 沒列到的類型一律當成等你確認，寧可多亮紅燈也不要漏掉。
pub const INFO_NOTIFICATIONS: &[&str] = &[
    "auth_success",
    "auth_storage_failure",
    "elicitation_complete",
    "elicitation_response",
    "agent_completed",
    "quota_auto_resume_fired",
    "quota_auto_resume_disabled",
    "plugin_notification",
];

/// Claude 的 Notification 事件要看內容才知道是「等你確認」還是「做完在等下一句」；
/// 只是告知的通知、壓縮對話後的 SessionStart（Claude 還在繼續做）回傳 None，不送燈號。
fn classify<'a>(state: &'a str, payload: &str) -> Option<&'a str> {
    if state == "idle" && payload.contains(r#""source":"compact""#) {
        return None;
    }
    if state != "notify" {
        return Some(state);
    }
    if INFO_NOTIFICATIONS
        .iter()
        .any(|kind| payload.contains(&format!(r#""notification_type":"{kind}""#)))
    {
        return None;
    }
    Some(
        if payload.contains("idle_prompt") || payload.contains("waiting for your input") {
            "done"
        } else {
            "needs-input"
        },
    )
}

/// 狀態加上活動摘要，順序和 macOS hook 寫進終端機的一樣（先燈號，前端才知道活動是哪個 agent 的）。
/// 正式程式改用 [`osc_messages_with`]，這個只留給測試。
#[cfg(test)]
pub fn osc_messages(state: &str, agent: Option<&str>, payload: &str) -> Vec<String> {
    osc_messages_with(state, agent, payload, None, &ReplyOrigin::default())
}

/// 同 [`osc_messages`]，回覆結束時另外把完整回覆存到 `replies_dir`（見 replies.rs）。
pub fn osc_messages_with(
    state: &str,
    agent: Option<&str>,
    payload: &str,
    replies_dir: Option<&std::path::Path>,
    origin: &ReplyOrigin,
) -> Vec<String> {
    let Some(state) = classify(state, payload) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    // agy 子代理的事件不代表這個分頁的狀態，只留活動
    if agent != Some("agy") || !activity::is_agy_subagent_payload(payload) {
        out.push(match agent {
            Some(agent) => format!("argus;{state};{agent}"),
            None => format!("argus;{state}"),
        });
    }
    if let Some(event) = activity::summarize_and_record(payload, replies_dir, origin)
        && let Ok(json) = serde_json::to_string(&event)
    {
        out.push(format!("argus-activity;{json}"));
    }
    out
}

/// Codex 會另開暫時對話替使用者的對話取標題、寫 recap，做完一樣觸發 `agent-turn-complete`。
/// 通知沒有欄位可以分辨，只能看內容（Codex 0.180 錄到的格式）：提示詞帶固定段落，回覆是固定欄位的 JSON。
/// 兩個條件都要符合才算，避免濾掉使用者自己要的 JSON。
fn is_codex_internal_turn(v: &serde_json::Value) -> bool {
    use serde_json::Value;
    let Some([Value::String(prompt)]) = v
        .get("input-messages")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
    else {
        return false;
    };
    let Some(Value::Object(reply)) = v
        .get("last-assistant-message")
        .and_then(Value::as_str)
        .and_then(|text| serde_json::from_str(text).ok())
    else {
        return false;
    };
    let has_only =
        |keys: &[&str]| reply.len() == keys.len() && keys.iter().all(|k| reply.contains_key(*k));
    (prompt.contains("\n\nUser prompt:\n") && has_only(&["title"]))
        || (prompt.contains("\n\nConversation:\n") && has_only(&["summary", "next_action"]))
}

/// Codex `notify` 收到的 JSON（從命令列參數傳進來）轉成一組 OSC 7777 訊息並存下回覆。
/// 只處理 `agent-turn-complete`；若帶了 `input-messages`，先送 `running`＋`prompt` 再送 `done`＋`stop`，
/// 讓近況、活動與交接流程都跟 Claude／agy 對齊。
pub fn codex_osc_messages(
    payload: &str,
    replies_dir: Option<&std::path::Path>,
    origin: &ReplyOrigin,
) -> Vec<String> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(payload) else {
        return Vec::new();
    };
    if v.get("type").and_then(serde_json::Value::as_str) != Some("agent-turn-complete") {
        return Vec::new();
    }
    if is_codex_internal_turn(&v) {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(4);
    if let Some(prompt) = activity::codex_prompt(&v)
        && let Ok(json) = serde_json::to_string(&prompt)
    {
        out.push("argus;running;codex".into());
        out.push(format!("argus-activity;{json}"));
    }
    out.push("argus;done;codex".into());
    let reply = replies_dir.and_then(|dir| crate::replies::record_codex_value(dir, &v, origin));
    if let Ok(json) = serde_json::to_string(&activity::Event::Stop {
        reply,
        background: Vec::new(),
        busy: false,
    }) {
        out.push(format!("argus-activity;{json}"));
    }
    out
}

/// 防止使用者的 Codex `notify` 命令間接再觸發 Argus hook 造成無限遞迴。
const CODEX_USER_NOTIFY_GUARD_ENV: &str = "ARGUS_CODEX_USER_NOTIFY_ACTIVE";

/// 找出 Codex 的 `config.toml` 路徑：優先用非空的 `CODEX_HOME`，否則退回 `~/.codex/config.toml`。
fn codex_config_path(
    codex_home: Option<&std::ffi::OsStr>,
    home: Option<&std::path::Path>,
) -> Option<std::path::PathBuf> {
    if let Some(dir) = codex_home.filter(|v| !v.is_empty()) {
        return Some(std::path::PathBuf::from(dir).join("config.toml"));
    }
    home.map(|dir| dir.join(".codex").join("config.toml"))
}

/// 解析 Codex `config.toml` 頂層的 `notify` 陣列：所有項目必須都是字串且命令不可為空。
fn parse_codex_user_notify(contents: &str) -> Vec<String> {
    let Ok(value) = contents.parse::<toml::Value>() else {
        return Vec::new();
    };
    let Some(items) = value.get("notify").and_then(toml::Value::as_array) else {
        return Vec::new();
    };
    let Some(argv) = items
        .iter()
        .map(|v| v.as_str().map(str::to_owned))
        .collect::<Option<Vec<_>>>()
    else {
        return Vec::new();
    };
    if argv.first().is_some_and(|program| !program.is_empty()) {
        argv
    } else {
        Vec::new()
    }
}

fn read_codex_user_notify(
    codex_home: Option<&std::ffi::OsStr>,
    home: Option<&std::path::Path>,
) -> Vec<String> {
    let Some(config) = codex_config_path(codex_home, home) else {
        return Vec::new();
    };
    let Ok(contents) = std::fs::read_to_string(config) else {
        return Vec::new();
    };
    parse_codex_user_notify(&contents)
}

/// 非阻塞啟動使用者的 Codex `notify` 命令，保持 Codex 單一 JSON 參數慣例。
/// 透過 `sys::command` 避免 Windows 閃出主控台視窗，並將標準串流導向 null：
/// macOS 的 `codex-notify.sh` 會擷取 `--hook-codex` 的 stdout 轉成 OSC 7777，
/// 隔離串流才能避免汙染終端機，也不會讓 `$(...)` 卡住等使用者命令結束。
fn spawn_codex_user_notify_argv(argv: &[String], payload: &str) -> Option<std::process::Child> {
    let (program, args) = argv.split_first()?;
    if program.is_empty() {
        return None;
    }
    crate::sys::command(program)
        .args(args)
        .arg(payload)
        .env(CODEX_USER_NOTIFY_GUARD_ENV, "1")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()
}

fn run_codex_user_notify_with(
    guard: Option<&std::ffi::OsStr>,
    codex_home: Option<&std::ffi::OsStr>,
    home: Option<&std::path::Path>,
    payload: &str,
) -> Option<std::process::Child> {
    if guard.is_some() {
        return None;
    }
    let argv = read_codex_user_notify(codex_home, home);
    spawn_codex_user_notify_argv(&argv, payload)
}

/// 在 hook 執行當下讀取使用者 `CODEX_HOME/config.toml`（或 `~/.codex/config.toml`）的 `notify` 命令並背景啟動，
/// 尊重分頁 shell 的 `CODEX_HOME` 與即時設定變更，且不阻塞 Argus 自己的燈號與回覆儲存。
fn run_codex_user_notify(payload: &str) {
    let guard = std::env::var_os(CODEX_USER_NOTIFY_GUARD_ENV);
    let codex_home = std::env::var_os("CODEX_HOME");
    let home = dirs::home_dir();
    let _ = run_codex_user_notify_with(
        guard.as_deref(),
        codex_home.as_deref(),
        home.as_deref(),
        payload,
    );
}

/// `argus --hook-codex`（macOS `codex-notify.sh` 用）：讀 stdin 的 Codex notify JSON，
/// 每行印出一則 OSC 7777 內容（無控制字元），並把回覆存進 `~/.argus/replies/`。
pub fn hook_codex_main() {
    use std::io::Read;
    let mut payload = String::new();
    if std::io::stdin()
        .take(activity::MAX_PAYLOAD)
        .read_to_string(&mut payload)
        .is_err()
    {
        return;
    }
    run_codex_user_notify(&payload);
    let replies_dir = crate::replies::default_dir();
    let origin = ReplyOrigin::from_env();
    for line in codex_osc_messages(&payload, replies_dir.as_deref(), &origin) {
        println!("{line}");
    }
}

/// 狀態只能是固定幾種，agent 只能是 agy；其他參數一律不送，避免把任意文字塞進前端。
fn parse_args(args: &[String]) -> Option<(&str, Option<&str>)> {
    let state = args.first()?.as_str();
    if !matches!(
        state,
        "idle" | "running" | "notify" | "needs-input" | "done" | "off"
    ) {
        return None;
    }
    let agent = match args.get(1).map(String::as_str) {
        None => None,
        Some("agy") => Some("agy"),
        Some(_) => return None,
    };
    Some((state, agent))
}

/// Windows agy hook 的 stdout：只有 SessionStart（`idle`）才檢查交接記號，其餘一律回 `{}`。
fn agy_hook_stdout_with(state: &str, response: impl FnOnce() -> String) -> String {
    if state == "idle" {
        response()
    } else {
        "{}".into()
    }
}

fn agy_hook_stdout(state: &str) -> String {
    agy_hook_stdout_with(state, crate::handoff::agy_hook_response)
}

/// `argus --hook <狀態> [agent]`：讀 stdin 的 hook 資料，送給 Argus 後結束。
/// `argus --hook codex <json>`：Codex `notify` 把 JSON 放在命令列參數（不讀 stdin，避免卡住）。
/// agy 的 hook 一定要在 stdout 回 JSON：`idle` 有交接記號時回 `injectSteps`，其餘印 `{}`。
pub fn hook_main(args: &[String]) {
    if args.first().map(String::as_str) == Some("codex") {
        if let Some(payload) = args.get(1)
            && payload.len() as u64 <= activity::MAX_PAYLOAD
        {
            run_codex_user_notify(payload);
            let (Ok(pipe), Ok(id)) = (std::env::var(PIPE_ENV), std::env::var(TAB_ENV)) else {
                return;
            };
            let osc = codex_osc_messages(
                payload,
                crate::replies::default_dir().as_deref(),
                &ReplyOrigin::from_env(),
            );
            if !osc.is_empty()
                && let Ok(bytes) = serde_json::to_vec(&HookMessage { id, osc })
            {
                send(&pipe, &bytes);
            }
        }
        return;
    }
    use std::io::Read;
    let parsed = parse_args(args);
    let mut payload = String::new();
    let _ = std::io::stdin()
        .take(activity::MAX_PAYLOAD)
        .read_to_string(&mut payload);
    if let Some((state, agent)) = parsed
        && let (Ok(pipe), Ok(id)) = (std::env::var(PIPE_ENV), std::env::var(TAB_ENV))
    {
        let osc = osc_messages_with(
            state,
            agent,
            &payload,
            crate::replies::default_dir().as_deref(),
            &ReplyOrigin::from_env(),
        );
        if !osc.is_empty()
            && let Ok(bytes) = serde_json::to_vec(&HookMessage { id, osc })
        {
            send(&pipe, &bytes);
        }
    }
    if let Some((state, Some("agy"))) = parsed {
        // 交接記號是給主 agent 的，子代理不能拿走
        let subagent = activity::is_agy_subagent_payload(&payload);
        println!(
            "{}",
            agy_hook_stdout(if subagent { "running" } else { state })
        );
    }
}

/// 解析 pipe 收到的訊息；格式不對或太大就丟掉。
pub fn parse_message(bytes: &[u8]) -> Option<HookMessage> {
    if bytes.len() > MAX_MESSAGE {
        return None;
    }
    let message: HookMessage = serde_json::from_slice(bytes).ok()?;
    let valid = !message.id.is_empty()
        && message.id.len() <= 200
        && message.osc.len() <= 4
        && message
            .osc
            .iter()
            .all(|o| o.starts_with("argus;") || o.starts_with("argus-activity;"));
    valid.then_some(message)
}

/// 最多等 1 秒：Argus 卡住或沒開時放棄這次燈號，不拖住 agent（hook 跑完 agent 才會繼續）。
#[cfg(windows)]
fn send(pipe: &str, bytes: &[u8]) {
    use std::io::Write;
    use std::time::{Duration, Instant};
    const ERROR_PIPE_BUSY: i32 = 231;
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        match std::fs::OpenOptions::new().write(true).open(pipe) {
            Ok(mut file) => {
                let _ = file.write_all(bytes);
                return;
            }
            // 所有 pipe 執行個體都在忙（別的 hook 剛好也在送）：稍等再試
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => return,
        }
    }
}

#[cfg(not(windows))]
fn send(_pipe: &str, _bytes: &[u8]) {}

/// 每次啟動用不同名稱：同時開兩個 Argus 不會互搶，別的程式也猜不到要先佔用哪個名稱。
#[cfg(windows)]
pub fn new_pipe_name() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    format!(r"\\.\pipe\argus-{}-{nanos:x}", std::process::id())
}

/// 在背景監聽 pipe，每則訊息轉成 `argus-hook` 事件給前端。
#[cfg(windows)]
pub fn serve(app: tauri::AppHandle, name: String) {
    use tauri::Emitter;
    listen(name, move |message| {
        let _ = app.emit("argus-hook", message);
    });
}

/// 在背景接收 hook 的連線，每則合格的訊息依連線順序交給 `on_message`。
///
/// 每個連線各自讀取（慢的連線不擋住下一個連線），但結果照連線順序處理：
/// 緊接著的兩個 hook（例如 PostToolUse 後馬上 Stop）不會反過來，燈號才不會停在舊狀態。
#[cfg(windows)]
fn listen(name: String, on_message: impl Fn(HookMessage) + Send + 'static) {
    use tokio::io::AsyncReadExt;
    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
    use tokio::sync::{mpsc, oneshot};

    // 只收不送（PIPE_ACCESS_INBOUND）：連線端一定要有寫入權限，預設權限下只有目前使用者與管理員
    let create = move |first: bool| -> std::io::Result<NamedPipeServer> {
        ServerOptions::new()
            .first_pipe_instance(first)
            .access_outbound(false)
            .reject_remote_clients(true)
            .create(&name)
    };

    let (order_tx, mut order_rx) = mpsc::unbounded_channel::<oneshot::Receiver<HookMessage>>();
    tauri::async_runtime::spawn(async move {
        while let Some(result) = order_rx.recv().await {
            // 讀取失敗或格式不對的連線沒有訊息，略過
            if let Ok(message) = result.await {
                on_message(message);
            }
        }
    });

    tauri::async_runtime::spawn(async move {
        // first_pipe_instance：名稱已被別的程式佔用就不要接（避免收到假的訊息或被搶走）
        let mut server = match create(true) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("狀態回報 pipe 建立失敗：{e}");
                return;
            }
        };
        loop {
            let connected = server.connect().await.is_ok();
            let client = server;
            // 每個連線用掉一個執行個體，先開好下一個再處理；連線失敗的那個直接丟掉
            server = match create(false) {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("狀態回報 pipe 建立失敗：{e}");
                    return;
                }
            };
            if !connected {
                continue;
            }
            let (tx, rx) = oneshot::channel();
            if order_tx.send(rx).is_err() {
                return;
            }
            tauri::async_runtime::spawn(async move {
                let mut buf = Vec::new();
                let mut limited = client.take(MAX_MESSAGE as u64 + 1);
                let read = limited.read_to_end(&mut buf);
                // hook 寫完就關閉連線；卡住的連線 2 秒後放棄
                if tokio::time::timeout(std::time::Duration::from_secs(2), read)
                    .await
                    .is_ok_and(|r| r.is_ok())
                    && let Some(message) = parse_message(&buf)
                {
                    let _ = tx.send(message);
                }
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn notifications_are_classified_like_the_shell_hook() {
        assert_eq!(
            osc_messages(
                "notify",
                None,
                r#"{"notification_type":"permission_prompt"}"#
            ),
            vec!["argus;needs-input"]
        );
        assert_eq!(
            osc_messages("notify", None, r#"{"notification_type":"idle_prompt"}"#),
            vec!["argus;done"]
        );
        assert_eq!(
            osc_messages("running", Some("agy"), ""),
            vec!["argus;running;agy"]
        );
    }

    /// 工作途中自動壓縮對話後，Claude 會再送一次 SessionStart，但它還在繼續做
    #[test]
    fn compaction_leaves_the_light_alone() {
        let start =
            |source: &str| format!(r#"{{"hook_event_name":"SessionStart","source":"{source}"}}"#);
        assert!(osc_messages("idle", None, &start("compact")).is_empty());
        for source in ["startup", "resume", "clear"] {
            assert_eq!(
                osc_messages("idle", None, &start(source)),
                vec!["argus;idle"],
                "{source}"
            );
        }
    }

    #[test]
    fn agy_subagents_leave_the_light_alone() {
        let payload = |id: &str, event: &str| {
            format!(
                r#"{{"conversationId":"{id}","hookEventName":"{event}","rootConversationId":"main","toolCall":{{"name":"run_command","args":{{"CommandLine":"ls"}}}}}}"#
            )
        };
        for (state, event) in [
            ("idle", "SessionStart"),
            ("running", "PreInvocation"),
            ("done", "Stop"),
        ] {
            let osc = osc_messages(state, Some("agy"), &payload("sub", event));
            assert!(osc.is_empty(), "{state}: {osc:?}");
            let osc = osc_messages(state, Some("agy"), &payload("main", event));
            assert_eq!(osc[0], format!("argus;{state};agy"));
        }
        // 子代理做的事仍列在「活動」，只是不改燈號
        let osc = osc_messages("running", Some("agy"), &payload("sub", "PostToolUse"));
        assert_eq!(osc.len(), 1);
        assert!(osc[0].starts_with("argus-activity;"), "{osc:?}");
    }

    #[test]
    fn informational_notifications_leave_the_light_alone() {
        for kind in ["auth_success", "agent_completed", "plugin_notification"] {
            let payload = format!(r#"{{"message":"x","notification_type":"{kind}"}}"#);
            assert!(osc_messages("notify", None, &payload).is_empty(), "{kind}");
        }
        // 不認得的類型、舊版沒有類型的通知：寧可亮紅燈，不要漏掉等確認
        for payload in [
            r#"{"message":"auth_success","notification_type":"permission_prompt"}"#,
            r#"{"notification_type":"something_new"}"#,
            "{}",
        ] {
            assert_eq!(
                osc_messages("notify", None, payload),
                vec!["argus;needs-input"]
            );
        }
    }

    #[test]
    fn activity_summary_follows_the_status() {
        let payload = r#"{"hook_event_name":"UserPromptSubmit","prompt":"fix it","cwd":"C:\\p"}"#;
        let osc = osc_messages("running", None, payload);
        assert_eq!(osc.len(), 2);
        assert_eq!(osc[0], "argus;running");
        assert!(osc[1].starts_with("argus-activity;{"), "{osc:?}");
        assert!(osc[1].contains("fix it"));
    }

    #[test]
    fn only_known_states_and_agents_are_accepted() {
        assert_eq!(parse_args(&args(&["done"])), Some(("done", None)));
        assert_eq!(
            parse_args(&args(&["idle", "agy"])),
            Some(("idle", Some("agy")))
        );
        assert_eq!(parse_args(&args(&[])), None);
        assert_eq!(parse_args(&args(&["running;x"])), None);
        assert_eq!(parse_args(&args(&["running", "codex"])), None);
    }

    /// 真的開 named pipe：hook 端送出的訊息，Argus 端依序收到；格式不對的丟掉。
    #[cfg(windows)]
    #[test]
    fn messages_travel_through_the_pipe() {
        use std::sync::mpsc;
        use std::time::{Duration, Instant};
        let name = new_pipe_name();
        let (tx, rx) = mpsc::channel();
        listen(name.clone(), move |m| {
            let _ = tx.send(m);
        });
        let message = HookMessage {
            id: "tab-1".into(),
            osc: osc_messages("notify", Some("agy"), r#"{"notification_type":"x"}"#),
        };
        let bytes = serde_json::to_vec(&message).unwrap();
        // pipe 在背景建立，建好之前送出會直接失敗（和 Argus 沒開時一樣），所以重送到收到為止
        let deadline = Instant::now() + Duration::from_secs(5);
        let received = loop {
            send(&name, b"garbage");
            send(&name, &bytes);
            if let Ok(m) = rx.recv_timeout(Duration::from_millis(200)) {
                break m;
            }
            assert!(Instant::now() < deadline, "pipe 沒收到訊息");
        };
        assert_eq!(received, message);
        assert_eq!(received.osc, vec!["argus;needs-input;agy"]);

        // 連續送出的訊息照順序到達
        let states = ["running", "done", "running", "needs-input", "done", "off"];
        for (i, state) in states.iter().enumerate() {
            let m = HookMessage {
                id: format!("seq-{i}"),
                osc: vec![format!("argus;{state}")],
            };
            send(&name, &serde_json::to_vec(&m).unwrap());
        }
        // 前面重送的訊息可能還有幾則在路上，只看這一輪的
        let mut got = Vec::new();
        while got.len() < states.len() {
            let id = rx.recv_timeout(Duration::from_secs(5)).unwrap().id;
            if id.starts_with("seq-") {
                got.push(id);
            }
        }
        let want: Vec<String> = (0..states.len()).map(|i| format!("seq-{i}")).collect();
        assert_eq!(got, want);
    }

    #[test]
    fn messages_round_trip_and_bad_ones_are_dropped() {
        let message = HookMessage {
            id: "tab-1".into(),
            osc: osc_messages("done", None, "{}"),
        };
        let bytes = serde_json::to_vec(&message).unwrap();
        assert_eq!(parse_message(&bytes), Some(message));

        assert_eq!(parse_message(b"not json"), None);
        assert_eq!(parse_message(br#"{"id":"","osc":["argus;done"]}"#), None);
        assert_eq!(parse_message(br#"{"id":"t","osc":["52;c;aGk="]}"#), None);
        let huge = format!(
            r#"{{"id":"t","osc":["argus;{}"]}}"#,
            "x".repeat(MAX_MESSAGE)
        );
        assert_eq!(parse_message(huge.as_bytes()), None);
    }

    #[test]
    fn agy_stdout_only_requests_handoff_context_on_idle() {
        let mut called = 0;
        let injected = r#"{"injectSteps":[{"systemMessage":{"systemMessage":"read"}}]}"#;
        assert_eq!(
            agy_hook_stdout_with("idle", || {
                called += 1;
                injected.into()
            }),
            injected
        );
        assert_eq!(called, 1);

        for state in ["running", "done", "needs-input", "off"] {
            assert_eq!(
                agy_hook_stdout_with(state, || {
                    called += 1;
                    injected.into()
                }),
                "{}",
                "{state}"
            );
        }
        assert_eq!(called, 1);
    }

    #[test]
    fn codex_notify_emits_prompt_done_and_records_reply() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let payload = serde_json::json!({
            "type": "agent-turn-complete",
            "thread-id": "t-1",
            "cwd": project.path(),
            "input-messages": ["檢查測試"],
            "last-assistant-message": "全部通過。",
        })
        .to_string();
        let osc = codex_osc_messages(&payload, Some(dir.path()), &ReplyOrigin::default());
        assert_eq!(osc.len(), 4);
        assert_eq!(osc[0], "argus;running;codex");
        assert!(osc[1].starts_with("argus-activity;{\"k\":\"prompt\""));
        assert!(osc[1].contains("檢查測試"));
        assert_eq!(osc[2], "argus;done;codex");
        assert!(osc[3].starts_with("argus-activity;{\"k\":\"stop\",\"reply\":"));

        // 整包要能通過 pipe 驗證（最多 4 則）
        let message = HookMessage {
            id: "tab-c".into(),
            osc,
        };
        let bytes = serde_json::to_vec(&message).unwrap();
        assert_eq!(parse_message(&bytes), Some(message));

        // 沒有 input-messages 時只送 done + stop
        let minimal = serde_json::json!({
            "type": "agent-turn-complete",
            "cwd": project.path(),
        })
        .to_string();
        assert_eq!(
            codex_osc_messages(&minimal, Some(dir.path()), &ReplyOrigin::default()),
            vec!["argus;done;codex", "argus-activity;{\"k\":\"stop\"}"]
        );

        // 非 agent-turn-complete 或非 JSON 不送任何訊號
        assert!(
            codex_osc_messages(r#"{"type":"other"}"#, None, &ReplyOrigin::default()).is_empty()
        );
        assert!(codex_osc_messages("not json", None, &ReplyOrigin::default()).is_empty());
    }

    #[test]
    fn codex_title_and_recap_turns_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let turn = |prompt: &str, reply: &str| {
            let payload = serde_json::json!({
                "type": "agent-turn-complete",
                "thread-id": "t-title",
                "cwd": project.path(),
                "client": "codex-tui",
                "input-messages": [prompt],
                "last-assistant-message": reply,
            })
            .to_string();
            codex_osc_messages(&payload, Some(dir.path()), &ReplyOrigin::default())
        };
        // 從 Codex 0.180 錄到的格式
        let title_prompt = "Generate a concise, single-line task title of at most 36 characters. \
             Do not answer the request.\n\nUser prompt:\n請審查專案";
        assert!(turn(title_prompt, r#"{"title":"審查專案"}"#).is_empty());
        let recap_prompt = "Write a brief catch-up for a user returning to this task. \
             Return JSON with summary and nullable next_action.\n\nConversation:\nUser: 請審查專案";
        assert!(turn(recap_prompt, r#"{"summary":"已審查。","next_action":null}"#).is_empty());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);

        // 使用者自己要 JSON，或訊息裡剛好有同樣字樣，都照常處理
        assert_eq!(turn("給我標題 JSON", r#"{"title":"審查專案"}"#).len(), 4);
        assert_eq!(turn(title_prompt, "這段提示詞寫得不錯。").len(), 4);
        assert_eq!(turn(title_prompt, r#"{"title":"a","body":"b"}"#).len(), 4);
    }

    #[test]
    fn codex_config_path_respects_non_empty_codex_home_and_falls_back_to_home() {
        use std::ffi::OsStr;
        use std::path::{Path, PathBuf};

        let home = Path::new("/users/alice");
        assert_eq!(
            codex_config_path(Some(OsStr::new("/custom/codex")), Some(home)),
            Some(PathBuf::from("/custom/codex").join("config.toml"))
        );
        // 空的 CODEX_HOME 不可落成相對路徑 ./config.toml，必須退回 ~/.codex/config.toml
        assert_eq!(
            codex_config_path(Some(OsStr::new("")), Some(home)),
            Some(home.join(".codex").join("config.toml"))
        );
        assert_eq!(
            codex_config_path(None, Some(home)),
            Some(home.join(".codex").join("config.toml"))
        );
        assert_eq!(codex_config_path(None, None), None);
    }

    #[test]
    fn parse_codex_user_notify_validates_string_array() {
        assert_eq!(
            parse_codex_user_notify(r#"notify = ["python3", "/path/notify.py", "--loud"]"#),
            vec!["python3", "/path/notify.py", "--loud"]
        );
        // 未設定、空陣列、非陣列、含非字串、空命令、損壞 TOML 一律視為未設定
        for raw in [
            "",
            "model = 'o3'",
            "notify = []",
            "notify = 'echo hi'",
            "notify = [123, 'echo']",
            "notify = ['echo', 42]",
            "notify = ['', 'arg']",
            "not valid toml [[[",
        ] {
            assert!(
                parse_codex_user_notify(raw).is_empty(),
                "expected empty for: {raw}"
            );
        }
    }

    #[test]
    fn read_codex_user_notify_reads_from_codex_home_or_home() {
        let dir = tempfile::tempdir().unwrap();
        let custom = dir.path().join("custom-codex");
        let home = dir.path().join("home");
        std::fs::create_dir_all(&custom).unwrap();
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::write(custom.join("config.toml"), r#"notify = ["custom-cmd"]"#).unwrap();
        std::fs::write(
            home.join(".codex/config.toml"),
            r#"notify = ["home-cmd", "-n"]"#,
        )
        .unwrap();

        assert_eq!(
            read_codex_user_notify(Some(custom.as_os_str()), Some(&home)),
            vec!["custom-cmd"]
        );
        assert_eq!(
            read_codex_user_notify(Some(std::ffi::OsStr::new("")), Some(&home)),
            vec!["home-cmd", "-n"]
        );
        assert_eq!(
            read_codex_user_notify(None, Some(&home)),
            vec!["home-cmd", "-n"]
        );
    }

    #[cfg(unix)]
    #[test]
    fn spawn_codex_user_notify_passes_payload_and_sets_guard_without_leaking_stdio() {
        let dir = tempfile::tempdir().unwrap();
        let out_file = dir.path().join("received.txt");
        let guard_file = dir.path().join("guard.txt");
        let script = dir.path().join("notify.sh");
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\necho 'noisy stdout that must not leak'\nprintf '%s|%s' \"$1\" \"$2\" > '{}'\nprintf '%s' \"${}\" > '{}'\n",
                out_file.display(),
                CODEX_USER_NOTIFY_GUARD_ENV,
                guard_file.display(),
            ),
        )
        .unwrap();
        let payload = r#"{"type":"agent-turn-complete","last-assistant-message":"hi"}"#;
        let argv = args(&["sh", &script.to_string_lossy(), "--tag"]);
        let mut child = spawn_codex_user_notify_argv(&argv, payload).expect("spawn failed");
        assert!(child.wait().unwrap().success());
        assert_eq!(
            std::fs::read_to_string(&out_file).unwrap(),
            format!("--tag|{payload}")
        );
        assert_eq!(std::fs::read_to_string(&guard_file).unwrap(), "1");

        // 不存在的命令失敗時靜默回傳 None，不 panic
        assert!(
            spawn_codex_user_notify_argv(&args(&["/nonexistent/argus-test-notify"]), payload)
                .is_none()
        );
        assert!(spawn_codex_user_notify_argv(&[], payload).is_none());

        // 已有遞迴防護旗標時不得再次啟動
        let codex_home = dir.path().join("codex-home");
        std::fs::create_dir_all(&codex_home).unwrap();
        let config = format!("notify = ['sh', '{}', '--from-config']\n", script.display());
        std::fs::write(codex_home.join("config.toml"), config).unwrap();
        assert!(
            run_codex_user_notify_with(
                Some(std::ffi::OsStr::new("1")),
                Some(codex_home.as_os_str()),
                None,
                payload,
            )
            .is_none()
        );
        let mut from_cfg =
            run_codex_user_notify_with(None, Some(codex_home.as_os_str()), None, payload)
                .expect("spawn from config failed");
        assert!(from_cfg.wait().unwrap().success());
        assert_eq!(
            std::fs::read_to_string(&out_file).unwrap(),
            format!("--from-config|{payload}")
        );
    }
}
