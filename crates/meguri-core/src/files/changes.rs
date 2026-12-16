//! worktree の変更（HEAD との差）の一覧と、変更の破棄。

use super::{PathError, check_rel, listed_path};
use crate::error::AppError;
use crate::git;
use crate::wsl::{self, WslError};
use serde::{Deserialize, Serialize};

/// 変更の種類。画面には 1 文字（`git status` の印に近いもの）で渡す
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub enum ChangeKind {
    #[serde(rename = "M")]
    Modified,
    #[serde(rename = "A")]
    Added,
    #[serde(rename = "D")]
    Deleted,
    #[serde(rename = "R")]
    Renamed,
    #[serde(rename = "U")]
    Untracked,
    #[serde(rename = "C")]
    Conflicted,
}

impl ChangeKind {
    /// ログやエラーに出す 1 文字
    pub fn letter(self) -> char {
        match self {
            Self::Modified => 'M',
            Self::Added => 'A',
            Self::Deleted => 'D',
            Self::Renamed => 'R',
            Self::Untracked => 'U',
            Self::Conflicted => 'C',
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Change {
    /// リポジトリのルートからのパス
    pub path: String,
    /// 名前を変えたときの元のパス
    pub orig: Option<String>,
    pub kind: ChangeKind,
    /// index に入れた（git add した）変更があるか
    pub staged: bool,
    /// アプリでは開けない・破棄できない名前（UTF-8 として読めない、`\` や制御文字を含む、入れ子のリポジトリのようなフォルダ）。
    /// path は表示用に書き換えた名前で、一覧に出すだけにする（件数と一覧を合わせるため）
    #[serde(default)]
    pub display_only: bool,
    /// submodule（指すコミットが変わった）。中身はアプリでは見られず、破棄もしない（ターミナルで操作する）
    #[serde(default)]
    pub submodule: bool,
}

/// worktree の変更の一覧を出す `wsl.exe` の引数（HEAD との差。未追跡のファイルは 1 つずつ出す）
pub fn changes_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, WslError> {
    git::background_git_args(distro, path, &STATUS_ARGS)
}

/// 変更の一覧を出す `git status` の引数。submodule かどうかを見分けるため porcelain v2 で出す
const STATUS_ARGS: [&str; 5] = ["status", "--porcelain=v2", "-z", "--ignore-submodules=dirty", "--untracked-files=all"];

/// `git status --porcelain=v2 -z` の出力を読む。
///
/// 1 件は `1 XY sub mH mI mW hH hI パス`（変更）、`2 XY sub mH mI mW hH hI Xscore パス` と次のフィールドの元のパス
/// （名前の変更・コピー）、`u XY sub m1 m2 m3 mW h1 h2 h3 パス`（conflict）、`? パス`（untracked）。XY の `.` は変更なし、
/// sub は submodule なら `S` で始まる。パスは空白を含みうるので、決まった数のフィールドの残りとして読む
pub fn parse_changes(stdout: &[u8]) -> Vec<Change> {
    let mut fields = stdout.split(|&b| b == 0);
    let mut changes = Vec::new();
    while let Some(entry) = fields.next() {
        let Some((&tag, [b' ', rest @ ..])) = entry.split_first() else { continue };
        let count = match tag {
            b'1' => 8,
            b'2' => 9,
            b'u' => 10,
            b'?' => 1,
            // ignore（`!`）や見出し（`#`）は出さない
            _ => continue,
        };
        // 名前の変更・コピーは、次のフィールドが元のパス。形が違っても読み飛ばして、後ろの項目とずれないようにする。
        // index の側（X）だけでなく、作業ツリーの側（Y）の名前の変更（`git add -N` した新しい名前と、消した元の名前の組）も 2
        let orig_field = if tag == b'2' { Some(fields.next()) } else { None };
        let parts: Vec<&[u8]> = rest.splitn(count, |&b| b == b' ').collect();
        let (xy, submodule, path): (&[u8], bool, &[u8]) = match (tag, parts.as_slice()) {
            (b'?', [path]) => (b"??", false, path),
            (_, [xy, sub, .., path]) if parts.len() == count => (xy, sub.starts_with(b"S"), path),
            _ => continue,
        };
        let [x, y] = *xy else { continue };
        let unchanged = |c: u8| if c == b'.' { ' ' } else { char::from(c) };
        let (x, y) = (unchanged(x), unchanged(y));
        let orig = match orig_field {
            Some(field) => {
                let Some(orig) = field.and_then(listed_path) else { continue };
                Some(orig)
            }
            None => None,
        };
        let Some((path, mut display_only)) = listed_path(path) else { continue };
        let orig = orig.map(|(orig, shown)| {
            display_only |= shown;
            orig
        });
        let kind = match (x, y) {
            _ if tag == b'u' => ChangeKind::Conflicted,
            ('?', _) => ChangeKind::Untracked,
            ('R', _) | (_, 'R') => ChangeKind::Renamed,
            ('A', _) | ('C', _) => ChangeKind::Added,
            ('D', _) | (_, 'D') => ChangeKind::Deleted,
            _ => ChangeKind::Modified,
        };
        changes.push(Change { path, orig, kind, staged: !matches!(x, ' ' | '?'), display_only, submodule });
    }
    changes.sort_by(|a, b| a.path.cmp(&b.path));
    // index から消して作業ツリーに作り直したパスは `D ` と `??` の順で出る。HEAD と比べる一覧では 1 件にまとめる
    changes.dedup_by(|next, prev| {
        if next.path == prev.path && next.kind == ChangeKind::Untracked && prev.kind == ChangeKind::Deleted {
            prev.kind = ChangeKind::Modified;
            true
        } else {
            false
        }
    });
    // 表示用に書き換えた名前が、ほかの項目と同じになったとき（画面は名前で項目を見分ける）
    changes.dedup_by(|next, prev| next.path == prev.path);
    changes
}

/// 破棄するファイルのパスを検査する。[`check_rel`] に加え、オプションと取り違えないよう `-` 始まりも拒む
fn check_discard_path(path: &str) -> Result<&str, PathError> {
    match check_rel(path) {
        Ok(p) if !p.starts_with('-') => Ok(p),
        _ => Err(PathError::InvalidPath(path.into())),
    }
}

/// 破棄する前に、そのファイルの今の変更を調べる `wsl.exe` の引数（[`check_unchanged`] で読む）。
/// 名前の変更は元のパスも渡す（新しいパスだけだと、git は名前の変更として組にしない）
#[cfg(test)]
fn discard_check_args(distro: Option<&str>, worktree: &str, change: &Change) -> Result<Vec<String>, AppError> {
    let mut args = vec!["--literal-pathspecs"];
    args.extend(STATUS_ARGS);
    args.push("--");
    args.push(check_discard_path(&change.path)?);
    if let Some(orig) = &change.orig {
        args.push(check_discard_path(orig)?);
    }
    Ok(git::background_git_args(distro, worktree, &args)?)
}

/// 破棄を選んだ行と、確認を出す直前に調べた変更が同じか
///
/// 一覧は定期的に取り直すだけなので、確認している間にターミナルのエージェントがファイルを git add・コミット
/// していることがある。種類が変わったまま破棄すると、確認していないものを消す（コミット済みのファイルに
/// `git rm -f` する、など）ので、違えば破棄しない
pub fn check_unchanged(expected: &Change, status_stdout: &[u8]) -> Result<(), AppError> {
    let now = parse_changes(status_stdout);
    let Some(current) = now.iter().find(|c| c.path == expected.path && !c.display_only) else {
        return Err(AppError::stale(format!(
            "「{}」はもう変更がありません（ほかで戻したかコミットしました）",
            expected.path
        )));
    };
    if current.kind != expected.kind || current.orig != expected.orig {
        return Err(AppError::stale(format!(
            "「{}」の変更が、確認した後に変わりました（{} → {}）。一覧を確かめてからもう一度破棄してください",
            expected.path,
            expected.kind.letter(),
            current.kind.letter()
        )));
    }
    Ok(())
}

/// 変更を破棄して HEAD のときに戻す `wsl.exe` の引数。conflict 中のファイルは破棄しない。
///
/// - 変更・削除: `git restore --source=HEAD --staged --worktree`（git add したものも戻す）
/// - 追加（index に入れた新しいファイル）: `git rm -f`（ファイルも消す）
/// - 未追跡: `git clean -f`（ファイルを消す）
/// - 名前の変更: 新旧両方のパスを 1 回の restore で戻す（HEAD にない新しいパスは消える）
///
/// パスは `--literal-pathspecs` で文字どおりに扱う。git は pathspec を glob や `:(...)` の指定として読むので、
/// そのままだと `*.log` という名前のファイルを破棄したときに、ほかの `.log` も消えてしまう
fn discard_git_args(change: &Change) -> Result<Vec<&str>, AppError> {
    if change.display_only {
        return Err("この名前はアプリでは破棄できません。ターミナルで操作してください".into());
    }
    if change.submodule {
        return Err(
            "submodule の変更はアプリでは破棄できません。ターミナルで git submodule update などを使ってください".into(),
        );
    }
    fn restore<'a>(paths: &[&'a str]) -> Vec<&'a str> {
        let mut args = vec!["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--worktree", "--"];
        args.extend_from_slice(paths);
        args
    }
    let path = check_discard_path(&change.path)?;
    let args = match change.kind {
        ChangeKind::Modified | ChangeKind::Deleted => restore(&[path]),
        ChangeKind::Added => vec!["--literal-pathspecs", "rm", "-f", "-q", "--", path],
        ChangeKind::Untracked => vec!["--literal-pathspecs", "clean", "-f", "-q", "--", path],
        ChangeKind::Renamed => {
            let orig = check_discard_path(change.orig.as_deref().ok_or("名前の変更の元のパスがありません")?)?;
            restore(&[orig, path])
        }
        ChangeKind::Conflicted => {
            return Err("conflict しているファイルは破棄できません。ターミナルで解決してください".into());
        }
    };
    Ok(args)
}

