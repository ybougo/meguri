//! worktree で行う git の操作（fetch 以外）の引数。

use crate::error::AppError;
use crate::git::{git_args, is_commit_hash, with_git_env};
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
    /// start（branch の完全な ref 名かコミット）から新しい branch を作って切り替える（[`CREATE_BRANCH_SCRIPT`]）。
    /// remote の branch から作っても上流にはしない（別の名前の上流が付くと、pull で既定のブランチを取り込み、
    /// push が名前の違いで止まるため）
    CreateBranch {
        branch: String,
        start: String,
    },
    /// 手元の branch を消す（[`DELETE_BRANCH_SCRIPT`]）。commit は確認したときのコミット（短いハッシュでよい）で、
    /// branch がもう別のコミットを指していれば消さない（確認していないコミットを消さないように）。remote があれば、
    /// 手元を消せることを確かめてから、先に remote の branch を消す
    DeleteBranch {
        branch: String,
        commit: String,
        remote: Option<RemoteTarget>,
    },
    /// remote の branch を消す（[`DELETE_BRANCH_SCRIPT`]）。commit は確認したときの remote の branch のコミットで、
    /// 手元に取ってある remote の branch がそれと違えば消さず、remote でもそのコミットのときだけ消す（`--force-with-lease`）
    DeleteRemoteBranch {
        remote: String,
        branch: String,
        commit: String,
    },
    /// branch を上流に送る（[`PUSH_SCRIPT`]）。上流がなければ origin に同じ名前で作って上流にする
    Push {
        branch: String,
    },
    /// branch を上流に上書きで送る（[`PUSH_SCRIPT`]）。head は確認したときの branch のコミット、upstream は確認したときの
    /// 上流のコミット。どちらかが変わっていれば送らない
    ForcePush {
        branch: String,
        head: String,
        upstream: String,
        /// 確認したときの上流の名前（例: origin/feat）。送るときの上流がこれと違えば送らない
        upstream_name: String,
    },
    /// 既定のブランチなど（onto。完全な ref 名）を今の branch に取り込む（[`INTEGRATE_SCRIPT`]）。branch は確認したときの
    /// 今の branch で、違えば取り込まない
    Integrate {
        branch: String,
        onto: String,
        how: IntegrateHow,
    },
    /// `git branch -m -- <branch> <new_name>`。同じ名前の branch があれば git が止める（`-M` は使わない）
    RenameBranch {
        branch: String,
        new_name: String,
    },
    /// `git stash push --include-untracked`。メッセージは git が付ける（`WIP on <ブランチ>: …`）。
    /// 変更の一覧に untracked のファイルも出すので、それも stash する
    Stash,
    /// `git stash pop stash@{n}`。hash の stash を、その時点の番号を調べて pop する（[`STASH_POP_SCRIPT`]）
    StashPop {
        hash: String,
    },
}

/// 取り込み方
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "snake_case")]
pub enum IntegrateHow {
    Rebase,
    Merge,
}

/// 消す remote の branch（[`GitOp::DeleteBranch`] で手元と一緒に消すもの）。commit は確認したときのコミット
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct RemoteTarget {
    pub remote: String,
    pub branch: String,
    pub commit: String,
}

