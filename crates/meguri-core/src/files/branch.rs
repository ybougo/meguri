//! ブランチの変更（分岐点から今の作業ツリーまでの差）の一覧と、あるコミットのときのファイルの中身。
//!
//! エージェントがこまめにコミットすると HEAD との差は空になるので、そのブランチで何をしたかは
//! 既定のブランチ（`<remote>/HEAD`）との分岐点（`git merge-base`）から比べる。

use super::{Change, ChangeKind, MAX_BYTES, check_rel, listed_path};
use crate::error::AppError;
use crate::git;
use crate::record::{self, Reader};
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
/// 出力の形は [`record::BRANCH_CHANGES`]（`git diff` は submodule を mode で見分けるため `--name-status` ではなく `--raw`）
pub const BRANCH_CHANGES_SCRIPT: &str = concat!(
    git::git_guard!(),
    include_str!("../../scripts/record.sh"),
    include_str!("../../scripts/tmpdir.sh"),
    include_str!("../../scripts/branch_changes.sh")
);

/// [`BRANCH_CHANGES_SCRIPT`] を動かす `wsl.exe` の引数。スクリプトは標準入力に渡す
pub fn branch_changes_args(distro: Option<&str>, worktree: &str) -> Result<Vec<String>, WslError> {
    wsl::exec_args(distro, &["bash", "-s", "--", worktree])
}