#[cfg(test)]
fn discard_args(distro: Option<&str>, worktree: &str, change: &Change) -> Result<Vec<String>, AppError> {
    Ok(git::git_args(distro, worktree, &discard_git_args(change)?)?)
}

/// [`DISCARD_SCRIPT`] が、確認した後に対象が変わったので破棄しなかったときの終了コード
pub const DISCARD_STALE: i32 = 75;

/// 確認の前に HEAD・index と対象のファイルを照合するための値を作る。実行時は同じ WSL プロセスで
/// 値を取り直し、一致したときに破棄する。git の index ロック待ちで再試行するときも照合する。
///
/// 引数は worktree、照合する値（確認の前は [`DISCARD_PREPARE`]）、パスの数（1 か 2）、パス、git の引数。
/// 空の引数は渡さない（`wsl.exe` が Windows のコマンドラインを経由して渡すので、空の引数が残る保証がない）
pub const DISCARD_SCRIPT: &str = r#"
meguri_discard() {
  cd -- "$1" || exit 1
  top=$(git rev-parse --show-toplevel) || exit 1
  if [ "$(realpath -e -- "$top")" != "$(pwd -P)" ]; then
    printf '%s\n' '破棄するには worktree のルートが必要です' >&2
    exit 1
  fi
  expected=$2
  count=$3
  case "$count" in 1|2) ;; *) exit 1 ;; esac
  paths=("${@:4:count}")
  shift $((3 + count))
  action=("$@")
  # submodule は、index の記録を戻しても中身（checkout しているコミット）は戻らず、追加の取り消し（git rm -f）では
  # 中の repository ごと消えることがあるので、アプリでは破棄しない
  local path
  for path in "${paths[@]}"; do
    if meguri_is_gitlink "$path"; then
      printf '%s\n' 'submodule の変更はアプリでは破棄できません。ターミナルで git submodule update などを使ってください' >&2
      exit 1
    fi
  done
  before=$(meguri_discard_state "${paths[@]}") || exit $?
  before=${before%% *}
  if [ "$expected" != prepare ]; then
    [ "$before" = "$expected" ] || exit 75
    exec git "$@"
  fi
  printf '%s\0' "$before"
  git --literal-pathspecs status --porcelain=v2 -z --ignore-submodules=dirty --untracked-files=all -- "${paths[@]}" || exit $?
  after=$(meguri_discard_state "${paths[@]}") || exit $?
  [ "${after%% *}" = "$before" ] || exit 75
}
meguri_discard_state() (
  set -o pipefail
  {
    printf '%s\0' "$WSL_DISTRO_NAME" "$(pwd -P)" "${action[@]}"
    printf '%s\0' "$(git symbolic-ref -q HEAD)" "$(git rev-parse --verify -q HEAD)"
    git --literal-pathspecs ls-files --stage -z -- "$@" || exit 1
    for path; do
      if [[ -L "$path" || -f "$path" ]]; then
        # デバイス・inode・モード・サイズ・最終更新と状態変更の時刻。リンクはリンク自体を調べる。
        stat --printf='%d:%i:%f:%s:%y:%z\0' -- "$path" || exit 75
      elif [[ -e "$path" ]]; then
        printf '%s\n' '通常のファイルかシンボリックリンクだけを破棄できます' >&2
        exit 1
      else
        printf 'missing\0'
      fi
    done
  } | sha256sum
)
# index か HEAD に submodule（mode 160000）として入っているパスか。中にある別のパスとは取り違えない
meguri_is_gitlink() {
  local rec re=$'^160000 [^\t]+\t(.*)$'
  while IFS= read -r -d '' rec; do
    [[ $rec =~ $re && ${BASH_REMATCH[1]} == "$1" ]] && return 0
  done < <(git --literal-pathspecs ls-files --stage -z -- "$1"; git --literal-pathspecs ls-tree -z HEAD -- "$1" 2>/dev/null)
  return 1
}
meguri_discard "$@"
"#;

