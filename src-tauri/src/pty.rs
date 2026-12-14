//! 每個分頁一個 PTY session：在專案目錄啟動 shell（macOS：login shell；Windows：PowerShell），
//! 輸出經 Channel 串流回前端。

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, State};

use crate::integration::Integration;

/// 輸出批次送出的最長等待時間（約一個畫面更新週期）。
const FLUSH_INTERVAL: Duration = Duration::from_millis(8);
/// 單批輸出上限，避免大量輸出時一次塞爆前端。
const MAX_BATCH: usize = 256 * 1024;

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    shell_pid: Option<u32>,
}

pub struct PtyManager {
    sessions: Mutex<HashMap<String, Session>>,
    integration: Option<Integration>,
}

impl PtyManager {
    pub fn new(integration: Option<Integration>) -> Self {
        Self {
            sessions: Mutex::default(),
            integration,
        }
    }

    /// 前景有程式（不是 shell 本身）在跑的分頁數，結束 App 前用來決定要不要確認。
    pub fn busy_count(&self) -> usize {
        let sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        sessions.values().filter(|s| is_busy(s)).count()
    }

    pub fn kill_all(&self) {
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        for (_, mut s) in sessions.drain() {
            let _ = s.killer.kill();
        }
    }
}

#[derive(Clone, Serialize)]
struct PtyExit {
    id: String,
}

/// 從 GUI App 繼承的環境變數整理成子行程環境：
/// 移除巢狀 Claude Code / Argus 會誤判的變數，補上終端機、UTF-8 設定與 `extra`。
fn child_env(
    parent: impl IntoIterator<Item = (String, String)>,
    extra: Vec<(String, String)>,
) -> Vec<(String, String)> {
    // Windows 的環境變數名稱不分大小寫
    let name = |k: &str| {
        if cfg!(windows) {
            k.to_ascii_uppercase()
        } else {
            k.to_string()
        }
    };
    let mut env: Vec<(String, String)> = parent
        .into_iter()
        .filter(|(k, _)| {
            let k = name(k);
            !(k == "CLAUDECODE" || k.starts_with("CLAUDE_CODE_") || k.starts_with("ARGUS_"))
        })
        .filter(|(k, _)| !matches!(name(k).as_str(), "TERM" | "COLORTERM" | "TERM_PROGRAM"))
        .collect();
    // macOS 的 GUI App 沒有 LANG，補上 UTF-8 才不會亂碼。Windows 不用 LANG 決定編碼，
    // 補了反而會讓 git 等工具改用英文訊息
    if !cfg!(windows) && !env.iter().any(|(k, _)| k == "LANG") {
        env.push(("LANG".into(), "en_US.UTF-8".into()));
    }
    env.push(("TERM".into(), "xterm-256color".into()));
    env.push(("COLORTERM".into(), "truecolor".into()));
    env.push(("TERM_PROGRAM".into(), "Argus".into()));
    env.extend(extra);
    env
}

/// Argus 專屬變數：分頁 id、專案路徑、終端機裝置路徑（給 hook 回報狀態），zsh 再加上 ZDOTDIR 包裝。
fn argus_env(
    tab_id: &str,
    project: &str,
    tty: Option<&Path>,
    shell: &str,
    integration: Option<&Integration>,
) -> Vec<(String, String)> {
    let mut extra = vec![
        ("ARGUS_TAB_ID".to_string(), tab_id.to_string()),
        (crate::replies::PROJECT_ENV.into(), project.to_string()),
    ];
    if let Some(tty) = tty {
        extra.push(("ARGUS_TTY".into(), tty.to_string_lossy().into_owned()));
    }
    if let Some(integration) = integration {
        if let Some(pipe) = &integration.pipe {
            extra.push((crate::hook::PIPE_ENV.into(), pipe.clone()));
        }
        extra.push((
            "ARGUS_HOOKS".into(),
            integration.hooks_file.to_string_lossy().into_owned(),
        ));
        if !integration.codex_notify.is_empty() {
            extra.push((
                crate::integration::CODEX_NOTIFY_ENV.into(),
                integration.codex_notify.clone(),
            ));
        }
        if Path::new(shell).file_name().is_some_and(|n| n == "zsh") {
            if let Ok(user_zdotdir) = std::env::var("ZDOTDIR") {
                extra.push(("ARGUS_USER_ZDOTDIR".into(), user_zdotdir));
            }
            extra.push((
                "ZDOTDIR".into(),
                integration.zsh_dir.to_string_lossy().into_owned(),
            ));
        }
    }
    extra
}

/// 分頁要啟動的 shell 與參數。
#[cfg(not(windows))]
fn shell(_hooks: bool) -> (String, Vec<String>) {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    // login shell 會載入 .zprofile / .zshrc，GUI App 才拿得到使用者的 PATH。
    (shell, vec!["-l".into()])
}

