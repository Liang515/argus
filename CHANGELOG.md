# Changelog

All notable changes to Argus are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Older releases (`v0.1.0`–`v0.1.33`) are listed on [GitHub Releases](https://github.com/Liang515/argus/releases).

## [Unreleased]

## [0.3.2] - 2027-01-02

### Changed

- **Less crowded sidebar header**: spare space is now shared evenly among the four views instead of collecting beside them, which also makes them easier to click.

## [0.3.1] - 2027-01-02

### Changed

- **Tidier Activity list**: your messages now line up with the agent's steps below them, and the gap after each step's label is smaller.

## [0.3.0] - 2027-01-02

### Added

- **Your message next to each reply**: the sidebar's Replies view is now **Chat**. Each card shows what you asked together with the agent's reply, and a turn in progress appears at the top. A green dot marks a reply that arrived while you were on another view. Replies saved by earlier versions have no message. Your messages are stored with the replies in `~/.argus/replies/`, only on this computer.

### Changed

- **One-row sidebar header**: the four views and the editor, Finder and hide buttons now share one row. When the sidebar is narrow, only the selected view shows its name; the rest show icons with tooltips, and their names appear as you widen it.
- **Activity is grouped by turn**: your messages are now headings, with the agent's steps listed under each one.

## [0.2.12] - 2026-12-31

### Changed

- **Open URLs written without `https://`**: ⌘-click (Ctrl-click on Windows) in the terminal now also works on addresses such as `example.com/about`. Common domain endings are recognized; if a file with the same name exists in the project, the file opens instead.

## [0.2.11] - 2026-12-28

### Fixed

- **Codex's internal turns no longer show up as replies**: Codex names each conversation (and writes recaps) in a separate hidden conversation, and Argus treated the result, such as `{"title":"..."}`, as a reply. The latest activity also showed Codex's internal instructions instead of your message.

## [0.2.10] - 2026-12-28

### Changed

- **Shorter review prompt**: it now contains only the opening words of the reply and the file path. The agent and time are left out, since Replies already shows them.

### Fixed

- **Small yellow dot that never went away** (Claude Code): after publishing an artifact, Claude keeps watching it for comments until the session ends, and Argus counted that as background work. The dot now ignores it.

## [0.2.9] - 2026-12-27

### Changed

- **See which reply is under review**: the review prompt now says which agent wrote the reply, when, and how it begins, instead of only a temp file path. In Replies, each reply you send is marked with the tab, agent and time it went to; hover to see every time it was sent. The mark appears once the prompt is filled in, even if you haven't pressed Enter yet, and is cleared when Argus restarts.

## [0.2.8] - 2026-12-27

### Changed

- **Clearer shortcut help for closing a tab**: it now says Argus asks first if an agent or program is open.

### Fixed

- **Pasting and dropping files on Windows**: pasting files copied in File Explorer now inserts their full paths, as on macOS. Dropped files no longer get macOS-style escaping, which broke Windows paths; paths with spaces or special characters are quoted for PowerShell instead.
- **Input box border still covered while composing in some tabs**: with many tabs open, or after the Mac slept, some tabs lose GPU drawing, and there the border and status line didn't move down when unconfirmed text wrapped onto a new line. They now do in every tab.

## [0.2.7] - 2026-12-27

### Changed

- **Clearer messages when closing a tab, quitting or updating**: they now say that an agent or program is still open and will be ended, and that agent conversations can be resumed later. The buttons for closing a tab read "Cancel" and "Close" instead of "No" and "Yes".

## [0.2.6] - 2026-12-27

### Fixed

- **Light turning gray while Claude Code is still working**: when a long conversation was compacted automatically in the middle of a task, the tab showed "idle" until Claude used its next tool. The light now stays as it was.

## [0.2.5] - 2026-12-27

### Fixed

- **Light turning green while agy is still working**: when agy handed work to subagents, each one that finished turned the tab green, even with agy itself still busy. Only agy's own turn changes the light now, and subagents' replies no longer show up under Replies. If agy pauses to wait for its subagents or a background command, you get the green light with the small yellow dot, as with Claude Code.

## [0.2.4] - 2026-12-26

### Fixed

- **Input box border showing through while composing with an input method**: when text you hadn't confirmed yet wrapped onto a new line, it sat on a black patch on top of the input box's border. The border and status line now move down to make room, just as they do once you confirm. The text also follows your color theme (it's readable on light themes too), and a faint underline marks what isn't confirmed yet.

## [0.2.3] - 2026-12-25

### Fixed

- **Wrapped text out of line while composing with an input method**: text you hadn't confirmed yet wrapped to the far left edge and at a different point than the agent's input box. It now lines up with the rest of your input and stays where it is when you confirm it.
- **Light stuck on yellow after interrupting agy**: pressing `Esc` or `Ctrl+C` to stop agy left the tab showing "running". It now turns green, since agy is waiting for your next message.

## [0.2.2] - 2026-12-25

### Fixed

- **No cursor while composing with an input method**: with Zhuyin and similar input methods, moving back with the arrow keys to pick another character gave no sign of where you were. A cursor now shows your position in the text you haven't confirmed yet.
- **Screen sliding sideways while composing a long line**: text you hadn't confirmed yet ran past the right edge and dragged the whole terminal with it. It now wraps to the next line.
- **Text entered twice after pressing `⌘` while composing**: pressing `⌘` before confirming the text, for example to take a screenshot with `⌘⇧4`, sent it once right away and again when you confirmed it.

## [0.2.1] - 2026-12-25

### Fixed

- **Light stuck on yellow after `/login`** (Claude Code): a successful login was treated as a question waiting for you, so pressing Enter to continue turned the light yellow and it stayed that way. Notices that need no answer no longer change the light.

## [0.2.0] - 2026-12-25

### Added

- **Background work indicator** (Claude Code): when Claude has finished replying but still has background work running, such as a build or a review, the green light gets a small yellow dot. Hover over it to see what is running. If you stop a task yourself from Claude's `/tasks`, the dot stays until its next reply ends.

### Fixed

- **Background notices shown as your prompt**: when Claude's background work finished, its automatic `<task-notification>` message appeared in Activity and replaced the last prompt in Recent work. Only what you typed is shown now.

## [0.1.56] - 2026-12-25

### Changed

- **`+` always opens a new tab**: choosing a project that is already open now adds another tab next to its existing ones, instead of jumping back to the old tab. Picking a project from the `⌘K` or `⌘J` list still switches to its open tab.

### Fixed

- **Menus with no match**: pressing Enter in the `⌘⇧T` or `⌘⇧A` list when nothing matches no longer raises an error.
- **`⌘⇧T` list in the old language**: it now follows a language change right away.
- **Codex status lights**: Argus now follows the state Codex itself reports, so the first prompt turns the light yellow, approval prompts turn it red, and commands such as `/status` no longer affect it. Older Codex versions still use the previous detection, which now also recognizes Codex's current approval wording.
- **Garbled text after long use**: with many different characters on screen over time (Chinese in particular), the terminal could start drawing the wrong glyphs until the font size was changed. The conversation itself was never affected.

## [0.1.55] - 2026-12-21

### Fixed

- **Older projects missing from search**: typing in **Recent work** (`⌘J`) now searches every saved project (up to 50), not just the 30 shown. `⌘K` finds those projects too, and remembers the last 100 projects you opened instead of 30.
- **Wrong `⌘9` hint**: `⌘9` always jumps to the last tab, but the hint was shown on the ninth. It now appears on the last tab.

## [0.1.54] - 2026-12-21

### Added

- **Pick an agent from the keyboard**: `⌘⇧A` (Windows: `Ctrl+Shift+A`) opens the same agents as the top-right menu in a list you can search and move through with the arrow keys. The tab's default agent comes first.
- **Status lights in the ⌘K list**: open projects show the same light as their tab.

### Changed

- **Top-right buttons**: **Switch chat** is now an icon only (its name is in the tooltip), and the agent menu arrow is larger and easier to click.

## [0.1.53] - 2026-12-20

### Changed

- **The window can be made narrower**: the minimum width is now 480 instead of 720. Below 600 the top bar keeps only icons for **New chat** and updates, and hides the shortcuts button (`⌘/` still works), so the tabs stay readable.

### Fixed

- **Red light comes on late**: the tab now turns red as soon as Claude asks for permission. Before, it stayed yellow for about six seconds, longer if you were typing.
- **Red light stays on after you answer Claude's prompt**: the tab now goes back to "running" as soon as you answer (or to idle when you press Esc). Before, it stayed red until the approved command finished, which could take minutes.

## [0.1.52] - 2026-12-17

### Changed

- **macOS notifications show the Argus icon**: Argus now sends them itself instead of through `osascript`, and clicking one brings Argus to the front and switches to the tab that sent it. macOS asks for permission the first time; afterwards Argus has its own entry in System Settings → Notifications.

### Fixed

- **Handoff requests with repeated or reordered lead-in words**: messages such as "更新更新 handoff" or "請幫我更新一下 handoff" now count as a handoff, so **Clear chat** appears afterwards.

## [0.1.51] - 2026-12-15

### Fixed

- **"Clear chat" after a handoff phrased as a request**: messages such as "update HANDOFF", "幫我寫交接" or "請交接" now count as a handoff, so **Clear chat** appears once the agent has written `HANDOFF.md`. Before, only messages starting with "handoff", "交接" or `/handoff` did.
- **Replies no longer promise a button that is not there**: the note Argus adds to a handoff message now tells Claude that **Clear chat** will appear, so it only points to that button when Argus has recognised the handoff.

## [0.1.50] - 2026-12-14

### Changed

- **No self-review from the original tab**: replies now record which Argus tab wrote them, and "Send for review" leaves that tab out. Tabs, new-tab options and "This tab" running the same AI as the reply stay available but show a small "same AI" tag. Replies saved by earlier versions have no tab id, so every tab is still listed for them.
- **Simpler review menu with a fixed layout**: "This tab" is always the first entry (it no longer jumps between the top and the middle), followed by the other tabs and then "New tab". The empty-state sentence and footer notes are gone; why the original tab is missing and whether an option only fills a draft are now in the tooltips.

## [0.1.49] - 2026-12-13

### Changed

- **"This tab" moves to the top of the review menu** when the current tab runs a different agent from the one that wrote the reply (for example, you read agy's answer and switch to a Claude tab to review it). Other tabs are listed below under "Other tabs".

### Fixed

- **Your own Codex `notify` command runs again inside Argus**: Argus's temporary `-c notify=...` override used to replace the `notify` in `config.toml`. Argus now reads `notify` from `CODEX_HOME/config.toml` (or `~/.codex/config.toml`) when a turn completes and launches it in the background with the same JSON event. The config file is not modified; a `notify` set only in a Codex profile is not detected yet.

## [0.1.48] - 2026-12-13

### Added

- **Review in the current tab**: the review menu (now labeled "Send for review") has a "This tab" entry, so after asking in another tab you can switch to your reviewing tab and send the reply there without switching back.

### Fixed

- **Narrow-width `agy` ready detection & foreground-agent fallback for cross-tab review**: recognize `agy` ready screens even when narrow terminals (< 70 cols) shorten the context bar or truncate `(shift+tab to cycle)` to mode prefixes, and fall back to inspecting the foreground process (`pty_foreground_agent` on macOS/Windows) when sending a review draft to an existing tab whose status light has not turned on yet—without triggering auto-paste during login/startup.

## [0.1.47] - 2026-12-13

### Changed

- **Review menu always lists every installed agent**: "open a new tab" no longer hides the agent that wrote the reply; it is listed last instead, so the options stay put when a tab switches agents and a fresh-context self-review is still available.

### Fixed

- **Clearer message when a review target tab is busy**: picking a tab that is running another program now shows only "a program is running in that tab…" instead of prefixing it with "Couldn't create temp review file: Error:".

## [0.1.46] - 2026-12-12

### Added

- **Codex launch from cross-tab review**: open a new tab (or an offline Codex tab) to review a reply with Codex via its initial CLI prompt, with reply-aware ordering that prioritizes other agents over the agent that wrote the reply.
- Added `AGENTS.md` and clarified Codex support details (temporary `-c notify` shell wrapper behavior, `/new`/`/resume` availability, and status/activity limits) in both English and Traditional Chinese READMEs.

### Fixed

- **Eliminated horizontal text stretch on sidebar toggle/resize**: synchronously refit and flush xterm's WebGL render for the active tab before compositing, preventing WKWebView from stretching or compressing the previous frame when expanding or collapsing the sidebar.
- **Codex status and approval detection**: keep screen-text approval detection active after the first completed turn, clear the red indicator cleanly when answering prompts (without clearing on arrow-key navigation), and avoid stuck yellow running lights on idle launches.

## [0.1.45] - 2026-12-12

### Added

- **Resizable sidebar**: drag the left border of the right sidebar to widen or narrow it, double-click to reset to default width, and remember the preferred width across restarts while preserving terminal space and narrow-window auto-hide.
- **Clickable file links in sidebar Markdown**: Reply and Handoff views now open `file://`, home (`~/`), and project-relative file links (with `#L` and `:line:col` jump-to-line support and `⌥/Alt`-click to reveal in Finder/Explorer) while blocking unsafe schemes and network paths.
- **Auto-launch agents for cross-tab review**: the review menu can now open a new tab with Claude or Antigravity (or launch the default agent in an offline tab), wait for the idle light, and fill the review prompt automatically without pressing Enter.
- Automatic `HANDOFF.md` context injection for `agy` after clicking **Clear chat** (triggers on the first message in the new conversation via `SessionStart` `injectSteps`, with a 30-minute mark TTL; macOS and Windows).

### Changed

- Simplified cross-tab review to list only tabs in the same project folder and use a single unified review prompt in both directions.

### Fixed

- File collision warnings now only trigger when two tabs edit the same file during overlapping active turns, eliminating false positives during sequential handoffs.

## [0.1.44] - 2026-12-11

### Added

- **Replies sidebar tab**: saves completed agent replies for Claude Code, `agy` (via `Stop` hook `transcriptPath`), and Codex (via `notify`).
- **Tab cross-review**: send a saved reply to another tab as a temp file (`argus-review/`) via an in-page menu (fills the target input without pressing Enter) and send feedback back to the original tab.
- **Recent work reply excerpts**: shows each project's latest reply excerpt in the Recent Work panel (`⌘J`).
- **File collision warnings**: highlights tabs that edit the same file and shows the affected file paths on hover.
- **Changes sidebar inline diff**: shows per-file `+/-` line counts and expands inline diffs (including untracked files, binary detection, size limits, and jump-to-line editor links).
- **Background attention notifications**: sends rate-limited OS notifications (15s cooldown), requests user attention, and updates the macOS Dock badge and window title `(N) Argus` when an unfocused tab needs input.
- **Codex `notify` integration**: wraps `codex -c notify=[...]` on macOS and Windows to capture completed turns (status light, activity, recent work, and replies) and enables in-session `/new` and `/resume` controls.

### Fixed

- Refit the terminal when WebGL context is lost so the canvas no longer covers the sidebar.
- Hardened reply file storage permissions (`0600`), sidebar layout, and Windows collision path normalization.

## [0.1.42] - 2026-12-06

### Fixed

- Show the idle status dot as soon as `agy` opens (before the first message), and reset hook detection when an agent exits.

## [0.1.41] - 2026-12-06

### Added

- Remind Claude to write to `HANDOFF.md` in the project root (as a concise snapshot) when the user types a handoff prompt in a project without handoff rules.

## [0.1.40] - 2026-12-06

### Changed

- Updated handoff protocol instructions to keep `HANDOFF.md` short as a current snapshot and archive older notes to `HANDOFF.archive.md`.

## [0.1.39] - 2026-12-06

### Added

- Turn the tab status light red when `agy` waits for command or trust confirmation.
- Recognize handoff prompts prefixed with a short acknowledgement (e.g. `ok 交接`, `好的，handoff`).

## [0.1.38] - 2026-12-05

### Changed

- Gave the **New chat** button its own icon and made the switch-chat button more compact on narrow windows.

## [0.1.37] - 2026-12-05

### Added

- Sidebar collapse/expand buttons, automatic sidebar hiding on narrow windows (`< 900px`), and slimmer tabs.

## [0.1.36] - 2026-12-05

### Fixed

- Prevented terminal URL links from swallowing trailing full-width CJK punctuation and text.
- Fixed pasting clipboard screenshots (`⌘V`) into Claude Code by forwarding empty text pastes.

## [0.1.35] - 2026-12-04

### Added

- Paste full file paths when pasting files copied in Finder or dropping files onto the window.

### Fixed

- Wait for SF Mono to finish loading before opening the first terminal.

## [0.1.34] - 2026-12-03

### Fixed

- Relaunch macOS auto-updates only after the previous Argus process exits so the Dock does not keep a duplicate icon.