/// [`BRANCH_CHANGES_SCRIPT`] の出力を読む。比べる相手が見つからないときは None
pub fn parse_branch_changes(stdout: &[u8]) -> Result<Option<BranchChanges>, String> {
    let mut records = Reader::new(stdout, record::BRANCH_CHANGES);
    let unreadable = || "ブランチの変更を読み取れません".to_owned();
    let head = records.read().ok().flatten().ok_or_else(unreadable)?;
    if head.tag == "NOBASE" {
        return Ok(None);
    }
    if head.tag != "BASE" {
        return Err(unreadable());
    }
    let (Some(base), Some(merge_base)) = (head.utf8("base"), head.utf8("merge_base")) else {
        return Err(unreadable());
    };
    let mut fields = records.rest().split(|&b| b == 0);
    let mut changes = Vec::new();
    while let Some(status) = fields.next() {
        if status == b"UNTRACKED" {
            for (path, display_only) in fields.by_ref().filter_map(listed_path) {
                changes.push(Change {
                    path,
                    orig: None,
                    kind: ChangeKind::Untracked,
                    staged: false,
                    display_only,
                    submodule: false,
                });
            }
            break;
        }
        // `:元の mode 今の mode 元の blob 今の blob 状態`。mode が 160000 なら submodule
        let Some(meta) = status.strip_prefix(b":") else { continue };
        let [old_mode, new_mode, _, _, state] = meta.split(|&b| b == b' ').collect::<Vec<_>>()[..] else { continue };
        let Some(&letter) = state.first() else { continue };
        let submodule = old_mode == b"160000" || new_mode == b"160000";
        let first = fields.next().and_then(listed_path);
        let (orig, path) = if matches!(letter, b'R' | b'C') {
            let second = fields.next().and_then(listed_path);
            let (Some(orig), Some(path)) = (first, second) else { continue };
            (Some(orig), Some(path))
        } else {
            (None, first)
        };
        let Some((path, mut display_only)) = path else { continue };
        let kind = match letter {
            b'A' | b'C' => ChangeKind::Added,
            b'D' => ChangeKind::Deleted,
            b'R' => ChangeKind::Renamed,
            b'U' => ChangeKind::Conflicted,
            _ => ChangeKind::Modified,
        };
        // コピー（C）は元のファイルが残っているので、追加として出す
        let orig = orig.map(|(orig, shown)| {
            display_only |= shown;
            orig
        });
        let orig = if letter == b'R' { orig } else { None };
        changes.push(Change { path, orig, kind, staged: false, display_only, submodule });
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
    if rev == "HEAD" || git::is_commit_hash(rev) {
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
/// - オブジェクトのサイズを先に調べ、上限を超えるときは本文を出す前に止める
const SHOW_SCRIPT: &str = concat!(git::git_guard!(), include_str!("../../scripts/show.sh"));

/// [`SHOW_SCRIPT`] が、比べるコミットが見つからないときの終了コード
pub const SHOW_NO_COMMIT: i32 = 3;
/// [`SHOW_SCRIPT`] が、ファイルがそのコミットになかったときの終了コード
pub const SHOW_NO_FILE: i32 = 4;

/// オブジェクトが大きすぎるときの終了コード。標準出力はバイト数
pub const SHOW_TOO_LARGE: i32 = 6;

/// rev のときのファイルの中身を出す `wsl.exe` の引数。path はリポジトリのルートからのパス
pub fn show_args(distro: Option<&str>, worktree: &str, rev: &str, path: &str) -> Result<Vec<String>, AppError> {
    let limit = MAX_BYTES.to_string();
    let argv = ["bash", "-c", SHOW_SCRIPT, "meguri", worktree, check_rev(rev)?, check_rel(path)?, &limit];
    Ok(wsl::exec_args(distro, &git::with_git_env(&argv))?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::testutil::{Sandbox, run_like_wsl};

    #[test]
    fn 仕込まれたコマンドを動かさない設定を渡す() {
        assert!(BRANCH_CHANGES_SCRIPT.contains(git::git_guard!()));
    }

    /// 読みやすい `状態 パス`（`--name-status` の形）から `--raw` の出力を作る。`S` で始まる状態は submodule にする
    fn raw(rows: &[&str]) -> Vec<u8> {
        let hash = "0".repeat(40);
        let mut out = Vec::new();
        for row in rows {
            let (state, paths) = row.split_once(' ').unwrap();
            let (mode, state) = match state.strip_prefix('S') {
                Some(state) => ("160000", state),
                None => ("100644", state),
            };
            out.extend(format!(":{mode} {mode} {hash} {hash} {state}\0").as_bytes());
            for path in paths.split('|') {
                out.extend(path.as_bytes());
                out.push(0);
            }
        }
        out
    }

    #[test]
    fn 名前の変更と_untracked_を読む() {
        let out = [
            b"BASE\0origin/main\0abc\0".as_slice(),
            &raw(&["R059 a.txt|b.txt", "A n.txt", "M sp ace.txt", "D gone", "SM sub"]),
            b"UNTRACKED\0u.txt\0",
        ]
        .concat();
        let got = parse_branch_changes(&out).unwrap().unwrap();
        assert_eq!((got.base.as_str(), got.merge_base.as_str()), ("origin/main", "abc"));
        let summary: Vec<_> =
            got.changes.iter().map(|c| (c.path.as_str(), c.orig.as_deref(), c.kind, c.submodule)).collect();
        assert_eq!(
            summary,
            [
                ("b.txt", Some("a.txt"), ChangeKind::Renamed, false),
                ("gone", None, ChangeKind::Deleted, false),
                ("n.txt", None, ChangeKind::Added, false),
                ("sp ace.txt", None, ChangeKind::Modified, false),
                ("sub", None, ChangeKind::Modified, true),
                ("u.txt", None, ChangeKind::Untracked, false),
            ]
        );
        assert_eq!(parse_branch_changes(b"NOBASE\0").unwrap(), None);
        // index から外して作業ツリーに残したファイル（分岐点との差では削除、untracked にも出る）は 1 件にする
        let out = [b"BASE\0main\0abc\0".as_slice(), &raw(&["D kept.txt"]), b"UNTRACKED\0kept.txt\0"].concat();
        let got = parse_branch_changes(&out).unwrap().unwrap();
        let summary: Vec<_> = got.changes.iter().map(|c| (c.path.as_str(), c.kind)).collect();
        assert_eq!(summary, [("kept.txt", ChangeKind::Modified)]);
        assert!(parse_branch_changes(b"").is_err());
    }

    #[test]
    fn コミットの指定を検査する() {
        let hash = "a".repeat(40);
        let args = show_args(None, "/r", &hash, "a b.ts").unwrap();
        assert_eq!(&args[args.len() - 4..], ["/r", hash.as_str(), "a b.ts", &MAX_BYTES.to_string()]);
        assert!(show_args(None, "/r", "HEAD", "a").is_ok());
        for rev in ["", "main", "HEAD~1", "--output=x", &"g".repeat(40)] {
            assert!(show_args(None, "/r", rev, "a").is_err(), "{rev:?}");
        }
        assert!(show_args(None, "/r", "HEAD", "../x").is_err());
    }

    #[test]
    fn スクリプトは_untracked_を調べられなければ失敗にする() {
        let sb = Sandbox::new("untracked-fail");
        sb.git("", &["init", "-q", "-b", "main"]);
        sb.git("", &["commit", "-q", "--allow-empty", "-m", "a"]);
        let args = branch_changes_args(None, &sb.path("")).unwrap();
        let run = |script: &str| run_like_wsl(&args, script, &sb.0);
        // untracked がないとき・あるとき
        assert!(run(BRANCH_CHANGES_SCRIPT).stdout.ends_with(b"\0UNTRACKED\0"));
        std::fs::write(sb.0.join("a b.txt"), "x").unwrap();
        let ok = run(BRANCH_CHANGES_SCRIPT);
        assert!(ok.status.success());
        assert!(ok.stdout.ends_with(b"\0UNTRACKED\0a b.txt\0"));
        // 1 件出してから失敗する
        let shim = r#"git() { if [ "$1" = ls-files ]; then printf 'x\0'; return 128; fi; command git "$@"; }; "#;
        assert_eq!(run(&format!("{shim}{BRANCH_CHANGES_SCRIPT}")).status.code(), Some(128));
    }

    #[test]
    fn index_が通常のファイルでなければ写さない() {
        let sb = Sandbox::new("index-link");
        sb.git("", &["init", "-q", "-b", "main"]);
        sb.git("", &["commit", "-q", "--allow-empty", "-m", "a"]);
        let _ = std::fs::remove_file(sb.0.join(".git/index"));
        std::os::unix::fs::symlink("/dev/zero", sb.0.join(".git/index")).unwrap();
        // untracked を調べる git は、読み終わらない index を読まないようにする
        let shim = r#"git() { if [ "$1" = ls-files ]; then return 0; fi; command git "$@"; }; "#;
        let args = branch_changes_args(None, &sb.path("")).unwrap();
        let out = run_like_wsl(&args, &format!("{shim}{BRANCH_CHANGES_SCRIPT}"), &sb.0);
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("index が通常のファイルでない"));
    }

    /// 更新時刻を、今と離れた決まった時刻にする
    fn set_old_time(path: &std::path::Path) {
        let time = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        std::fs::File::options().write(true).open(path).unwrap().set_modified(time).unwrap();
    }

    #[test]
    fn 分岐点からの変更を調べても_index_に触れない() {
        let sb = Sandbox::new("branch-index");
        sb.git("", &["init", "-q", "-b", "main"]);
        let run = || run_like_wsl(&branch_changes_args(None, &sb.path("")).unwrap(), BRANCH_CHANGES_SCRIPT, &sb.0);
        let paths = |out: std::process::Output| -> Vec<String> {
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            let found = parse_branch_changes(&out.stdout).unwrap().unwrap();
            found.changes.into_iter().map(|c| c.path).collect()
        };
        // 最初の add の前は index がない
        sb.git("", &["commit", "-q", "--allow-empty", "-m", "a"]);
        let index = sb.0.join(".git/index");
        let _ = std::fs::remove_file(&index);
        assert!(paths(run()).is_empty());
        assert!(!index.exists());

        for name in ["same.txt", "edited.txt"] {
            std::fs::write(sb.0.join(name), "a\n").unwrap();
        }
        sb.git("", &["add", "."]);
        sb.git("", &["commit", "-qm", "b"]);
        std::fs::write(sb.0.join("edited.txt"), "b\n").unwrap();
        // 時刻だけが違うファイルは変更に出さず、そのために index を書き直しもしない
        set_old_time(&sb.0.join("same.txt"));
        let before = std::fs::read(&index).unwrap();
        // ほかの git がロックを持っていても調べられる
        std::fs::write(sb.0.join(".git/index.lock"), "").unwrap();
        assert_eq!(paths(run()), ["edited.txt"]);
        std::fs::remove_file(sb.0.join(".git/index.lock")).unwrap();
        assert_eq!(paths(run()), ["edited.txt"]);
        assert!(before == std::fs::read(&index).unwrap(), "index を書き直した");
    }

    /// ローカルの設定の filter を動かしたら印のファイルを作るリポジトリで、裏の git を動かす
    #[test]
    fn 裏で動かす_git_はローカルの_filter_を動かさない() {
        let sb = Sandbox::new("local-filter");
        sb.git("", &["init", "-q"]);
        std::fs::write(sb.0.join(".gitattributes"), "*.txt filter=x\n").unwrap();
        std::fs::write(sb.0.join("a.txt"), "hi\n").unwrap();
        sb.git("", &["add", "."]);
        sb.git("", &["commit", "-qm", "最初"]);
        let marker = |name: &str| sb.0.join(format!(".git/{name}-ran"));
        for kind in ["clean", "process"] {
            sb.git("", &["config", &format!("filter.x.{kind}"), &format!("touch .git/{kind}-ran; cat")]);
        }
        sb.git("", &["config", "filter.x.required", "true"]);
        let root = sb.path("");
        // stat の情報を index と変える（中身は同じ）。git は更新時刻を秒で比べるので、離れた時刻を付ける
        set_old_time(&sb.0.join("a.txt"));
        let changes = run_like_wsl(&crate::files::changes_args(None, &root).unwrap(), "", &sb.0);
        assert!(changes.status.success(), "{}", String::from_utf8_lossy(&changes.stderr));
        let status = run_like_wsl(&git::status_args(None, &root).unwrap(), git::STATUS_SCRIPT, &sb.0);
        let Ok(git::RepoStatus::Repo { worktrees, .. }) = git::parse_status(&status.stdout) else { panic!() };
        assert!(worktrees[0].filters_off, "filter を止めたことを知らせる");
        let branch = run_like_wsl(&branch_changes_args(None, &root).unwrap(), BRANCH_CHANGES_SCRIPT, &sb.0);
        assert!(branch.status.success(), "{}", String::from_utf8_lossy(&branch.stderr));
        for kind in ["clean", "process"] {
            assert!(!marker(kind).exists(), "{kind} filter が動いた");
        }
        // 確かめ方が正しいこと: ふつうの git status では動く
        let out =
            std::process::Command::new("git").args(["status", "--porcelain"]).current_dir(&sb.0).output().unwrap();
        assert!(marker("process").exists(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn 大きいオブジェクトは中身を出す前に止める() {
        let sb = Sandbox::new("large-show");
        sb.git("", &["init", "-q"]);
        let bytes = (MAX_BYTES + 1) as usize;
        std::fs::write(sb.0.join("large.txt"), vec![b'a'; bytes]).unwrap();
        sb.git("", &["add", "large.txt"]);
        sb.git("", &["commit", "-qm", "large text"]);
        let args = show_args(None, &sb.path(""), "HEAD", "large.txt").unwrap();
        let output = run_like_wsl(&args, "", &sb.0);
        assert_eq!(output.status.code(), Some(SHOW_TOO_LARGE));
        assert_eq!(output.stdout, format!("{bytes}\n").as_bytes());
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
