# Instructions for coding agents

## Before changing files

- Read the root `HANDOFF.md` first when it exists. Read `HANDOFF.reference.md` only when the task touches release, signing, test environments, or a listed known limitation.
- Check the working tree and preserve unrelated user changes.
- Follow the user's requested scope. Do not commit, push, publish, sign, or change external services unless explicitly requested.

## Project map

- Argus is a Tauri 2 desktop app with a React/TypeScript frontend and Rust backend.
- Frontend code and unit tests are in `src/`; Tauri commands and platform integration are in `src-tauri/src/`.
- Agent launch metadata is in `src/lib/agents.ts`. Shell and Codex notification integration is in `src-tauri/src/integration.rs`, `pty.rs`, and `hook.rs`.
- Keep macOS and Windows behavior aligned when changing terminal, shell, or hook integration. The `agy` integration is separate from Claude's hook flow.
- User-level agent configuration must remain untouched unless the user asks for it. Argus's Codex notification override is invocation-only; see the Codex support notes in both READMEs.

## Working agreements

- Keep changes focused and follow existing naming, formatting, and bilingual documentation conventions.
- Prefer small pure helpers with focused tests for shared frontend logic; Rust platform integration should have coverage for both platform-specific command construction paths where practical.
- Useful checks: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`; Rust checks from `src-tauri/`: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`.
- Update both `README.md` and `README.zh-TW.md` when changing user-visible behavior or support limits.
- Keep `HANDOFF.md` a concise current snapshot. Update it when a task reaches a handoff point; preserve older history in the archive according to the repository handoff rules.
