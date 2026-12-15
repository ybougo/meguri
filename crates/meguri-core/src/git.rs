//! リポジトリの worktree・ブランチ・状態を 1 回の `wsl.exe` でまとめて取る。
//! あわせて fetch・pull・リセット・ブランチの切り替えの引数を組み立てる。

use crate::wsl::{self, WslError};
use serde::{Deserialize, Serialize};

/// WSL 側で `bash -s` の標準入力に渡すスクリプト。引数 $1 は調べるフォルダ（`~` も可）。
///
/// Windows のコマンドライン経由で複数行の引数を渡すと引用符や改行の扱いが崩れうるので、標準入力で渡す。
/// 途中で動かすコマンドが標準入力を読んでも残りが壊れないよう、全体を関数にして読み終えてから実行する。
/// 定期的に動かすので、`GIT_OPTIONAL_LOCKS=0` で index のロックを取らない（ターミナルで動いている
/// エージェントの git 操作とぶつからないように）。
///
/// 出力は NUL 区切りのフィールドの並び:
/// - `NODIR` / `NOGIT`
/// - `REPO` 共通の .git ディレクトリ, 指定フォルダの作業ツリーのルート
/// - worktree ごとに `WT` パス, フラグ（d=detached b=bare p=prunable l=locked）, ブランチ, HEAD,
///   直前のコミット（`短いハッシュ \x1f 日時 \x1f 件名`）, 上流, `ahead\tbehind`, 未コミットの変更の数
/// - ローカルブランチごとに `BR` `名前 \x1f 上流 \x1f 差（ahead 1, behind 2 / gone）\x1f 短いハッシュ \x1f 日時
///   \x1f 使っている worktree \x1f 件名`（新しいコミットの順）
/// - リモートのブランチごとに `RB` `refs/remotes/<remote>/<名前> \x1f 短いハッシュ \x1f 日時 \x1f 件名`
///   （新しいコミットの順。`origin/HEAD` のような別名は除く）
/// - stash ごとに `SH` `ハッシュ \x1f 日時 \x1f 説明（WIP on <ブランチ>: …）`（新しい順。worktree で共有）
pub const STATUS_SCRIPT: &str = r#"
meguri_status() {
export GIT_OPTIONAL_LOCKS=0
export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false GIT_CONFIG_KEY_1=log.showSignature GIT_CONFIG_VALUE_1=false
p=$1
[ "$p" = "~" ] && p=$HOME
cd -- "$p" 2>/dev/null || { printf 'NODIR\0'; exit 0; }
common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || { printf 'NOGIT\0'; exit 0; }
top=$(git rev-parse --show-toplevel 2>/dev/null)
printf 'REPO\0%s\0%s\0' "$common" "$top"
wt= flags= branch= head=
emit() {
  [ -n "$wt" ] || return 0
  local log= up= counts= dirty=
  if [[ $flags != *[bp]* ]]; then
    log=$(git -C "$wt" log -1 --format='%h%x1f%ct%x1f%s' 2>/dev/null)
    up=$(git -C "$wt" rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null)
    [ -n "$up" ] && counts=$(git -C "$wt" rev-list --left-right --count 'HEAD...@{upstream}' 2>/dev/null)
    dirty=$(git -C "$wt" status --porcelain 2>/dev/null | wc -l)
  fi
  printf 'WT\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0' "$wt" "$flags" "$branch" "$head" "$log" "$up" "$counts" "$dirty"
  wt= flags= branch= head=
}
while IFS= read -r -d '' line; do
  case $line in
    '') emit ;;
    'worktree '*) wt=${line#worktree } ;;
    'HEAD '*) head=${line#HEAD } ;;
    'branch '*) branch=${line#branch }; branch=${branch#refs/heads/} ;;
    detached) flags+=d ;;
    bare) flags+=b ;;
    prunable*) flags+=p ;;
    locked*) flags+=l ;;
  esac
done < <(git worktree list --porcelain -z)
emit
git for-each-ref --sort=-committerdate refs/heads \
  --format='%(refname:short)%1f%(upstream:short)%1f%(upstream:track,nobracket)%1f%(objectname:short)%1f%(committerdate:unix)%1f%(worktreepath)%1f%(subject)' \
  | while IFS= read -r l; do printf 'BR\0%s\0' "$l"; done
