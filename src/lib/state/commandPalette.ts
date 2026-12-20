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
 * 一覧に出すキー操作と、動かすのに要るもの（pane はフォーカスしている区画、repo は開いているリポジトリ。なければ押せない
 * 行にする）。区画の最大化・大きさをそろえるは区画のまとまりに出す。コマンドの一覧そのものは出さない
 */
const SHORTCUT_COMMANDS: Partial<Record<Shortcut, { label: () => string; needs?: "pane" | "repo" }>> = {
  newTerminal: { label: () => tr("新しいターミナル"), needs: "pane" },
  closeTerminal: { label: () => tr("ターミナル・タブを閉じる"), needs: "pane" },
  nextTerminal: { label: () => tr("次のターミナル"), needs: "pane" },
  prevTerminal: { label: () => tr("前のターミナル"), needs: "pane" },
  terminalSwitcher: { label: () => tr("ターミナルを指定して移る…") },
  nextBlockedTerminal: { label: () => tr("承認待ちのターミナルに移る") },
  quickOpen: { label: () => tr("ファイルを指定して開く…"), needs: "pane" },
  openFolder: { label: () => tr("フォルダを開く…") },
  nextWorktree: { label: () => tr("次の worktree"), needs: "repo" },
  prevWorktree: { label: () => tr("前の worktree"), needs: "repo" },
  toggleSidebar: { label: () => tr("左の一覧を出す・隠す"), needs: "repo" },
  showFiles: { label: () => tr("左の一覧: ファイル"), needs: "repo" },
  showChanges: { label: () => tr("左の一覧: 変更"), needs: "repo" },
  showSearch: { label: () => tr("左の一覧: 検索"), needs: "repo" },
  splitRight: { label: () => tr("区画を右に分ける"), needs: "pane" },
  nextPane: { label: () => tr("次の区画"), needs: "pane" },
  prevPane: { label: () => tr("前の区画"), needs: "pane" },
};

/**
 * メニューの項目をコマンドにする（区切り線は除く）。hint がキーの書き方なら、ショートカットとして右に出す。id は
 * まとまりと名前から作る（並びの添字にすると、一覧を開いている間に項目が増減したとき、選んだ行と別の操作を動かすため。
 * 同じ名前が並ぶときだけ何番目かを足す）
 */
function fromMenu(group: string, items: MenuItem[]): PaletteCommand[] {
  const keys = new Set(Object.values(SHORTCUT_KEYS));
  const seen = new Map<string, number>();
  return items.flatMap((it) => {
    if (it === "separator") return [];
    const n = seen.get(it.label) ?? 0;
    seen.set(it.label, n + 1);
    return [
      {
        id: `${group}\0${it.label}\0${n}`,
        group,
        label: it.label,
        ...(it.hint && keys.has(it.hint) ? { keys: it.hint } : { hint: it.hint }),
        danger: it.danger,
        disabled: it.disabled,
        run: it.action,
      },
    ];
  });
}

/**
 * コマンドの一覧（Ctrl+Shift+P）。右クリックやキー操作の中にある操作を、名前で探して動かせるよう 1 つに並べる。
 * 選んでいる worktree・フォーカスしている区画・ワークスペースのメニューは、右クリックと同じ項目を使う（中身と
 * 押せるかどうかを、ほかの場所と食い違わせないように）
 */
export function paletteCommands(ctx: PaletteContext): PaletteCommand[] {
  const { repos, workspaces } = ctx;
  const general = tr("操作");
  const has = { pane: repos.focusedPane !== null, repo: repos.active !== null };
  const commands: PaletteCommand[] = Object.entries(SHORTCUT_COMMANDS).map(([key, c]) => {
    const s = key as Shortcut;
    return {
      id: `shortcut:${s}`,
      group: general,
      label: c.label(),
      keys: SHORTCUT_KEYS[s],
      disabled: c.needs !== undefined && !has[c.needs],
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