impl GitOp {
    /// 複数行のスクリプトは Windows のコマンドラインを経由させず、WSL の標準入力へ渡す
    pub fn script(&self) -> Option<&'static str> {
        match self {
            Self::Pull => Some(PULL_SCRIPT),
            Self::ResetToUpstream { .. } => Some(RESET_SCRIPT),
            Self::CreateBranch { .. } => Some(CREATE_BRANCH_SCRIPT),
            Self::DeleteBranch { .. } | Self::DeleteRemoteBranch { .. } => Some(DELETE_BRANCH_SCRIPT),
            Self::Push { .. } | Self::ForcePush { .. } => Some(PUSH_SCRIPT),
            Self::Integrate { .. } => Some(INTEGRATE_SCRIPT),
            Self::StashPop { .. } => Some(STASH_POP_SCRIPT),
            _ => None,
        }
    }

    /// ログやエラーに出す操作の名前
    pub fn name(&self) -> &'static str {
        match self {
            Self::Pull => "pull",
            Self::ResetToUpstream { .. } => "reset",
            Self::Switch { .. } => "switch",
            Self::Track { .. } => "track",
            Self::CreateBranch { .. } => "create branch",
            Self::DeleteBranch { .. } => "delete branch",
            Self::DeleteRemoteBranch { .. } => "delete remote branch",
            Self::Push { .. } => "push",
            Self::ForcePush { .. } => "force push",
            Self::Integrate { how: IntegrateHow::Rebase, .. } => "rebase",
            Self::Integrate { how: IntegrateHow::Merge, .. } => "merge",
            Self::RenameBranch { .. } => "rename branch",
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

/// `meguri_protect_untracked <ref> <止めたときの文>`: 作業ツリーを ref の内容にしたときに消えたり上書きされたりする、
/// 未追跡のファイル（ignore されたものも含む）があれば、文を出して止める。git の reset・merge・rebase は ignore された
/// ファイルを黙って上書きするため（`.env` などの設定を失わないように）
macro_rules! protect_untracked {
    () => {
        concat!(include_str!("../../scripts/tmpdir.sh"), include_str!("../../scripts/protect_untracked.sh"))
    };
}

/// [`GitOp::ResetToUpstream`] を動かすスクリプト。引数は worktree, branch, head, upstream。
/// 今のブランチと HEAD が確認したときと違えば、[`STALE_MARKER`] で始まる行を stderr に出して終了コード 3 で止める。
/// ブランチは完全な名前（`refs/heads/<名前>`）で比べる（`--short` だと、同じ名前の tag があるときに `heads/<名前>` になる）
pub const RESET_SCRIPT: &str = concat!(protect_untracked!(), include_str!("../../scripts/reset.sh"));

/// [`GitOp::Pull`] を動かすスクリプト。引数は worktree。`git pull --ff-only` と同じことを、未追跡と ignore されたファイルを
/// 守って（[`protect_untracked`]）行う
pub const PULL_SCRIPT: &str = concat!(protect_untracked!(), include_str!("../../scripts/pull.sh"));

/// [`GitOp::CreateBranch`] を動かすスクリプト。引数は worktree, branch, start。
///
/// `git switch -c` は branch を作る前に作業ツリーと index を書き換えるので、名前がぶつかる（`release` があるときの
/// `release/fix` など）と、切り替え先の差分を残したまま失敗する。そこで、start を先にコミットに解決し（切り替えの途中で
/// fetch が remote の branch を進めても、作る branch と作業ツリーが同じコミットを指すように）、`git branch` で作ってから
/// 切り替える。切り替えられなければ（未コミットの変更とぶつかるなど）、作った branch は消さずに残し、そのことを出す
/// （消すまでの間にほかの worktree がその branch に切り替えると、その worktree の HEAD が無い branch を指すため。残った
/// branch は作成元を指しているだけなので、一覧から切り替えられる）。同じ名前の branch がもうあれば、同じコミットを
/// 指すときだけそれに切り替える（index のロック待ちでやり直したときに、前に作ったものが残っているため）。
/// この worktree がもうその branch にいれば、`post-checkout` の hook だけが失敗したので、そのことを出して成功にする
/// （切り替えは済んでいる）。切り替えられなかったことは、git のエラーより前に `error:` の行で出す（画面は最初の
/// `error:` の行を出すので、作ったことが伝わり、同じ名前でやり直して「もうある」で止まらないように）。切り替えの出力は
/// 末尾の 64 KiB だけを取る（出力の多い hook でもメモリを使いすぎず、画面に渡す出力の上限で後ろの知らせが切れないように）。submodule には branch を作らない（`submodule.propagateBranches`。作った branch が
/// submodule 側にも残り、同じ名前で作り直せなくなるため）
pub const CREATE_BRANCH_SCRIPT: &str = include_str!("../../scripts/create_branch.sh");

/// [`CREATE_BRANCH_SCRIPT`] が失敗したときに、解決した作成元のコミットを stderr に出す行の印
const START_MARKER: &str = "MEGURI_START ";

/// 失敗した [`GitOp::CreateBranch`] の stderr から、作成元のコミットと、画面に出す残りの文を取り出す。index のロック待ちで
/// やり直すときは、作成元をこのコミットにする（やり直しの間に fetch が remote の branch を進めると、先に作った branch と
/// 別のコミットを指し、同じ名前の branch があるとして止まるため）
pub fn split_start(stderr: &str) -> (Option<String>, String) {
    let hash = stderr.lines().find_map(|l| l.strip_prefix(START_MARKER)).filter(|h| is_commit_hash(h));
    let rest: Vec<&str> = stderr.lines().filter(|l| !l.starts_with(START_MARKER)).collect();
    (hash.map(str::to_owned), rest.join("\n"))
}

/// [`GitOp::StashPop`] を動かすスクリプト。引数は worktree, stash のコミット
pub const STASH_POP_SCRIPT: &str = include_str!("../../scripts/stash_pop.sh");

/// [`GitOp::DeleteBranch`]・[`GitOp::DeleteRemoteBranch`] を動かすスクリプト。引数は worktree と、手元の branch・
/// 確認したときのコミット、remote・remote の branch・確認したときのコミット（消さないほうは `-`。空の引数を受け付けない
/// WSL があるため）。
///
/// 手元の branch は、確認したときのコミットのままで、どの worktree でも使っていない（rebase や bisect の途中も使用中と
/// する。worktree は detached になり一覧には出ないため。`rebase --update-refs` が最後に動かす予定の branch も）ことを
/// 確かめてから、そのコミットを
/// 指しているときだけ消す（`git update-ref -d <ref> <コミット>`。確かめてから消すまでの間に進んでも、確認していない
/// コミットを消さないように）。remote の branch は、fetch の設定が既定（`refs/heads/*:refs/remotes/<remote>/*` だけ）の
/// ときだけ消す（追跡先に別の名前を付けていると、手元の名前から組み立てた削除先が別の branch を指すため）。手元に取って
/// ある remote の branch が確認したときのコミットのままで、remote でもそのコミットのときだけ消す（`--force-with-lease`）。
/// 両方を消すときは、手元を消せることを確かめてから remote を消し、手元を消す直前にも使われていないかを確かめ直す
/// （remote を消している間に切り替えられることがあるため）。remote を消してから手元を残したときは、そのことを出す。
/// 確認したときと違えば [`STALE_MARKER`] の行を出して
/// 終了コード 3 で止める
pub const DELETE_BRANCH_SCRIPT: &str = include_str!("../../scripts/delete_branch.sh");

/// [`GitOp::Push`]・[`GitOp::ForcePush`] を動かすスクリプト。引数は worktree, branch, 確認したときの branch のコミット,
/// 確認したときの上流のコミット・上流の名前（後の 3 つは force push のときだけ。push では `-`。空の引数を受け付けない WSL があるため）。
///
/// 送り先は branch の設定（`branch.<名前>.remote`・`branch.<名前>.merge`）から読む（上流の表示名を remote と branch に
/// 分けると、`/` を含む remote 名で取り違えるため）。上流がなければ、origin（なければ remote が 1 つだけのときはそれ）に
/// 同じ名前で作って上流にする（`--set-upstream`）。上流が手元の branch なら送らない。
///
/// force push は、branch が確認したときのコミットのままで、上流が確認したときのものと同じときだけ、そのコミットを送る
/// （確認していないコミットを送らず、確認に出していない branch を上書きしないように）。
/// remote でも確認したときの上流のコミットのときだけ上書きする（`--force-with-lease`。確認した後にほかの人が push した
/// ものを消さないように）。確認したときと違えば [`STALE_MARKER`] の行を出して終了コード 3 で止める
pub const PUSH_SCRIPT: &str = include_str!("../../scripts/push.sh");

/// [`GitOp::Integrate`] を動かすスクリプト。引数は worktree, branch（確認したときの今の branch）, 取り込むもの（完全な
/// ref 名）, rebase か merge。
///
/// 今の branch が確認したときと違えば [`STALE_MARKER`] の行を出して止める（確認していない branch を書き換えないように。
/// fetch の後と、ファイルの衝突を調べた後にも確かめる）。取り込むものが remote の branch なら、先にそれだけを名指しで
/// fetch する（古いものを取り込まないように。fetch の設定が既定でなければ取り込まない）。fetch した直後に取り込むものをコミットに決め、以下はそれだけを使う
/// （確かめた後に自動 fetch で ref が進んでも、確かめていない内容を取り込まないように）。
/// 未コミットの変更があれば止め（conflict したときに `merge --abort` で戻せないことがあるため）、ignore されたものも含めて
/// 未追跡のファイルとぶつかれば止める（[`protect_untracked`]）。conflict したら git が途中の状態で止めるので、変更の一覧から
/// 解決を頼める
pub const INTEGRATE_SCRIPT: &str = concat!(protect_untracked!(), include_str!("../../scripts/integrate.sh"));

/// スクリプトが、確認した後に状態が変わったので止めたときに stderr に出す印
pub const STALE_MARKER: &str = "MEGURI_STALE";

/// 操作が、確認した後に状態が変わったので止めたか。止めたなら画面に出す文
pub fn stale_message(op: &GitOp, stderr: &str) -> Option<String> {
    let line = stderr.lines().find_map(|l| l.strip_prefix(STALE_MARKER))?;
    let current = line.split_whitespace().next().unwrap_or("?");
    let branch = current.strip_prefix("refs/heads/").unwrap_or(current);
    Some(match op {
        GitOp::Integrate { .. } => {
            format!("確認した後に branch が変わったので、取り込みませんでした（今は {branch}）。状態を確かめてからやり直してください")
        }
        GitOp::ForcePush { .. } => {
            "確認した後に branch が別のコミットを指すようになったので、force push しませんでした。状態を確かめてからやり直してください"
                .to_owned()
        }
        GitOp::DeleteBranch { .. } | GitOp::DeleteRemoteBranch { .. } => {
            "確認した後に branch が別のコミットを指すようになったので、削除しませんでした。状態を確かめてからやり直してください"
                .to_owned()
        }
        _ => {
            format!(
                "確認した後にブランチか HEAD が変わったので、reset しませんでした（今は {branch}）。状態を確かめてからやり直してください"
            )
        }
    })
}

/// 確認したときのコミット（短いハッシュでもよい）だけを受け付ける
fn check_short_hash(hash: &str) -> Result<&str, String> {
    if (7..=64).contains(&hash.len()) && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(hash)
    } else {
        Err(format!("コミットの指定が正しくありません: {hash:?}"))
    }
}

