//! worktree で行う git の操作（fetch 以外）の引数。

use crate::error::AppError;
use crate::git::{git_args, with_git_env};
use crate::wsl;
use serde::Deserialize;
use std::process::Output;
use std::time::Duration;

/// worktree で行う操作
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum GitOp {
    /// `git pull --ff-only`。マージコミットを作らない（作る必要があれば失敗させる）
    Pull,
    /// 上流に合わせる（`git reset --hard`）。未コミットの変更と push していないコミットを捨てる。
    ///
    /// 確認したときの branch と head のままのときだけ、確認したときの上流のコミット（upstream）に合わせる。
    /// 確認している間にターミナルのエージェントがブランチを切り替えたりコミットしたりしていると、
    /// `@{upstream}` に合わせたのでは確認していないブランチやコミットを消すため（[`RESET_SCRIPT`]）
    ResetToUpstream {
        branch: String,
        head: String,
        upstream: String,
    },
    Switch {
        branch: String,
    },
    /// `git switch --track <remote>/<branch>`。リモートのブランチから追跡ブランチを作って切り替える
    Track {
        remote_branch: String,
    },
    /// `git stash push --include-untracked`。メッセージは git が付ける（`WIP on <ブランチ>: …`）。
    /// 変更の一覧に untracked のファイルも出すので、それも stash する
    Stash,
    /// `git stash pop stash@{n}`。hash の stash を、その時点の番号を調べて pop する（[`stash_list_args`]）
    StashPop {
        hash: String,
    },
}

impl GitOp {
    /// 複数行のスクリプトは Windows のコマンドラインを経由させず、WSL の標準入力へ渡す
    pub fn script(&self) -> Option<&'static str> {
        matches!(self, Self::ResetToUpstream { .. }).then_some(RESET_SCRIPT)
    }

    /// ログやエラーに出す操作の名前
    pub fn name(&self) -> &'static str {
        match self {
            Self::Pull => "pull",
            Self::ResetToUpstream { .. } => "reset",
            Self::Switch { .. } => "switch",
            Self::Track { .. } => "track",
            Self::Stash => "stash",
            Self::StashPop { .. } => "stash pop",
        }
    }
}

/// ほかの git が index のロック（`index.lock`）を持っていて失敗したか。少し待てばロックは外れる
pub fn index_locked(stderr: &str) -> bool {
    stderr.contains("index.lock") && stderr.contains("File exists")
}

/// ほかの git（ターミナルのエージェントなど）が index のロックを持っている間に待つ時間と回数
pub const LOCK_RETRY_WAIT: Duration = Duration::from_millis(500);
pub const LOCK_RETRIES: usize = 6;

/// 終わった git が、ほかの git の index のロックのせいで失敗したか
pub fn output_index_locked(output: &Output) -> bool {
    !output.status.success() && index_locked(&String::from_utf8_lossy(&output.stderr))
}

/// git を動かし、ほかの git が index のロックを持っていて失敗したら（[`output_index_locked`]）、wait してやり直す
/// （ロックを取れずに失敗した git は何も変えていないので、やり直してよい）。
///
/// attempt はやり直すたびに呼ぶので、前提（破棄する変更の種類・pop する stash の番号など）は attempt の中で毎回
/// 調べ直す。待っている間に、ほかの git がコミットや stash をしていることがあり、最初に調べた前提のままやり直すと、
/// 確認していないものを消すため
pub fn retry_while_index_locked(
    mut attempt: impl FnMut() -> Result<Output, AppError>,
    mut wait: impl FnMut(),
) -> Result<Output, AppError> {
    let mut output = attempt()?;
    for _ in 0..LOCK_RETRIES {
        if !output_index_locked(&output) {
            break;
        }
        wait();
        output = attempt()?;
    }
    Ok(output)
}

