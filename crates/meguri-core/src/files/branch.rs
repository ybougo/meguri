//! ブランチの変更（分岐点から今の作業ツリーまでの差）の一覧と、あるコミットのときのファイルの中身。
//!
//! エージェントがこまめにコミットすると HEAD との差は空になるので、そのブランチで何をしたかは
//! 既定のブランチ（`<remote>/HEAD`）との分岐点（`git merge-base`）から比べる。

use super::{Change, ChangeKind, check_rel};
use crate::error::AppError;
use crate::git;
use crate::wsl::{self, WslError};
use serde::Serialize;

/// 分岐点からの変更
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct BranchChanges {
    /// 比べた相手のブランチ（例: origin/main）
    pub base: String,
    /// 分岐点のコミット（40 桁か 64 桁）
    pub merge_base: String,
    pub changes: Vec<Change>,
}

/// WSL 側で `bash -s` の標準入力に渡すスクリプト。引数 $1 は worktree。
///
/// 比べる相手は、上流の remote（git から remote 名を直接取る。上流の名前から切り出すと、同じ名前の tag が
/// あるときの `remotes/<remote>/<名前>` のような略し方で取り違える。なければ origin）の `HEAD`（remote の既定のブランチ）、なければ
/// `origin/main`・`origin/master`・`main`・`master` の順で最初にあるもの。`merge-base` には完全な ref 名
/// （`refs/remotes/origin/main` など）を渡す（短い名前だと、同じ名前の tag があるときに tag のほうを使う）。
/// 出力の相手の名前は表示用の短い名前
/// 出力は NUL 区切りで、`NOBASE` か、`BASE` 相手 分岐点 に続けて `git diff --name-status -z -M <分岐点>` の出力、
/// `UNTRACKED` に続けて untracked のファイル（無視しているものは除く）
pub const BRANCH_CHANGES_SCRIPT: &str = r#"
meguri_branch() {
export GIT_OPTIONAL_LOCKS=0
export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false GIT_CONFIG_KEY_1=log.showSignature GIT_CONFIG_VALUE_1=false
cd -- "$1" || exit 1
head=$(git symbolic-ref --quiet HEAD 2>/dev/null)
up=
[ -n "$head" ] && up=$(git for-each-ref --format='%(upstream:remotename)' -- "$head" 2>/dev/null)
ref=
for remote in "$up" origin; do
  [ -n "$remote" ] || continue
  ref=$(git symbolic-ref --quiet "refs/remotes/$remote/HEAD" 2>/dev/null) && break
  ref=
done
if [ -z "$ref" ]; then
  for c in refs/remotes/origin/main refs/remotes/origin/master refs/heads/main refs/heads/master; do
    git rev-parse --verify --quiet "$c^{commit}" >/dev/null && { ref=$c; break; }
  done
fi
mb=
[ -n "$ref" ] && mb=$(git merge-base HEAD "$ref" 2>/dev/null)
[ -n "$mb" ] || { printf 'NOBASE\0'; exit 0; }
label=${ref#refs/remotes/}
label=${label#refs/heads/}
printf 'BASE\0%s\0%s\0' "$label" "$mb"
git diff --name-status -z -M "$mb" -- || exit 1
printf 'UNTRACKED\0'
git ls-files --others --exclude-standard -z
}
meguri_branch "$@"
"#;

/// [`BRANCH_CHANGES_SCRIPT`] を動かす `wsl.exe` の引数。スクリプトは標準入力に渡す
pub fn branch_changes_args(distro: Option<&str>, worktree: &str) -> Result<Vec<String>, WslError> {
    wsl::exec_args(distro, &["bash", "-s", "--", worktree])
}

/// [`BRANCH_CHANGES_SCRIPT`] の出力を読む。比べる相手が見つからないときは None
pub fn parse_branch_changes(stdout: &[u8]) -> Result<Option<BranchChanges>, String> {
    let text = String::from_utf8_lossy(stdout);
    let mut fields = text.split('\0');
    match fields.next() {
        Some("NOBASE") => return Ok(None),
        Some("BASE") => {}
        _ => return Err("ブランチの変更を読み取れません".into()),
    }
    let (Some(base), Some(merge_base)) = (fields.next(), fields.next()) else {
        return Err("ブランチの変更を読み取れません".into());
    };
    let mut changes = Vec::new();
    while let Some(status) = fields.next() {
        if status == "UNTRACKED" {
            for path in fields.by_ref().filter(|p| !p.is_empty()) {
                changes.push(Change { path: path.into(), orig: None, kind: ChangeKind::Untracked, staged: false });
            }
            break;
        }
        let Some(letter) = status.chars().next() else { continue };
        let renamed = matches!(letter, 'R' | 'C');
        let first = fields.next().unwrap_or_default();
        let (orig, path) = if renamed { (Some(first), fields.next().unwrap_or_default()) } else { (None, first) };
        if path.is_empty() {
            continue;
        }
        let kind = match letter {
            'A' | 'C' => ChangeKind::Added,
            'D' => ChangeKind::Deleted,
            'R' => ChangeKind::Renamed,
            'U' => ChangeKind::Conflicted,
            _ => ChangeKind::Modified,
        };
        // コピー（C）は元のファイルが残っているので、追加として出す
        let orig = if letter == 'R' { orig.map(str::to_owned) } else { None };
        changes.push(Change { path: path.into(), orig, kind, staged: false });
    }
    // 並べ替えは安定なので、同じパスでは分岐点との差の後に untracked が来る
    changes.sort_by(|a, b| a.path.cmp(&b.path));
    // index から外して作業ツリーに残したファイルは、分岐点との差では削除、untracked の一覧にも出る。
    // 作業ツリーにあるので、分岐点と比べて変わったファイルとして 1 件にまとめる
    changes.dedup_by(|next, prev| {
        if next.path != prev.path {
            return false;
        }
        if prev.kind == ChangeKind::Deleted {
            prev.kind = ChangeKind::Modified;
        }
        true
    });
    Ok(Some(BranchChanges { base: base.into(), merge_base: merge_base.into(), changes }))
}

/// 中身を読むコミット。`HEAD` か、コミットのハッシュ（40 桁か 64 桁の 16 進）
fn check_rev(rev: &str) -> Result<&str, AppError> {
    let hash = matches!(rev.len(), 40 | 64) && rev.bytes().all(|b| b.is_ascii_hexdigit());
    if rev == "HEAD" || hash {
        Ok(rev)
    } else {
        Err(AppError::other(format!("コミットの指定が正しくありません: {rev:?}")))
    }
}

/// [`show_args`] のスクリプト。引数は worktree, rev, path。
///
/// - rev がハッシュでそのコミットがなければ（履歴を書き換えた後に、前に開いた差分を開き直したときなど）
///   [`SHOW_NO_COMMIT`] で終わる。HEAD は確かめない（コミットのないリポジトリでは、どのファイルも HEAD にない）
/// - そのファイルがコミットになければ [`SHOW_NO_FILE`] で終わる。`git ls-tree` で木をたどり、出力が空なら
///   ファイルがない。木を読めない（途中のディレクトリのオブジェクトが欠けているなど）ときは ls-tree が失敗するので、
///   ファイルがないこととは分けてエラーにする（`rev-parse <rev>:<path>` はどちらも同じ失敗になる）。
///   パスは `--literal-pathspecs` で文字どおりに扱う（`:note` のような名前を pathspec の構文として読まないように）
/// - ファイルはあるのに中身を読めないときは git show が失敗する（エラーとして扱う）
const SHOW_SCRIPT: &str = r#"cd -- "$1" || exit 1
[ "$2" = HEAD ] || git rev-parse --verify --quiet "$2^{commit}" >/dev/null || exit 3
if [ "$2" = HEAD ] && ! git rev-parse --verify --quiet HEAD >/dev/null; then exit 4; fi
entry=$(git --literal-pathspecs ls-tree --full-tree --name-only "$2" -- "$3") || exit 5
[ -n "$entry" ] || exit 4
exec git show "$2:$3""#;

/// [`SHOW_SCRIPT`] が、比べるコミットが見つからないときの終了コード
pub const SHOW_NO_COMMIT: i32 = 3;
/// [`SHOW_SCRIPT`] が、ファイルがそのコミットになかったときの終了コード
pub const SHOW_NO_FILE: i32 = 4;

/// rev のときのファイルの中身を出す `wsl.exe` の引数。path はリポジトリのルートからのパス
pub fn show_args(distro: Option<&str>, worktree: &str, rev: &str, path: &str) -> Result<Vec<String>, AppError> {
    let argv = ["sh", "-c", SHOW_SCRIPT, "meguri", worktree, check_rev(rev)?, check_rel(path)?];
    Ok(wsl::exec_args(distro, &git::with_git_env(&argv))?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::SAFE_CONFIG_ENV;
    use crate::git::testutil::{Sandbox, run_like_wsl};

    #[test]
    fn 仕込まれたコマンドを動かさない設定を渡す() {
        for kv in SAFE_CONFIG_ENV {
            assert!(BRANCH_CHANGES_SCRIPT.contains(kv), "{kv}");
        }
    }

    #[test]
    fn 名前の変更と_untracked_を読む() {
        let out = b"BASE\0origin/main\0abc\0R059\0a.txt\0b.txt\0A\0n.txt\0M\0sp ace.txt\0D\0gone\0UNTRACKED\0u.txt\0";
        let got = parse_branch_changes(out).unwrap().unwrap();
        assert_eq!((got.base.as_str(), got.merge_base.as_str()), ("origin/main", "abc"));
        let summary: Vec<_> = got.changes.iter().map(|c| (c.path.as_str(), c.orig.as_deref(), c.kind)).collect();
        assert_eq!(
            summary,
            [
                ("b.txt", Some("a.txt"), ChangeKind::Renamed),
                ("gone", None, ChangeKind::Deleted),
                ("n.txt", None, ChangeKind::Added),
                ("sp ace.txt", None, ChangeKind::Modified),
                ("u.txt", None, ChangeKind::Untracked),
            ]
        );
        assert_eq!(parse_branch_changes(b"NOBASE\0").unwrap(), None);
        // index から外して作業ツリーに残したファイル（分岐点との差では削除、untracked にも出る）は 1 件にする
        let out = b"BASE\0main\0abc\0D\0kept.txt\0UNTRACKED\0kept.txt\0";
        let got = parse_branch_changes(out).unwrap().unwrap();
        let summary: Vec<_> = got.changes.iter().map(|c| (c.path.as_str(), c.kind)).collect();
        assert_eq!(summary, [("kept.txt", ChangeKind::Modified)]);
        assert!(parse_branch_changes(b"").is_err());
    }

    #[test]
    fn コミットの指定を検査する() {
        let hash = "a".repeat(40);
        let args = show_args(None, "/r", &hash, "a b.ts").unwrap();
        assert_eq!(&args[args.len() - 3..], ["/r", hash.as_str(), "a b.ts"]);
        assert!(show_args(None, "/r", "HEAD", "a").is_ok());
        for rev in ["", "main", "HEAD~1", "--output=x", &"g".repeat(40)] {
            assert!(show_args(None, "/r", rev, "a").is_err(), "{rev:?}");
        }
        assert!(show_args(None, "/r", "HEAD", "../x").is_err());
    }

    #[test]
    fn スクリプトで分岐点からの変更を取る() {
        let sb = Sandbox::new("branch");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git(".", &["init", "-q", "--bare", "-b", "main", "origin.git"]);
        sb.git("repo", &["init", "-q", "-b", "main"]);
        std::fs::write(sb.0.join("repo/a.txt"), "1\n2\n3\n").unwrap();
        sb.git("repo", &["add", "a.txt"]);
        sb.git("repo", &["commit", "-q", "-m", "最初"]);
        let run = || run_like_wsl(&branch_changes_args(None, &sb.path("repo")).unwrap(), BRANCH_CHANGES_SCRIPT, &sb.0);

        // 比べる相手がない（remote も main もない → main はある）。main の上では分岐点は HEAD
        let got = parse_branch_changes(&run().stdout).unwrap().unwrap();
        assert_eq!((got.base.as_str(), got.changes.len()), ("main", 0));

        sb.git("repo", &["remote", "add", "origin", &sb.path("origin.git")]);
        sb.git("repo", &["push", "-q", "-u", "origin", "main"]);
        sb.git("repo", &["remote", "set-head", "origin", "main"]);
        // ブランチでコミットした変更と、コミットしていない変更・untracked の両方が出る
        sb.git("repo", &["switch", "-q", "-c", "feat"]);
        std::fs::write(sb.0.join("repo/b.txt"), "new\n").unwrap();
        sb.git("repo", &["add", "b.txt"]);
        sb.git("repo", &["commit", "-q", "-m", "追加"]);
        std::fs::write(sb.0.join("repo/a.txt"), "1\n2\n3\n4\n").unwrap();
        std::fs::write(sb.0.join("repo/u.txt"), "u").unwrap();
        let out = run();
        let got = parse_branch_changes(&out.stdout).unwrap().unwrap();
        assert_eq!(got.base, "origin/main");
        let summary: Vec<_> = got.changes.iter().map(|c| (c.path.as_str(), c.kind)).collect();
        assert_eq!(
            summary,
            [("a.txt", ChangeKind::Modified), ("b.txt", ChangeKind::Added), ("u.txt", ChangeKind::Untracked)]
        );

        // 分岐点のときの中身を読む。分岐点になかったファイルは失敗（3 以外）、コミットがなければ 3
        let show =
            |rev: &str, path: &str| run_like_wsl(&show_args(None, &sb.path("repo"), rev, path).unwrap(), "", &sb.0);
        let out = show(&got.merge_base, "a.txt");
        assert_eq!(String::from_utf8_lossy(&out.stdout), "1\n2\n3\n");
        assert_eq!(show(&got.merge_base, "b.txt").status.code(), Some(SHOW_NO_FILE));
        assert_eq!(show(&"0".repeat(40), "a.txt").status.code(), Some(SHOW_NO_COMMIT));

        // remote のブランチと同じ名前の tag があっても、remote のブランチとの分岐点を使う
        sb.git("repo", &["tag", "origin/main", "feat"]);
        let again = parse_branch_changes(&run().stdout).unwrap().unwrap();
        assert_eq!((again.base.as_str(), again.merge_base.as_str()), ("origin/main", got.merge_base.as_str()));

        // 中身（blob）だけが欠けていると、ファイルがなかったとはせずに失敗する
        let blob = sb.git("repo", &["rev-parse", &format!("{}:a.txt", got.merge_base)]);
        let blob = blob.trim();
        std::fs::remove_file(sb.0.join(format!("repo/.git/objects/{}/{}", &blob[..2], &blob[2..]))).unwrap();
        let broken = show(&got.merge_base, "a.txt").status;
        assert!(!broken.success() && broken.code() != Some(SHOW_NO_FILE) && broken.code() != Some(SHOW_NO_COMMIT));
    }

    #[test]
    fn 追跡先と同じ名前の_tag_があっても追跡先の_remote_と比べる() {
        let sb = Sandbox::new("branch-upstream");
        for name in ["origin.git", "upstream.git"] {
            sb.git(".", &["init", "-q", "--bare", "-b", "main", name]);
        }
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "最初"]);
        for remote in ["origin", "upstream"] {
            sb.git("repo", &["remote", "add", remote, &sb.path(&format!("{remote}.git"))]);
            sb.git("repo", &["push", "-q", remote, "main"]);
            sb.git("repo", &["remote", "set-head", remote, "main"]);
        }
        // upstream だけ先に進める（origin/main と upstream/main の分岐点が違うように）
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "upstream だけ"]);
        sb.git("repo", &["push", "-q", "upstream", "main"]);
        sb.git("repo", &["switch", "-q", "-c", "topic"]);
        sb.git("repo", &["push", "-q", "-u", "upstream", "topic"]);
        // 追跡先と同じ名前の tag（git は追跡先を remotes/upstream/topic と略すようになる）
        sb.git("repo", &["tag", "upstream/topic"]);
        let out = run_like_wsl(&branch_changes_args(None, &sb.path("repo")).unwrap(), BRANCH_CHANGES_SCRIPT, &sb.0);
        assert_eq!(parse_branch_changes(&out.stdout).unwrap().unwrap().base, "upstream/main");
    }

    #[test]
    fn 途中のディレクトリを読めないときはファイルがないとしない() {
        let sb = Sandbox::new("branch-tree");
        std::fs::create_dir_all(sb.0.join("repo/d")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        std::fs::write(sb.0.join("repo/d/x.txt"), "x").unwrap();
        std::fs::write(sb.0.join("repo/:note"), "n").unwrap();
        std::fs::write(sb.0.join("repo/*.txt"), "g").unwrap();
        sb.git("repo", &["--literal-pathspecs", "add", "d/x.txt", ":note", "*.txt"]);
        sb.git("repo", &["commit", "-q", "-m", "最初"]);
        let head = sb.git("repo", &["rev-parse", "HEAD"]);
        let head = head.trim();
        let show =
            |rev: &str, path: &str| run_like_wsl(&show_args(None, &sb.path("repo"), rev, path).unwrap(), "", &sb.0);
        assert_eq!(show(head, "nope.txt").status.code(), Some(SHOW_NO_FILE));
        // pathspec の構文に見える名前も、文字どおりのファイルとして読む
        assert_eq!(String::from_utf8_lossy(&show(head, ":note").stdout), "n");
        assert_eq!(String::from_utf8_lossy(&show(head, "*.txt").stdout), "g");
        assert_eq!(show("HEAD", "d/nope.txt").status.code(), Some(SHOW_NO_FILE));
        // d の木のオブジェクトを消す
        let tree = sb.git("repo", &["rev-parse", &format!("{head}:d")]);
        let tree = tree.trim();
        std::fs::remove_file(sb.0.join(format!("repo/.git/objects/{}/{}", &tree[..2], &tree[2..]))).unwrap();
        let broken = show(head, "d/x.txt").status;
        assert!(!broken.success() && broken.code() != Some(SHOW_NO_FILE), "{broken:?}");
    }

    #[test]
    fn コミットのないリポジトリではどのファイルも_head_にない() {
        let sb = Sandbox::new("branch-unborn");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        let out = run_like_wsl(&show_args(None, &sb.path("repo"), "HEAD", "a.txt").unwrap(), "", &sb.0);
        assert_eq!(out.status.code(), Some(SHOW_NO_FILE));
    }
}
