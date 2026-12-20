//! worktree・ブランチ・状態を 1 回の `wsl.exe` でまとめて取り、その出力を読む。

use crate::wsl::{self, WslError};
use serde::Serialize;

/// WSL 側で `bash -s` の標準入力に渡すスクリプト。引数 $1 は調べるフォルダ（`~` も可）。
///
/// Windows のコマンドライン経由で複数行の引数を渡すと引用符や改行の扱いが崩れうるので、標準入力で渡す。
/// 途中で動かすコマンドが標準入力を読んでも残りが壊れないよう、全体を関数にして読み終えてから実行する。
/// 定期的に動かすので、`GIT_OPTIONAL_LOCKS=0` で index のロックを取らない（ターミナルで動いている
/// エージェントの git 操作とぶつからないように）。
///
/// 出力は NUL 区切りのフィールドの並び:
/// - `NODIR` / `NOGIT`
/// - `NOGITCMD` ディストリビューションの種類（`/etc/os-release` の `ID` と `ID_LIKE` を空白でつないだもの）,
///   ユーザー ID（root なら git を入れるコマンドに sudo を付けない。`wsl --import` したものは root で動き、sudo がないことが多い）。
///   アプリが git を動かすのと同じ環境（`wsl.exe -e`。ログインシェルではない）に git がない。git の管理外の
///   フォルダ（`NOGIT`）と見分けるため、git を動かす前に調べる
/// - `REPO` 共通の .git ディレクトリ, 指定フォルダの作業ツリーのルート, ディストリビューション名（`WSL_DISTRO_NAME`。
///   分からなければ空）
/// - worktree ごとに `WT` パス, フラグ（d=detached b=bare p=prunable l=locked）, ブランチ, HEAD,
///   直前のコミット（`短いハッシュ \x1f 日時 \x1f 件名`）, 上流, `ahead\tbehind`, 上流のコミット（40 桁）,
///   未コミットの変更の数（untracked はファイルごとに数える。変更の一覧と同じ数になるように）
/// - ローカルブランチごとに `BR` `名前 \x1f 上流 \x1f 差（ahead 1, behind 2 / gone）\x1f 上流の remote（手元のブランチなら
///   `.`）\x1f 短いハッシュ \x1f 日時
///   \x1f 使っている worktree \x1f 件名`（新しいコミットの順）
/// - 既定のブランチ（`origin/HEAD`、なければ `origin/main`・`origin/master`・`main`・`master` のうち、コミットを指す最初の
///   もの）にマージ済みの
///   ローカルブランチごとに `MG` 名前（既定のブランチと同じコミットを指すものと、作ってから動かしていない（reflog が
///   作ったときの 1 行だけの）ものは除く。作った後に fetch で既定のブランチが進むと、作ったばかりでもマージ済みに
///   見えるため。reflog を残していなければ除かない）
/// - 既定のブランチがあれば `DB` 参照の名前（`refs/remotes/origin/main` など）
/// - リモートのブランチごとに `RB` `refs/remotes/<remote>/<名前> \x1f 短いハッシュ \x1f 日時 \x1f 件名`
///   （新しいコミットの順。`origin/HEAD` のような別名は除く）
/// - `git worktree list` が失敗したら、worktree の後に `WTFAIL`（状態の取得の失敗にする）
/// - stash ごとに `SH` `ハッシュ \x1f 日時 \x1f 説明（WIP on <ブランチ>: …）`（新しい順。worktree で共有）
pub const STATUS_SCRIPT: &str = concat!(
    super::git_guard!(),
    r#"
meguri_status() {
p=$1
[ "$p" = "~" ] && p=$HOME
cd -- "$p" 2>/dev/null || { printf 'NODIR\0'; exit 0; }
if ! command -v git >/dev/null 2>&1; then
  printf 'NOGITCMD\0%s\0%s\0' "$( . /etc/os-release 2>/dev/null; printf '%s %s' "$ID" "$ID_LIKE")" "$EUID"
  exit 0
fi
common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || { printf 'NOGIT\0'; exit 0; }
top=$(git rev-parse --show-toplevel 2>/dev/null)
printf 'REPO\0%s\0%s\0%s\0' "$common" "$top" "${WSL_DISTRO_NAME:-}"
wt= flags= branch= head=
# 一覧のコマンドの終わり方を後で確かめるので、始めた直後に PID を取っておく（途中の処理が $! を上書きする）
exec {wtfd}< <(git worktree list --porcelain -z)
wtpid=$!
emit() {
  [ -n "$wt" ] || return 0
  local log= up= counts= uphash= dirty=
  if [[ $flags != *[bp]* ]]; then
    meguri_disable_local_filters "$wt"
    [ "$MEGURI_FILTERS_OFF" = 1 ] && flags+=f
    log=$(git -C "$wt" log -1 --format='%h%x1f%ct%x1f%s' 2>/dev/null)
    up=$(git -C "$wt" rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null)
    if [ -n "$up" ]; then
      counts=$(git -C "$wt" rev-list --left-right --count 'HEAD...@{upstream}' 2>/dev/null)
      uphash=$(git -C "$wt" rev-parse --verify --quiet '@{upstream}' 2>/dev/null)
    fi
    dirty=$(git -C "$wt" status --porcelain --ignore-submodules=dirty --untracked-files=all 2>/dev/null | wc -l)
  fi
  printf 'WT\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0' "$wt" "$flags" "$branch" "$head" "$log" "$up" "$counts" "$uphash" "$dirty"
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
done <&"$wtfd"
emit
exec {wtfd}<&-
# 一覧を取れなかったら、欠けた一覧と読まれないよう止める（worktree のメモを消してしまわないように）
wait "$wtpid" || { printf 'WTFAIL\0'; exit 0; }
git for-each-ref --sort=-committerdate refs/heads \
  --format='%(refname)%1f%(upstream:short)%1f%(upstream:track,nobracket)%1f%(upstream:remotename)%1f%(objectname:short)%1f%(committerdate:unix)%1f%(worktreepath)%1f%(subject)' \
  | while IFS= read -r l; do printf 'BR\0%s\0' "${l#refs/heads/}"; done
mtip=
for c in "$(git symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null)" refs/remotes/origin/main refs/remotes/origin/master refs/heads/main refs/heads/master; do
  [ -n "$c" ] && mtip=$(git rev-parse --verify --quiet "$c^{commit}") && break
  mtip=
done
if [ -n "$mtip" ]; then
  printf 'DB\0%s\0' "$c"
  git for-each-ref --merged="$mtip" --format='%(objectname)%1f%(refname)' refs/heads \
    | while IFS= read -r l; do
        [ "${l%%$'\x1f'*}" = "$mtip" ] && continue
        r=${l#*$'\x1f'}
        # reflog の行を 2 行まで読む（ブランチごとにプロセスを起こさない）
        log=() && { mapfile -n 2 -t log < "$common/logs/$r"; } 2>/dev/null && [ "${#log[@]}" = 1 ] && continue
        printf 'MG\0%s\0' "${r#refs/heads/}"
      done
fi
git for-each-ref --sort=-committerdate refs/remotes \
  --format='%(symref)%1f%(refname)%1f%(objectname:short)%1f%(committerdate:unix)%1f%(subject)' \
  | while IFS= read -r l; do [ "${l%%$'\x1f'*}" = "" ] && printf 'RB\0%s\0' "${l#*$'\x1f'}"; done
git stash list --format='%H%x1f%ct%x1f%gs' 2>/dev/null | while IFS= read -r l; do printf 'SH\0%s\0' "$l"; done
}
meguri_status "$@"
"#
);

/// [`STATUS_SCRIPT`] を動かす `wsl.exe` の引数。スクリプトは標準入力に渡す
pub fn status_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, WslError> {
    wsl::exec_args(distro, &["bash", "-s", "--", path])
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RepoStatus {
    /// フォルダがない
    NoDir,
    /// git の管理下にない（フォルダ 1 つとして扱う）
    NotGit,
    /// WSL 側に git がない（git の管理下かは分からない。フォルダ 1 つとして扱い、git の機能は使わない）
    GitMissing {
        /// git を入れるコマンド（ディストリビューションの種類から決める）。分からなければ None
        install: Option<String>,
    },
    Repo {
        /// 共通の .git ディレクトリ。同じリポジトリかどうかの判定に使う
        common_dir: String,
        /// 指定したフォルダの作業ツリーのルート
        toplevel: String,
        /// 状態を取ったディストリビューションの名前（既定のものを名前で指さずに開いたときも、実際に使ったもの）。
        /// 分からなければ空
        distro: String,
        worktrees: Vec<Worktree>,
        /// ローカルブランチ（新しいコミットの順）
        branches: Vec<Branch>,
        /// リモートのブランチ（新しいコミットの順）
        remote_branches: Vec<RemoteBranch>,
        /// 既定のブランチ（`origin/HEAD` の指す先、なければ `origin/main`・`origin/master`・`main`・`master` のうち
        /// コミットを指す最初のもの）の完全な ref 名（`refs/remotes/origin/main`・`refs/heads/main`。同じ名前の tag や
        /// 手元の branch と取り違えないように）。なければ null
        default_branch: Option<String>,
        /// stash（新しい順。すべての worktree で共有している）
        stashes: Vec<Stash>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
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
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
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
    /// リポジトリの設定の filter を止めて調べた（filter を通すファイルは、中身が同じでも変更ありと出ることがある）
    pub filters_off: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Branch {
    pub name: String,
    pub upstream: Option<Upstream>,
    /// 上流のブランチが消えている
    pub upstream_gone: bool,
    pub commit: Option<Commit>,
    /// このブランチを使っている worktree のパス
    pub worktree: Option<String>,
    /// 既定のブランチにマージ済み（既定のブランチと同じコミットを指すものは含めない）
    pub merged: bool,
    /// 上流にしていた remote のブランチが消えた（上流が手元のブランチのときは含めない）
    pub remote_gone: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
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
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Commit {
    pub hash: String,
    /// UNIX 時刻（コミット日時）
    pub time: i64,
    pub subject: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Upstream {
    /// 例: origin/main
    pub name: String,
    pub ahead: u32,
    pub behind: u32,
    /// 上流のコミット（40 桁）。worktree の上流だけで、ブランチの一覧では None。
    /// reset は名前でなくこのコミットに合わせる（確認している間に fetch で上流が進んでも、確認した所に合わせる）
    pub hash: Option<String>,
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
    let mut fields = stdout.split(|&b| b == 0);
    match fields.next() {
        Some(b"NODIR") => return Ok(RepoStatus::NoDir),
        Some(b"NOGIT") => return Ok(RepoStatus::NotGit),
        Some(b"NOGITCMD") => {
            let os = String::from_utf8_lossy(fields.next().unwrap_or_default());
            let root = fields.next() == Some(b"0");
            return Ok(RepoStatus::GitMissing { install: install_command(&os, root) });
        }
        Some(b"REPO") => {}
        _ => return Err(ParseError("先頭のフィールドが正しくありません".into())),
    }
    let common_dir = git_path(required(&mut fields, "共通の .git")?, "共通の .git", false)?;
    let toplevel = git_path(required(&mut fields, "作業ツリーのルート")?, "作業ツリーのルート", true)?;
    let distro = take(&mut fields, "ディストリビューション")?;

    let mut worktrees = Vec::new();
    let mut branches = Vec::new();
    let mut remote_branches = Vec::new();
    let mut default_branch = None;
    let mut stashes = Vec::new();
    let mut seen_worktrees = 0;
    loop {
        match fields.next() {
            Some(b"WT") => {
                let path = git_path(required(&mut fields, "パス")?, "パス", false);
                let flags = take(&mut fields, "フラグ")?;
                let branch = required(&mut fields, "ブランチ")?;
                let head = take(&mut fields, "HEAD")?;
                let log = take(&mut fields, "コミット")?;
                let upstream = take(&mut fields, "上流")?;
                let counts = take(&mut fields, "差")?;
                let upstream_hash = take(&mut fields, "上流のコミット")?;
                let dirty = take(&mut fields, "変更の数")?;
                let is_main = seen_worktrees == 0 && !flags.contains('b');
                seen_worktrees += 1;
                // アプリで扱えないパスの worktree だけを除き、ほかの worktree・branch・stash は出す
                let Ok(path) = path else { continue };
                worktrees.push(Worktree {
                    is_main,
                    detached: flags.contains('d'),
                    bare: flags.contains('b'),
                    prunable: flags.contains('p'),
                    locked: flags.contains('l'),
                    branch: std::str::from_utf8(branch).ok().and_then(|s| non_empty(s.into())),
                    head: non_empty(head),
                    commit: parse_commit(&log),
                    upstream: parse_upstream(upstream, &counts, upstream_hash),
                    dirty: dirty.trim().parse().unwrap_or(0),
                    filters_off: flags.contains('f'),
                    path,
                });
            }
            Some(b"BR") => {
                let row = required(&mut fields, "ブランチ")?;
                if valid_record_fields(row, 7) {
                    let mut branch = parse_branch(&String::from_utf8_lossy(row))?;
                    // 形式を読めない worktree へ誤って切り替えない
                    branch.worktree = branch.worktree.filter(|p| worktrees.iter().any(|w| &w.path == p));
                    branches.push(branch);
                }
            }
            Some(b"RB") => {
                let row = required(&mut fields, "リモートのブランチ")?;
                if valid_record_fields(row, 3) {
                    remote_branches.push(parse_remote_branch(&String::from_utf8_lossy(row))?);
                }
            }
            Some(b"DB") => {
                // UTF-8 として読めないもの・制御文字や行・段落の区切りを含むものは使わない（依頼文の起動コマンドで
                // 空白にされ、別の名前が届くため）
                let name = std::str::from_utf8(required(&mut fields, "既定のブランチ")?)
                    .ok()
                    .filter(|n| !n.chars().any(|c| c.is_control() || c == '\u{2028}' || c == '\u{2029}'))
                    .unwrap_or_default();
                default_branch = Some(name)
                    .filter(|n| {
                        n.strip_prefix("refs/remotes/")
                            .or_else(|| n.strip_prefix("refs/heads/"))
                            .is_some_and(|r| !r.is_empty())
                    })
                    .map(str::to_string);
            }
            Some(b"MG") => {
                let name = take(&mut fields, "マージ済みのブランチ")?;
                if let Some(b) = branches.iter_mut().find(|b| b.name == name) {
                    b.merged = true;
                }
            }
            Some(b"SH") => stashes.extend(parse_stash(&take(&mut fields, "stash")?)),
            Some(b"WTFAIL") => return Err(ParseError("git worktree list が失敗しました".into())),
            None | Some(b"") => break,
            Some(_) => return Err(ParseError("状態のフィールドの種類が分かりません".into())),
        }
    }
    Ok(RepoStatus::Repo { common_dir, toplevel, distro, worktrees, branches, remote_branches, default_branch, stashes })
}

/// git を入れるコマンド。`os` は `/etc/os-release` の `ID` と `ID_LIKE` を空白でつないだもの（`ubuntu debian` など）。
/// 先に書いたもの（`ID`）から順に、知っている種類を探す。root なら sudo を付けない
fn install_command(os: &str, root: bool) -> Option<String> {
    os.split_whitespace().find_map(|id| {
        let command = match id {
            "debian" | "ubuntu" => "sudo apt install git",
            "fedora" | "rhel" | "centos" | "rocky" | "almalinux" | "amzn" | "ol" => "sudo dnf install git",
            "arch" | "archlinux" | "manjaro" => "sudo pacman -S git",
            "opensuse" | "suse" | "sles" | "opensuse-leap" | "opensuse-tumbleweed" => "sudo zypper install git",
            "alpine" => "sudo apk add git",
            _ => return None,
        };
        Some(if root { command.trim_start_matches("sudo ") } else { command }.to_owned())
    })
}

fn required<'a>(fields: &mut impl Iterator<Item = &'a [u8]>, name: &str) -> Result<&'a [u8], ParseError> {
    fields.next().ok_or_else(|| ParseError(format!("{name} がない")))
}

fn take<'a>(fields: &mut impl Iterator<Item = &'a [u8]>, name: &str) -> Result<String, ParseError> {
    Ok(String::from_utf8_lossy(required(fields, name)?).into_owned())
}

fn git_path(bytes: &[u8], name: &str, allow_empty: bool) -> Result<String, ParseError> {
    std::str::from_utf8(bytes)
        .ok()
        .filter(|p| {
            (allow_empty && p.is_empty()) || (p.starts_with('/') && !p.chars().any(|c| c.is_control() || c == '\\'))
        })
        .map(str::to_owned)
        .ok_or_else(|| ParseError(format!("{name} を安全に扱えません")))
}

/// 件名は表示のために置き換えられる。操作に使う名前は元の文字列を保てるものだけを扱う
fn valid_record_fields(row: &[u8], count: usize) -> bool {
    row.split(|&b| b == 0x1f).take(count).all(|f| std::str::from_utf8(f).is_ok())
}

fn non_empty(s: String) -> Option<String> {
    (!s.is_empty()).then_some(s)
}

fn parse_commit(log: &str) -> Option<Commit> {
    let mut parts = log.trim_end_matches('\n').splitn(3, '\x1f');
    commit(parts.next()?, parts.next()?, parts.next().unwrap_or(""))
}

/// ハッシュがない・日時が読めないときは None
fn commit(hash: &str, time: &str, subject: &str) -> Option<Commit> {
    let time = time.parse().ok().filter(|_| !hash.is_empty())?;
    Some(Commit { hash: hash.into(), time, subject: subject.into() })
}

fn parse_upstream(name: String, counts: &str, hash: String) -> Option<Upstream> {
    if name.is_empty() {
        return None;
    }
    let mut nums = counts.split_whitespace().map(|n| n.parse::<u32>().unwrap_or(0));
    let ahead = nums.next().unwrap_or(0);
    let behind = nums.next().unwrap_or(0);
    Some(Upstream { name, ahead, behind, hash: non_empty(hash) })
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
        commit: commit(hash, time, subject),
    })
}

/// `名前 \x1f 上流 \x1f 差 \x1f ハッシュ \x1f 日時 \x1f worktree \x1f 件名`
fn parse_branch(line: &str) -> Result<Branch, ParseError> {
    let parts: Vec<&str> = line.splitn(8, '\x1f').collect();
    let [name, upstream, track, remote, hash, time, worktree, subject] = parts[..] else {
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
        upstream: (!upstream.is_empty() && !gone).then(|| Upstream {
            name: upstream.into(),
            ahead,
            behind,
            hash: None,
        }),
        upstream_gone: gone,
        commit: commit(hash, time, subject),
        worktree: non_empty(worktree.into()),
        merged: false,
        // 上流が手元のブランチ（remote が .）なら、remote で消えたのではない
        remote_gone: gone && !remote.is_empty() && remote != ".",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::fetch_args;
    use crate::git::testutil::{Sandbox, run_like_wsl};
    use std::process::Command;

    #[test]
    fn 出力を読む() {
        let out = b"REPO\0/r/.git\0/r\0Ubuntu\0\
WT\0/r\0\0main\0aaaa\0abc1234\x1f1700000000\x1fFix: a\x1fb\0origin/main\x002\t3\0aaaabbbb\0      4\n\0\
WT\0/r.wt/feat\0l\0feat/x\0bbbb\0def5678\x1f1700000100\x1f\xe6\x97\xa5\xe6\x9c\xac\0\0\0\x000\n\0\
WT\0/r.wt/det\0d\0\0cccc\0\0\0\0\0\0\
BR\0main\x1forigin/main\x1fahead 2, behind 3\x1forigin\x1fabc1234\x1f1700000000\x1f/r\x1fFix: a\x1fb\0\
BR\0old\x1forigin/old\x1fgone\x1forigin\x1f1111111\x1f1600000000\x1f\x1f\0\
BR\0local\x1f\x1f\x1f\x1f2222222\x1f1500000000\x1f\x1fwip\0\
DB\0refs/remotes/origin/main\0\
RB\0refs/remotes/origin/feat/gh\x1f5555555\x1f1700000200\x1fgh \xe3\x81\xae\0\
SH\0aaaa1111\x1f1700000300\x1fWIP on feat/x: def5678 a: b\0\
SH\0bbbb2222\x1f1700000250\x1fOn main: \xe3\x83\xa1\xe3\x83\xa2\0\
SH\0cccc3333\x1f1700000200\x1fWIP on (no branch): 1234567 x\0";
        let RepoStatus::Repo {
            common_dir,
            toplevel,
            distro,
            worktrees,
            branches,
            remote_branches,
            default_branch,
            stashes,
        } = parse_status(out).unwrap()
        else {
            panic!()
        };
        assert_eq!(default_branch.as_deref(), Some("refs/remotes/origin/main"));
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
        assert_eq!((common_dir.as_str(), toplevel.as_str(), distro.as_str()), ("/r/.git", "/r", "Ubuntu"));
        assert_eq!(worktrees.len(), 3);
        let main = &worktrees[0];
        assert!(main.is_main && !main.detached);
        assert_eq!(main.branch.as_deref(), Some("main"));
        assert_eq!(
            main.commit,
            Some(Commit { hash: "abc1234".into(), time: 1_700_000_000, subject: "Fix: a\x1fb".into() })
        );
        assert_eq!(
            main.upstream,
            Some(Upstream { name: "origin/main".into(), ahead: 2, behind: 3, hash: Some("aaaabbbb".into()) })
        );
        assert_eq!(main.dirty, 4);
        assert!(!worktrees[1].is_main && worktrees[1].locked);
        assert_eq!(worktrees[1].commit.as_ref().unwrap().subject, "日本");
        assert_eq!((worktrees[1].upstream.as_ref(), worktrees[1].dirty), (None, 0));
        assert!(worktrees[2].detached);
        assert_eq!((worktrees[2].branch.as_ref(), worktrees[2].commit.as_ref()), (None, None));

        assert_eq!(branches.len(), 3);
        assert_eq!(branches[0].name, "main");
        assert_eq!(
            branches[0].upstream,
            Some(Upstream { name: "origin/main".into(), ahead: 2, behind: 3, hash: None })
        );
        assert_eq!(branches[0].worktree.as_deref(), Some("/r"));
        assert_eq!(branches[0].commit.as_ref().unwrap().subject, "Fix: a\x1fb");
        assert!(branches[1].upstream_gone && branches[1].upstream.is_none());
        assert_eq!(branches[1].worktree, None);
        assert_eq!(branches[2].upstream, None);
        assert_eq!(branches[2].commit.as_ref().unwrap().subject, "wip");
    }

    #[test]
    fn worktree_の一覧を取れなければ失敗にする() {
        let out = b"REPO\0/r/.git\0/r\0Ubuntu\0WTFAIL\0";
        assert!(parse_status(out).is_err());
    }

    #[test]
    fn スクリプトは_worktree_の一覧が途中で失敗したら失敗にする() {
        let sb = Sandbox::new("wtfail");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "a"]);
        // worktree の一覧だけ、1 件出してから失敗する git
        let real =
            String::from_utf8(Command::new("bash").args(["-c", "command -v git"]).output().unwrap().stdout).unwrap();
        let bin = sb.0.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let shim = format!(
            "#!/bin/bash\nif [ \"$1\" = worktree ] && [ \"$2\" = list ]; then printf 'worktree %s\\0HEAD 0\\0branch refs/heads/main\\0\\0' \"$PWD\"; exit 128; fi\nexec {} \"$@\"\n",
            real.trim()
        );
        std::fs::write(bin.join("git"), shim).unwrap();
        Command::new("chmod").args(["+x", &bin.join("git").to_string_lossy()]).status().unwrap();
        let path = format!("{}:{}", bin.display(), std::env::var("PATH").unwrap_or_default());
        let args = status_args(None, &sb.path("repo")).unwrap();
        let i = args.iter().position(|a| a == "-e").unwrap();
        let mut child = Command::new(&args[i + 1])
            .args(&args[i + 2..])
            .env("PATH", path)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        use std::io::Write;
        child.stdin.take().unwrap().write_all(STATUS_SCRIPT.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        assert!(parse_status(&out.stdout).is_err(), "{:?}", String::from_utf8_lossy(&out.stdout));
    }

    #[test]
    fn 既定のブランチの参照先が消えていても判定し_同じ名前の_tag_や手元の上流で取り違えない() {
        let sb = Sandbox::new("merged");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "a"]);
        // 作業してマージしたブランチ（作業していないブランチは、作ったばかりのものと見分けられないので除かれる）
        let merge_work = |name: &str| {
            sb.git("repo", &["checkout", "-q", "-b", name]);
            sb.git("repo", &["commit", "-q", "--allow-empty", "-m", name]);
            sb.git("repo", &["checkout", "-q", "main"]);
            sb.git("repo", &["merge", "-q", "--no-ff", "-m", "merge", name]);
        };
        merge_work("topic");
        // topic と同じ名前の tag
        sb.git("repo", &["tag", "topic", "HEAD"]);
        // origin/HEAD が消えたブランチを指す
        sb.git("repo", &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone"]);
        // 手元のブランチを上流にして、その上流を消す
        sb.git("repo", &["branch", "local-up"]);
        merge_work("follower");
        sb.git("repo", &["commit", "-q", "--allow-empty", "-m", "b"]);
        sb.git("repo", &["branch", "--set-upstream-to=local-up", "follower"]);
        sb.git("repo", &["branch", "-D", "local-up"]);
        // remote のブランチを上流にして、remote で消す
        sb.git(".", &["init", "-q", "--bare", "-b", "main", "origin.git"]);
        sb.git("repo", &["remote", "add", "origin", &sb.path("origin.git")]);
        sb.git("repo", &["push", "-q", "origin", "follower:pushed"]);
        sb.git("repo", &["fetch", "-q", "origin"]);
        sb.git("repo", &["branch", "pushed", "HEAD~1"]);
        sb.git("repo", &["branch", "--set-upstream-to=origin/pushed", "pushed"]);
        sb.git("repo", &["push", "-q", "origin", "--delete", "pushed"]);
        sb.git("repo", &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone"]);
        let out = run_like_wsl(&status_args(None, &sb.path("repo")).unwrap(), STATUS_SCRIPT, &sb.0);
        let RepoStatus::Repo { branches, default_branch, .. } = parse_status(&out.stdout).unwrap() else { panic!() };
        let find = |n: &str| branches.iter().find(|b| b.name == n).unwrap_or_else(|| panic!("{n}: {branches:?}"));
        assert!(find("topic").merged);
        assert!(find("follower").merged);
        assert!(find("follower").upstream_gone);
        assert!(!find("follower").remote_gone);
        assert!(find("pushed").remote_gone);
        // origin/HEAD が消えたブランチを指していれば、次の候補（origin/main がないので main）
        assert_eq!(default_branch.as_deref(), Some("refs/heads/main"));
    }

    #[test]
    fn 作ってから動かしていないブランチは_既定のブランチが進んでもマージ済みとしない() {
        let sb = Sandbox::new("fresh");
        // 共通の .git のパスに空白を含め、/ を含む branch 名で、linked worktree から調べる（reflog のパスの組み立て）
        let repo = "repo 空白";
        std::fs::create_dir_all(sb.0.join(repo)).unwrap();
        sb.git(repo, &["init", "-q", "-b", "main"]);
        sb.git(repo, &["commit", "-q", "--allow-empty", "-m", "a"]);
        sb.git(repo, &["branch", "feat/fresh"]);
        sb.git(repo, &["branch", "nolog"]);
        sb.git(repo, &["branch", "feat/moved"]);
        sb.git(repo, &["commit", "-q", "--allow-empty", "-m", "b"]);
        sb.git(repo, &["branch", "-f", "feat/moved", "HEAD"]);
        sb.git(repo, &["commit", "-q", "--allow-empty", "-m", "c"]);
        sb.git(repo, &["worktree", "add", "-q", "--detach", &sb.path("wt 空白"), "HEAD"]);
        // 既定のブランチと同じ名前の tag があっても、完全な ref 名で返す（作成元で取り違えないように）
        sb.git(repo, &["tag", "main", "HEAD~2"]);
        // reflog を残していないブランチは、動かしたかが分からないので除かない
        std::fs::remove_file(sb.0.join(repo).join(".git/logs/refs/heads/nolog")).unwrap();
        let out = run_like_wsl(&status_args(None, &sb.path("wt 空白")).unwrap(), STATUS_SCRIPT, &sb.0);
        let RepoStatus::Repo { branches, default_branch, .. } = parse_status(&out.stdout).unwrap() else { panic!() };
        let mut merged: Vec<_> = branches.iter().filter(|b| b.merged).map(|b| b.name.as_str()).collect();
        merged.sort_unstable();
        assert_eq!(merged, ["feat/moved", "nolog"]);
        assert_eq!(default_branch.as_deref(), Some("refs/heads/main"));
    }

    #[test]
    fn git_でないフォルダ() {
        assert_eq!(parse_status(b"NOGIT\0").unwrap(), RepoStatus::NotGit);
        assert_eq!(parse_status(b"NODIR\0").unwrap(), RepoStatus::NoDir);
        assert_eq!(
            parse_status(b"NOGITCMD\x00ubuntu debian\x001000\x00").unwrap(),
            RepoStatus::GitMissing { install: Some("sudo apt install git".into()) }
        );
        assert_eq!(parse_status(b"NOGITCMD\x00 \x001000\x00").unwrap(), RepoStatus::GitMissing { install: None });
        assert_eq!(
            parse_status(b"NOGITCMD\x00debian\x000\x00").unwrap(),
            RepoStatus::GitMissing { install: Some("apt install git".into()) }
        );
        assert!(parse_status(b"").is_err());
        assert!(parse_status(b"REPO\0/r/.git").is_err());
    }

    #[test]
    fn 扱えないパスの_worktree_だけを除き_filter_を止めた印を読む() {
        let wt = |path: &[u8], flags: &str| {
            [b"WT\0".as_slice(), path, format!("\0{flags}\0main\0\0\0\0\0\x003\0").as_bytes()].concat()
        };
        let out =
            [b"REPO\0/r/.git\0/r\0\0".as_slice(), &wt(b"/r/bad\xff", ""), &wt(b"/r/a\\b", ""), &wt(b"/r/ok", "f")]
                .concat();
        let RepoStatus::Repo { worktrees, .. } = parse_status(&out).unwrap() else { panic!() };
        assert_eq!(worktrees.len(), 1);
        assert_eq!(worktrees[0].path, "/r/ok");
        // 先頭（メインの作業ツリー）を除いても、ほかを先頭と取り違えない
        assert!(!worktrees[0].is_main);
        assert!(worktrees[0].filters_off);
        assert_eq!(worktrees[0].dirty, 3);
    }

    #[test]
    fn ディストリビューションの種類から_git_を入れるコマンドを決める() {
        assert_eq!(install_command("linuxmint ubuntu debian", false).as_deref(), Some("sudo apt install git"));
        assert_eq!(install_command("rocky rhel centos fedora", false).as_deref(), Some("sudo dnf install git"));
        assert_eq!(
            install_command("opensuse-tumbleweed opensuse suse", false).as_deref(),
            Some("sudo zypper install git")
        );
        assert_eq!(install_command("arch", false).as_deref(), Some("sudo pacman -S git"));
        assert_eq!(install_command("alpine", false).as_deref(), Some("sudo apk add git"));
        assert_eq!(install_command("nixos", false), None);
        assert_eq!(install_command("", false), None);
    }

    #[test]
    fn git_がない環境では_git_の管理外と見分ける() {
        let sb = Sandbox::new("nogitcmd");
        sb.git(".", &["init", "-q"]);
        // bash の組み込みのコマンドだけで調べるので、PATH に何もなくても動く
        let mut child = std::process::Command::new("/bin/bash")
            .args(["-s", "--", &sb.path(".")])
            .env("PATH", sb.path("no-such-dir"))
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        use std::io::Write;
        child.stdin.take().unwrap().write_all(STATUS_SCRIPT.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        assert!(matches!(parse_status(&out.stdout).unwrap(), RepoStatus::GitMissing { .. }));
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
        // 作ってから動かしたブランチ（作ったままのものは、マージ済みとしない）
        sb.git("repo", &["branch", "topic"]);
        sb.git("repo", &["branch", "-f", "topic", "HEAD~1"]);
        std::fs::write(sb.0.join("repo/未追跡.txt"), "x").unwrap();

        // fetch（上流との差は fetch の後に変わる）
        let out = run_like_wsl(&fetch_args(None, &sb.path("repo"), true).unwrap(), "", &sb.0);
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
        let origin_main = sb.git("repo", &["rev-parse", "origin/main"]).trim().to_owned();
        assert_eq!(
            main.upstream,
            Some(Upstream { name: "origin/main".into(), ahead: 1, behind: 2, hash: Some(origin_main) })
        );
        assert_eq!(main.dirty, 1);

        assert!(worktrees[1].detached && worktrees[1].branch.is_none());
        assert_eq!(worktrees[1].commit.as_ref().unwrap().subject, "最初のコミット");

        assert_eq!(worktrees[2].branch.as_deref(), Some("feat/x"));
        assert_eq!((worktrees[2].upstream.as_ref(), worktrees[2].dirty), (None, 0));

        // ブランチ: 使っている worktree と上流との差
        let find = |name: &str| branches.iter().find(|b| b.name == name).unwrap_or_else(|| panic!("{name}"));
        assert_eq!(branches.len(), 3);
        assert_eq!(find("main").worktree.as_deref(), Some(sb.path("repo").as_str()));
        assert_eq!(
            find("main").upstream,
            Some(Upstream { name: "origin/main".into(), ahead: 1, behind: 2, hash: None })
        );
        assert_eq!(find("feat/x").worktree.as_deref(), Some(sb.path("wt 空白/feat").as_str()));
        assert_eq!((find("topic").worktree.as_ref(), find("topic").upstream.as_ref()), (None, None));
        // origin/main（既定のブランチ）に入っている topic だけがマージ済み（main・feat/x は先に進んでいる）
        let merged: Vec<_> = branches.iter().filter(|b| b.merged).map(|b| b.name.as_str()).collect();
        assert_eq!(merged, ["topic"]);
        assert!(branches.iter().all(|b| !b.remote_gone));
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
