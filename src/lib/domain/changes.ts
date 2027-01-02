import { tr } from "$lib/i18n/i18n.svelte";
import type { Change } from "$lib/ipc/bindings/Change";

/** HEAD との差を取るための、ファイルのある worktree */
export interface HeadRef {
  /** git を動かすディストリビューション（null なら既定） */
  gitDistro: string | null;
  worktree: string;
  /** worktree のルートからのパス */
  path: string;
  /** HEAD のコミット。変わったら HEAD の中身を読み直す */
  commit: string;
}

/**
 * 差分で比べる相手（左の側）。null なら HEAD。ブランチの変更では、既定のブランチとの分岐点のコミット
 */
export interface DiffBase {
  /** コミットのハッシュ */
  rev: string;
  /** 比べた相手のブランチ（例: origin/main）。画面と指示の文に出す */
  label: string;
}

/** 変更の一覧で比べるもの。head は HEAD との差、branch は既定のブランチとの分岐点からの差 */
export type ChangesScope = "head" | "branch";

/** 変更の種類の名前 */
export function changeKindLabel(kind: Change["kind"]): string {
  switch (kind) {
    case "M":
      return tr("変更");
    case "A":
      return tr("追加");
    case "D":
      return tr("削除");
    case "R":
      return tr("名前の変更");
    case "U":
      return "untracked";
    case "C":
      return "conflict";
  }
}

/** 破棄の確認の文。破棄できない（conflict・submodule・アプリで扱えない名前）なら null */
export function discardQuestion(change: Change): string | null {
  if (change.submodule || change.display_only) return null;
  const name = change.orig ? `${change.orig} → ${change.path}` : change.path;
  switch (change.kind) {
    case "M":
    case "D":
      return tr(
        "「{0}」の変更を破棄して HEAD の内容に戻しますか？\ngit add したものも含めて消え、元に戻せません。",
        name,
      );
    case "R":
      return tr("「{0}」の名前の変更を破棄して元に戻しますか？\n新しい名前のファイルは消え、元に戻せません。", name);
    case "A":
      return tr("追加した「{0}」を破棄しますか？\nファイルが消え（git rm -f）、元に戻せません。", name);
    case "U":
      return tr("untracked の「{0}」を削除しますか？\n元に戻せません。", name);
    case "C":
      return null;
  }
}

/**
 * 複数のファイルの破棄の確認（1 つなら discardQuestion の文だけ）。files は確認に一覧で出すファイルの名前。all なら
 * 一覧のすべてを破棄する（「すべて破棄」）、そうでなければ選んだものを破棄する。破棄できないものは除いて数える。
 * 破棄できるものがなければ null
 */
export function discardAllQuestion(
  changes: readonly Change[],
  all = false,
): { message: string; files: string[] } | null {
  const targets = changes.filter((c) => discardQuestion(c) !== null);
  if (targets.length === 0) return null;
  if (targets.length === 1 && !all) return { message: discardQuestion(targets[0]) ?? "", files: [] };
  const head = all
    ? tr("一覧のすべて（{0} 件）のファイルの変更を破棄しますか？", targets.length)
    : tr("選んだ {0} 件のファイルの変更を破棄しますか？", targets.length);
  return {
    message: `${head}${tr("（untracked は削除し、追加したものは git rm -f で消します）\ngit add したものも含めて消え、元に戻せません。")}`,
    files: targets.map((c) => (c.orig ? `${c.orig} → ${c.path}` : c.path)),
  };
}