/// コミットのハッシュ（[`is_commit_hash`]）だけを受け付ける
fn check_hash(hash: &str) -> Result<&str, String> {
    if is_commit_hash(hash) {
        Ok(hash)
    } else {
        Err(format!("コミットの指定が正しくありません: {hash:?}"))
    }
}

/// 操作を動かす `wsl.exe` の引数。[`GitOp::script`] のある操作は、スクリプトを標準入力に渡す
pub fn op_args(distro: Option<&str>, path: &str, op: &GitOp) -> Result<Vec<String>, AppError> {
    let full;
    let argv = match op {
        GitOp::Pull => vec![],
        GitOp::ResetToUpstream { branch, head, upstream } => {
            vec![check_branch(branch)?, check_hash(head)?, check_hash(upstream)?]
        }
        GitOp::Switch { branch } => vec!["switch", "--no-overwrite-ignore", check_branch(branch)?],
        GitOp::Track { remote_branch } => {
            // 短い名前だと、同じ名前の tag（remote の誰でも作れる）のほうを取り出す
            full = format!("refs/remotes/{}", check_branch(remote_branch)?);
            vec!["switch", "--no-overwrite-ignore", "--track", &full]
        }
        GitOp::CreateBranch { branch, start } => vec![check_branch(branch)?, check_branch(start)?],
        GitOp::DeleteBranch { branch, commit, remote } => {
            let (r, rb, rc) = match remote {
                Some(t) => (check_branch(&t.remote)?, check_branch(&t.branch)?, check_short_hash(&t.commit)?),
                None => ("-", "-", "-"),
            };
            vec![check_branch(branch)?, check_short_hash(commit)?, r, rb, rc]
        }
        GitOp::DeleteRemoteBranch { remote, branch, commit } => {
            vec!["-", "-", check_branch(remote)?, check_branch(branch)?, check_short_hash(commit)?]
        }
        GitOp::Push { branch } => vec![check_branch(branch)?, "-", "-", "-"],
        GitOp::ForcePush { branch, head, upstream, upstream_name } => {
            vec![check_branch(branch)?, check_hash(head)?, check_hash(upstream)?, check_branch(upstream_name)?]
        }
        GitOp::Integrate { branch, onto, how } => {
            let how = match how {
                IntegrateHow::Rebase => "rebase",
                IntegrateHow::Merge => "merge",
            };
            vec![check_branch(branch)?, check_branch(onto)?, how]
        }
        GitOp::RenameBranch { branch, new_name } => {
            vec!["branch", "-m", "--", check_branch(branch)?, check_branch(new_name)?]
        }
        GitOp::Stash => vec!["stash", "push", "--include-untracked"],
        GitOp::StashPop { hash } => vec![check_hash(hash)?],
    };
    if op.script().is_none() {
        return Ok(git_args(distro, path, &argv)?);
    }
    let mut script = vec!["bash", "-s", "--", path];
    script.extend(argv);
    Ok(wsl::exec_args(distro, &with_git_env(&script))?)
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
        assert_eq!(&args[args.len() - 4..], ["bash", "-s", "--", "/r"]);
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
        assert_eq!(
            &args[args.len() - 4..],
            ["switch", "--no-overwrite-ignore", "--track", "refs/remotes/origin/feat/x"]
        );
        assert!(op_args(None, "/r", &GitOp::Track { remote_branch: "--detach".into() }).is_err());
        for bad in ["", "-f", "--detach", "a b", "a\nb"] {
            assert!(op_args(None, "/r", &GitOp::Switch { branch: bad.into() }).is_err(), "{bad:?}");
        }
        let create = |branch: &str, start: &str| {
            op_args(None, "/r", &GitOp::CreateBranch { branch: branch.into(), start: start.into() })
        };
        let args = create("feat/x", "refs/remotes/origin/main").unwrap();
        assert_eq!(&args[args.len() - 4..], ["--", "/r", "feat/x", "refs/remotes/origin/main"]);
        for (branch, start) in [("-f", "main"), ("feat", "--detach"), ("a b", "main"), ("feat", "")] {
            assert!(create(branch, start).is_err(), "{branch:?} {start:?}");
        }
        let local = |branch: &str, commit: &str| GitOp::DeleteBranch {
            branch: branch.into(),
            commit: commit.into(),
            remote: None,
        };
        let args = op_args(None, "/r", &local("feat", "abc1234")).unwrap();
        assert_eq!(&args[args.len() - 6..], ["/r", "feat", "abc1234", "-", "-", "-"]);
        for (branch, commit) in [("-f", "abc1234"), ("feat", "HEAD"), ("feat", "abc"), ("feat", "--all")] {
            let op = local(branch, commit);
            assert!(op_args(None, "/r", &op).is_err(), "{branch} {commit}");
        }
        let remote =
            |r: &str| GitOp::DeleteRemoteBranch { remote: r.into(), branch: "feat".into(), commit: "abc1234".into() };
        let args = op_args(None, "/r", &remote("origin")).unwrap();
        assert_eq!(&args[args.len() - 6..], ["/r", "-", "-", "origin", "feat", "abc1234"]);
        assert!(op_args(None, "/r", &remote("--mirror")).is_err());
        let args = op_args(None, "/r", &GitOp::Push { branch: "feat".into() }).unwrap();
        assert_eq!(&args[args.len() - 5..], ["/r", "feat", "-", "-", "-"]);
        let force = |head: &str, upstream: &str| GitOp::ForcePush {
            branch: "feat".into(),
            head: head.into(),
            upstream: upstream.into(),
            upstream_name: "origin/feat".into(),
        };
        let (h, u) = ("a".repeat(40), "b".repeat(40));
        let args = op_args(None, "/r", &force(&h, &u)).unwrap();
        assert_eq!(&args[args.len() - 5..], ["/r", "feat", h.as_str(), u.as_str(), "origin/feat"]);
        assert!(op_args(None, "/r", &force("abc1234", &u)).is_err());
        assert!(op_args(None, "/r", &force(&h, "")).is_err());
        let rename = |b: &str, n: &str| GitOp::RenameBranch { branch: b.into(), new_name: n.into() };
        let args = op_args(None, "/r", &rename("old", "feat/new")).unwrap();
        assert_eq!(&args[args.len() - 5..], ["branch", "-m", "--", "old", "feat/new"]);
        assert!(op_args(None, "/r", &rename("old", "-M")).is_err());
        let integrate =
            |onto: &str| GitOp::Integrate { branch: "feat".into(), onto: onto.into(), how: IntegrateHow::Merge };
        let args = op_args(None, "/r", &integrate("refs/remotes/origin/main")).unwrap();
        assert_eq!(&args[args.len() - 4..], ["/r", "feat", "refs/remotes/origin/main", "merge"]);
        assert!(op_args(None, "/r", &integrate("--onto")).is_err());
        let args = op_args(None, "/r", &GitOp::Stash).unwrap();
        assert_eq!(&args[args.len() - 3..], ["stash", "push", "--include-untracked"]);
        assert!(op_args(None, "/r", &GitOp::StashPop { hash: "a".into() }).is_err());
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

        // remote の branch から作って切り替える。上流は付けない
        let out =
            run(GitOp::CreateBranch { branch: "feat/new".into(), start: "refs/remotes/origin/from-github".into() });
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let (wts, _, _) = status_of(&sb, "repo");
        assert_eq!(wts[0].branch.as_deref(), Some("feat/new"));
        assert!(wts[0].upstream.is_none());
        assert_eq!(wts[0].commit.as_ref().unwrap().subject, "gh");
        // 同じ名前の branch があれば作らない
        let out = run(GitOp::CreateBranch { branch: "main".into(), start: "refs/heads/feat/new".into() });
        assert!(!out.status.success());
        assert_eq!(status_of(&sb, "repo").0[0].branch.as_deref(), Some("feat/new"));
        // 名前が既存の branch とぶつかる（feat/new があるときの feat）と、作業ツリーを変えずに止める
        let out = run(GitOp::CreateBranch { branch: "feat".into(), start: "refs/heads/main".into() });
        assert!(!out.status.success());
        let wt = status_of(&sb, "repo").0.remove(0);
        assert_eq!((wt.branch.as_deref(), wt.dirty), (Some("feat/new"), 0));
        // 未コミットの変更とぶつかって切り替えられなければ、作った branch は残してそのことを出す
        sb.git("repo", &["switch", "-q", "-c", "changed"]);
        std::fs::write(sb.0.join("repo/a.txt"), "2").unwrap();
        sb.git("repo", &["commit", "-q", "-am", "変更"]);
        sb.git("repo", &["switch", "-q", "feat/new"]);
        std::fs::write(sb.0.join("repo/a.txt"), "未コミット").unwrap();
        let out = run(GitOp::CreateBranch { branch: "conflict".into(), start: "refs/heads/changed".into() });
        assert!(!out.status.success());
        let (wts, branches, _) = status_of(&sb, "repo");
        assert_eq!(wts[0].branch.as_deref(), Some("feat/new"));
        assert!(branches.iter().any(|b| b.name == "conflict"));
        let stderr = String::from_utf8_lossy(&out.stderr);
        let first_error = stderr.lines().find(|l| l.starts_with("error:") || l.starts_with("fatal:")).unwrap();
        assert!(first_error.contains("作りましたが、切り替えられませんでした"), "{stderr}");
        assert_eq!(std::fs::read_to_string(sb.0.join("repo/a.txt")).unwrap(), "未コミット");
        sb.git("repo", &["checkout", "-q", "--", "a.txt"]);
        // やり直したとき（ロック待ちなど）は、同じコミットを指す残った branch に切り替える
        let out = run(GitOp::CreateBranch { branch: "conflict".into(), start: "refs/heads/changed".into() });
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(status_of(&sb, "repo").0[0].branch.as_deref(), Some("conflict"));
        // 違うコミットを指す同じ名前の branch には切り替えない
        let out = run(GitOp::CreateBranch { branch: "changed".into(), start: "refs/heads/feat/new".into() });
        assert!(!out.status.success());
        assert_eq!(status_of(&sb, "repo").0[0].branch.as_deref(), Some("conflict"));
        sb.git("repo", &["switch", "-q", "feat/new"]);
        sb.git("repo", &["branch", "-q", "-D", "conflict"]);
        sb.git("repo", &["branch", "-q", "-D", "changed"]);
        // post-checkout の hook が失敗しても、切り替えは済んでいるので branch を消さず、hook の失敗を出して成功にする
        let hooks = sb.0.join("repo/.git/hooks");
        std::fs::write(hooks.join("post-checkout"), "#!/bin/sh\nexit 1\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(hooks.join("post-checkout"), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let out = run(GitOp::CreateBranch { branch: "hooked".into(), start: "refs/heads/main".into() });
        assert!(out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("post-checkout の hook が失敗しました"));
        let (wts, branches, _) = status_of(&sb, "repo");
        assert_eq!(wts[0].branch.as_deref(), Some("hooked"));
        assert!(branches.iter().any(|b| b.name == "hooked"));
        std::fs::remove_file(hooks.join("post-checkout")).unwrap();
        sb.git("repo", &["switch", "-q", "feat/new"]);
        // 失敗したら、解決した作成元のコミットを出す（やり直しで使う）。画面に出す文には入れない
        let lock = sb.0.join("repo/.git/index.lock");
        std::fs::write(&lock, "").unwrap();
        let out = run(GitOp::CreateBranch { branch: "locked".into(), start: "refs/heads/main".into() });
        assert!(output_index_locked(&out), "{}", String::from_utf8_lossy(&out.stderr));
        let (start, text) = split_start(&String::from_utf8_lossy(&out.stderr));
        assert_eq!(start.as_deref(), Some(sb.git("repo", &["rev-parse", "main"]).trim()));
        assert!(text.contains("index.lock") && !text.contains("MEGURI_START"), "{text}");
        std::fs::remove_file(&lock).unwrap();
        // 作成元が進んでも、解決したコミットでやり直せば切り替えられる
        assert!(run(GitOp::CreateBranch { branch: "locked".into(), start: start.unwrap() }).status.success());
        sb.git("repo", &["switch", "-q", "feat/new"]);
        sb.git("repo", &["branch", "-q", "-D", "locked"]);
        // 見つからない作成元
        let out = run(GitOp::CreateBranch { branch: "x".into(), start: "refs/heads/nothing".into() });
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("作成元が見つかりません"));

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
        assert!(stale_message(&GitOp::Pull, &String::from_utf8_lossy(&out.stderr)).is_some());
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
        let run = |wt: &str, op: GitOp| {
            run_like_wsl(&op_args(None, &sb.path(wt), &op).unwrap(), op.script().unwrap_or(""), &sb.0)
        };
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
        let out = run("repo", GitOp::StashPop { hash: main.clone() });
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(std::fs::read_to_string(sb.0.join("repo/a.txt")).unwrap(), "main の変更");
        assert!(sb.0.join("repo/未追跡.txt").exists());
        let rest: Vec<_> = stashes().into_iter().map(|s| s.branch).collect();
        assert_eq!(rest, [Some("feat".to_owned())]);
        // もうない stash は、ほかの stash を pop せずに失敗する
        let out = run("repo", GitOp::StashPop { hash: main.clone() });
        assert!(String::from_utf8_lossy(&out.stderr).contains("見つかりません"));
        assert_eq!(stashes().len(), 1);
    }

    #[test]
    fn 確認したときのコミットのままなら_branch_と_remote_の_branch_を消す() {
        let sb = Sandbox::new("delete-branch");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git(".", &["init", "-q", "--bare", "-b", "main", "origin.git"]);
        sb.git("repo", &["init", "-q", "-b", "main"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "最初"]);
        sb.git("repo", &["remote", "add", "origin", &sb.path("origin.git")]);
        sb.git("repo", &["push", "-q", "-u", "origin", "main"]);
        sb.git("repo", &["branch", "topic"]);
        sb.git("repo", &["push", "-q", "-u", "origin", "topic"]);
        sb.git("repo", &["worktree", "add", "-q", "-b", "used", &sb.path("used")]);
        let run =
            |op: GitOp| run_like_wsl(&op_args(None, &sb.path("repo"), &op).unwrap(), op.script().unwrap_or(""), &sb.0);
        let short = |rev: &str| {
            let out = std::process::Command::new("git")
                .args(["-C", &sb.path("repo"), "rev-parse", "--short", rev])
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout).trim().to_owned()
        };
        let names = || status_of(&sb, "repo").1.into_iter().map(|b| b.name).collect::<Vec<_>>();
        let confirmed = short("topic");

        // 確認した後に branch が進んだ → 消さない
        sb.git("repo", &["switch", "-q", "topic"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "確認の後"]);
        sb.git("repo", &["switch", "-q", "main"]);
        let delete = |branch: &str, commit: &str| GitOp::DeleteBranch {
            branch: branch.into(),
            commit: commit.into(),
            remote: None,
        };
        let out = run(delete("topic", &confirmed));
        assert_eq!(out.status.code(), Some(3));
        let op = delete("topic", &confirmed);
        assert!(stale_message(&op, &String::from_utf8_lossy(&out.stderr)).unwrap().contains("削除しませんでした"));
        assert!(names().contains(&"topic".to_owned()));
        // worktree で使っている branch は消さない
        assert!(!run(delete("used", &short("used"))).status.success());
        // rebase の途中（worktree は detached になる）の branch も消さない
        let gitdir = sb.0.join("repo/.git/rebase-merge");
        std::fs::create_dir_all(&gitdir).unwrap();
        std::fs::write(gitdir.join("head-name"), "refs/heads/topic\n").unwrap();
        let out = run(delete("topic", &short("topic")));
        assert!(
            String::from_utf8_lossy(&out.stderr).contains("rebase などの途中"),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        // rebase --update-refs が最後に動かす予定の branch も消さない
        std::fs::create_dir_all(&gitdir).unwrap();
        std::fs::write(gitdir.join("head-name"), "refs/heads/used\n").unwrap();
        std::fs::write(gitdir.join("update-refs"), format!("refs/heads/topic\n{0}\n{0}\n", "0".repeat(40))).unwrap();
        assert!(!run(delete("topic", &short("topic"))).status.success());
        std::fs::remove_dir_all(&gitdir).unwrap();
        assert!(names().contains(&"used".to_owned()));
        // 今のコミットで確認していれば消す
        let out = run(delete("topic", &short("topic")));
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(!names().contains(&"topic".to_owned()));

        // remote の branch: 手元に取ってあるものが確認したときと違えば消さない
        let remote_delete = |commit: &str| GitOp::DeleteRemoteBranch {
            remote: "origin".into(),
            branch: "topic".into(),
            commit: commit.into(),
        };
        let remote_now = short("refs/remotes/origin/topic");
        assert_eq!(run(remote_delete("0000000")).status.code(), Some(3));
        // 確認した後にほかから push されていれば、remote では消さない（--force-with-lease）
        sb.git(".", &["clone", "-q", &sb.path("origin.git"), "other"]);
        sb.git("other", &["switch", "-q", "topic"]);
        sb.git("other", &["commit", "-q", "--allow-empty", "-m", "ほかの人"]);
        sb.git("other", &["push", "-q"]);
        assert!(!run(remote_delete(&remote_now)).status.success());
        let remotes = || status_of(&sb, "repo").2.into_iter().map(|b| b.name).collect::<Vec<_>>();
        sb.git("repo", &["fetch", "-q"]);
        assert!(remotes().contains(&"origin/topic".to_owned()));
        // 取り直したコミットで確認すれば消す
        let out = run(remote_delete(&short("refs/remotes/origin/topic")));
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(!remotes().contains(&"origin/topic".to_owned()));

        // 手元と remote を両方消す。手元が worktree で使われていれば、remote も消さない
        sb.git("repo", &["push", "-q", "-u", "origin", "used"]);
        sb.git("repo", &["branch", "both"]);
        sb.git("repo", &["push", "-q", "-u", "origin", "both"]);
        let both = |branch: &str| GitOp::DeleteBranch {
            branch: branch.into(),
            commit: short(branch),
            remote: Some(RemoteTarget {
                remote: "origin".into(),
                branch: branch.into(),
                commit: short(&format!("refs/remotes/origin/{branch}")),
            }),
        };
        let out = run(both("used"));
        assert!(String::from_utf8_lossy(&out.stderr).contains("worktree で使っている"));
        assert!(remotes().contains(&"origin/used".to_owned()));
        let out = run(both("both"));
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(!names().contains(&"both".to_owned()));
        assert!(!remotes().contains(&"origin/both".to_owned()));
        // 消した branch の設定（上流）も消す
        let config = std::process::Command::new("git")
            .args(["-C", &sb.path("repo"), "config", "--get", "branch.both.remote"])
            .output()
            .unwrap();
        assert!(!config.status.success());

        // fetch の設定が既定と違えば、remote の branch を消さない
        sb.git("repo", &["config", "--add", "remote.origin.fetch", "+refs/heads/x:refs/remotes/origin/used"]);
        let used = GitOp::DeleteRemoteBranch {
            remote: "origin".into(),
            branch: "used".into(),
            commit: short("refs/remotes/origin/used"),
        };
        let out = run(used);
        assert!(String::from_utf8_lossy(&out.stderr).contains("fetch の設定が既定と違う"));
    }

    #[test]
    fn push_は上流がなければ作り_force_push_は確認したときのまま送る() {
        let sb = Sandbox::new("push");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git(".", &["init", "-q", "--bare", "-b", "main", "origin.git"]);
        sb.git("repo", &["init", "-q", "-b", "main"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "最初"]);
        sb.git("repo", &["remote", "add", "origin", &sb.path("origin.git")]);
        sb.git("repo", &["push", "-q", "-u", "origin", "main"]);
        sb.git("repo", &["switch", "-q", "-c", "feat"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "feat"]);
        let run =
            |op: GitOp| run_like_wsl(&op_args(None, &sb.path("repo"), &op).unwrap(), op.script().unwrap_or(""), &sb.0);
        let wt = || status_of(&sb, "repo").0.remove(0);

        // 上流がなければ origin に作って上流にする
        let out = run(GitOp::Push { branch: "feat".into() });
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(wt().upstream.unwrap().name, "origin/feat");
        // 上流があればそこに送る
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "次"]);
        assert_eq!(wt().upstream.unwrap().ahead, 1);
        assert!(run(GitOp::Push { branch: "feat".into() }).status.success());
        assert_eq!(wt().upstream.unwrap().ahead, 0);

        // 作り直して分かれた（rebase など）→ force push
        sb.git("repo", &["reset", "-q", "--hard", "HEAD~1"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "作り直し"]);
        let w = wt();
        let up = w.upstream.clone().unwrap();
        assert_eq!((up.ahead, up.behind), (1, 1));
        let confirmed = GitOp::ForcePush {
            branch: "feat".into(),
            head: w.head.clone().unwrap(),
            upstream: up.hash.clone().unwrap(),
            upstream_name: up.name.clone(),
        };
        // 確認した後に上流の設定が変わった → 送らない
        sb.git("repo", &["push", "-q", "origin", "feat:other-feat"]);
        sb.git("repo", &["branch", "-q", "--set-upstream-to=origin/other-feat"]);
        assert_eq!(run(confirmed.clone()).status.code(), Some(3));
        sb.git("repo", &["branch", "-q", "--set-upstream-to=origin/feat"]);
        // 上流の設定（merge）が複数あれば送らない
        sb.git("repo", &["config", "--add", "branch.feat.merge", "refs/heads/other-feat"]);
        let out = run(confirmed.clone());
        assert!(String::from_utf8_lossy(&out.stderr).contains("複数ある"), "{}", String::from_utf8_lossy(&out.stderr));
        sb.git("repo", &["config", "--unset", "branch.feat.merge", "refs/heads/other-feat"]);
        // 確認した後にコミットした → 送らない
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "確認の後"]);
        assert_eq!(run(confirmed.clone()).status.code(), Some(3));
        sb.git("repo", &["reset", "-q", "--hard", "HEAD~1"]);
        // 確認した後にほかの人が push した → remote では上書きしない
        sb.git(".", &["clone", "-q", "-b", "feat", &sb.path("origin.git"), "other"]);
        sb.git("other", &["commit", "-q", "--allow-empty", "-m", "ほかの人"]);
        sb.git("other", &["push", "-q"]);
        sb.git("repo", &["fetch", "-q"]);
        assert!(!run(confirmed.clone()).status.success());
        // 確認し直せば上書きする
        let w = wt();
        let up = w.upstream.unwrap();
        let op = GitOp::ForcePush {
            branch: "feat".into(),
            head: w.head.clone().unwrap(),
            upstream: up.hash.unwrap(),
            upstream_name: up.name,
        };
        let out = run(op);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let up = wt().upstream.unwrap();
        assert_eq!((up.ahead, up.behind), (0, 0));
    }

    #[test]
    fn 既定のブランチを_fetch_してから取り込み_branch_の名前を変える() {
        let sb = Sandbox::new("integrate");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git(".", &["init", "-q", "--bare", "-b", "main", "origin.git"]);
        sb.git("repo", &["init", "-q", "-b", "main"]);
        std::fs::write(sb.0.join("repo/a.txt"), "1").unwrap();
        sb.git("repo", &["add", "a.txt"]);
        sb.git("repo", &["commit", "-q", "-m", "最初"]);
        sb.git("repo", &["remote", "add", "origin", &sb.path("origin.git")]);
        sb.git("repo", &["push", "-q", "-u", "origin", "main"]);
        sb.git("repo", &["switch", "-q", "-c", "feat"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "feat"]);
        // rebase・merge はコミットを作るので、名前を設定しておく（アプリでは利用者の設定を使う）
        sb.git("repo", &["config", "user.name", "t"]);
        sb.git("repo", &["config", "user.email", "t@example.invalid"]);
        // ほかの人が main を進める（まだ fetch していない）
        sb.git(".", &["clone", "-q", &sb.path("origin.git"), "other"]);
        std::fs::write(sb.0.join("other/b.txt"), "b").unwrap();
        sb.git("other", &["add", "b.txt"]);
        sb.git("other", &["commit", "-q", "-m", "main の変更"]);
        sb.git("other", &["push", "-q"]);
        let run =
            |op: GitOp| run_like_wsl(&op_args(None, &sb.path("repo"), &op).unwrap(), op.script().unwrap_or(""), &sb.0);
        let integrate = |branch: &str, how| GitOp::Integrate {
            branch: branch.into(),
            onto: "refs/remotes/origin/main".into(),
            how,
        };

        // 確認したときと branch が違えば取り込まない
        let out = run(integrate("other", IntegrateHow::Rebase));
        assert_eq!(out.status.code(), Some(3));
        // fetch してから rebase する
        let out = run(integrate("feat", IntegrateHow::Rebase));
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(sb.0.join("repo/b.txt").exists());
        let log =
            std::process::Command::new("git").args(["-C", &sb.path("repo"), "log", "--format=%s"]).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&log.stdout).lines().collect::<Vec<_>>(), ["feat", "main の変更", "最初"]);

        // merge で取り込む。conflict したら止めて、途中の状態を残す
        std::fs::write(sb.0.join("other/a.txt"), "other").unwrap();
        sb.git("other", &["commit", "-q", "-am", "a を変える"]);
        sb.git("other", &["push", "-q"]);
        std::fs::write(sb.0.join("repo/a.txt"), "mine").unwrap();
        sb.git("repo", &["commit", "-q", "-am", "a を変える（手元）"]);
        let out = run(integrate("feat", IntegrateHow::Merge));
        assert!(!out.status.success());
        assert!(sb.0.join("repo/.git/MERGE_HEAD").exists());
        sb.git("repo", &["merge", "--abort"]);

        // 取り込むほうで追跡されるようになったファイルが、手元では ignore されていれば止める（上書きしない）
        std::fs::write(sb.0.join("other/.env"), "remote").unwrap();
        sb.git("other", &["add", ".env"]);
        sb.git("other", &["commit", "-q", "-m", ".env を足す"]);
        sb.git("other", &["push", "-q"]);
        std::fs::write(sb.0.join("repo/.git/info/exclude"), ".env\n").unwrap();
        std::fs::write(sb.0.join("repo/.env"), "手元の設定").unwrap();
        sb.git("repo", &["reset", "-q", "--hard", "HEAD~1"]);
        let out = run(integrate("feat", IntegrateHow::Merge));
        assert!(
            String::from_utf8_lossy(&out.stderr).contains("衝突するため"),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert_eq!(std::fs::read_to_string(sb.0.join("repo/.env")).unwrap(), "手元の設定");
        std::fs::remove_file(sb.0.join("repo/.env")).unwrap();
        // 未コミットの変更があれば取り込まない
        std::fs::write(sb.0.join("repo/a.txt"), "未コミット").unwrap();
        let out = run(integrate("feat", IntegrateHow::Merge));
        assert!(
            String::from_utf8_lossy(&out.stderr).contains("未コミットの変更"),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        sb.git("repo", &["checkout", "-q", "--", "a.txt"]);
        // remote で消えた branch は、手元に残っていても取り込まない
        sb.git("repo", &["update-ref", "refs/remotes/origin/gone", "HEAD"]);
        let gone = GitOp::Integrate {
            branch: "feat".into(),
            onto: "refs/remotes/origin/gone".into(),
            how: IntegrateHow::Merge,
        };
        assert!(!run(gone).status.success());

        // 名前を変える。同じ名前があれば止める
        let out = run(GitOp::RenameBranch { branch: "feat".into(), new_name: "main".into() });
        assert!(!out.status.success());
        let out = run(GitOp::RenameBranch { branch: "feat".into(), new_name: "feat/renamed".into() });
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(status_of(&sb, "repo").0[0].branch.as_deref(), Some("feat/renamed"));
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

    /// 上流の main を clone した repo。コミットを作れるように名前を設定しておく
    fn cloned(name: &str) -> Sandbox {
        let sb = Sandbox::new(name);
        sb.git("", &["init", "-q", "-b", "main", "up"]);
        sb.git("up", &["commit", "-q", "--allow-empty", "-m", "a"]);
        sb.git("", &["clone", "-q", "up", "repo"]);
        sb.git("repo", &["config", "user.name", "t"]);
        sb.git("repo", &["config", "user.email", "t@example.invalid"]);
        sb
    }

    fn commit_file(sb: &Sandbox, repo: &str, path: &str, text: &str) {
        let file = sb.0.join(repo).join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
        sb.git(repo, &["add", "-f", path]);
        sb.git(repo, &["commit", "-qm", path]);
    }

    fn run_op(sb: &Sandbox, op: &GitOp) -> std::process::Output {
        run_like_wsl(&op_args(None, &sb.path("repo"), op).unwrap(), op.script().unwrap_or(""), &sb.0)
    }

    #[test]
    fn pull_は_ignore_されたファイルを上書きしない() {
        let sb = cloned("pull-ignored");
        std::fs::write(sb.0.join("repo/.git/info/exclude"), ".env\n").unwrap();
        std::fs::write(sb.0.join("repo/.env"), "local").unwrap();
        commit_file(&sb, "up", ".env", "upstream");
        let out = run_op(&sb, &GitOp::Pull);
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("衝突"), "{:?}", out.stderr);
        assert_eq!(std::fs::read_to_string(sb.0.join("repo/.env")).unwrap(), "local");
        std::fs::remove_file(sb.0.join("repo/.env")).unwrap();
        assert!(run_op(&sb, &GitOp::Pull).status.success());
        assert_eq!(std::fs::read_to_string(sb.0.join("repo/.env")).unwrap(), "upstream");
        // 上流がなければ、理由を出して止める
        sb.git("repo", &["switch", "-qc", "alone"]);
        let out = run_op(&sb, &GitOp::Pull);
        assert!(String::from_utf8_lossy(&out.stderr).contains("上流がない"));
    }

    #[test]
    fn rebase_で途中のコミットが書くファイルとの衝突も見つける() {
        let sb = cloned("rebase-replay");
        commit_file(&sb, "up", "b", "b");
        // 後のコミットで消すので、branch の先頭にも取り込む側にも .env と dir はない
        commit_file(&sb, "repo", ".env", "branch");
        commit_file(&sb, "repo", "dir/x", "branch");
        sb.git("repo", &["rm", "-q", ".env", "dir/x"]);
        sb.git("repo", &["commit", "-qm", "消す"]);
        let head = sb.git("repo", &["rev-parse", "HEAD"]);
        let op = |how| GitOp::Integrate { branch: "main".into(), onto: "refs/remotes/origin/main".into(), how };
        for (path, folder) in [(".env", false), ("dir", false), (".env/local", true)] {
            let file = sb.0.join("repo").join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "local").unwrap();
            let out = run_op(&sb, &op(IntegrateHow::Rebase));
            assert!(String::from_utf8_lossy(&out.stderr).contains("衝突"), "{path}: {:?}", out.stderr);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "local");
            assert_eq!(sb.git("repo", &["rev-parse", "HEAD"]), head);
            std::fs::remove_file(&file).unwrap();
            if folder {
                std::fs::remove_dir(file.parent().unwrap()).unwrap();
            }
        }
        // 関係のない未追跡のファイルでは止めない
        std::fs::write(sb.0.join("repo/other"), "local").unwrap();
        let out = run_op(&sb, &op(IntegrateHow::Rebase));
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn 入れ子のリポジトリの中のファイルを上書きしない() {
        let sb = cloned("nested");
        sb.git("repo", &["init", "-q", "sub"]);
        commit_file(&sb, "repo/sub", "a", "nested");
        // 入れ子のリポジトリがあるだけなら、上流の変更は取り込める
        commit_file(&sb, "up", "b", "b");
        let out = run_op(&sb, &GitOp::Pull);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        commit_file(&sb, "up", "sub/a", "upstream");
        assert!(!run_op(&sb, &GitOp::Pull).status.success());
        assert_eq!(std::fs::read_to_string(sb.0.join("repo/sub/a")).unwrap(), "nested");
    }

    #[test]
    fn remote_の_branch_と同じ名前の_tag_を取り出さない() {
        let sb = cloned("track-tag");
        sb.git("up", &["switch", "-qc", "feat"]);
        commit_file(&sb, "up", "good", "x");
        sb.git("up", &["switch", "-qc", "evil"]);
        commit_file(&sb, "up", "bad", "x");
        sb.git("up", &["tag", "origin/feat"]);
        sb.git("repo", &["fetch", "-q", "--tags"]);
        let out = run_op(&sb, &GitOp::Track { remote_branch: "origin/feat".into() });
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(!sb.0.join("repo/bad").exists());
        assert_eq!(sb.git("repo", &["symbolic-ref", "--short", "HEAD"]).trim(), "feat");
        assert_eq!(
            sb.git("repo", &["rev-parse", "--symbolic-full-name", "@{upstream}"]).trim(),
            "refs/remotes/origin/feat"
        );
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