/// Windows 版的 `claude` 與 `codex` 包裝（同 zsh 的函式）：在使用者的 profile 之後定義，
/// 執行 claude 時自動帶上狀態回報 hooks，執行 codex 時帶上 `-c notify=[...]`（不改寫 `~/.codex/config.toml`）。
/// 使用者的 alias 會蓋過函式，所以先移除（`-ErrorAction Ignore`：沒有 alias 時也不在 `$Error` 留紀錄）。
/// 找真正的執行檔時只看 Application（.exe、npm 的 .cmd；不然會找到函式自己，.ps1 也可能被執行原則擋下）。
/// PowerShell 函式不會把管線輸入交給裡面的程式，`git diff | claude -p` 要自己轉交；沒有管線時不能轉，互動畫面要用原本的輸入。
/// 不能有雙引號：整段是一個命令列參數。
#[cfg(windows)]
const POWERSHELL_WRAPPERS: &str = "Remove-Item Alias:claude -Force -ErrorAction Ignore; \
function global:claude { \
$c = Get-Command claude -CommandType Application -ErrorAction Ignore | Select-Object -First 1; \
if (-not $c) { Write-Error 'claude: command not found'; return }; \
if ($MyInvocation.ExpectingInput) { $input | & $c.Source --settings $env:ARGUS_HOOKS @args } \
else { & $c.Source --settings $env:ARGUS_HOOKS @args } }; \
Remove-Item Alias:codex -Force -ErrorAction Ignore; \
function global:codex { \
$c = Get-Command codex -CommandType Application -ErrorAction Ignore | Select-Object -First 1; \
if (-not $c) { Write-Error 'codex: command not found'; return }; \
if ($env:ARGUS_CODEX_NOTIFY) { \
if ($MyInvocation.ExpectingInput) { $input | & $c.Source -c $env:ARGUS_CODEX_NOTIFY @args } \
else { & $c.Source -c $env:ARGUS_CODEX_NOTIFY @args } \
} else { \
if ($MyInvocation.ExpectingInput) { $input | & $c.Source @args } \
else { & $c.Source @args } } }";

/// Windows：有裝 PowerShell 7（pwsh）就用它，否則用系統內建的 Windows PowerShell。
#[cfg(windows)]
fn shell(hooks: bool) -> (String, Vec<String>) {
    let shell = crate::sys::find_in_path("pwsh")
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "powershell.exe".into());
    let mut args = vec!["-NoLogo".to_string()];
    if hooks {
        // -NoExit：執行完包裝後留在互動模式；使用者的 profile 照常先載入
        args.extend([
            "-NoExit".into(),
            "-Command".into(),
            POWERSHELL_WRAPPERS.into(),
        ]);
    }
    (shell, args)
}

fn build_command(
    cwd: &str,
    hooks: bool,
    extra: impl Fn(&str) -> Vec<(String, String)>,
) -> CommandBuilder {
    let (shell, args) = shell(hooks);
    let extra = extra(&shell);
    let mut cmd = CommandBuilder::new(&shell);
    cmd.args(args);
    cmd.env_clear();
    #[cfg(not(windows))]
    let wraps_zsh = hooks && Path::new(&shell).file_name().is_some_and(|n| n == "zsh");
    for (k, v) in child_env(std::env::vars().filter(|(k, _)| k != "ZDOTDIR"), extra) {
        // Windows：PATH 換成最新的（見 sys::current_path），不用重開 Argus 就找得到剛裝的 agent
        #[cfg(windows)]
        let v = if k.eq_ignore_ascii_case("PATH") {
            crate::sys::current_path()
        } else {
            v
        };
        // 非 zsh 的 Unix shell（bash、fish…）：補上已存在的 ~/.local/bin；zsh 由 .argus/zsh/.zshrc 補在最後
        #[cfg(not(windows))]
        let v = if !wraps_zsh && k == "PATH" {
            match dirs::home_dir() {
                Some(home) => crate::sys::with_agent_dirs(&v, &home),
                None => v,
            }
        } else {
            v
        };
        cmd.env(k, v);
    }
    let dir = if Path::new(cwd).is_dir() {
        cwd.to_string()
    } else {
        dirs::home_dir()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| if cfg!(windows) { r"C:\" } else { "/" }.into())
    };
    cmd.cwd(dir);
    cmd
}

#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    state: State<'_, PtyManager>,
    id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
) -> Result<bool, String> {
    // 資料夾不見了（例如改名）會退回家目錄開啟，回傳 true 讓前端提示使用者
    let cwd_missing = !Path::new(&cwd).is_dir();
    let pair = native_pty_system()
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;
    // Windows（ConPTY）沒有終端機裝置路徑，hook 改經 named pipe 回報（見 hook.rs）
    #[cfg(unix)]
    let tty = pair.master.tty_name();
    #[cfg(not(unix))]
    let tty: Option<std::path::PathBuf> = None;
    let command = build_command(&cwd, state.integration.is_some(), |shell| {
        argus_env(&id, &cwd, tty.as_deref(), shell, state.integration.as_ref())
    });
    let mut child = pair
        .slave
        .spawn_command(command)
        .map_err(|e| e.to_string())?;
    // 父行程不保留 slave，shell 結束時 reader 才會收到 EOF。
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let session = Session {
        killer: child.clone_killer(),
        shell_pid: child.process_id(),
        master: pair.master,
        writer,
    };
    if let Some(mut old) = state
        .sessions
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id.clone(), session)
    {
        let _ = old.killer.kill();
    }

    // 回收子行程，避免 zombie。
    thread::spawn(move || {
        let _ = child.wait();
    });

    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    thread::spawn(move || {
        let mut buf = [0u8; 64 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });

    // 把零碎輸出合併成批次再送；原始 bytes 交給 xterm 解碼，中文不會被切壞。
    thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let mut batch = first;
            let deadline = Instant::now() + FLUSH_INTERVAL;
            while batch.len() < MAX_BATCH {
                let remaining = deadline.saturating_duration_since(Instant::now());
                match rx.recv_timeout(remaining) {
                    Ok(more) => batch.extend_from_slice(&more),
                    Err(_) => break,
                }
            }
            if on_data.send(InvokeResponseBody::Raw(batch)).is_err() {
                break;
            }
        }
        let _ = app.emit("pty-exit", PtyExit { id });
    });

    Ok(cwd_missing)
}

