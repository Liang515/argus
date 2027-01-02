# Argus

[English](README.md)

給 coding agent 用的終端機工作區，支援 macOS（Windows 版為預覽版）。每個專案一個分頁，在裡面跑 Claude Code、Antigravity CLI（`agy`）或 Codex，一眼看出哪個 agent 正在工作、哪個在等你確認、哪個已經完成。

![Argus 示範動畫：分頁狀態燈、即時 Git 變更、HANDOFF.md 側欄、多 agent 選單與快速切換器](docs/demo.gif)

## 功能

- **每個分頁都有狀態燈**：執行中（黃色閃爍）、等你確認（紅色）、已完成（綠色）。不用切過去就知道誰需要你。綠燈角落有小黃點，代表 Claude Code 或 `agy` 已經可以繼續提問，但背景還有工作在跑，滑過去看得到說明。
- **一個啟動器管多個 agent**：從分頁列啟動或接續 Claude Code、`agy`、Codex。分頁被占用時，選的 agent 會在同資料夾的新分頁開，不會打斷原本的。
- **專案側欄**有四個小分頁：**對話**（你每一輪說的話和 agent 的回覆，以 Markdown 呈現，可「送去審查」）、**活動**（Claude 的計畫進度條，以及 Claude／`agy` 為你每句話做的每一步：讀了哪些檔、改了幾行、執行的指令成功或失敗與花費時間）、**變更**（即時 Git 狀態）、**交接**（專案裡的 `HANDOFF.md` 或 `CLAUDE.md`）。側欄較窄時，只有選中的小分頁顯示名稱，其他只顯示圖示；拉寬後會依序顯示 Finder、編輯器，最後是全部小分頁的名稱。沒在看「對話」時有新回覆，它的圖示會亮綠點。
- **跨專案「近況」總覽（⌘J）**：所有專案依最後動作時間排列，顯示狀態燈、分支、最後一句指令、改過的檔案與 Git 未提交數；分頁關掉後仍保留最後指令與改過的檔案。可搜尋（清單沒列出的較舊專案也找得到），按 Enter 直接切過去或重開分頁。
- **交接規則**：一鍵在專案的 `CLAUDE.md` 加上規則，讓 agent 隨時更新 `HANDOFF.md`。換 agent 或換人時，下一個能從上一個停下的地方接手。對 agent 說「交接」（或 `/handoff`、「更新 HANDOFF」「幫我寫交接」，也可以從 ⌘K 選），它寫完 `HANDOFF.md` 後分頁列會出現「清除對話」，由你按下才開新對話（不會自動清除）。規則會讓 `HANDOFF.md` 保持精簡：每次整份重寫成目前狀態與下一步（60 行內），舊內容移到 `HANDOFF.archive.md`，新對話只在你說「接續」時才讀。想讓所有專案都套用，把同樣的規則貼進全域的 `~/.claude/CLAUDE.md`，側欄就不會再出現加入按鈕。
- **同專案多分頁**：同一個資料夾，或新的 Git worktree，兩個 agent 不會互相覆蓋（⌘⇧T）。分頁名稱維持清楚，放不下時有「全部分頁」選單，畫面外的分頁在等你時會亮燈提醒。
- **用編輯器或 Finder 開啟專案**：支援 VS Code、Cursor、Windsurf、Antigravity、Zed。只列出你有安裝的，並記住你選的那個。
- **在終端機裡 ⌘＋點擊檔案路徑**：程式碼與文字檔用你選的編輯器打開並跳到指定行（例如 `src/App.tsx:313`），HTML 沒帶行號時用瀏覽器預覽，其他檔案用系統預設的 App。⌘⌥＋點擊在 Finder 顯示。.app、腳本、安裝檔不會因為點擊而被執行。網址用瀏覽器打開，沒寫 `https://` 的（例如 `example.com/about`）也可以。
- **終端機裡也能用 macOS 編輯鍵**：⌘← / ⌘→ 到行首／行尾、⌥← / ⌥→ 跳一個字、⌘⌫ 刪到行首、⇧↩ 在 Claude Code 裡換行。
- **鍵盤優先**：⌘K 切換專案與動作（會顯示各分頁的燈號）、⌘⇧A 選 agent、⌘J 看各專案近況、⌘1–9 跳到分頁、⌘+ / ⌘− / ⌘0 縮放終端機文字、⌘/ 看所有快捷鍵。
- **配色**：Argus、Clear Dark，或跟隨 macOS「終端機」的配色（⌘K 搜尋「配色」）。
- **自動更新**：有新版時分頁列會出現「新版」按鈕，點一下就下載、安裝並重開。
- **輕鬆安裝 agent**：沒裝的 agent 會顯示官方安裝指令，可以直接在新分頁執行。