git for-each-ref --sort=-committerdate refs/remotes \
  --format='%(symref)%1f%(refname)%1f%(objectname:short)%1f%(committerdate:unix)%1f%(subject)' \
  | while IFS= read -r l; do [ "${l%%$'\x1f'*}" = "" ] && printf 'RB\0%s\0' "${l#*$'\x1f'}"; done
git stash list --format='%H%x1f%ct%x1f%gs' 2>/dev/null | while IFS= read -r l; do printf 'SH\0%s\0' "$l"; done
}
meguri_status "$@"
"#;

/// 画面のない所で動かす git の環境変数。認証を聞かれたら待たずに失敗させる。利用者の ssh や認証情報の設定は
/// 上書きしない（`GIT_TERMINAL_PROMPT=0`: git がパスワードを聞かない。`SSH_ASKPASS_REQUIRE=never`: ssh が
/// askpass の画面を出さない。`GCM_INTERACTIVE=never`: Git Credential Manager が画面を出さない。
/// `GIT_MERGE_AUTOEDIT=no`: エディタを開かない）。あわせて [`SAFE_CONFIG_ENV`] を付ける。
const NO_PROMPT_ENV: [&str; 5] = [
    "GIT_TERMINAL_PROMPT=0",
    "SSH_ASKPASS_REQUIRE=never",
    "GCM_INTERACTIVE=never",
    "GIT_MERGE_AUTOEDIT=no",
    "LC_ALL=C.UTF-8",
];

/// リポジトリの `.git/config` に仕込まれたコマンドを、アプリが裏で動かす git で動かさないための設定。
/// `core.fsmonitor`（status などで動く）と、`log.showSignature`（有効だと `gpg.program` を動かす）を切る。
/// 利用者の設定ファイルは書き換えず、環境変数でこのプロセスの git にだけ渡す。[`STATUS_SCRIPT`] でも同じ値を export する
pub const SAFE_CONFIG_ENV: [&str; 5] = [
    "GIT_CONFIG_COUNT=2",
    "GIT_CONFIG_KEY_0=core.fsmonitor",
    "GIT_CONFIG_VALUE_0=false",
    "GIT_CONFIG_KEY_1=log.showSignature",
    "GIT_CONFIG_VALUE_1=false",
];

/// [`STATUS_SCRIPT`] を動かす `wsl.exe` の引数。スクリプトは標準入力に渡す
pub fn status_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, WslError> {
    wsl::exec_args(distro, &["bash", "-s", "--", path])
}

/// アプリが動かす git の `wsl.exe` の引数。[`STATUS_SCRIPT`] と同じく `GIT_OPTIONAL_LOCKS=0` を付け、
/// `git status` などが index を書き直すためのロックを取らないようにする（定期的に動かすので、ターミナルで動いている
/// エージェントの git 操作や、アプリ自身の破棄・pull とぶつからないように）。破棄や pull に必要なロックは取る
pub(crate) fn git_args(distro: Option<&str>, path: &str, git: &[&str]) -> Result<Vec<String>, WslError> {
    let mut argv = vec!["env", "GIT_OPTIONAL_LOCKS=0"];
    argv.extend(NO_PROMPT_ENV);
    argv.extend(SAFE_CONFIG_ENV);
    argv.extend(["git", "-C", path]);
    argv.extend(git);
    wsl::exec_args(distro, &argv)
}

pub fn fetch_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, WslError> {
    git_args(distro, path, &["fetch", "--quiet"])
}