#[tauri::command]
pub fn pty_write(state: State<'_, PtyManager>, id: String, data: String) -> Result<(), String> {
    let mut sessions = state.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions.get_mut(&id).ok_or("session not found")?;
    session
        .writer
        .write_all(data.as_bytes())
        .and_then(|_| session.writer.flush())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_resize(
    state: State<'_, PtyManager>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions.get(&id).ok_or("session not found")?;
    session
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_kill(state: State<'_, PtyManager>, id: String) -> Result<(), String> {
    let removed = state
        .sessions
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&id);
    if let Some(mut s) = removed {
        let _ = s.killer.kill();
    }
    Ok(())
}

/// shell 前景是否有其他程式在跑（例如 claude），關分頁前用來決定要不要確認。
#[tauri::command]
pub fn pty_is_busy(state: State<'_, PtyManager>, id: String) -> Result<bool, String> {
    let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
    Ok(sessions.get(&id).is_some_and(is_busy))
}

/// 前景正在執行的是不是已知互動式 agent（`"claude"` / `"agy"` / `"codex"`）。
/// 供「送去既有分頁審查」在燈號未亮但分頁忙碌時做備援判斷，不用於觸發啟動後的自動填入。
#[tauri::command]
pub fn pty_foreground_agent(
    state: State<'_, PtyManager>,
    id: String,
) -> Result<Option<String>, String> {
    let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
    Ok(sessions
        .get(&id)
        .and_then(foreground_agent)
        .map(str::to_string))
}

/// 前景行程群組不是 shell，就代表有程式（agent、npm run dev…）在跑。
#[cfg(unix)]
fn is_busy(session: &Session) -> bool {
    match (session.master.process_group_leader(), session.shell_pid) {
        (Some(fg), Some(shell)) => fg as u32 != shell,
        _ => false,
    }
}

/// Windows 沒有前景行程群組：shell 還活著、而且底下有子行程（agent、npm run dev…）就算在忙。
/// 已知限制：從 PowerShell 直接開的 GUI 程式（例如 `notepad a.txt`）開著時也會算忙碌。
#[cfg(windows)]
fn is_busy(session: &Session) -> bool {
    session.shell_pid.is_some_and(shell_has_child)
}

/// 一次快照同時確認 shell 本身還在：shell 結束後，Windows 不會改掉它留下的子行程的父行程編號，
/// 只看「父行程是 pid」的話，已關閉的分頁會一直被當成在忙。
#[cfg(windows)]
fn shell_has_child(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    // SAFETY：只讀取行程快照，handle 用完就關；PROCESSENTRY32W 依文件先設好 dwSize。
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return false;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut shell_alive = false;
        let mut child = false;
        let mut ok = Process32FirstW(snapshot, &mut entry) != 0;
        while ok {
            if entry.th32ProcessID == pid {
                shell_alive = true;
            } else if entry.th32ParentProcessID == pid && !is_console_host(&entry.szExeFile) {
                child = true;
            }
            ok = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
        shell_alive && child
    }
}

/// conhost／OpenConsole 是 ConPTY 自己的輔助行程，不算使用者啟動的程式。
#[cfg_attr(not(windows), allow(dead_code))]
fn is_console_host_name(name: &str) -> bool {
    name.eq_ignore_ascii_case("conhost.exe") || name.eq_ignore_ascii_case("OpenConsole.exe")
}

#[cfg(windows)]
fn is_console_host(exe: &[u16]) -> bool {
    let len = exe.iter().position(|&c| c == 0).unwrap_or(exe.len());
    is_console_host_name(&String::from_utf16_lossy(&exe[..len]))
}

/// 取出路徑最後一段檔名（同時支援 POSIX `/` 與 Windows `\`）。
fn file_basename(raw: &str) -> &str {
    raw.rsplit(['/', '\\']).next().unwrap_or(raw)
}

/// 去掉檔名尾端的 Windows 可執行副檔名（不分大小寫）。
fn strip_exec_ext(name: &str) -> &str {
    for ext in [".exe", ".cmd", ".bat", ".com"] {
        if name.len() > ext.len() && name[name.len() - ext.len()..].eq_ignore_ascii_case(ext) {
            return &name[..name.len() - ext.len()];
        }
    }
    name
}

/// 去掉腳本檔名尾端的 JS 副檔名（不分大小寫）。
fn strip_js_ext(name: &str) -> &str {
    for ext in [".js", ".mjs", ".cjs"] {
        if name.len() > ext.len() && name[name.len() - ext.len()..].eq_ignore_ascii_case(ext) {
            return &name[..name.len() - ext.len()];
        }
    }
    name
}

/// 從執行檔名稱或路徑最後一段辨識 agent（不看父目錄）。
fn agent_from_name(raw: &str) -> Option<&'static str> {
    let stem = strip_exec_ext(file_basename(raw).trim_start_matches('-'));
    if stem.eq_ignore_ascii_case("claude") {
        Some("claude")
    } else if stem.eq_ignore_ascii_case("agy") {
        Some("agy")
    } else if stem.eq_ignore_ascii_case("codex") {
        Some("codex")
    } else {
        None
    }
}