/// 確認前なら状態と変更の一覧、確認後なら照合して破棄する
pub fn discard_snapshot_args(
    distro: Option<&str>,
    worktree: &str,
    change: &Change,
    snapshot: Option<&str>,
) -> Result<Vec<String>, AppError> {
    if snapshot.is_some_and(|s| !valid_snapshot(s)) {
        return Err(AppError::stale("破棄の確認情報がありません。もう一度確かめてください"));
    }
    let path = check_discard_path(&change.path)?;
    let orig = change.orig.as_deref().map(check_discard_path).transpose()?;
    let count = if orig.is_some() { "2" } else { "1" };
    let mut argv = vec!["bash", "-s", "--", worktree, snapshot.unwrap_or(DISCARD_PREPARE), count, path];
    argv.extend(orig);
    argv.extend(discard_git_args(change)?);
    Ok(wsl::exec_args(distro, &git::with_git_env(&argv))?)
}

/// [`DISCARD_SCRIPT`] に、確認の前（照合する値がまだない）ことを伝える値
const DISCARD_PREPARE: &str = "prepare";

fn valid_snapshot(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

/// スクリプトが返した照合用の値と、確認を出せる変更かを確かめる
pub fn parse_discard_snapshot(change: &Change, stdout: &[u8]) -> Result<String, AppError> {
    let mut fields = stdout.splitn(2, |&b| b == 0);
    let snapshot = fields
        .next()
        .and_then(|s| std::str::from_utf8(s).ok())
        .filter(|s| valid_snapshot(s))
        .ok_or("破棄するファイルの状態を読み取れません")?;
    check_unchanged(change, fields.next().unwrap_or_default())?;
    Ok(snapshot.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const M: ChangeKind = ChangeKind::Modified;
    const A: ChangeKind = ChangeKind::Added;
    const D: ChangeKind = ChangeKind::Deleted;
    const R: ChangeKind = ChangeKind::Renamed;
    const U: ChangeKind = ChangeKind::Untracked;
    const C: ChangeKind = ChangeKind::Conflicted;

    fn ch(path: &str, orig: Option<&str>, kind: ChangeKind) -> Change {
        Change {
            path: path.into(),
            orig: orig.map(Into::into),
            kind,
            staged: false,
            display_only: false,
            submodule: false,
        }
    }

    /// 読みやすい `XY パス`（porcelain v1 の形。名前の変更は次のフィールドが元のパス）から、porcelain v2 の出力を作る
    fn v2(v1: &[u8]) -> Vec<u8> {
        const MODE: &str = "100644";
        let hash = "0".repeat(40);
        let mut out = Vec::new();
        let mut fields = v1.split(|&b| b == 0).filter(|f| !f.is_empty());
        while let Some(entry) = fields.next() {
            let dot = |c: u8| char::from(if c == b' ' { b'.' } else { c });
            let xy = format!("{}{}", dot(entry[0]), dot(entry[1]));
            let path = &entry[3..];
            let head = if xy == "??" {
                "? ".to_owned()
            } else if xy.contains('U') || xy == "AA" || xy == "DD" {
                format!("u {xy} N... {MODE} {MODE} {MODE} {MODE} {hash} {hash} {hash} ")
            } else if xy.contains(['R', 'C']) {
                format!("2 {xy} N... {MODE} {MODE} {MODE} {hash} {hash} R100 ")
            } else {
                format!("1 {xy} N... {MODE} {MODE} {MODE} {hash} {hash} ")
            };
            out.extend(head.as_bytes());
            out.extend(path);
            out.push(0);
            if xy.contains(['R', 'C']) {
                out.extend(fields.next().unwrap());
                out.push(0);
            }
        }
        out
    }

    #[test]
    fn 変更の一覧を読む() {
        let out = b" M src/a.ts\0M  src/b.ts\0R  new.ts\0old.ts\0?? memo.md\0 D gone.rs\0A  added.rs\0UU conflict.rs\0";
        let c = parse_changes(&v2(out));
        let get = |p: &str| c.iter().find(|x| x.path == p).unwrap().clone();
        assert_eq!(c.len(), 7);
        assert_eq!((get("src/a.ts").kind, get("src/a.ts").staged), (M, false));
        assert_eq!((get("src/b.ts").kind, get("src/b.ts").staged), (M, true));
        assert_eq!((get("new.ts").kind, get("new.ts").orig.as_deref()), (R, Some("old.ts")));
        assert_eq!((get("memo.md").kind, get("memo.md").staged), (U, false));
        assert_eq!(get("gone.rs").kind, D);
        assert_eq!(get("added.rs").kind, A);
        assert_eq!(get("conflict.rs").kind, C);
        assert_eq!(c[0].path, "added.rs");
    }

    #[test]
    fn 読めない名前の変更で別のファイルを指さない() {
        let c = parse_changes(&v2(
            b"?? a\xff.txt\0R  bad\xff.txt\0old.txt\0R  new.txt\0old\xff.txt\0?? a\xef\xbf\xbd.txt\0?? nested/\0",
        ));
        let shown = |c: Change| Change { display_only: true, ..c };
        assert_eq!(
            c,
            [
                shown(ch("a\\xFF.txt", None, U)),
                ch("a\u{fffd}.txt", None, U),
                Change { staged: true, ..shown(ch("bad\\xFF.txt", Some("old.txt"), R)) },
                shown(ch("nested/", None, U)),
                Change { staged: true, ..shown(ch("new.txt", Some("old\\xFF.txt"), R)) },
            ]
        );
        // 表示だけの項目は、破棄も照合もしない（同じ名前の本当のファイルと取り違えない）
        for item in &c {
            assert_eq!(item.display_only, discard_git_args(item).is_err(), "{item:?}");
        }
        assert!(check_unchanged(&ch("new.txt", Some("old\\xFF.txt"), R), &v2(b"R  new.txt\0old\xff.txt\0")).is_err());
    }

    #[test]
    fn submodule_は破棄せずにターミナルへ案内する() {
        use crate::git::testutil::{Sandbox, run_like_wsl};

        let sb = Sandbox::new("discard-gitlink");
        sb.git("", &["init", "-q"]);
        std::fs::create_dir(sb.0.join("sub")).unwrap();
        sb.git("sub", &["init", "-q"]);
        sb.git("sub", &["commit", "-q", "--allow-empty", "-m", "1"]);
        // .gitmodules のない gitlink（中のリポジトリをそのまま git add したもの）
        sb.git("", &["add", "sub"]);
        sb.git("", &["commit", "-qm", "submodule"]);
        sb.git("sub", &["commit", "-q", "--allow-empty", "-m", "2"]);
        let sub_head = sb.git("sub", &["rev-parse", "HEAD"]);
        let worktree = sb.path("");
        // checkout だけ動いたもの（M）・index にも入れたもの（M、staged）・新しく足したもの（A）
        std::fs::create_dir(sb.0.join("new")).unwrap();
        sb.git("new", &["init", "-q"]);
        sb.git("new", &["commit", "-q", "--allow-empty", "-m", "1"]);
        sb.git("", &["add", "new"]);
        for change in [ch("sub", None, M), Change { staged: true, ..ch("sub", None, M) }, ch("new", None, A)] {
            if change.staged {
                sb.git("", &["add", "sub"]);
            }
            for snapshot in [None, Some("a".repeat(64))] {
                let args = discard_snapshot_args(None, &worktree, &change, snapshot.as_deref()).unwrap();
                let out = run_like_wsl(&args, DISCARD_SCRIPT, &sb.0);
                assert!(!out.status.success(), "{change:?}");
                assert!(String::from_utf8_lossy(&out.stderr).contains("submodule"), "{change:?}");
            }
        }
        // 一覧でも submodule と分かる（画面は破棄のメニューを出さない）
        let listed = run_like_wsl(&changes_args(None, &worktree).unwrap(), "", &sb.0);
        let listed = parse_changes(&listed.stdout);
        assert!(listed.iter().all(|c| c.submodule), "{listed:?}");
        assert_eq!(listed.len(), 2, "{listed:?}");
        assert_eq!(sb.git("sub", &["rev-parse", "HEAD"]), sub_head);
        assert!(sb.0.join("new/.git").exists());
        assert_eq!(sb.git("", &["diff", "--cached", "--name-only"]), "new\nsub\n");
    }

    #[test]
    fn 名前の変更も空の引数なしで確認して破棄する() {
        use crate::git::testutil::{Sandbox, run_like_wsl};

        let sb = Sandbox::new("discard-rename");
        sb.git("", &["init", "-q"]);
        std::fs::write(sb.0.join("old.txt"), "x").unwrap();
        sb.git("", &["add", "old.txt"]);
        sb.git("", &["commit", "-qm", "最初"]);
        sb.git("", &["mv", "old.txt", "new.txt"]);
        let change = ch("new.txt", Some("old.txt"), R);
        let worktree = sb.path("");
        for snapshot in [None, Some("a".repeat(64))] {
            let args = discard_snapshot_args(None, &worktree, &change, snapshot.as_deref()).unwrap();
            assert!(args.iter().all(|a| !a.is_empty()), "{args:?}");
        }
        let run = |snapshot: Option<&str>| {
            let args = discard_snapshot_args(None, &worktree, &change, snapshot).unwrap();
            run_like_wsl(&args, DISCARD_SCRIPT, &sb.0)
        };
        let prepared = run(None);
        assert!(prepared.status.success(), "{}", String::from_utf8_lossy(&prepared.stderr));
        let snapshot = parse_discard_snapshot(&change, &prepared.stdout).unwrap();
        let out = run(Some(&snapshot));
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(sb.0.join("old.txt").exists() && !sb.0.join("new.txt").exists());
    }

    #[test]
    fn 確認後に同じ種類の変更が書き換わったら破棄を止める() {
        use crate::git::testutil::{Sandbox, run_like_wsl};

        let sandbox = Sandbox::new("discard-snapshot");
        sandbox.git("", &["init", "-q"]);
        let worktree = sandbox.path("");
        let path = sandbox.0.join("memo.txt");
        let change = ch("memo.txt", None, U);
        let run = |token| {
            let args = discard_snapshot_args(None, &worktree, &change, token).unwrap();
            run_like_wsl(&args, DISCARD_SCRIPT, &sandbox.0)
        };
        std::fs::write(&path, "before").unwrap();
        let initial = run(None);
        assert!(initial.status.success(), "{}", String::from_utf8_lossy(&initial.stderr));
        let token = parse_discard_snapshot(&change, &initial.stdout).unwrap();

        std::fs::write(&path, "after confirmation").unwrap();
        let out = run(Some(&token));
        assert_eq!(out.status.code(), Some(DISCARD_STALE), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "after confirmation");

        let token = parse_discard_snapshot(&change, &run(None).stdout).unwrap();
        let out = run(Some(&token));
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(!path.exists());
    }

    #[test]
    fn 破棄の引数() {
        // `git -C <worktree> --literal-pathspecs` より後
        let tail = |v: &Vec<String>| {
            let git = v.iter().position(|a| a == "git").unwrap();
            assert_eq!(v[git + 3], "--literal-pathspecs");
            v[git + 4..].join(" ")
        };
        let m = discard_args(None, "/r", &ch("app/a.rb", None, M)).unwrap();
        assert_eq!(tail(&m), "restore --source=HEAD --staged --worktree -- app/a.rb");
        assert_eq!(tail(&discard_args(None, "/r", &ch("n.rb", None, A)).unwrap()), "rm -f -q -- n.rb");
        assert_eq!(tail(&discard_args(None, "/r", &ch("memo.md", None, U)).unwrap()), "clean -f -q -- memo.md");
        let r = discard_args(None, "/r", &ch("new.rb", Some("old.rb"), R)).unwrap();
        assert_eq!(tail(&r), "restore --source=HEAD --staged --worktree -- old.rb new.rb");
        assert!(discard_args(None, "/r", &ch("c.rb", None, C)).is_err());
        assert!(discard_args(None, "/r", &ch("new.rb", None, R)).is_err());
        for p in ["", "/etc/passwd", "../x", "-rf", "a\nb"] {
            assert!(discard_args(None, "/r", &ch(p, None, M)).is_err(), "{p:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn 破棄は名前が_glob_に見えるファイルだけを消す() {
        let suffix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("meguri-discard-{}-{suffix}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let git = |args: &[&str]| std::process::Command::new("git").arg("-C").arg(&dir).args(args).output().unwrap();
        assert!(git(&["init", "-q"]).status.success());
        for name in ["*.log", "a.log", ":!x"] {
            std::fs::write(dir.join(name), "").unwrap();
        }
        for name in ["*.log", ":!x"] {
            let args = discard_args(None, dir.to_str().unwrap(), &ch(name, None, U)).unwrap();
            // `wsl.exe -e` の後ろを、そのまま WSL の中で動かすのと同じように動かす
            let argv = &args[args.iter().position(|a| a == "-e").unwrap() + 1..];
            let out = std::process::Command::new(&argv[0]).args(&argv[1..]).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        }
        let left: Vec<String> =
            std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(left.contains(&"a.log".to_owned()), "{left:?}");
        assert!(!left.contains(&"*.log".to_owned()) && !left.contains(&":!x".to_owned()), "{left:?}");
    }

    #[test]
    fn 作業ツリーの側の名前の変更は元のパスを読み飛ばさない() {
        let c = parse_changes(&v2(b" R b.txt\0a.txt\0 M c.txt\0"));
        assert_eq!(c.len(), 2, "{c:?}");
        assert_eq!(
            (c[0].path.as_str(), c[0].orig.as_deref(), c[0].kind, c[0].staged),
            ("b.txt", Some("a.txt"), R, false)
        );
        assert_eq!((c[1].path.as_str(), c[1].kind), ("c.txt", M));
    }

    #[cfg(unix)]
    #[test]
    fn 名前の変更と同じパスに作り直したファイルを破棄する() {
        let suffix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("meguri-restore-{}-{suffix}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git").arg("-C").arg(&dir).args(args).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            output.stdout
        };
        let status = || git(&STATUS_ARGS);
        git(&["init", "-q"]);
        std::fs::write(dir.join("old.txt"), "HEAD\n").unwrap();
        git(&["add", "old.txt"]);
        git(&["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "HEAD"]);

        let discard = |change: &Change| {
            let args = discard_args(None, dir.to_str().unwrap(), change).unwrap();
            let argv = &args[args.iter().position(|a| a == "-e").unwrap() + 1..];
            let output = std::process::Command::new(&argv[0]).args(&argv[1..]).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            assert!(status().is_empty());
            assert_eq!(std::fs::read_to_string(dir.join("old.txt")).unwrap(), "HEAD\n");
        };

        git(&["rm", "--cached", "-q", "old.txt"]);
        std::fs::write(dir.join("old.txt"), "作り直した中身\n").unwrap();
        let changes = parse_changes(&status());
        assert_eq!(changes, [Change { staged: true, ..ch("old.txt", None, M) }]);
        discard(&changes[0]);

        git(&["mv", "old.txt", "new.txt"]);
        let changes = parse_changes(&status());
        assert_eq!(changes, [Change { staged: true, ..ch("new.txt", Some("old.txt"), R) }]);
        discard(&changes[0]);

        std::fs::rename(dir.join("old.txt"), dir.join("new.txt")).unwrap();
        git(&["add", "-N", "new.txt"]);
        let changes = parse_changes(&status());
        assert_eq!(changes, [ch("new.txt", Some("old.txt"), R)]);
        discard(&changes[0]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 形の違う変更の行は飛ばす() {
        let hash = "0".repeat(40);
        let out = format!(
            "1 M日本\0 M x\01 .M N... 100644\0# branch.oid x\0! ignored\0? ok.md\01 .M SC.. 160000 160000 160000 {hash} {hash} sub dir\0"
        );
        let c = parse_changes(out.as_bytes());
        assert_eq!(c, [ch("ok.md", None, U), Change { submodule: true, ..ch("sub dir", None, M) }]);
        // submodule は破棄しない
        assert!(discard_git_args(&c[1]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn 確認した後に変わった変更は破棄しない() {
        let suffix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("meguri-stale-{}-{suffix}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git").arg("-C").arg(&dir).args(args).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        };
        let check = |expected: &Change| {
            let args = discard_check_args(None, dir.to_str().unwrap(), expected).unwrap();
            let argv = &args[args.iter().position(|a| a == "-e").unwrap() + 1..];
            let output = std::process::Command::new(&argv[0]).args(&argv[1..]).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            check_unchanged(expected, &output.stdout)
        };
        git(&["init", "-q"]);
        std::fs::write(dir.join("n.txt"), "x").unwrap();
        let listed = ch("n.txt", None, U);
        assert_eq!(check(&listed), Ok(()));

        // 一覧を取った後に git add された → 種類が U から A に変わったので、git clean はしない
        git(&["add", "n.txt"]);
        assert_eq!(check(&listed).unwrap_err().code, crate::error::ErrorCode::Stale);
        // 追加として確認したものは、そのまま破棄できる
        assert_eq!(check(&ch("n.txt", None, A)), Ok(()));

        // さらにコミットされた → もう変更がないので、git rm -f でコミット済みのファイルを消さない
        git(&["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "c"]);
        assert_eq!(check(&ch("n.txt", None, A)).unwrap_err().code, crate::error::ErrorCode::Stale);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn ロック待ちの間にコミットされたファイルはやり直しで消さない() {
        use crate::git::retry_while_index_locked;
        use crate::git::testutil::run_like_wsl;
        let suffix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("meguri-retry-{}-{suffix}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git")
                .arg("-C")
                .arg(&dir)
                .args(["-c", "user.name=Test", "-c", "user.email=test@example.invalid"])
                .args(args)
                .output()
                .unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        };
        let run = |args: Vec<String>| run_like_wsl(&args, DISCARD_SCRIPT, &dir);
        git(&["init", "-q"]);
        git(&["commit", "-q", "--allow-empty", "-m", "最初"]);
        std::fs::write(dir.join("n.txt"), "x").unwrap();
        git(&["add", "n.txt"]);
        let confirmed = ch("n.txt", None, A);
        let worktree = dir.to_str().unwrap();
        let prepared = run(discard_snapshot_args(None, worktree, &confirmed, None).unwrap());
        let snapshot = parse_discard_snapshot(&confirmed, &prepared.stdout).unwrap();
        // ほかの git が index のロックを持っている → 最初の git rm -f は失敗する
        let lock = dir.join(".git/index.lock");
        std::fs::write(&lock, "").unwrap();

        let mut attempts = 0;
        let result = retry_while_index_locked(
            || {
                attempts += 1;
                Ok(run(discard_snapshot_args(None, worktree, &confirmed, Some(&snapshot))?))
            },
            || {
                // 待っている間に、ほかの git がロックを外してファイルをコミットした
                std::fs::remove_file(&lock).unwrap();
                git(&["commit", "-q", "-m", "エージェントのコミット"]);
            },
        );
        assert_eq!(attempts, 2);
        assert_eq!(result.unwrap().status.code(), Some(DISCARD_STALE));
        assert!(dir.join("n.txt").exists(), "コミット済みのファイルを消した");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
