/**
 * 組み立て（いちばん上の層）。画面の状態が使うバックエンドの操作に、本物（Tauri の呼び出し）をつなぐ。
 * 画面の状態（state）は ipc を直接呼ばず、ここで渡したインターフェースだけを使う
 */

import { alertUnseen } from "$lib/ipc/attention";
import { writeText } from "$lib/ipc/clipboard";
import { droppedPaths } from "$lib/ipc/drop";
import {
  gitChanges,
  gitDiscard,
  gitPrepareDiscard,
  readTextFile,
  replaceTextFile,
  revealInExplorer,
} from "$lib/ipc/files";
import { openInGitKraken, repoFetch, repoOp, repoStatus } from "$lib/ipc/git";
import { findPresetCommands } from "$lib/ipc/pty";
import { loadSettings, saveSettings } from "$lib/ipc/settings";
import type { SettingsBackend } from "$lib/state/preferences.svelte";
import type { PresetCommandFinder } from "$lib/state/presetCommands";
import type { WorkspaceBackend } from "$lib/state/workspace/backend";
import type { ReplaceBackend } from "$lib/state/searchReplace";

export const workspaceBackend: WorkspaceBackend = {
  repoStatus,
  repoFetch,
  repoOp,
  openInGitKraken,
  gitChanges,
  gitPrepareDiscard,
  gitDiscard,
  revealInExplorer,
  writeText,
  alertUnseen,
  droppedPaths,
};

export const settingsBackend: SettingsBackend = { load: loadSettings, save: saveSettings };

export const presetCommandFinder: PresetCommandFinder = findPresetCommands;

export const replaceBackend: ReplaceBackend = {
  read: (distro, path) => readTextFile(distro, path),
  write: (distro, root, path, original, text) => replaceTextFile(distro, root, path, original, text),
};
