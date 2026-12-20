import { getLanguage, setLanguage, tr } from "$lib/i18n/i18n.svelte";
import type { PaletteCommand } from "$lib/domain/commands";
import type { MenuItem } from "$lib/domain/menu";
import { SHORTCUT_KEYS, type Shortcut } from "$lib/domain/shortcuts";
import { getTheme, setTheme, themeLabel, THEMES } from "$lib/state/theme.svelte";
import { worktreeItems, worktreeLabel, type Repos } from "$lib/state/repos.svelte";
import type { Workspaces } from "$lib/state/workspaces.svelte";
import { paneMenuItems } from "$lib/state/paneMenu";
import { worktreeMenuItems, type BranchMenuContext } from "$lib/state/branchMenu";
import { workspaceMenuItems } from "$lib/state/workspaceMenu";

/** コマンドの一覧を作るときの前提 */
export interface PaletteContext {
  workspaces: Workspaces;
  repos: Repos;
  /** キー操作と同じ操作を動かす */
  runShortcut: (s: Shortcut) => void;
  /** 選んでいる worktree の右クリックメニューの前提（リポジトリを開いていなければ null） */
  branch: BranchMenuContext | null;
  /** 明るさ・言語を変えたら設定を保存する */
  onsettings: () => void;
  /** 設定の画面を開く（なければ出さない） */
  opensettings?: () => void;
}

/**
 * 一覧に出すキー操作（区画の最大化・大きさをそろえるは区画のまとまりに出す。コマンドの一覧そのものは出さない）
 */
const SHORTCUT_LABELS: Partial<Record<Shortcut, () => string>> = {
  newTerminal: () => tr("新しいターミナル"),
  closeTerminal: () => tr("ターミナル・タブを閉じる"),
  nextTerminal: () => tr("次のターミナル"),
  prevTerminal: () => tr("前のターミナル"),
  terminalSwitcher: () => tr("ターミナルを指定して移る…"),
  nextBlockedTerminal: () => tr("承認待ちのターミナルに移る"),
  quickOpen: () => tr("ファイルを指定して開く…"),
  openFolder: () => tr("フォルダを開く…"),
  nextWorktree: () => tr("次の worktree"),
  prevWorktree: () => tr("前の worktree"),
  toggleSidebar: () => tr("左の一覧を出す・隠す"),
  showFiles: () => tr("左の一覧: ファイル"),
  showChanges: () => tr("左の一覧: 変更"),
  showSearch: () => tr("左の一覧: 検索"),
  splitRight: () => tr("区画を右に分ける"),
  nextPane: () => tr("次の区画"),
  prevPane: () => tr("前の区画"),
};

/** メニューの項目をコマンドにする（区切り線は除く）。hint がキーの書き方なら、ショートカットとして右に出す */
function fromMenu(group: string, items: MenuItem[]): PaletteCommand[] {
  const keys = new Set(Object.values(SHORTCUT_KEYS));
  return items.flatMap((it, i) =>
    it === "separator"
      ? []
      : [
          {
            id: `${group}:${i}`,
            group,
            label: it.label,
            ...(it.hint && keys.has(it.hint) ? { keys: it.hint } : { hint: it.hint }),
            danger: it.danger,
            disabled: it.disabled,
            run: it.action,
          },
        ],
  );
}

/**
 * コマンドの一覧（Ctrl+Shift+P）。右クリックやキー操作の中にある操作を、名前で探して動かせるよう 1 つに並べる。
 * 選んでいる worktree・フォーカスしている区画・ワークスペースのメニューは、右クリックと同じ項目を使う（中身と
 * 押せるかどうかを、ほかの場所と食い違わせないように）
 */
export function paletteCommands(ctx: PaletteContext): PaletteCommand[] {
  const { repos, workspaces } = ctx;
  const general = tr("操作");
  const commands: PaletteCommand[] = Object.entries(SHORTCUT_LABELS).map(([key, label]) => {
    const s = key as Shortcut;
    return {
      id: `shortcut:${s}`,
      group: general,
      label: label(),
      keys: SHORTCUT_KEYS[s],
      run: () => ctx.runShortcut(s),
    };
  });
  if (ctx.opensettings) commands.push({ id: "settings", group: general, label: tr("設定…"), run: ctx.opensettings });

  const repo = ctx.branch?.repo;
  const item = repo && worktreeItems(repo).find((it) => it.path === repo.selected);
  if (ctx.branch && repo && item) {
    commands.push(...fromMenu(`worktree: ${worktreeLabel(repo, repo.selected)}`, worktreeMenuItems(ctx.branch, item)));
  }
  const pane = repos.focusedPane;
  if (pane) commands.push(...fromMenu(tr("区画"), paneMenuItems(repos, pane)));
  commands.push(...fromMenu(tr("ワークスペース"), workspaceMenuItems(workspaces)));

  const view = tr("表示");
  for (const t of THEMES) {
    commands.push({
      id: `theme:${t}`,
      group: view,
      label: tr("明るさ: {0}", themeLabel(t)),
      hint: getTheme() === t ? tr("今の設定") : undefined,
      run: () => {
        setTheme(t);
        ctx.onsettings();
      },
    });
  }
  for (const [lang, name] of [
    ["ja", "日本語"],
    ["en", "English"],
  ] as const) {
    commands.push({
      id: `language:${lang}`,
      group: view,
      label: tr("表示言語: {0}", name),
      hint: getLanguage() === lang ? tr("今の設定") : undefined,
      run: () => {
        setLanguage(lang);
        ctx.onsettings();
      },
    });
  }
  return commands;
}
