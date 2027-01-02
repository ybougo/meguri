# Design notes

[日本語](ARCHITECTURE-jp.md)

## Why Tauri instead of Electron

- Tauri uses WebView2, which Windows already ships, so Meguri bundles no browser engine. The executable is small and uses little memory. Meguri stays open all day with many terminals and worktrees, so it should stay light.
- The backend is Rust, so Meguri calls Windows APIs such as ConPTY (`portable-pty`), ShellExecute, and the clipboard (`arboard`) without Node native add-ons.
- Platform-independent logic (parsing Git output, checking files, settings) lives in `crates/meguri-core`. It is tested directly in WSL (Linux), where development happens. The Windows executable is cross-built from WSL too.
- The UI gets no Node APIs. It can call only the commands the Rust side defines, and Meguri uses no Tauri plugins. Terminals show output from outside sources, so the UI's reach stays narrow.

## Why `architecture.config.js` constrains dependency direction

- Layers are listed from the bottom up. Each layer uses only the layers before it, with no cycles. This makes it easy to follow where data flows and to see how far a change reaches.
- Rules written only in documents erode, because people and agents alike tend to add a shortcut import. ESLint blocks imports between layers as you type, and `tests/architecture.test.ts` checks the order within layers, cycles, and files missing from the list. Rust modules are checked against the same list.
- UI state (`src/lib/state/`) never calls the backend directly. It receives the operations it needs through interfaces such as `WorkspaceBackend`. `src/lib/app/` wires in the real implementations, and tests substitute their own.

## Developing with AI agents

- `AGENTS.md` collects the layer list, the ground rules (do not change the user's global settings without asking, only read other repositories during manual testing, and so on), and the conventions. `CLAUDE.md` only imports it, so Claude Code, Codex CLI, and Copilot CLI all read the same instructions.
- Rules are checked by machine wherever possible. One `npm run lint` runs Prettier, ESLint (warnings fail), svelte-check, test type-checking, the dependency checks, ShellCheck, cargo fmt, Clippy (for Windows on `src-tauri`), and the generated-types check. An agent keeps fixing until lint passes, and reviews do not repeat the same comments.
- Types shared between the UI and the backend are generated from Rust (ts-rs). Lint fails if regenerating them differs from what is committed. A test checks that the UI's command list matches the commands registered in the backend (`generate_handler!`). One side cannot change without the other.
- Errors are distinguished by kind (`not_found`, `stale`, and so on), never by message text. Destructive operations such as reset and discard send the state the user confirmed, and the backend compares it with the current state before acting. Even while an agent is editing the same worktree, Meguri never discards changes the user has not seen.
- Each file has one responsibility and is split when it grows. Agents read less, and changes stay small.