/// [`GitOp::ResetToUpstream`] を動かすスクリプト。引数は worktree, branch, head, upstream。
/// 今のブランチと HEAD が確認したときと違えば、[`STALE_MARKER`] で始まる行を stderr に出して終了コード 3 で止める。
/// ブランチは完全な名前（`refs/heads/<名前>`）で比べる（`--short` だと、同じ名前の tag があるときに `heads/<名前>` になる）
pub const RESET_SCRIPT: &str = r#"
meguri_reset() {
  cd -- "$1" || exit 1
  meguri_check_head "$2" "$3" || exit $?
  meguri_protect_untracked "$4" || exit $?
  meguri_check_head "$2" "$3" || exit $?
  exec git reset --hard --no-recurse-submodules "$4"
}
meguri_check_head() {
  local ref head
  ref=$(git symbolic-ref --quiet HEAD) || ref=
  head=$(git rev-parse --verify --quiet HEAD) || head=
  if [ "$ref" != "refs/heads/$1" ] || [ "$head" != "$2" ]; then
    printf 'MEGURI_STALE %s %s\n' "${ref:-(detached)}" "$head" >&2
    return 3
  fi
}
meguri_protect_untracked() (
  set -o pipefail
  export LC_ALL=C
  tmp=$(mktemp -d) || exit 1
  trap 'rm -rf -- "$tmp"' EXIT
  # git reset --hard が消し得る untracked を調べる。ignore されたファイルも含める。
  git ls-files --full-name --others -z | sort -zu > "$tmp/untracked" || exit 1
  [ -s "$tmp/untracked" ] || exit 0
  # 上流の index を一時ファイルに作ると、同名のファイルとファイル・フォルダの衝突を調べられる。
  GIT_INDEX_FILE="$tmp/index" git read-tree "$1" || exit 1
  {
    git ls-files --full-name --killed -z || exit 1
    GIT_INDEX_FILE="$tmp/index" git ls-files --full-name --cached --killed -z || exit 1
  } | sort -zu > "$tmp/candidates" || exit 1
  comm -z -12 "$tmp/untracked" "$tmp/candidates" > "$tmp/collisions" || exit 1
  if [ -s "$tmp/collisions" ]; then
    printf '%s\n' '未追跡または ignore されたファイルが上流の内容と衝突するため、reset を止めました。' >&2
    exit 1
  fi
)
meguri_reset "$@"
"#;

/// [`RESET_SCRIPT`] が、確認した後に状態が変わったので止めたときに stderr に出す印
pub const STALE_MARKER: &str = "MEGURI_STALE";

/// reset が、確認した後に状態が変わったので止めたか。止めたなら画面に出す文
pub fn reset_stale_message(stderr: &str) -> Option<String> {
    let line = stderr.lines().find_map(|l| l.strip_prefix(STALE_MARKER))?;
    let current = line.split_whitespace().next().unwrap_or("?");
    let branch = current.strip_prefix("refs/heads/").unwrap_or(current);
    Some(format!(
        "確認した後にブランチか HEAD が変わったので、reset しませんでした（今は {branch}）。状態を確かめてからやり直してください"
    ))
}

/// コミットのハッシュ（SHA-1 の 40 桁か SHA-256 の 64 桁の 16 進）か
fn check_hash(hash: &str) -> Result<&str, String> {
    let ok = matches!(hash.len(), 40 | 64) && hash.bytes().all(|b| b.is_ascii_hexdigit());
    if ok { Ok(hash) } else { Err(format!("コミットの指定が正しくありません: {hash:?}")) }
}

pub fn op_args(distro: Option<&str>, path: &str, op: &GitOp) -> Result<Vec<String>, AppError> {
    let git: Vec<&str> = match op {
        GitOp::Pull => vec!["pull", "--ff-only"],
        GitOp::ResetToUpstream { branch, head, upstream } => {
            let argv = ["bash", "-s", "--", path, check_branch(branch)?, check_hash(head)?, check_hash(upstream)?];
            return Ok(wsl::exec_args(distro, &with_git_env(&argv))?);
        }
        GitOp::Switch { branch } => vec!["switch", "--no-overwrite-ignore", check_branch(branch)?],
        GitOp::Track { remote_branch } => {
            vec!["switch", "--no-overwrite-ignore", "--track", check_branch(remote_branch)?]
        }
        GitOp::Stash => vec!["stash", "push", "--include-untracked"],
        GitOp::StashPop { .. } => return Err("stash pop は番号を調べてから動かす（stash_pop_args）".into()),
    };
    Ok(git_args(distro, path, &git)?)
}

/// stash の番号とコミットの一覧（`stash@{n} \x1f ハッシュ` の行）を出す `wsl.exe` の引数
pub fn stash_list_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, AppError> {
    Ok(git_args(distro, path, &["stash", "list", "--format=%gd%x1f%H"])?)
}

