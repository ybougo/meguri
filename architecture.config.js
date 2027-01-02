// @ts-check
/**
 * 依存の向き。どの一覧も下（先頭）から順に並べ、後ろのものは前のものだけを使える（前のものから後ろのものは使わない）。
 * 循環も作らない。
 *
 * - eslint.config.js: 層の間の import を、書いている間に止める
 * - tests/architecture.test.ts: 層の中の順番・循環・一覧に入っていないファイル（Rust のモジュールも）を検査する
 *
 * ファイルやディレクトリを足したら、ここのどこかに入れる（入っていないものはテストが止める）
 */

/** 画面（src/ からのパス） */
export const frontend = {
  layers: [
    // Rust の型から作った型（バックエンドとの約束）
    "lib/ipc/bindings",
    "lib/i18n",
    // 純粋な処理
    "lib/domain",
    // バックエンドとの境界
    "lib/ipc",
    "lib/editor",
    // 画面の状態
    "lib/state",
    // 組み立て（state が使うインターフェースに ipc をつなぐ）
    "lib/app",
    "lib/components",
    "App.svelte",
    "main.ts",
  ],
  /** Rust の型から作った型を使ってよい層（ほかの層は ipc のモジュールから使う） */
  bindingsUsers: ["lib/domain", "lib/ipc"],
  /**
   * 前の層でも、型としてだけ使えるもの（実行時には呼ばない）。state はバックエンドを直接呼ばず、
   * 使う操作をインターフェースで受け取る（本物は lib/app でつなぐ）
   */
  typeOnly: { "lib/state": ["lib/ipc"] },
  /** lib/state の中の順（拡張子の .ts を除いたもの） */
  state: [
    "theme.svelte",
    "confirm.svelte",
    "poll.svelte",
    "drag.svelte",
    "hoverHold.svelte",
    "terminalFind.svelte",
    // Repos の層（workspace/ の中は、この順に継ぐ）
    "workspace/backend",
    "workspace/ids",
    "workspace/types",
    "workspace/labels",
    "workspace/notes.svelte",
    "workspace/pins.svelte",
    "workspace/reviews.svelte",
    "workspace/chiefs.svelte",
    "workspace/base.svelte",
    "workspace/status",
    "workspace/panes",
    "workspace/terminals",
    "workspace/documents",
    "workspace/repoActions",
    "workspace/chief",
    "workspace/chiefRecord",
    "workspace/chiefStore",
    "workspace/persistence",
    "repos.svelte",
    // Repos を使うもの
    "workspaces.svelte",
    "preferences.svelte",
    "paneGeometry.svelte",
    "presetCommands",
    "presetMenu",
    "closing",
    "workspaceMenu",
    "tabMenu",
    "paneMenu",
    "agentRequests",
    "chiefExamples",
    "chiefLabels",
    "branchMenu",
    "searchReplace",
    "commandPalette",
  ],
  /**
   * lib/components の中の順。グループ（ディレクトリ）をこの順に並べ、グループの中も部品（拡張子を除いた名前）を
   * 下から順に並べる。部品は前のグループのものと、同じグループの中で前にあるものだけを使える（自分自身は使える）
   */
  components: {
    common: ["Spinner", "ConfirmDialog", "ContextMenu", "FileIcon", "FindBar", "PickerDialog", "StatusMark"],
    document: ["AgentNote", "DiffView", "FileView", "QuickOpen", "PlanActions", "RequestView"],
    terminal: ["Terminal", "TerminalPresets"],
    sidebar: [
      "PaneDot",
      "UpstreamCounts",
      "CommitLine",
      "NoteLine",
      "GitMark",
      "PullRequestMark",
      "FileTree",
      "ChangedWorktrees",
      "ChangesList",
      "ReviewDrafts",
      "ChiefPanel",
      "SearchPanel",
      "BranchList",
      "WorktreeList",
      "GitMissing",
      "BranchCreate",
      "WorktreeCreate",
      "SidebarHeader",
      "Sidebar",
      "SidebarResize",
    ],
    layout: [
      "PaneSlot",
      "LayoutView",
      "PaneView",
      "Screens",
      "RepoTabs",
      "StatusBar",
      "TerminalSwitcher",
      "CommandPalette",
      "SettingsDialog",
    ],
  },
};

/** Rust（クレートのルートからのパス） */
export const rust = {
  /** meguri-core のモジュールの順 */
  core: {
    root: "crates/meguri-core/src",
    modules: ["error", "hedge", "record", "wsl", "path", "apps", "chief", "usage", "git", "files", "settings"],
  },
  /** src-tauri。system はコマンドの下の部品で、commands を使わない。commands どうしは使い合わない */
  app: {
    root: "src-tauri/src",
    layers: ["system", "commands"],
    system: ["blocking", "log", "startup", "focus", "handle_path", "window_state", "winenv", "wslcmd"],
  },
};