/// 從完整執行檔路徑辨識 agent：除了檔名本身，也涵蓋原生版 Claude Code 的版本號路徑
/// （例如 `~/.local/share/claude/versions/2.1.346`）與 npm 套件目錄結構。
fn agent_from_exec_path(path: &str) -> Option<&'static str> {
    if let Some(agent) = agent_from_name(path) {
        return Some(agent);
    }
    let parts: Vec<&str> = path.split(['/', '\\']).filter(|s| !s.is_empty()).collect();
    for pair in parts.windows(2) {
        if pair[0].eq_ignore_ascii_case("claude") && pair[1].eq_ignore_ascii_case("versions") {
            return Some("claude");
        }
        if pair[0].eq_ignore_ascii_case("@anthropic-ai")
            && pair[1].eq_ignore_ascii_case("claude-code")
        {
            return Some("claude");
        }
        if pair[0].eq_ignore_ascii_case("@openai")
            && (pair[1].eq_ignore_ascii_case("codex")
                || pair[1]
                    .get(..6)
                    .is_some_and(|p| p.eq_ignore_ascii_case("codex-")))
        {
            return Some("codex");
        }
    }
    None
}

fn is_js_runtime(raw: &str) -> bool {
    let stem = strip_exec_ext(file_basename(raw).trim_start_matches('-'));
    stem.eq_ignore_ascii_case("node")
        || stem.eq_ignore_ascii_case("nodejs")
        || stem.eq_ignore_ascii_case("bun")
        || stem.eq_ignore_ascii_case("deno")
}

/// 從 JS runtime（node / bun / deno）的參數中找出第一個腳本路徑；遇到 inline 執行或說明旗標則放棄。
fn find_js_script_arg(args: &[String]) -> Option<(usize, &str)> {
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--" {
            return args.get(i + 1).map(|s| (i + 1, s.as_str()));
        }
        if matches!(
            arg,
            "-e" | "--eval"
                | "-p"
                | "--print"
                | "-c"
                | "--check"
                | "-h"
                | "--help"
                | "-v"
                | "--version"
        ) {
            return None;
        }
        if matches!(
            arg,
            "-r" | "--require"
                | "--import"
                | "--loader"
                | "--experimental-loader"
                | "--conditions"
                | "-C"
                | "--env-file"
        ) {
            i += 2;
            continue;
        }
        if arg.starts_with('-') {
            i += 1;
            continue;
        }
        return Some((i, arg));
    }
    None
}

/// 從 JS runtime 執行的腳本路徑辨識 npm 安裝的 agent；只接受套件目錄或 `bin/` 下的腳本，
/// 避免把使用者自己專案裡的 `node ./claude.js` 誤判成 Claude Code。
fn agent_from_js_script(path: &str) -> Option<&'static str> {
    let parts: Vec<&str> = path.split(['/', '\\']).filter(|s| !s.is_empty()).collect();
    for pair in parts.windows(2) {
        if pair[0].eq_ignore_ascii_case("@anthropic-ai")
            && pair[1].eq_ignore_ascii_case("claude-code")
        {
            return Some("claude");
        }
        if pair[0].eq_ignore_ascii_case("@openai")
            && (pair[1].eq_ignore_ascii_case("codex")
                || pair[1]
                    .get(..6)
                    .is_some_and(|p| p.eq_ignore_ascii_case("codex-")))
        {
            return Some("codex");
        }
    }
    let in_known_dir = parts.iter().any(|p| p.eq_ignore_ascii_case("node_modules"))
        || parts
            .len()
            .checked_sub(2)
            .and_then(|idx| parts.get(idx))
            .is_some_and(|parent| parent.eq_ignore_ascii_case("bin"));
    if !in_known_dir {
        return None;
    }
    let stem = strip_js_ext(file_basename(path));
    if stem.eq_ignore_ascii_case("claude") {
        Some("claude")
    } else if stem.eq_ignore_ascii_case("agy") {
        Some("agy")
    } else if stem.eq_ignore_ascii_case("codex") {
        Some("codex")
    } else {
        None
    }
}