/// [`stash_list_args`] の出力から、hash の stash の番号（`stash@{n}`）を探す
pub fn find_stash(list: &str, hash: &str) -> Option<String> {
    list.lines().find_map(|l| {
        let (selector, h) = l.split_once('\x1f')?;
        (h.trim() == hash && is_stash_selector(selector)).then(|| selector.to_owned())
    })
}

fn is_stash_selector(s: &str) -> bool {
    s.strip_prefix("stash@{")
        .and_then(|r| r.strip_suffix('}'))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// `git stash pop <stash@{n}>` の `wsl.exe` の引数
pub fn stash_pop_args(distro: Option<&str>, path: &str, selector: &str) -> Result<Vec<String>, AppError> {
    if !is_stash_selector(selector) {
        return Err(AppError::other(format!("stash の指定が正しくありません: {selector:?}")));
    }
    Ok(git_args(distro, path, &["stash", "pop", selector])?)
}

/// オプションと取り違えないよう、`-` で始まる名前や空白・制御文字を含む名前は受け付けない
fn check_branch(name: &str) -> Result<&str, String> {
    if name.is_empty() || name.starts_with('-') || name.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("ブランチ名が正しくありません: {name:?}"));
    }
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::testutil::{Sandbox, run_like_wsl, status_of};
    use crate::git::{RepoStatus, STATUS_SCRIPT, fetch_args, parse_status, status_args};

    #[test]
    fn index_のロックで失敗したかを見分ける() {
        assert!(index_locked(
            "fatal: Unable to create '/r/.git/index.lock': File exists.\n\nAnother git process seems to be running"
        ));
        assert!(!index_locked("error: pathspec 'x' did not match any file(s) known to git"));
    }

    #[test]
    fn 操作の引数() {
        let args = op_args(None, "/r", &GitOp::Pull).unwrap();
        assert_eq!(&args[args.len() - 4..], ["-C", "/r", "pull", "--ff-only"]);
        let (head, up) = ("a".repeat(40), "b".repeat(64));
        let reset = |branch: &str, head: &str, upstream: &str| {
            op_args(
                None,
                "/r",
                &GitOp::ResetToUpstream { branch: branch.into(), head: head.into(), upstream: upstream.into() },
            )
        };
        let args = reset("main", &head, &up).unwrap();
        assert_eq!(&args[args.len() - 5..], ["--", "/r", "main", head.as_str(), up.as_str()]);
        for (branch, h, u) in
            [("-f", head.as_str(), up.as_str()), ("main", "HEAD", up.as_str()), ("main", &head, "@{u}")]
        {
            assert!(reset(branch, h, u).is_err(), "{branch} {h} {u}");
        }
        let args = op_args(None, "/r", &GitOp::Switch { branch: "feat/x".into() }).unwrap();
        assert_eq!(&args[args.len() - 3..], ["switch", "--no-overwrite-ignore", "feat/x"]);
        let args = op_args(None, "/r", &GitOp::Track { remote_branch: "origin/feat/x".into() }).unwrap();
        assert_eq!(&args[args.len() - 4..], ["switch", "--no-overwrite-ignore", "--track", "origin/feat/x"]);
        assert!(op_args(None, "/r", &GitOp::Track { remote_branch: "--detach".into() }).is_err());
        for bad in ["", "-f", "--detach", "a b", "a\nb"] {
            assert!(op_args(None, "/r", &GitOp::Switch { branch: bad.into() }).is_err(), "{bad:?}");
        }
        let args = op_args(None, "/r", &GitOp::Stash).unwrap();
        assert_eq!(&args[args.len() - 3..], ["stash", "push", "--include-untracked"]);
        assert!(op_args(None, "/r", &GitOp::StashPop { hash: "a".into() }).is_err());
        let args = stash_pop_args(None, "/r", "stash@{2}").unwrap();
        assert_eq!(&args[args.len() - 3..], ["stash", "pop", "stash@{2}"]);
        for bad in ["", "stash@{}", "stash@{-1}", "--index", "stash@{1} x", "HEAD"] {
            assert!(stash_pop_args(None, "/r", bad).is_err(), "{bad:?}");
        }
        let list = "stash@{0}\x1faaaa\nstash@{1}\x1fbbbb\n";
        assert_eq!(find_stash(list, "bbbb").as_deref(), Some("stash@{1}"));
        assert_eq!(find_stash(list, "cccc"), None);
    }
    #[test]
    fn スクリプトで_pull_リセット_切り替えをする() {
        let sb = Sandbox::new("ops");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git(".", &["init", "-q", "--bare", "-b", "main", "origin.git"]);
        sb.git("repo", &["init", "-q", "-b", "main"]);
        std::fs::write(sb.0.join("repo/a.txt"), "1").unwrap();
        sb.git("repo", &["add", "a.txt"]);
        sb.git("repo", &["commit", "-q", "-m", "最初"]);
        sb.git("repo", &["remote", "add", "origin", &sb.path("origin.git")]);
        sb.git("repo", &["push", "-q", "-u", "origin", "main"]);
        sb.git(".", &["clone", "-q", &sb.path("origin.git"), "other"]);
        // GitHub で作られたブランチの代わり
        sb.git("other", &["switch", "-q", "-c", "from-github"]);
        sb.git("other", &["commit", "-q", "--allow-empty", "-m", "gh"]);
        sb.git("other", &["push", "-q", "-u", "origin", "from-github"]);
        sb.git("other", &["switch", "-q", "main"]);
        sb.git("other", &["commit", "-q", "--allow-empty", "-m", "リモートの変更"]);
        sb.git("other", &["push", "-q"]);
        let run =
            |op: GitOp| run_like_wsl(&op_args(None, &sb.path("repo"), &op).unwrap(), op.script().unwrap_or(""), &sb.0);
        let fetch = || run_like_wsl(&fetch_args(None, &sb.path("repo"), false).unwrap(), "", &sb.0);

        // fetch していないブランチには切り替えられない → fetch してから切り替えると追跡ブランチができる
        assert!(!run(GitOp::Switch { branch: "from-github".into() }).status.success());
        assert!(fetch().status.success());
        // リモートのブランチの一覧に出る（origin/HEAD のような別名は出ない）
        // 並びはコミット日時の順で、同じ秒にできたコミットの前後は決まらないので、名前の順にして比べる
        let mut remotes: Vec<String> = status_of(&sb, "repo").2.into_iter().map(|b| b.name).collect();
        remotes.sort();
        assert_eq!(remotes, ["origin/from-github", "origin/main"]);
        // clone した側には origin/HEAD があるが、一覧には出ない
        sb.git("other", &["remote", "set-head", "origin", "main"]);
        let remotes: Vec<String> = status_of(&sb, "other").2.into_iter().map(|b| b.name).collect();
        assert_eq!(remotes.iter().filter(|n| n.ends_with("/HEAD") || *n == "origin").count(), 0, "{remotes:?}");
        assert_eq!(remotes.len(), 2, "{remotes:?}");
        let out = run(GitOp::Switch { branch: "from-github".into() });
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let (wts, _, _) = status_of(&sb, "repo");
        assert_eq!(wts[0].branch.as_deref(), Some("from-github"));
        assert_eq!(wts[0].upstream.as_ref().unwrap().name, "origin/from-github");

        // main に戻ると 1 つ遅れている → pull（早送り）で追いつく
        assert!(run(GitOp::Switch { branch: "main".into() }).status.success());
        assert_eq!(status_of(&sb, "repo").0[0].upstream.as_ref().unwrap().behind, 1);
        let out = run(GitOp::Pull);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(status_of(&sb, "repo").0[0].upstream.as_ref().unwrap().behind, 0);

        // 手元のコミットと変更がある状態で、リモートも進む → 早送りできないので pull は失敗する
        std::fs::write(sb.0.join("repo/a.txt"), "2").unwrap();
        sb.git("repo", &["commit", "-q", "-am", "手元"]);
        std::fs::write(sb.0.join("repo/a.txt"), "3").unwrap();
        std::fs::write(sb.0.join("repo/未追跡.txt"), "x").unwrap();
        sb.git("other", &["pull", "-q"]);
        sb.git("other", &["commit", "-q", "--allow-empty", "-m", "さらにリモート"]);
        sb.git("other", &["push", "-q"]);
        assert!(fetch().status.success());
        let wt = status_of(&sb, "repo").0.remove(0);
        assert_eq!((wt.upstream.as_ref().map(|u| (u.ahead, u.behind)), wt.dirty), (Some((1, 1)), 2));
        assert!(!run(GitOp::Pull).status.success());

        // リセットを確認したときの状態
        let confirmed = |wt: &crate::git::Worktree| GitOp::ResetToUpstream {
            branch: wt.branch.clone().unwrap(),
            head: wt.head.clone().unwrap(),
            upstream: wt.upstream.as_ref().unwrap().hash.clone().unwrap(),
        };
        let op = confirmed(&wt);
        // 確認している間に、ターミナルでコミットされた → 確認していないコミットを消さないよう、reset しない
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "確認の後のコミット"]);
        let out = run(op);
        assert_eq!(out.status.code(), Some(3));
        assert!(reset_stale_message(&String::from_utf8_lossy(&out.stderr)).is_some());
        // 別のブランチに切り替えられた場合も reset しない
        let wt = status_of(&sb, "repo").0.remove(0);
        let op = confirmed(&wt);
        sb.git("repo", &["stash", "-q", "-u"]);
        sb.git("repo", &["switch", "-q", "-c", "other-branch"]);
        assert_eq!(run(op.clone()).status.code(), Some(3));
        sb.git("repo", &["switch", "-q", "main"]);
        sb.git("repo", &["stash", "pop", "-q"]);

        // 確認した後に fetch で上流が進んでも、確認したときの上流のコミットに合わせる
        sb.git("other", &["commit", "-q", "--allow-empty", "-m", "確認の後のリモート"]);
        sb.git("other", &["push", "-q"]);
        assert!(fetch().status.success());

        // リセット: 手元のコミットと変更は消え、未追跡のファイルは残る
        let out = run(op);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let wt = status_of(&sb, "repo").0.remove(0);
        assert_eq!((wt.upstream.as_ref().map(|u| (u.ahead, u.behind)), wt.dirty), (Some((0, 1)), 1));
        assert_eq!(wt.commit.unwrap().subject, "さらにリモート");
        assert_eq!(std::fs::read_to_string(sb.0.join("repo/a.txt")).unwrap(), "1");
    }

    #[test]
    fn スクリプトで_stash_して自分のブランチのものを_pop_する() {
        let sb = Sandbox::new("stash");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        std::fs::write(sb.0.join("repo/a.txt"), "1").unwrap();
        sb.git("repo", &["add", "a.txt"]);
        sb.git("repo", &["commit", "-q", "-m", "最初"]);
        sb.git("repo", &["worktree", "add", "-q", "-b", "feat", &sb.path("feat")]);
        let run = |wt: &str, op: GitOp| run_like_wsl(&op_args(None, &sb.path(wt), &op).unwrap(), "", &sb.0);
        let stashes = || {
            let out = run_like_wsl(&status_args(None, &sb.path("repo")).unwrap(), STATUS_SCRIPT, &sb.0);
            let RepoStatus::Repo { stashes, .. } = parse_status(&out.stdout).unwrap() else { panic!() };
            stashes
        };

        // main で変更（untracked を含む）を stash し、その後 feat でも stash する（feat のほうが新しい）
        std::fs::write(sb.0.join("repo/a.txt"), "main の変更").unwrap();
        std::fs::write(sb.0.join("repo/未追跡.txt"), "x").unwrap();
        let out = run("repo", GitOp::Stash);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(std::fs::read_to_string(sb.0.join("repo/a.txt")).unwrap(), "1");
        assert!(!sb.0.join("repo/未追跡.txt").exists(), "untracked のファイルも stash する");
        std::fs::write(sb.0.join("feat/a.txt"), "feat の変更").unwrap();
        assert!(run("feat", GitOp::Stash).status.success());
        let list = stashes();
        let branches: Vec<_> = list.iter().map(|s| s.branch.as_deref()).collect();
        assert_eq!(branches, [Some("feat"), Some("main")], "新しい順で、worktree で共有している");
        assert!(list[1].subject.starts_with("WIP on main: "), "{}", list[1].subject);

        // main の stash（stash@{1}）をハッシュで指して pop する。feat の stash は残る
        let main = &list[1].hash;
        let names = run_like_wsl(&stash_list_args(None, &sb.path("repo")).unwrap(), "", &sb.0);
        let selector = find_stash(&String::from_utf8_lossy(&names.stdout), main).unwrap();
        assert_eq!(selector, "stash@{1}");
        let out = run_like_wsl(&stash_pop_args(None, &sb.path("repo"), &selector).unwrap(), "", &sb.0);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(std::fs::read_to_string(sb.0.join("repo/a.txt")).unwrap(), "main の変更");
        assert!(sb.0.join("repo/未追跡.txt").exists());
        let rest: Vec<_> = stashes().into_iter().map(|s| s.branch).collect();
        assert_eq!(rest, [Some("feat".to_owned())]);
    }

    #[test]
    fn ブランチと同じ名前の_tag_があっても_reset_できる() {
        let sb = Sandbox::new("reset-tag");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git(".", &["init", "-q", "--bare", "-b", "main", "origin.git"]);
        sb.git("repo", &["init", "-q", "-b", "main"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "最初"]);
        sb.git("repo", &["remote", "add", "origin", &sb.path("origin.git")]);
        sb.git("repo", &["push", "-q", "-u", "origin", "main"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "手元"]);
        // ブランチと同じ名前の tag（`git symbolic-ref --short HEAD` は heads/main を返すようになる）
        sb.git("repo", &["tag", "main"]);
        let wt = status_of(&sb, "repo").0.remove(0);
        assert_eq!(wt.branch.as_deref(), Some("main"));
        let op = GitOp::ResetToUpstream {
            branch: wt.branch.unwrap(),
            head: wt.head.unwrap(),
            upstream: wt.upstream.unwrap().hash.unwrap(),
        };
        let out = run_like_wsl(&op_args(None, &sb.path("repo"), &op).unwrap(), RESET_SCRIPT, &sb.0);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(status_of(&sb, "repo").0[0].commit.as_ref().unwrap().subject, "最初");
    }

    #[cfg(unix)]
    #[test]
    fn 利用者が選んだ切り替えでは_hooks_を動かす() {
        use std::os::unix::fs::PermissionsExt;
        let sb = Sandbox::new("switch-hook");
        sb.git("", &["init", "-q", "-b", "main"]);
        sb.git("", &["commit", "-q", "--allow-empty", "-m", "最初"]);
        sb.git("", &["branch", "feat"]);
        let hook = sb.0.join(".git/hooks/post-checkout");
        std::fs::write(&hook, "#!/bin/sh\ntouch \"$(git rev-parse --git-dir)/hook-ran\"\n").unwrap();
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        let args = op_args(None, &sb.path(""), &GitOp::Switch { branch: "feat".into() }).unwrap();
        let out = run_like_wsl(&args, "", &sb.0);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(sb.0.join(".git/hook-ran").exists(), "post-checkout が動いていない");
    }

    #[test]
    fn 上流と衝突する未追跡ファイルを_reset_で消さない() {
        let sb = Sandbox::new("protected-reset");
        sb.git("", &["init", "-q", "-b", "main"]);
        std::fs::write(sb.0.join(".gitignore"), "secret.txt\n").unwrap();
        sb.git("", &["add", ".gitignore"]);
        sb.git("", &["commit", "-qm", "main"]);
        let head = sb.git("", &["rev-parse", "HEAD"]).trim().to_owned();
        sb.git("", &["switch", "-qc", "upstream"]);
        std::fs::write(sb.0.join("secret.txt"), "upstream").unwrap();
        std::fs::write(sb.0.join("file"), "upstream").unwrap();
        std::fs::create_dir(sb.0.join("dir")).unwrap();
        std::fs::write(sb.0.join("dir/file"), "upstream").unwrap();
        sb.git("", &["add", "-f", "secret.txt", "file", "dir/file"]);
        sb.git("", &["commit", "-qm", "upstream"]);
        let upstream = sb.git("", &["rev-parse", "HEAD"]).trim().to_owned();
        sb.git("", &["switch", "-q", "main"]);
        let op = GitOp::ResetToUpstream { branch: "main".into(), head: head.clone(), upstream };
        let args = op_args(None, &sb.path(""), &op).unwrap();
        for path in ["secret.txt", "dir", "file/local"] {
            let path = sb.0.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "local data").unwrap();
            let output = run_like_wsl(&args, RESET_SCRIPT, &sb.0);
            assert!(!output.status.success(), "{path:?}");
            assert!(String::from_utf8_lossy(&output.stderr).contains("衝突"), "{:?}", output.stderr);
            assert_eq!(sb.git("", &["rev-parse", "HEAD"]).trim(), head);
            assert_eq!(std::fs::read_to_string(&path).unwrap(), "local data");
            std::fs::remove_file(path).unwrap();
        }
    }
}