## 各 agent 支援程度

|                          | Claude Code | agy       | Codex                                  |
| ------------------------ | ----------- | --------- | -------------------------------------- |
| 從分頁列啟動／接續       | ✓           | ✓         | ✓                                      |
| 執行中、已完成燈號       | ✓           | ✓         | ✓（以 0.180 實測）                     |
| 等你確認燈號             | ✓           | –         | ✓（以 0.180 實測）                     |
| 新對話／切換對話按鈕     | ✓           | ✓         | ✓（完成第一輪後）                      |
| 交接後清除對話           | ✓           | ✓         | 僅顯示清除按鈕（新對話不自動提醒讀檔） |
| 活動面板                 | ✓           | ✓（動作） | 僅在回合完成時記錄指令（無工具步驟）   |
| 近況：最後指令與改過的檔 | ✓           | ✓         | 有指令與時間；沒有工具層級的檔案清單   |

Argus 會在分頁的 shell 包裝（macOS 為 zsh、Windows 為 PowerShell）裡替 `codex` 暫時加上 `-c notify=...`，用來更新完成燈號並保存回覆。如果 `CODEX_HOME` 目錄下的 `config.toml`（未設定時為 `~/.codex/config.toml`）有設定 `notify`，Argus 在處理自己通知的同時也會用相同的 JSON 事件啟動原指令。Argus 不會修改設定檔。只在 Codex profile 裡設定的通知命令目前不會被讀取。

在「對話」側欄可以請同專案的其他分頁審查；回覆是整個專案共用的，所以在別的分頁問完、切回要負責審查的分頁時，也能選「這個分頁」（固定列在第一個）直接在目前分頁審查。也可以開新分頁啟動 Claude、Antigravity 或 Codex（會優先列出與這則回覆不同的 agent）。寫這則回覆的原分頁不會出現在選單裡，避免自我審查；同一種 AI 的選項仍可選，但會標上「同 AI」。既有分頁與新啟動的 Claude／Antigravity 只會填入草稿等你按 Enter；新啟動的 Codex 則透過初始提示詞直接開始審查。審查指令會寫出這則回覆的開頭幾個字；送出後，那則回覆會標上「已送審 → 分頁・agent・時間」（重開 Argus 後清空）。

### 自訂 agent（本機模型等）

