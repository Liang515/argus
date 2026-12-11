# Security Policy

## Supported Versions

Only the latest `v0.1.x` release receives security fixes.

| Version         | Supported |
| --------------- | --------- |
| Latest `v0.1.x` | Yes       |
| Older versions  | No        |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately via [GitHub Private Vulnerability Reporting](https://github.com/Liang515/argus/security/advisories/new). Please include:

- A clear description of the vulnerability and its impact.
- Steps to reproduce (or a minimal proof of concept).
- Your OS, Argus version, and affected agent CLI (if relevant).

You can expect an initial acknowledgement within a few days, and we will coordinate disclosure once a fix is ready.

## Security Model & Trust Boundaries

Argus is a local-only desktop application with no telemetry or cloud backend. Because Argus manages real shell PTYs, invokes local agent hooks, and opens paths from terminal output, it enforces the following boundaries:

- **Untrusted terminal output**:
  - Custom OSC `7777` status/activity messages are strictly parsed, length-capped, and sanitized for control characters.
  - `⌘`-click / `Ctrl`-click path opening resolves symlinks to their real targets, refuses network/UNC paths, and **only reveals** applications, scripts, and executables in Finder/Explorer rather than executing them.
- **Agent hooks & local IPC**:
  - On macOS, `~/.argus/` hook scripts and zsh wrappers apply only inside Argus tabs (`ARGUS_TTY`) and never edit user shell or agent config files.
  - On Windows, hooks report back over a per-launch random named pipe (`\\.\pipe\argus-...`) configured with `first_pipe_instance`, `access_outbound(false)` (inbound only), and `reject_remote_clients(true)`.
  - OS notifications on macOS pass title/body via `osascript` `argv` (never interpolated into AppleScript source).
- **Local storage & file access**:
  - Saved agent replies in `~/.argus/replies/` are written with user-only permissions (`0600` on Unix).
  - Handoff mark IDs are restricted to alphanumeric/hyphen tab IDs, and Git diff previews reject path traversal outside the repository root.
- **Updates & binaries**:
  - Auto-update packages are verified against the embedded Tauri updater public key before installation; macOS updater archive extraction rejects symlinks, hard links, and path traversal.
  - macOS releases are Developer ID signed and Apple notarized. Windows installers are currently unsigned preview builds.

## Out of Scope

- Vulnerabilities inside third-party agent CLIs (`claude`, `agy`, `codex`) themselves.
- Arbitrary commands that you intentionally execute inside a terminal tab or configure in `~/.argus/agents.json`.