/// 明顯是非互動執行（例如 `--help`、`claude -p`、`agy --print`、`codex exec`）時回傳 true，
/// 避免把審查提示詞貼進非互動命令。
fn is_non_interactive_agent_args(agent: &str, args: &[String]) -> bool {
    let mut i = 0;
    let mut codex_first_pos: Option<&str> = None;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--" {
            break;
        }
        if matches!(arg, "-h" | "--help" | "-V" | "--version") {
            return true;
        }
        if (agent == "claude" || agent == "agy") && matches!(arg, "-p" | "--print") {
            return true;
        }
        if agent == "codex" && codex_first_pos.is_none() {
            if matches!(
                arg,
                "-c" | "--config"
                    | "-m"
                    | "--model"
                    | "-p"
                    | "--profile"
                    | "-C"
                    | "--cd"
                    | "-a"
                    | "--ask-for-approval"
                    | "-s"
                    | "--sandbox"
                    | "-i"
                    | "--image"
                    | "--add-dir"
                    | "--local-provider"
            ) {
                i += 2;
                continue;
            }
            if !arg.starts_with('-') {
                codex_first_pos = Some(arg);
            }
        }
        i += 1;
    }
    agent == "codex" && codex_first_pos == Some("exec")
}

/// 依行程的執行檔路徑與 `argv` 判斷它是不是互動中的已知 agent。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn identify_agent(exec_path: Option<&str>, argv: &[String]) -> Option<&'static str> {
    if let Some(agent) = exec_path
        .and_then(agent_from_exec_path)
        .or_else(|| argv.first().and_then(|a| agent_from_exec_path(a)))
    {
        let agent_args = argv.get(1..).unwrap_or(&[]);
        return (!is_non_interactive_agent_args(agent, agent_args)).then_some(agent);
    }
    if exec_path.is_some_and(is_js_runtime) || argv.first().is_some_and(|a| is_js_runtime(a)) {
        let rest = argv.get(1..).unwrap_or(&[]);
        let (script_idx, script) = find_js_script_arg(rest)?;
        let agent = agent_from_js_script(script)?;
        let agent_args = rest.get(script_idx + 1..).unwrap_or(&[]);
        return (!is_non_interactive_agent_args(agent, agent_args)).then_some(agent);
    }
    None
}

/// 解析 macOS `sysctl(CTL_KERN, KERN_PROCARGS2, pid)` 回傳的緩衝區：`argc (i32) + exec_path\0 + 補齊 NUL + argv[0..argc]`。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn parse_procargs2(buf: &[u8]) -> Option<(String, Vec<String>)> {
    if buf.len() < std::mem::size_of::<i32>() {
        return None;
    }
    let argc = i32::from_ne_bytes(buf[..4].try_into().ok()?);
    if argc < 0 {
        return None;
    }
    let mut i = 4;
    let exec_end = i + buf[i..].iter().position(|&b| b == 0)?;
    let exec_path = String::from_utf8_lossy(&buf[i..exec_end]).into_owned();
    i = exec_end;
    while i < buf.len() && buf[i] == 0 {
        i += 1;
    }
    let mut argv = Vec::with_capacity((argc as usize).min(64));
    for _ in 0..argc {
        if i >= buf.len() {
            break;
        }
        let end = match buf[i..].iter().position(|&b| b == 0) {
            Some(rel) => i + rel,
            None => buf.len(),
        };
        argv.push(String::from_utf8_lossy(&buf[i..end]).into_owned());
        i = (end + 1).min(buf.len());
    }
    Some((exec_path, argv))
}

