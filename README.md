# Meguri

[日本語](README-jp.md)

Meguri (巡り) is an agentic development environment (ADE) for Windows: a desktop app for moving between Git repositories, branches, and worktrees while coding agents work in each of them. Open repositories as tabs, browse their branches and worktrees in the sidebar, and work in WSL terminals. Run Claude Code, Codex CLI, GitHub Copilot CLI, or any other tool in those terminals.

## Features

- **Repository tabs.** Open WSL folders such as `\\wsl.localhost\…`. Worktrees from the same repository are grouped in one tab.
- **Workspaces.** Group the open repositories and pane layout for each task, and switch between them from the top right of the tab bar. Terminals in other workspaces keep running, and changes are saved automatically. An unnamed workspace shows the names of its repositories.
- **Branch and worktree views.** See the latest commit, ahead and behind counts, and uncommitted changes. Filter by branch name and press Enter to switch. Double-click a remote-only branch to create and switch to a local tracking branch. Drag the sidebar divider to resize it. Meguri remembers the width.
- **Terminals and split panes.** Open several terminals per worktree and arrange worktrees from different repositories side by side or vertically. Terminals keep running as you move between worktrees. Meguri saves and restores the pane layout.
- **Launch presets.** Click the terminal's `+` button to open the menu for a shell, Claude Code, Codex CLI, or GitHub Copilot CLI. A built-in CLI is selectable when Meguri finds it in the current worktree's WSL shell. Add repository-specific commands such as `npm run dev`.
- **Files and diffs.** Open files from the file tree or with Ctrl+P. Edit and save with Ctrl+S. Meguri detects outside changes and asks before overwriting them. View unified or side-by-side diffs against HEAD and discard changes per file.
- **Search.** Press Ctrl+Shift+F to search the worktree with `git grep`, including untracked files. Folders outside Git work too. Match case, whole words, or a regular expression, and search all open repositories at once. Click a result to open that line.
- **Find in terminal output.** Press Ctrl+F in a terminal to search its output and scrollback. Press Enter for the next match, Shift+Enter for the previous one, and Esc to close.
- **Agent status and attention.** Compatible CLIs such as Claude Code and Codex CLI report their status via [OSC 7501](https://www.superlogical.com/rex/docs/build/program-status). The status bar lists terminals waiting for approval or input across all open repositories, including those in other workspaces. Other CLIs can still show an unread-output indicator.
- **Create worktrees with an agent.** Click `+` in the sidebar header, or right-click a branch, then choose a branch name and location (next to the repository by default). Claude Code, Codex CLI, or Copilot CLI creates the worktree and sets it up, including dependencies and separate databases or ports. The agent is asked to follow the repository's own worktree script or instructions, such as `AGENTS.md`, when they exist.
- **Hand larger work to a chief.** Start a chief agent from **Chief** in the sidebar and tell it your goal. It proposes how to split the work, and once you approve, worker agents carry it out in terminals in their own worktrees. The sidebar shows progress, reports, and decisions waiting for you. You can also ask the chief about lines in a diff or have it arrange a review.
- **Git operations.** Meguri can fetch automatically (every five minutes by default), fetch on demand, pull fast-forward only, reset to upstream with confirmation, and stash or pop changes. Open the current worktree in GitKraken when it is installed in WSL. Commit, push, and merge from the terminal.

## How Meguri differs from similar tools

[Rex](https://www.superlogical.com/rex/docs), [T3 Code](https://github.com/pingdotgg/t3code), [Orca](https://github.com/stablyai/orca), and [herdr](https://github.com/herdrdev/herdr) cover similar ground. All of them run on Windows, but each has a different focus. Meguri focuses on local work on Windows and WSL: moving between the branches and worktrees of several repositories, watching agents work, and reviewing and editing their changes, all in one window. The descriptions below are based on each project's documentation as of January 2027.

| Tool    | What it is                                                                                      | How Meguri differs                                                                                                                                    |
| ------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rex     | A terminal and multiplexer whose server keeps sessions running and lets other devices connect   | Built around branches, worktrees, and diffs. No background server, which keeps it lightweight and self-contained (closing the app ends its terminals) |
| herdr   | An agent multiplexer that runs inside your existing terminal and keeps working after you detach | A standalone window, with file editing, diffs, and search next to the terminals                                                                       |
| T3 Code | A thread-based app for coding agents, with approvals from your phone                            | Shows each CLI as is, in a terminal. With no chat layer in between, you keep all of its features and shortcuts                                        |
| Orca    | A full ADE with bots, a mobile app, remote hosts, and integrations                              | Separates work into workspaces that switch repositories and pane layout together. Lightweight, with a focus on local work                             |

Meguri suits you if you want to:

- manage multiple repositories (like a frontend and its API) in separate workspaces, with all terminals awaiting input listed in one place
- see branches and worktrees across repositories together with their upstream differences and uncommitted changes
- keep using each CLI's own interface
- work without a background process or an account

One of the others may suit you better if you want work to continue after you close the app, need access from a phone or another computer, or use macOS or Linux.

## Display language

Meguri opens in English by default. Choose **日本語** or **English** at the top right. Meguri remembers your choice between launches.

## Keyboard shortcuts

| Key                       | Action                                                   |
| ------------------------- | -------------------------------------------------------- |
| Ctrl+Shift+O              | Open a folder                                            |
| Ctrl+Shift+B              | Toggle the sidebar                                       |
| Ctrl+Shift+E / G          | Show Files / Changes                                     |
| Ctrl+Shift+F              | Search in files                                          |
| Ctrl+Shift+↑ / ↓          | Switch worktrees                                         |
| Ctrl+Shift+D              | Split right                                              |
| Ctrl+Shift+Z              | Maximize / restore the pane                              |
| Ctrl+Shift+=              | Equalize pane sizes                                      |
| Ctrl+Shift+← / →          | Move focus between panes                                 |
| Ctrl+Shift+T              | Open a terminal                                          |
| Ctrl+Shift+W              | Close the active tab                                     |
| Ctrl+Tab / Ctrl+Shift+Tab | Cycle tabs                                               |
| Ctrl+Shift+M              | Jump to a terminal awaiting input                        |
| Ctrl+Shift+L              | Go to any terminal (filter by name, status, last output) |
| F7 / Shift+F7             | Open the next / previous file in the Changes list        |
| Ctrl+F                    | Find in terminal output                                  |
| Ctrl+P                    | Find and open a file                                     |
| Ctrl+S                    | Save the file                                            |
| Ctrl+C                    | Copy the selection or send ^C                            |
| Ctrl+V / Ctrl+Shift+V     | Paste                                                    |

## Requirements

- Windows 10 or 11 with WebView2
- WSL2 with Git 2.36 or newer and Bash installed

Meguri starts Git and the shell in WSL through `wsl.exe`. It has no background daemon. Closing Meguri ends its terminal sessions.

## Build from source

Prebuilt executables are available on [Releases](https://github.com/ybougo/meguri/releases). To build it yourself, cross-build the Windows executable from WSL2. You need Node.js 24, Rust 1.90 or newer via rustup, and a Debian or Ubuntu environment with `apt-get download`.

```sh
npm ci
scripts/build-windows.sh                    # target/x86_64-pc-windows-msvc/release/meguri.exe
scripts/build-windows.sh --copy /mnt/c/Users/<you>/Apps/meguri
```

The build runs without sudo. On the first run, [xwin](https://github.com/Jake-Shadle/xwin) downloads the Microsoft CRT and Windows SDK under Microsoft's license terms. Build tools are cached in `~/.cache/meguri-xbuild`. Set `MEGURI_XBUILD_DIR` to use another directory.

The executable is unsigned. Windows 11 Smart App Control may block an unsigned executable when it cannot establish trust. [Microsoft's Smart App Control overview](https://learn.microsoft.com/en-us/windows/apps/develop/smart-app-control/overview)

## Development

```sh
npm run lint
npm test
npm run format
```

`npm run lint` also type-checks the tests, checks the dependency direction in `architecture.config.js`, runs ShellCheck on the shell scripts, runs Clippy on `src-tauri` for Windows (`scripts/check-windows.sh`), and checks that the TypeScript types generated from Rust are up to date (`npm run gen:bindings` regenerates them). `npm test` runs the Rust tests and the Vitest tests.

| Directory                 | Contents                                                   |
| ------------------------- | ---------------------------------------------------------- |
| `crates/meguri-core/`     | OS-independent logic: Git, files, settings, and errors     |
| `src-tauri/src/commands/` | Commands called from the UI                                |
| `src-tauri/src/system/`   | `wsl.exe` execution, logging, and window handling          |
| `src/lib/ipc/`            | The boundary to the backend, including the generated types |
| `src/lib/domain/`         | Pure logic                                                 |
| `src/lib/state/`          | UI state                                                   |
| `src/lib/app/`            | Wiring of the IPC calls into the UI state                  |
| `src/lib/components/`     | Svelte components, grouped by feature                      |
| `tests/`                  | Vitest tests for the UI logic                              |

## Settings, logs, and network access

- Settings live in `%APPDATA%\dev.meguri.app\settings.json`.
- Logs live in `%LOCALAPPDATA%\dev.meguri.app\logs\meguri.log` and rotate at 1 MB. They exclude terminal and clipboard contents.
- Meguri connects to the repositories' Git remotes for fetch and pull. It does not listen on TCP. Programs running in its terminals handle their own network access.

## License

Meguri is licensed under the [MIT License](LICENSE). The Windows build includes [third-party notices](THIRD_PARTY_NOTICES.txt), which should accompany the executable when it is distributed.