在 `~/.argus/agents.json` 加上自己的項目，就會出現在 agent 選單裡。⌘K →「編輯自訂 agent」會建立附範例的檔案。例如用 [Ollama](https://ollama.com) 讓 Claude Code 或 Codex 改接本機模型：

```json
{
  "agents": [
    {
      "name": "Claude（本機 Ollama）",
      "command": "ANTHROPIC_BASE_URL=http://localhost:11434 ANTHROPIC_AUTH_TOKEN=ollama claude --model qwen3-coder"
    },
    { "name": "Codex（本機）", "command": "codex --oss" }
  ]
}
```

指令會像一般 shell 指令一樣打進分頁。Claude 和 `agy` 會照常回報狀態；新版 Codex 會自己向終端機回報狀態，燈號直接照著顯示；不會回報的舊版則盡量推測：送出後續提示詞時亮黃燈、通知 hook 回報完成後亮綠燈，等待確認從畫面文字偵測。在 Argus 分頁裡透過 shell 包裝（macOS 為 zsh、Windows 為 PowerShell）呼叫 `codex` 的自訂指令也會套用上方說明的暫時 `notify` 設定；若改用絕對路徑或 `env` 繞過包裝則不會套用。確切的設定請以模型服務的官方文件為準。也可以直接請你的 agent 幫你改 `~/.argus/agents.json`。

介面語言跟著 macOS 系統語言：繁體中文或英文。要切換的話，⌘K 搜尋「語言」。

## 安裝

從 [Releases](https://github.com/Liang515/argus/releases) 下載最新的 `Argus_*.dmg`，打開後把 Argus 拖進「應用程式」。App 已經過 Apple 簽名與公證，雙擊就能直接打開。

也可以用 [Homebrew](https://brew.sh) 安裝：

```sh
brew trust --tap liang515/tap   # 第一次才需要
brew install --cask liang515/tap/argus
```

### Windows（預覽版）

從 [Releases](https://github.com/Liang515/argus/releases) 下載最新的 `Argus_*_x64-setup.exe` 執行。安裝檔目前沒有程式碼簽章，如果出現「Windows 已保護您的電腦」，請按 **其他資訊** → **仍要執行**。

Windows 版每個分頁開 PowerShell（有裝 PowerShell 7 就用它），快捷鍵和 Windows Terminal 一樣用 Ctrl+Shift：Ctrl+Shift+T 開分頁、Ctrl+Shift+K 切換器、Ctrl+Shift+J 近況、Ctrl+Tab 下一個分頁、Ctrl+1–9 跳到分頁、Ctrl+Shift+C／Ctrl+V 複製貼上、Ctrl＋點擊開啟路徑。貼上在檔案總管複製的檔案，或把檔案拖進視窗，會填入完整路徑。按 Ctrl+Shift+/ 看全部。

燈號、活動面板與近況都和 macOS 一樣：在 Argus 分頁裡執行 `claude`、`agy` 或 `codex` 時，它們的 hook 會透過 `argus.exe` 回報給 Argus。「跟隨終端機」配色只有 macOS 有。

需求：

- macOS（Apple Silicon 或 Intel），或 Windows 10／11（x64；Arm64 透過模擬執行）。
- macOS 的狀態燈需要 shell 是 zsh（預設就是）。
- 至少一個 agent：[Claude Code](https://code.claude.com/docs/en/setup)、[Antigravity CLI](https://antigravity.google/docs/cli/install) 或 [Codex](https://developers.openai.com/codex/cli/)。沒裝的 Argus 會顯示安裝連結，裝好後就能直接用。

## Argus 會在你的電腦寫入什麼

Argus 不會改你自己的 shell 或 agent 設定，只會寫入：

- `~/.argus/`：存下的分頁、各專案近況紀錄（`recap.json`，有 agent 動作後才會建立）、Claude Code 狀態 hook 與 Codex 通知腳本（`codex-notify.sh`），以及 zsh 包裝：先照常載入你的 zsh 設定，再只在 Argus 分頁裡替 `claude` 與 `codex` 加上 hook／覆寫參數。`~/.argus/agents.json` 只有你選「編輯自訂 agent」時才會建立。
- `~/.gemini/config/plugins/argus/`：`agy` 的狀態外掛，只有裝了 `agy` 才會寫，在 Argus 以外不做任何事。
- 專案的 `CLAUDE.md`：只有你在側欄按「加入交接規則」時才會寫。
- 專案旁邊的 `<專案>-wt-N` 資料夾：只有你選擇用新的 Git worktree 開分頁時才會建立。

Windows 版寫入的位置相同，都在 `%USERPROFILE%` 底下。沒有 shell 腳本與 zsh 包裝：`.argus\hooks.json` 讓 Claude hook 直接呼叫 `argus.exe`，每個 PowerShell 分頁會定義 `claude` 與 `codex` 函式帶上它。

## 從原始碼 build

需要 Node.js 20 以上、Rust（stable）與 Xcode 命令列工具（Windows 需要 Visual Studio C++ 建置工具與 WebView2，見 [Tauri 的需求說明](https://v2.tauri.app/start/prerequisites/)）。

```sh
npm ci
npm run tauri dev     # 開發模式執行
npm run tauri build   # macOS：Argus.app 與 .dmg；Windows：NSIS 安裝檔
```

預設用 ad-hoc 簽名。要用自己的憑證簽名，build 前設定環境變數 `APPLE_SIGNING_IDENTITY`。自動更新用的檔案（`.app.tar.gz` 與簽名）只在發版流程產生，自己 build 不需要簽名金鑰。

檢查：`npm run lint`、`npm run typecheck`、`npm test`，以及在 `src-tauri/` 裡的 `cargo fmt --check`、`cargo clippy --all-targets`、`cargo test`。

## 參與貢獻

歡迎開 issue 或送 pull request。送 PR 前請先跑過上面的檢查。

## 授權

[MIT](LICENSE)