/// worktree で行う操作
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum GitOp {
    /// `git pull --ff-only`。マージコミットを作らない（作る必要があれば失敗させる）
    Pull,
    /// `git reset --hard @{upstream}`。未コミットの変更と push していないコミットを捨てる
    ResetToUpstream,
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
    /// ログやエラーに出す操作の名前
    pub fn name(&self) -> &'static str {
        match self {
            Self::Pull => "pull",
            Self::ResetToUpstream => "reset",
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

pub fn op_args(distro: Option<&str>, path: &str, op: &GitOp) -> Result<Vec<String>, String> {
    let git: Vec<&str> = match op {
        GitOp::Pull => vec!["pull", "--ff-only"],
        GitOp::ResetToUpstream => vec!["reset", "--hard", "@{upstream}"],
        GitOp::Switch { branch } => vec!["switch", check_branch(branch)?],
        GitOp::Track { remote_branch } => vec!["switch", "--track", check_branch(remote_branch)?],
        GitOp::Stash => vec!["stash", "push", "--include-untracked"],
        GitOp::StashPop { .. } => return Err("stash pop は番号を調べてから動かす（stash_pop_args）".into()),
    };
    git_args(distro, path, &git).map_err(|e| e.to_string())
}

/// stash の番号とコミットの一覧（`stash@{n} \x1f ハッシュ` の行）を出す `wsl.exe` の引数
pub fn stash_list_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, String> {
    git_args(distro, path, &["stash", "list", "--format=%gd%x1f%H"]).map_err(|e| e.to_string())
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
pub fn stash_pop_args(distro: Option<&str>, path: &str, selector: &str) -> Result<Vec<String>, String> {
    if !is_stash_selector(selector) {
        return Err(format!("stash の指定が正しくありません: {selector:?}"));
    }
    git_args(distro, path, &["stash", "pop", selector]).map_err(|e| e.to_string())
}

/// オプションと取り違えないよう、`-` で始まる名前や空白・制御文字を含む名前は受け付けない
fn check_branch(name: &str) -> Result<&str, String> {
    if name.is_empty() || name.starts_with('-') || name.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("ブランチ名が正しくありません: {name:?}"));
    }
    Ok(name)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RepoStatus {
    /// フォルダがない
    NoDir,
    /// git の管理下にない（フォルダ 1 つとして扱う）
    NotGit,
    Repo {
        /// 共通の .git ディレクトリ。同じリポジトリかどうかの判定に使う
        common_dir: String,
        /// 指定したフォルダの作業ツリーのルート
        toplevel: String,
        worktrees: Vec<Worktree>,
        /// ローカルブランチ（新しいコミットの順）
        branches: Vec<Branch>,
        /// リモートのブランチ（新しいコミットの順）
        remote_branches: Vec<RemoteBranch>,
        /// stash（新しい順。すべての worktree で共有している）
        stashes: Vec<Stash>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Stash {
    /// stash のコミット（40 桁）。pop するものを取り違えないよう、番号（stash@{n}）ではなくこれで指す
    pub hash: String,
    /// UNIX 時刻（しまった日時）
    pub time: i64,
    /// しまったときのブランチ。detached HEAD でしまったものは None
    pub branch: Option<String>,
    /// git が付けた説明（例: `WIP on main: 1a2b3c4 件名`）
    pub subject: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Worktree {
    pub path: String,
    /// 一覧の先頭（メインの作業ツリー）
    pub is_main: bool,
    pub detached: bool,
    pub bare: bool,
    pub prunable: bool,
    pub locked: bool,
    /// ブランチ名（refs/heads/ を除いたもの）。detached なら None
    pub branch: Option<String>,
    /// HEAD のコミット（40 桁）
    pub head: Option<String>,
    pub commit: Option<Commit>,
    pub upstream: Option<Upstream>,
    /// 未コミットの変更（未追跡を含む）の数
    pub dirty: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Branch {
    pub name: String,
    pub upstream: Option<Upstream>,
    /// 上流のブランチが消えている
    pub upstream_gone: bool,
    pub commit: Option<Commit>,
    /// このブランチを使っている worktree のパス
    pub worktree: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RemoteBranch {
    /// 例: origin/feat/x
    pub name: String,
    /// 例: origin
    pub remote: String,
    /// remote を除いた名前。例: feat/x
    pub branch: String,
    pub commit: Option<Commit>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Commit {
    pub hash: String,
    /// UNIX 時刻（コミット日時）
    pub time: i64,
    pub subject: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Upstream {
    /// 例: origin/main
    pub name: String,
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError(pub String);

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "git の出力を読み取れません: {}", self.0)
    }
}

impl std::error::Error for ParseError {}

/// [`STATUS_SCRIPT`] の出力を読む
pub fn parse_status(stdout: &[u8]) -> Result<RepoStatus, ParseError> {
    let text = String::from_utf8_lossy(stdout);
    let mut fields = text.split('\0');
    match fields.next() {
        Some("NODIR") => return Ok(RepoStatus::NoDir),
        Some("NOGIT") => return Ok(RepoStatus::NotGit),
        Some("REPO") => {}
        other => return Err(ParseError(format!("先頭が {other:?}"))),
    }
    let common_dir = take(&mut fields, "共通の .git")?;
    let toplevel = take(&mut fields, "作業ツリーのルート")?;

    let mut worktrees = Vec::new();
    let mut branches = Vec::new();
    let mut remote_branches = Vec::new();
    let mut stashes = Vec::new();
    loop {
        match fields.next() {
            Some("WT") => {
                let path = take(&mut fields, "パス")?;
                let flags = take(&mut fields, "フラグ")?;
                let branch = take(&mut fields, "ブランチ")?;
                let head = take(&mut fields, "HEAD")?;
                let log = take(&mut fields, "コミット")?;
                let upstream = take(&mut fields, "上流")?;
                let counts = take(&mut fields, "差")?;
                let dirty = take(&mut fields, "変更の数")?;
                worktrees.push(Worktree {
                    is_main: worktrees.is_empty() && !flags.contains('b'),
                    detached: flags.contains('d'),
                    bare: flags.contains('b'),
                    prunable: flags.contains('p'),
                    locked: flags.contains('l'),
                    branch: non_empty(branch),
                    head: non_empty(head),
                    commit: parse_commit(&log),
                    upstream: parse_upstream(upstream, &counts),
                    dirty: dirty.trim().parse().unwrap_or(0),
                    path,
                });
            }
            Some("BR") => branches.push(parse_branch(&take(&mut fields, "ブランチ")?)?),
            Some("RB") => remote_branches.push(parse_remote_branch(&take(&mut fields, "リモートのブランチ")?)?),
            Some("SH") => stashes.extend(parse_stash(&take(&mut fields, "stash")?)),
            None | Some("") => break,
            Some(other) => return Err(ParseError(format!("WT・BR・RB・SH のはずが {other:?}"))),
        }
    }
    Ok(RepoStatus::Repo { common_dir, toplevel, worktrees, branches, remote_branches, stashes })
}

fn take<'a>(fields: &mut impl Iterator<Item = &'a str>, name: &str) -> Result<String, ParseError> {
    fields.next().map(str::to_owned).ok_or_else(|| ParseError(format!("{name} がない")))
}

fn non_empty(s: String) -> Option<String> {
    (!s.is_empty()).then_some(s)
}

fn parse_commit(log: &str) -> Option<Commit> {
    let mut parts = log.trim_end_matches('\n').splitn(3, '\x1f');
    let hash = parts.next().filter(|h| !h.is_empty())?.to_owned();
    let time = parts.next()?.parse().ok()?;
    let subject = parts.next().unwrap_or("").to_owned();
    Some(Commit { hash, time, subject })
}

fn parse_upstream(name: String, counts: &str) -> Option<Upstream> {
    if name.is_empty() {
        return None;
    }
    let mut nums = counts.split_whitespace().map(|n| n.parse::<u32>().unwrap_or(0));
    let ahead = nums.next().unwrap_or(0);
    let behind = nums.next().unwrap_or(0);
    Some(Upstream { name, ahead, behind })
}

/// `ハッシュ \x1f 日時 \x1f 説明`。説明は git が付けたもの（`WIP on <ブランチ>: …`、メッセージを付けたら
/// `On <ブランチ>: …`）。ブランチ名に `:` は使えないので、最初の `:` までをブランチ名とする
fn parse_stash(line: &str) -> Option<Stash> {
    let mut parts = line.splitn(3, '\x1f');
    let hash = parts.next().filter(|h| !h.is_empty())?.to_owned();
    let time = parts.next()?.parse().ok()?;
    let subject = parts.next().unwrap_or("").to_owned();
    let branch = subject
        .strip_prefix("WIP on ")
        .or_else(|| subject.strip_prefix("On "))
        .and_then(|rest| rest.split_once(':'))
        .map(|(b, _)| b)
        .filter(|b| *b != "(no branch)")
        .map(str::to_owned);
    Some(Stash { hash, time, branch, subject })
}

/// `refs/remotes/<remote>/<名前> \x1f ハッシュ \x1f 日時 \x1f 件名`
fn parse_remote_branch(line: &str) -> Result<RemoteBranch, ParseError> {
    let parts: Vec<&str> = line.splitn(4, '\x1f').collect();
    let [refname, hash, time, subject] = parts[..] else {
        return Err(ParseError(format!("リモートのブランチの行のフィールドが {} 個", parts.len())));
    };
    let name = refname.strip_prefix("refs/remotes/").unwrap_or(refname);
    // remote の名前に / を含むことはまれなので、最初の / で分ける
    let (remote, branch) = name.split_once('/').unwrap_or((name, ""));
    Ok(RemoteBranch {
        name: name.into(),
        remote: remote.into(),
        branch: branch.into(),
        commit: time.parse().ok().filter(|_| !hash.is_empty()).map(|time| Commit {
            hash: hash.into(),
            time,
            subject: subject.into(),
        }),
    })
}

/// `名前 \x1f 上流 \x1f 差 \x1f ハッシュ \x1f 日時 \x1f worktree \x1f 件名`
fn parse_branch(line: &str) -> Result<Branch, ParseError> {
    let parts: Vec<&str> = line.splitn(7, '\x1f').collect();
    let [name, upstream, track, hash, time, worktree, subject] = parts[..] else {
        return Err(ParseError(format!("ブランチの行のフィールドが {} 個", parts.len())));
    };
    let gone = track == "gone";
    let (mut ahead, mut behind) = (0, 0);
    for part in track.split(", ") {
        if let Some(n) = part.strip_prefix("ahead ") {
            ahead = n.parse().unwrap_or(0);
        } else if let Some(n) = part.strip_prefix("behind ") {
            behind = n.parse().unwrap_or(0);
        }
    }
    Ok(Branch {
        name: name.into(),
        upstream: (!upstream.is_empty() && !gone).then(|| Upstream { name: upstream.into(), ahead, behind }),
        upstream_gone: gone,
        commit: time.parse().ok().filter(|_| !hash.is_empty()).map(|time| Commit {
            hash: hash.into(),
            time,
            subject: subject.into(),
        }),
        worktree: non_empty(worktree.into()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 仕込まれたコマンドを動かさない設定を渡す() {
        let args = fetch_args(None, "/r").unwrap();
        for kv in SAFE_CONFIG_ENV {
            assert!(args.iter().any(|a| a == kv), "{kv}");
            assert!(STATUS_SCRIPT.contains(kv), "STATUS_SCRIPT に {kv} がない");
        }
        let git = args.iter().position(|a| a == "git").unwrap();
        assert!(args.iter().position(|a| a == "GIT_CONFIG_COUNT=2").unwrap() < git, "env の後に git");
    }

    #[test]
    fn index_のロックを取らない() {
        let args = git_args(None, "/r", &["status"]).unwrap();
        let lock = args.iter().position(|a| a == "GIT_OPTIONAL_LOCKS=0").expect("GIT_OPTIONAL_LOCKS=0 がない");
        assert!(lock < args.iter().position(|a| a == "git").unwrap(), "env の後に git");
        assert!(STATUS_SCRIPT.contains("export GIT_OPTIONAL_LOCKS=0"));
    }

    #[test]
    fn index_のロックで失敗したかを見分ける() {
        assert!(index_locked(
            "fatal: Unable to create '/r/.git/index.lock': File exists.\n\nAnother git process seems to be running"
        ));
        assert!(!index_locked("error: pathspec 'x' did not match any file(s) known to git"));
    }
    use std::path::{Path, PathBuf};
    use std::process::Command;

    #[test]
    fn 出力を読む() {
        let out = b"REPO\0/r/.git\0/r\0\
WT\0/r\0\0main\0aaaa\0abc1234\x1f1700000000\x1fFix: a\x1fb\0origin/main\x002\t3\0      4\n\0\
WT\0/r.wt/feat\0l\0feat/x\0bbbb\0def5678\x1f1700000100\x1f\xe6\x97\xa5\xe6\x9c\xac\0\0\x000\n\0\
WT\0/r.wt/det\0d\0\0cccc\0\0\0\0\0\
BR\0main\x1forigin/main\x1fahead 2, behind 3\x1fabc1234\x1f1700000000\x1f/r\x1fFix: a\x1fb\0\
BR\0old\x1forigin/old\x1fgone\x1f1111111\x1f1600000000\x1f\x1f\0\
BR\0local\x1f\x1f\x1f2222222\x1f1500000000\x1f\x1fwip\0\
RB\0refs/remotes/origin/feat/gh\x1f5555555\x1f1700000200\x1fgh \xe3\x81\xae\0\
SH\0aaaa1111\x1f1700000300\x1fWIP on feat/x: def5678 a: b\0\
SH\0bbbb2222\x1f1700000250\x1fOn main: \xe3\x83\xa1\xe3\x83\xa2\0\
SH\0cccc3333\x1f1700000200\x1fWIP on (no branch): 1234567 x\0";
        let RepoStatus::Repo { common_dir, toplevel, worktrees, branches, remote_branches, stashes } =
            parse_status(out).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            stashes[0],
            Stash {
                hash: "aaaa1111".into(),
                time: 1_700_000_300,
                branch: Some("feat/x".into()),
                subject: "WIP on feat/x: def5678 a: b".into(),
            }
        );
        assert_eq!(stashes[1].branch.as_deref(), Some("main"));
        assert_eq!(stashes[1].subject, "On main: メモ");
        assert_eq!(stashes[2].branch, None);
        assert_eq!(
            remote_branches,
            [RemoteBranch {
                name: "origin/feat/gh".into(),
                remote: "origin".into(),
                branch: "feat/gh".into(),
                commit: Some(Commit { hash: "5555555".into(), time: 1_700_000_200, subject: "gh の".into() }),
            }]
        );
        assert_eq!((common_dir.as_str(), toplevel.as_str()), ("/r/.git", "/r"));
        assert_eq!(worktrees.len(), 3);
        let main = &worktrees[0];
        assert!(main.is_main && !main.detached);
        assert_eq!(main.branch.as_deref(), Some("main"));
        assert_eq!(
            main.commit,
            Some(Commit { hash: "abc1234".into(), time: 1_700_000_000, subject: "Fix: a\x1fb".into() })
        );
        assert_eq!(main.upstream, Some(Upstream { name: "origin/main".into(), ahead: 2, behind: 3 }));
        assert_eq!(main.dirty, 4);
        assert!(!worktrees[1].is_main && worktrees[1].locked);
        assert_eq!(worktrees[1].commit.as_ref().unwrap().subject, "日本");
        assert_eq!((worktrees[1].upstream.as_ref(), worktrees[1].dirty), (None, 0));
        assert!(worktrees[2].detached);
        assert_eq!((worktrees[2].branch.as_ref(), worktrees[2].commit.as_ref()), (None, None));

        assert_eq!(branches.len(), 3);
        assert_eq!(branches[0].name, "main");
        assert_eq!(branches[0].upstream, Some(Upstream { name: "origin/main".into(), ahead: 2, behind: 3 }));
        assert_eq!(branches[0].worktree.as_deref(), Some("/r"));
        assert_eq!(branches[0].commit.as_ref().unwrap().subject, "Fix: a\x1fb");
        assert!(branches[1].upstream_gone && branches[1].upstream.is_none());
        assert_eq!(branches[1].worktree, None);
        assert_eq!(branches[2].upstream, None);
        assert_eq!(branches[2].commit.as_ref().unwrap().subject, "wip");
    }

    #[test]
    fn 操作の引数() {
        let args = op_args(None, "/r", &GitOp::Pull).unwrap();
        assert_eq!(&args[args.len() - 4..], ["-C", "/r", "pull", "--ff-only"]);
        let args = op_args(None, "/r", &GitOp::ResetToUpstream).unwrap();
        assert_eq!(&args[args.len() - 3..], ["reset", "--hard", "@{upstream}"]);
        let args = op_args(None, "/r", &GitOp::Switch { branch: "feat/x".into() }).unwrap();
        assert_eq!(&args[args.len() - 2..], ["switch", "feat/x"]);
        let args = op_args(None, "/r", &GitOp::Track { remote_branch: "origin/feat/x".into() }).unwrap();
        assert_eq!(&args[args.len() - 3..], ["switch", "--track", "origin/feat/x"]);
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
    fn git_でないフォルダ() {
        assert_eq!(parse_status(b"NOGIT\0").unwrap(), RepoStatus::NotGit);
        assert_eq!(parse_status(b"NODIR\0").unwrap(), RepoStatus::NoDir);
        assert!(parse_status(b"").is_err());
        assert!(parse_status(b"REPO\0/r/.git").is_err());
    }

    // --- ここから下は、実際の git でスクリプトを動かすテスト ---

    /// テスト用の作業場所。利用者の git の設定（署名など）を読まないようにする
    struct Sandbox(PathBuf);

    impl Sandbox {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("meguri-test-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn git(&self, cwd: &str, args: &[&str]) -> String {
            let out = Command::new("git")
                .args(args)
                .current_dir(self.0.join(cwd))
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_AUTHOR_NAME", "t")
                .env("GIT_AUTHOR_EMAIL", "t@example.invalid")
                .env("GIT_COMMITTER_NAME", "t")
                .env("GIT_COMMITTER_EMAIL", "t@example.invalid")
                .output()
                .unwrap();
            assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8_lossy(&out.stdout).into_owned()
        }

        fn path(&self, p: &str) -> String {
            self.0.join(p).to_string_lossy().into_owned()
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// `wsl.exe` に渡す引数のうち `-e` 以降を、この環境でそのまま動かす
    fn run_like_wsl(args: &[String], stdin: &str, cwd: &Path) -> std::process::Output {
        use std::io::Write;
        let i = args.iter().position(|a| a == "-e").unwrap();
        let mut child = Command::new(&args[i + 1])
            .args(&args[i + 2..])
            .current_dir(cwd)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(stdin.as_bytes()).unwrap();
        child.wait_with_output().unwrap()
    }

    #[test]
    fn スクリプトで_worktree_と上流との差を取る() {
        let sb = Sandbox::new("status");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "最初のコミット"]);
        sb.git(".", &["init", "-q", "--bare", "-b", "main", "origin.git"]);
        sb.git("repo", &["remote", "add", "origin", &sb.path("origin.git")]);
        sb.git("repo", &["push", "-q", "-u", "origin", "main"]);
        // ほかの場所から origin に 2 コミット足す → main は 2 つ遅れる
        sb.git(".", &["clone", "-q", &sb.path("origin.git"), "other"]);
        sb.git("other", &["commit", "-q", "--allow-empty", "-m", "a"]);
        sb.git("other", &["commit", "-q", "--allow-empty", "-m", "b"]);
        sb.git("other", &["push", "-q"]);
        // 手元で 1 コミット進める → 1 つ先行
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "手元の変更"]);
        sb.git("repo", &["worktree", "add", "-q", "-b", "feat/x", &sb.path("wt 空白/feat")]);
        sb.git("repo", &["worktree", "add", "-q", "--detach", &sb.path("det"), "HEAD~1"]);
        sb.git("repo", &["branch", "topic", "HEAD~1"]);
        std::fs::write(sb.0.join("repo/未追跡.txt"), "x").unwrap();

        // fetch（上流との差は fetch の後に変わる）
        let out = run_like_wsl(&fetch_args(None, &sb.path("repo")).unwrap(), "", &sb.0);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));

        // worktree の中から調べても、全 worktree が返る
        let out = run_like_wsl(&status_args(None, &sb.path("wt 空白/feat")).unwrap(), STATUS_SCRIPT, &sb.0);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let RepoStatus::Repo { common_dir, toplevel, worktrees, branches, .. } = parse_status(&out.stdout).unwrap()
        else {
            panic!("{:?}", String::from_utf8_lossy(&out.stdout))
        };
        assert_eq!(common_dir, sb.path("repo/.git"));
        assert_eq!(toplevel, sb.path("wt 空白/feat"));
        // メインが先頭、ほかは git がパスの順に並べる
        let paths: Vec<_> = worktrees.iter().map(|w| w.path.as_str()).collect();
        assert_eq!(paths, [sb.path("repo"), sb.path("det"), sb.path("wt 空白/feat")]);

        let main = &worktrees[0];
        assert!(main.is_main);
        assert_eq!(main.branch.as_deref(), Some("main"));
        assert_eq!(main.commit.as_ref().unwrap().subject, "手元の変更");
        assert_eq!(main.upstream, Some(Upstream { name: "origin/main".into(), ahead: 1, behind: 2 }));
        assert_eq!(main.dirty, 1);

        assert!(worktrees[1].detached && worktrees[1].branch.is_none());
        assert_eq!(worktrees[1].commit.as_ref().unwrap().subject, "最初のコミット");

        assert_eq!(worktrees[2].branch.as_deref(), Some("feat/x"));
        assert_eq!((worktrees[2].upstream.as_ref(), worktrees[2].dirty), (None, 0));

        // ブランチ: 使っている worktree と上流との差
        let find = |name: &str| branches.iter().find(|b| b.name == name).unwrap_or_else(|| panic!("{name}"));
        assert_eq!(branches.len(), 3);
        assert_eq!(find("main").worktree.as_deref(), Some(sb.path("repo").as_str()));
        assert_eq!(find("main").upstream, Some(Upstream { name: "origin/main".into(), ahead: 1, behind: 2 }));
        assert_eq!(find("feat/x").worktree.as_deref(), Some(sb.path("wt 空白/feat").as_str()));
        assert_eq!((find("topic").worktree.as_ref(), find("topic").upstream.as_ref()), (None, None));
    }

    fn status_of(sb: &Sandbox, path: &str) -> (Vec<Worktree>, Vec<Branch>, Vec<RemoteBranch>) {
        let out = run_like_wsl(&status_args(None, &sb.path(path)).unwrap(), STATUS_SCRIPT, &sb.0);
        let RepoStatus::Repo { worktrees, branches, remote_branches, .. } = parse_status(&out.stdout).unwrap() else {
            panic!()
        };
        (worktrees, branches, remote_branches)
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
        let run = |op: GitOp| run_like_wsl(&op_args(None, &sb.path("repo"), &op).unwrap(), "", &sb.0);
        let fetch = || run_like_wsl(&fetch_args(None, &sb.path("repo")).unwrap(), "", &sb.0);

        // fetch していないブランチには切り替えられない → fetch してから切り替えると追跡ブランチができる
        assert!(!run(GitOp::Switch { branch: "from-github".into() }).status.success());
        assert!(fetch().status.success());
        // リモートのブランチの一覧に出る（origin/HEAD のような別名は出ない）
        let remotes: Vec<String> = status_of(&sb, "repo").2.into_iter().map(|b| b.name).collect();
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

        // リセット: 手元のコミットと変更は消え、未追跡のファイルは残る
        let out = run(GitOp::ResetToUpstream);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let wt = status_of(&sb, "repo").0.remove(0);
        assert_eq!((wt.upstream.as_ref().map(|u| (u.ahead, u.behind)), wt.dirty), (Some((0, 0)), 1));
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
    fn スクリプトで_git_でないフォルダとないフォルダを見分ける() {
        let sb = Sandbox::new("plain");
        let out = run_like_wsl(&status_args(None, &sb.path("")).unwrap(), STATUS_SCRIPT, &sb.0);
        assert_eq!(parse_status(&out.stdout).unwrap(), RepoStatus::NotGit);
        let out = run_like_wsl(&status_args(None, &sb.path("ない")).unwrap(), STATUS_SCRIPT, &sb.0);
        assert_eq!(parse_status(&out.stdout).unwrap(), RepoStatus::NoDir);
    }
}