/// 從 Windows 行程快照（pid, parent_pid, exe_name）裡，從 `shell_pid` 往子孫行程廣度優先找已知 agent。
/// 確認 `shell_pid` 還活著、略過 ConPTY 的 conhost／OpenConsole 子樹，涵蓋 PowerShell → cmd.exe → node.exe → codex.exe 等包裝層。
#[cfg_attr(not(windows), allow(dead_code))]
fn find_descendant_agent(shell_pid: u32, procs: &[(u32, u32, String)]) -> Option<&'static str> {
    if !procs.iter().any(|(pid, _, _)| *pid == shell_pid) {
        return None;
    }
    let mut children: HashMap<u32, Vec<(u32, &str)>> = HashMap::new();
    for (pid, ppid, exe) in procs {
        if *pid != *ppid && !is_console_host_name(exe) {
            children
                .entry(*ppid)
                .or_default()
                .push((*pid, exe.as_str()));
        }
    }
    let mut queue = VecDeque::new();
    let mut visited = HashSet::new();
    visited.insert(shell_pid);
    queue.push_back(shell_pid);
    while let Some(parent) = queue.pop_front() {
        let Some(list) = children.get(&parent) else {
            continue;
        };
        for &(pid, exe) in list {
            if !visited.insert(pid) {
                continue;
            }
            if let Some(agent) = agent_from_name(exe) {
                return Some(agent);
            }
            queue.push_back(pid);
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn foreground_agent(session: &Session) -> Option<&'static str> {
    let fg = session.master.process_group_leader()?;
    let shell = session.shell_pid?;
    if fg <= 0 || fg as u32 == shell {
        return None;
    }
    if let Some(agent) = inspect_macos_pid(fg) {
        return Some(agent);
    }
    for pid in pgrp_pids(fg) {
        if pid != fg
            && let Some(agent) = inspect_macos_pid(pid)
        {
            return Some(agent);
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn inspect_macos_pid(pid: libc::pid_t) -> Option<&'static str> {
    let procargs = macos_procargs2(pid);
    let pid_path = macos_pid_path(pid);
    let (exec_path, argv): (Option<&str>, &[String]) = match &procargs {
        Some((path, args)) => (
            Some(pid_path.as_deref().unwrap_or(path.as_str())),
            args.as_slice(),
        ),
        None => (pid_path.as_deref(), &[]),
    };
    identify_agent(exec_path, argv).or_else(|| {
        procargs
            .as_ref()
            .and_then(|(path, args)| identify_agent(Some(path.as_str()), args))
    })
}

#[cfg(target_os = "macos")]
fn macos_pid_path(pid: libc::pid_t) -> Option<String> {
    let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY：傳入有效緩衝區與大小，回傳值為寫入位元組數（<= 0 代表失敗）。
    let len = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    if len <= 0 {
        return None;
    }
    Some(String::from_utf8_lossy(&buf[..len as usize]).into_owned())
}

#[cfg(target_os = "macos")]
fn macos_procargs2(pid: libc::pid_t) -> Option<(String, Vec<String>)> {
    const MAX_PROCARGS_BYTES: usize = 1024 * 1024;
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut size: usize = 0;
    // SAFETY：先查緩衝區大小，再配置足夠空間讀取；失敗時不讀取緩衝區。
    let ok = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as libc::c_uint,
            std::ptr::null_mut(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if ok != 0 || size == 0 || size > MAX_PROCARGS_BYTES {
        return None;
    }
    let mut buf = vec![0u8; size];
    let ok = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as libc::c_uint,
            buf.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if ok != 0 || size == 0 {
        return None;
    }
    parse_procargs2(&buf[..size])
}

#[cfg(target_os = "macos")]
fn pgrp_pids(pgid: libc::pid_t) -> Vec<libc::pid_t> {
    // `<sys/proc_info.h>`: PROC_PGRP_ONLY = 2
    const PROC_PGRP_ONLY: u32 = 2;
    let elem_size = std::mem::size_of::<libc::pid_t>();
    // SAFETY：proc_listpids 的 buffersize 與回傳值單位皆為位元組；先傳 null 查詢大小，再加餘裕讀取。
    let bytes =
        unsafe { libc::proc_listpids(PROC_PGRP_ONLY, pgid as u32, std::ptr::null_mut(), 0) };
    if bytes <= 0 {
        return Vec::new();
    }
    let cap = (bytes as usize / elem_size) + 8;
    let mut pids = vec![0 as libc::pid_t; cap];
    let written = unsafe {
        libc::proc_listpids(
            PROC_PGRP_ONLY,
            pgid as u32,
            pids.as_mut_ptr().cast(),
            (cap * elem_size) as libc::c_int,
        )
    };
    if written <= 0 {
        return Vec::new();
    }
    pids.truncate((written as usize) / elem_size);
    pids
}

/// Windows：從單次行程快照沿著 shell 子孫樹找執行中的 agent（涵蓋原生執行檔與 npm `.cmd` 包裝出的子行程）。
/// 已知限制：不跨行程讀取命令列（避免誤觸防毒偵測），因此沒有獨立子執行檔的純 JS `node.exe` 包裝不在此備援範圍內，
/// 也無法像 macOS 那樣排除 `claude -p`、`codex exec` 等非互動模式（燈號未亮時這類分頁仍會被當成可直接填入）。
#[cfg(windows)]
fn foreground_agent(session: &Session) -> Option<&'static str> {
    let shell = session.shell_pid?;
    let procs = snapshot_processes()?;
    find_descendant_agent(shell, &procs)
}

#[cfg(windows)]
fn snapshot_processes() -> Option<Vec<(u32, u32, String)>> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    // SAFETY：只讀取行程快照，handle 用完就關；PROCESSENTRY32W 依文件先設好 dwSize。
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut procs = Vec::new();
        let mut ok = Process32FirstW(snapshot, &mut entry) != 0;
        while ok {
            let len = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
            procs.push((entry.th32ProcessID, entry.th32ParentProcessID, name));
            ok = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
        Some(procs)
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn foreground_agent(_session: &Session) -> Option<&'static str> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env_of(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn get<'a>(env: &'a [(String, String)], key: &str) -> Option<&'a str> {
        env.iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }

    #[test]
    fn strips_nested_claude_code_vars() {
        let env = child_env(
            env_of(&[
                ("CLAUDECODE", "1"),
                ("CLAUDE_CODE_ENTRYPOINT", "cli"),
                ("ARGUS_TTY", "/dev/ttys999"),
                ("HOME", "/Users/x"),
            ]),
            vec![],
        );
        assert_eq!(get(&env, "CLAUDECODE"), None);
        assert_eq!(get(&env, "ARGUS_TTY"), None);
        assert_eq!(get(&env, "CLAUDE_CODE_ENTRYPOINT"), None);
        assert_eq!(get(&env, "HOME"), Some("/Users/x"));
    }

    #[test]
    fn sets_terminal_vars_and_extra() {
        let env = child_env(
            env_of(&[("TERM", "dumb")]),
            argus_env("tab1", "/proj", None, "/bin/bash", None),
        );
        assert_eq!(get(&env, "TERM"), Some("xterm-256color"));
        assert_eq!(env.iter().filter(|(k, _)| k == "TERM").count(), 1);
        assert_eq!(get(&env, "COLORTERM"), Some("truecolor"));
        assert_eq!(get(&env, "ARGUS_TAB_ID"), Some("tab1"));
        assert_eq!(get(&env, "ARGUS_PROJECT"), Some("/proj"));
    }

    // Windows 不補 LANG（見 child_env）
    #[cfg(unix)]
    #[test]
    fn lang_defaults_to_utf8_but_keeps_user_value() {
        let env = child_env(env_of(&[]), vec![]);
        assert_eq!(get(&env, "LANG"), Some("en_US.UTF-8"));
        let env = child_env(env_of(&[("LANG", "zh_TW.UTF-8")]), vec![]);
        assert_eq!(get(&env, "LANG"), Some("zh_TW.UTF-8"));
    }

    /// 用真的 PowerShell 驗證：claude 函式找得到真正的 claude，帶上 --settings 與原本的參數，
    /// 使用者的 alias 不會擋掉它。
    #[cfg(windows)]
    #[test]
    fn powershell_wrapper_adds_settings() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("claude.cmd"),
            // 印出參數；有管線輸入時逐行印出（沒有管線時 stdin 是空的，more 馬上結束）
            "@echo ARGS:%*\r\n@for /f \"delims=\" %%l in ('more') do @echo STDIN:%%l\r\n",
        )
        .unwrap();
        std::fs::write(dir.path().join("codex.cmd"), "@echo CODEX:%*\r\n").unwrap();
        let path = format!(
            "{};{}",
            dir.path().display(),
            std::env::var("PATH").unwrap()
        );
        let script = format!(
            "Set-Alias claude Get-Date; Set-Alias codex Get-Date; {POWERSHELL_WRAPPERS}; \
             claude -c 'two words'; 'piped-line' | claude -p; codex resume --last; \
             Write-Output ('errors:' + $Error.Count)"
        );
        let out = std::process::Command::new("powershell.exe")
            .args(["-NoLogo", "-NoProfile", "-Command", &script])
            .env("PATH", path)
            .env("ARGUS_HOOKS", r"C:\x\hooks.json")
            .env(
                crate::integration::CODEX_NOTIFY_ENV,
                r"notify=['C:\x\argus.exe','--hook','codex']",
            )
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(
            stdout.contains(r#"ARGS:--settings C:\x\hooks.json -c "two words""#),
            "{stdout}\n{stderr}"
        );
        assert!(
            stdout.contains(r"CODEX:-c notify=['C:\x\argus.exe','--hook','codex'] resume --last"),
            "{stdout}\n{stderr}"
        );
        // 管線輸入要送進 claude（Windows PowerShell 5.1 送給外部程式時前面會加 BOM，和包裝無關）
        assert!(
            stdout
                .lines()
                .any(|l| l.starts_with("STDIN:") && l.ends_with("piped-line")),
            "{stdout}\n{stderr}"
        );
        assert!(stdout.contains("errors:0"), "{stdout}\n{stderr}");
    }

    #[cfg(unix)]
    #[test]
    fn argus_env_wraps_zsh_only() {
        let integration = Integration {
            hooks_file: "/d/hooks.json".into(),
            zsh_dir: "/d/zsh".into(),
            codex_notify: "notify=['sh','/d/codex-notify.sh']".into(),
            pipe: None,
        };
        let tty = Path::new("/dev/ttys004");
        let zsh = argus_env("t", "/p", Some(tty), "/bin/zsh", Some(&integration));
        assert_eq!(get(&zsh, "ARGUS_TTY"), Some("/dev/ttys004"));
        assert_eq!(get(&zsh, "ARGUS_HOOKS"), Some("/d/hooks.json"));
        assert_eq!(
            get(&zsh, crate::integration::CODEX_NOTIFY_ENV),
            Some("notify=['sh','/d/codex-notify.sh']")
        );
        assert_eq!(get(&zsh, "ZDOTDIR"), Some("/d/zsh"));
        let bash = argus_env("t", "/p", Some(tty), "/bin/bash", Some(&integration));
        assert_eq!(get(&bash, "ZDOTDIR"), None);
        assert_eq!(get(&bash, "ARGUS_TTY"), Some("/dev/ttys004"));
    }

    fn strs(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn identify_agent_matches_native_symlinks_and_npm_wrappers() {
        assert_eq!(
            identify_agent(Some("/Users/u/.local/bin/agy"), &strs(&["agy"])),
            Some("agy")
        );
        assert_eq!(
            identify_agent(Some(r"C:\Users\u\AppData\Local\agy\bin\AGY.EXE"), &[]),
            Some("agy")
        );
        // macOS 原生版 Claude Code：proc_pidpath 解析 symlink 後檔名是版本號而非 claude
        assert_eq!(
            identify_agent(
                Some("/Users/u/.local/share/claude/versions/2.1.346"),
                &strs(&["claude", "--settings", "/Users/u/.argus/hooks.json"]),
            ),
            Some("claude")
        );
        assert_eq!(
            identify_agent(Some("/Users/u/.local/share/claude/versions/2.1.346"), &[]),
            Some("claude")
        );
        // npm 安裝的 Claude Code 與 Codex（前景行程是 node）
        assert_eq!(
            identify_agent(
                Some("/opt/homebrew/bin/node"),
                &strs(&[
                    "node",
                    "--no-warnings",
                    "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js",
                    "--settings",
                    "/Users/u/.argus/hooks.json",
                ]),
            ),
            Some("claude")
        );
        assert_eq!(
            identify_agent(
                Some("/opt/homebrew/bin/node"),
                &strs(&[
                    "node",
                    "/opt/homebrew/bin/codex",
                    "-c",
                    "notify=['sh','/x/codex-notify.sh']",
                ]),
            ),
            Some("codex")
        );
        assert_eq!(
            identify_agent(
                Some("/opt/homebrew/bin/node"),
                &strs(&[
                    "node",
                    "/usr/local/lib/node_modules/@openai/codex/bin/codex.js",
                    "-p",
                    "work",
                ]),
            ),
            Some("codex")
        );
    }

    #[test]
    fn identify_agent_rejects_other_programs_and_non_interactive_modes() {
        assert_eq!(
            identify_agent(Some("/usr/bin/vim"), &strs(&["vim", "claude.md"])),
            None
        );
        assert_eq!(
            identify_agent(
                Some("/opt/homebrew/bin/node"),
                &strs(&["node", "./claude.js"]),
            ),
            None
        );
        assert_eq!(
            identify_agent(
                Some("/opt/homebrew/bin/node"),
                &strs(&["node", "/Users/u/claude-app/server.js"]),
            ),
            None
        );
        assert_eq!(
            identify_agent(
                Some("/opt/homebrew/bin/node"),
                &strs(&["node", "-e", "console.log('claude')"]),
            ),
            None
        );
        // 非互動模式不應貼入審查草稿
        assert_eq!(
            identify_agent(
                Some("/Users/u/.local/share/claude/versions/2.1.346"),
                &strs(&["claude", "-p", "hello"]),
            ),
            None
        );
        assert_eq!(
            identify_agent(Some("/Users/u/.local/bin/agy"), &strs(&["agy", "--help"])),
            None
        );
        assert_eq!(
            identify_agent(
                Some("/opt/homebrew/bin/codex"),
                &strs(&[
                    "codex",
                    "-c",
                    "notify=['sh','/x/codex-notify.sh']",
                    "exec",
                    "fix",
                ]),
            ),
            None
        );
        // Codex 帶初始提示詞啟動（不是 exec 子指令）仍是互動畫面
        assert_eq!(
            identify_agent(
                Some("/opt/homebrew/bin/codex"),
                &strs(&[
                    "codex",
                    "-c",
                    "notify=['sh','/x/codex-notify.sh']",
                    "review this",
                ]),
            ),
            Some("codex")
        );
    }

    #[test]
    fn parse_procargs2_extracts_exec_path_and_argv_without_env() {
        let mut buf = Vec::new();
        buf.extend_from_slice(&3i32.to_ne_bytes());
        buf.extend_from_slice(b"/Users/u/.local/bin/agy\0\0\0");
        buf.extend_from_slice(b"agy\0");
        buf.extend_from_slice(b"\0"); // 空參數也要保留
        buf.extend_from_slice(b"-c\0");
        buf.extend_from_slice(b"PATH=/usr/bin\0HOME=/Users/u\0");

        let parsed = parse_procargs2(&buf).unwrap();
        assert_eq!(parsed.0, "/Users/u/.local/bin/agy");
        assert_eq!(parsed.1, strs(&["agy", "", "-c"]));
        assert_eq!(parse_procargs2(&[0, 1]), None);
    }

    #[test]
    fn find_descendant_agent_walks_windows_process_tree() {
        // PowerShell -> cmd.exe -> node.exe -> codex.exe（npm 包裝層）
        let procs = vec![
            (100, 1, "pwsh.exe".into()),
            (101, 100, "OpenConsole.exe".into()),
            (102, 100, "cmd.exe".into()),
            (103, 102, "node.exe".into()),
            (104, 103, "codex.exe".into()),
        ];
        assert_eq!(find_descendant_agent(100, &procs), Some("codex"));

        // shell 已結束：孤兒行程不算
        assert_eq!(find_descendant_agent(999, &procs), None);

        // 非 agent 子行程回傳 None
        let busy_vim = vec![
            (200, 1, "powershell.exe".into()),
            (201, 200, "vim.exe".into()),
        ];
        assert_eq!(find_descendant_agent(200, &busy_vim), None);

        // 廣度優先：優先回傳外層正在跑的 agent，且 PID 循環不會無窮迴圈
        let nested_and_cycle = vec![
            (300, 1, "pwsh.exe".into()),
            (301, 300, "agy.exe".into()),
            (302, 301, "claude.exe".into()),
            (303, 304, "other.exe".into()),
            (304, 303, "other2.exe".into()),
        ];
        assert_eq!(find_descendant_agent(300, &nested_and_cycle), Some("agy"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_process_inspection_reads_current_process() {
        let pid = std::process::id() as libc::pid_t;
        let path = macos_pid_path(pid).expect("proc_pidpath 應讀得到目前測試行程");
        assert!(!path.is_empty());
        let (exec_path, argv) = macos_procargs2(pid).expect("KERN_PROCARGS2 應讀得到目前測試行程");
        assert!(!exec_path.is_empty());
        assert!(!argv.is_empty());
        // SAFETY：查詢目前行程群組編號
        let pgid = unsafe { libc::getpgrp() };
        let pids = pgrp_pids(pgid);
        assert!(pids.contains(&pid), "行程群組應包含自己：{pids:?}");
    }
}
