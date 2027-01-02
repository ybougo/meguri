//! worktree の変更（HEAD との差）の一覧と、変更の破棄。

use super::{PathError, check_rel, listed_path};
use crate::error::AppError;
use crate::git;
use crate::record::{self, Reader};
use crate::wsl::{self, WslError};
use serde::{Deserialize, Serialize};
use std::process::Output;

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
fn plain_discard_args(distro: Option<&str>, worktree: &str, change: &Change) -> Result<Vec<String>, AppError> {
    Ok(git::git_args(distro, worktree, &discard_git_args(change)?)?)
}

/// [`DISCARD_SCRIPT`] が、確認した後に対象が変わったので破棄しなかったときの終了コード
const DISCARD_STALE: i32 = 75;

/// 確認の前に HEAD・index と対象のファイルを照合するための値を作る。実行時は同じ WSL プロセスで
/// 値を取り直し、一致したときに破棄する。git の index ロック待ちで再試行するときも照合する。
/// 対象は [`discard_input`] で、このスクリプトに続けて標準入力に渡す
const DISCARD_SCRIPT: &str = concat!(
    include_str!("../../scripts/record.sh"),
    include_str!("../../scripts/tmpdir.sh"),
    include_str!("../../scripts/discard.sh")
);

/// 確認の前の調べに使う。利用者がまだ決めていないので、裏で動かす git と同じ守りを付け、リポジトリの設定の filter などを動かさない
const DISCARD_PREPARE_SCRIPT: &str = concat!(
    git::git_guard!(),
    include_str!("../../scripts/record.sh"),
    include_str!("../../scripts/tmpdir.sh"),
    include_str!("../../scripts/discard.sh")
);

/// 破棄（か確認の前の調べ）を動かす `wsl.exe` の引数。標準入力には [`discard_input`] を渡す
pub fn discard_args(distro: Option<&str>, worktree: &str) -> Result<Vec<String>, WslError> {
    wsl::exec_args(distro, &git::with_git_env(&["bash", "-s", "--", worktree]))
}

/// 1 件の引数（[`DISCARD_SCRIPT`] の meguri_discard の 2 つ目から）。snapshot は照合する値で、確認の前なら None
fn discard_item<'a>(change: &'a Change, snapshot: Option<&'a str>) -> Result<Vec<&'a str>, AppError> {
    if snapshot.is_some_and(|s| !valid_snapshot(s)) {
        return Err(AppError::stale("破棄の確認情報がありません。もう一度確かめてください"));
    }
    let path = check_discard_path(&change.path)?;
    let orig = change.orig.as_deref().map(check_discard_path).transpose()?;
    let mut argv = vec![snapshot.unwrap_or(DISCARD_PREPARE), if orig.is_some() { "2" } else { "1" }, path];
    argv.extend(orig);
    argv.extend(discard_git_args(change)?);
    Ok(argv)
}

/// 標準入力に渡す、スクリプトと対象の一覧
fn discard_input(script: &str, items: &[Vec<&str>]) -> String {
    let mut input = script.to_owned();
    for argv in items {
        input.push_str(&format!("{}\0", argv.len()));
        for arg in argv {
            input.push_str(arg);
            input.push('\0');
        }
    }
    input
}

/// 1 件の結果
struct DiscardOutput<'a> {
    code: i32,
    stderr: String,
    stdout: &'a [u8],
}

/// [`DISCARD_SCRIPT`] の出力を読む。途中で終わっていれば、読めた件だけを返す
fn parse_discard(stdout: &[u8]) -> Vec<DiscardOutput<'_>> {
    let mut records = Reader::new(stdout, record::DISCARD);
    let mut results = Vec::new();
    while let Ok(Some(r)) = records.read() {
        let (Ok(code), Ok(count)) = (r.text("code").parse(), r.text("count").parse()) else { break };
        let Ok(stdout) = records.raw(count) else { break };
        results.push(DiscardOutput { code, stderr: r.text("stderr"), stdout });
    }
    results
}

/// 1 件が失敗した理由
fn discard_error(code: i32, stderr: &str) -> AppError {
    if code == DISCARD_STALE {
        return AppError::stale("破棄する対象が変わったので止めました。変更を確かめてからやり直してください");
    }
    let stderr = stderr.trim();
    if stderr.is_empty() {
        return AppError::other(format!("破棄するファイルを処理できません（終了コード {code}）"));
    }
    AppError::other(stderr)
}

/// 結果が出なかった（スクリプトが途中で終わった）件の理由
fn discard_unfinished(output: &Output) -> AppError {
    let stderr = String::from_utf8_lossy(&output.stderr);
    if stderr.trim().is_empty() {
        return AppError::other(format!("破棄するファイルを処理できません（{}）", output.status));
    }
    AppError::other(stderr.trim())
}

/// 確認の前に、破棄する対象の状態を覚える。対象の順に照合する値を返し、1 件でも調べられなければ失敗にする。
/// run は標準入力を受け取って [`discard_args`] を動かす
pub fn prepare_discards(
    changes: &[Change],
    run: impl FnOnce(String) -> Result<Output, AppError>,
) -> Result<Vec<String>, AppError> {
    let items = changes.iter().map(|c| discard_item(c, None)).collect::<Result<Vec<_>, _>>()?;
    let output = run(discard_input(DISCARD_PREPARE_SCRIPT, &items))?;
    let mut results = parse_discard(&output.stdout).into_iter();
    changes
        .iter()
        .map(|change| {
            let r = results.next().ok_or_else(|| discard_unfinished(&output))?;
            if r.code != 0 { Err(discard_error(r.code, &r.stderr)) } else { parse_discard_snapshot(change, r.stdout) }
        })
        .collect()
}

/// 確認した変更を順に破棄し、対象の順に、破棄できなかった理由（できたら None）を返す。確認したときから変わっていれば
/// その 1 件だけを止めて（stale）、残りを続ける。ほかの git が index のロックを持っていて失敗したものは、wait してから
/// それだけをやり直す（やり直すときも照合する）
pub fn discard_changes(
    targets: &[(Change, String)],
    mut run: impl FnMut(String) -> Result<Output, AppError>,
    mut wait: impl FnMut(),
) -> Vec<Option<AppError>> {
    let mut errors: Vec<Option<AppError>> = vec![None; targets.len()];
    let mut left: Vec<(usize, Vec<&str>)> = Vec::new();
    for (i, (change, snapshot)) in targets.iter().enumerate() {
        match discard_item(change, Some(snapshot)) {
            Ok(argv) => left.push((i, argv)),
            Err(e) => errors[i] = Some(e),
        }
    }
    for attempt in 0..=git::LOCK_RETRIES {
        if left.is_empty() {
            break;
        }
        if attempt > 0 {
            wait();
        }
        let items: Vec<Vec<&str>> = left.iter().map(|(_, argv)| argv.clone()).collect();
        let output = match run(discard_input(DISCARD_SCRIPT, &items)) {
            Ok(output) => output,
            Err(e) => {
                for (i, _) in left {
                    errors[i] = Some(e.clone());
                }
                break;
            }
        };
        let mut results = parse_discard(&output.stdout).into_iter();
        left.retain(|(i, _)| {
            let result = results.next();
            let locked = result.as_ref().is_some_and(|r| r.code != 0 && git::index_locked(&r.stderr));
            errors[*i] = match result {
                Some(r) if r.code == 0 => None,
                Some(r) => Some(discard_error(r.code, &r.stderr)),
                None => Some(discard_unfinished(&output)),
            };
            locked
        });
    }
    errors
}

/// [`DISCARD_SCRIPT`] に、確認の前（照合する値がまだない）ことを伝える値
const DISCARD_PREPARE: &str = "prepare";

fn valid_snapshot(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

/// スクリプトが返した照合用の値と、確認を出せる変更かを確かめる
fn parse_discard_snapshot(change: &Change, stdout: &[u8]) -> Result<String, AppError> {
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
    use crate::git::testutil::Sandbox;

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

    /// 1 件だけ動かす
    fn prepare(worktree: &str, change: &Change) -> Result<String, AppError> {
        prepare_discards(std::slice::from_ref(change), |input| Ok(run(worktree, &input))).map(|mut s| s.remove(0))
    }

    fn discard(worktree: &str, change: &Change, snapshot: &str) -> Option<AppError> {
        let targets = [(change.clone(), snapshot.to_owned())];
        discard_changes(&targets, |input| Ok(run(worktree, &input)), || {}).remove(0)
    }

    fn run(worktree: &str, input: &str) -> Output {
        let args = discard_args(None, worktree).unwrap();
        crate::git::testutil::run_like_wsl(&args, input, std::path::Path::new(worktree))
    }

    #[test]
    fn 確認の前の調べではリポジトリの_filter_を動かさない() {
        let sb = crate::git::testutil::Sandbox::new("discard-prepare-filter");
        sb.git("", &["init", "-q"]);
        for (name, text) in [("a", "x\n"), (".gitattributes", "a filter=x\n")] {
            std::fs::write(sb.0.join(name), text).unwrap();
        }
        sb.git("", &["add", "."]);
        sb.git("", &["commit", "-qm", "a"]);
        std::fs::write(sb.0.join("a"), "y\n").unwrap();
        sb.git("", &["config", "filter.x.clean", &format!("touch '{}'; cat", sb.path("ran"))]);
        prepare(&sb.path(""), &ch("a", None, ChangeKind::Modified)).unwrap();
        assert!(!sb.0.join("ran").exists());
    }

    #[test]
    fn 途中のフォルダがシンボリックリンクになっていれば破棄しない() {
        let sb = Sandbox::new("discard-parent-link");
        sb.git("", &["init", "-q", "r"]);
        sb.git("r", &["commit", "-q", "--allow-empty", "-m", "a"]);
        std::fs::create_dir(sb.0.join("outside")).unwrap();
        std::fs::create_dir(sb.0.join("r/dir")).unwrap();
        for file in ["outside/f", "r/dir/f"] {
            std::fs::write(sb.0.join(file), "x").unwrap();
        }
        sb.git("r", &["add", "dir/f"]);
        let change = ch("dir/f", None, A);
        let snapshot = prepare(&sb.path("r"), &change).unwrap();
        std::fs::remove_dir_all(sb.0.join("r/dir")).unwrap();
        std::os::unix::fs::symlink(sb.0.join("outside"), sb.0.join("r/dir")).unwrap();
        assert!(prepare(&sb.path("r"), &change).unwrap_err().to_string().contains("途中のフォルダ"));
        assert!(discard(&sb.path("r"), &change, &snapshot).is_some());
        assert!(sb.0.join("outside/f").exists());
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
            let error = prepare(&worktree, &change).unwrap_err();
            assert!(error.message.contains("submodule"), "{change:?} {error}");
            let error = discard(&worktree, &change, &"a".repeat(64)).unwrap();
            assert!(error.message.contains("submodule"), "{change:?} {error}");
        }
        // 一覧でも submodule と分かる（画面は破棄のメニューを出さない）
        let listed = crate::git::testutil::run_like_wsl(&changes_args(None, &worktree).unwrap(), "", &sb.0);
        let listed = parse_changes(&listed.stdout);
        assert!(listed.iter().all(|c| c.submodule), "{listed:?}");
        assert_eq!(listed.len(), 2, "{listed:?}");
        assert_eq!(sb.git("sub", &["rev-parse", "HEAD"]), sub_head);
        assert!(sb.0.join("new/.git").exists());
        assert_eq!(sb.git("", &["diff", "--cached", "--name-only"]), "new\nsub\n");
    }

    #[test]
    fn 名前の変更も確認して破棄する() {
        let sb = Sandbox::new("discard-rename");
        sb.git("", &["init", "-q"]);
        std::fs::write(sb.0.join("old.txt"), "x").unwrap();
        sb.git("", &["add", "old.txt"]);
        sb.git("", &["commit", "-qm", "最初"]);
        sb.git("", &["mv", "old.txt", "new.txt"]);
        let change = ch("new.txt", Some("old.txt"), R);
        let worktree = sb.path("");
        let snapshot = prepare(&worktree, &change).unwrap();
        assert_eq!(discard(&worktree, &change, &snapshot), None);
        assert!(sb.0.join("old.txt").exists() && !sb.0.join("new.txt").exists());
    }

    #[test]
    fn 確認後に同じ種類の変更が書き換わったら破棄を止める() {
        let sandbox = Sandbox::new("discard-snapshot");
        sandbox.git("", &["init", "-q"]);
        let worktree = sandbox.path("");
        let path = sandbox.0.join("memo.txt");
        let change = ch("memo.txt", None, U);
        std::fs::write(&path, "before").unwrap();
        let snapshot = prepare(&worktree, &change).unwrap();

        std::fs::write(&path, "after confirmation").unwrap();
        assert_eq!(discard(&worktree, &change, &snapshot).unwrap().code, crate::error::ErrorCode::Stale);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "after confirmation");

        let snapshot = prepare(&worktree, &change).unwrap();
        assert_eq!(discard(&worktree, &change, &snapshot), None);
        assert!(!path.exists());
    }

    #[test]
    fn まとめて破棄し_変わったものだけを止めて残りを続ける() {
        let sb = Sandbox::new("discard-many");
        sb.git("", &["init", "-q"]);
        for name in ["a.txt", "b.txt"] {
            std::fs::write(sb.0.join(name), "HEAD").unwrap();
        }
        sb.git("", &["add", "."]);
        sb.git("", &["commit", "-qm", "最初"]);
        for name in ["a.txt", "b.txt", "日本 語'\"$x.txt", "added.txt"] {
            std::fs::write(sb.0.join(name), "変更").unwrap();
        }
        sb.git("", &["add", "added.txt"]);
        let worktree = sb.path("");
        let changes =
            [ch("a.txt", None, M), ch("b.txt", None, M), ch("日本 語'\"$x.txt", None, U), ch("added.txt", None, A)];
        let snapshots = prepare_discards(&changes, |input| Ok(run(&worktree, &input))).unwrap();
        // 1 件でも調べられなければ失敗にする
        let gone = [ch("a.txt", None, M), ch("gone.txt", None, U)];
        assert!(prepare_discards(&gone, |input| Ok(run(&worktree, &input))).is_err());

        // 確認した後に b.txt だけ変わった
        std::fs::write(sb.0.join("b.txt"), "確認の後の変更").unwrap();
        let mut targets: Vec<(Change, String)> = changes.into_iter().zip(snapshots).collect();
        targets.push((ch("c.txt", None, C), "a".repeat(64)));
        let errors = discard_changes(&targets, |input| Ok(run(&worktree, &input)), || {});
        let codes: Vec<_> = errors.iter().map(|e| e.as_ref().map(|e| e.code)).collect();
        use crate::error::ErrorCode::{Other, Stale};
        assert_eq!(codes, [None, Some(Stale), None, None, Some(Other)], "{errors:?}");
        assert_eq!(std::fs::read_to_string(sb.0.join("a.txt")).unwrap(), "HEAD");
        assert_eq!(std::fs::read_to_string(sb.0.join("b.txt")).unwrap(), "確認の後の変更");
        assert_eq!(sb.git("", &["status", "--porcelain"]), " M b.txt\n");
    }

    #[test]
    fn 途中で止まったら_結果の出ていないものを失敗にする() {
        let targets = [(ch("a", None, M), "a".repeat(64)), (ch("b", None, M), "a".repeat(64))];
        let status = std::process::Command::new("false").status().unwrap();
        let half = || Output { status, stdout: b"ITEM\x000\0\x000\0ITEM\x000\0".to_vec(), stderr: Vec::new() };
        let errors = discard_changes(&targets, |_| Ok(half()), || {});
        assert!(errors[0].is_none() && errors[1].is_some(), "{errors:?}");
        let errors = discard_changes(&targets, |_| Err("timeout".into()), || {});
        assert!(errors.iter().all(Option::is_some));
    }

    #[test]
    fn 破棄の引数() {
        // `git -C <worktree> --literal-pathspecs` より後
        let tail = |v: &Vec<String>| {
            let git = v.iter().position(|a| a == "git").unwrap();
            assert_eq!(v[git + 3], "--literal-pathspecs");
            v[git + 4..].join(" ")
        };
        let m = plain_discard_args(None, "/r", &ch("app/a.rb", None, M)).unwrap();
        assert_eq!(tail(&m), "restore --source=HEAD --staged --worktree -- app/a.rb");
        assert_eq!(tail(&plain_discard_args(None, "/r", &ch("n.rb", None, A)).unwrap()), "rm -f -q -- n.rb");
        assert_eq!(tail(&plain_discard_args(None, "/r", &ch("memo.md", None, U)).unwrap()), "clean -f -q -- memo.md");
        let r = plain_discard_args(None, "/r", &ch("new.rb", Some("old.rb"), R)).unwrap();
        assert_eq!(tail(&r), "restore --source=HEAD --staged --worktree -- old.rb new.rb");
        assert!(plain_discard_args(None, "/r", &ch("c.rb", None, C)).is_err());
        assert!(plain_discard_args(None, "/r", &ch("new.rb", None, R)).is_err());
        for p in ["", "/etc/passwd", "../x", "-rf", "a\nb"] {
            assert!(plain_discard_args(None, "/r", &ch(p, None, M)).is_err(), "{p:?}");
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
            let args = plain_discard_args(None, dir.to_str().unwrap(), &ch(name, None, U)).unwrap();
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
            let args = plain_discard_args(None, dir.to_str().unwrap(), change).unwrap();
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
        git(&["init", "-q"]);
        git(&["commit", "-q", "--allow-empty", "-m", "最初"]);
        std::fs::write(dir.join("n.txt"), "x").unwrap();
        git(&["add", "n.txt"]);
        let confirmed = ch("n.txt", None, A);
        let worktree = dir.to_str().unwrap();
        let snapshot = prepare(worktree, &confirmed).unwrap();
        // ほかの git が index のロックを持っている → 最初の git rm -f は失敗する
        let lock = dir.join(".git/index.lock");
        std::fs::write(&lock, "").unwrap();

        let mut attempts = 0;
        let errors = discard_changes(
            &[(confirmed, snapshot)],
            |input| {
                attempts += 1;
                Ok(run(worktree, &input))
            },
            || {
                // 待っている間に、ほかの git がロックを外してファイルをコミットした
                std::fs::remove_file(&lock).unwrap();
                git(&["commit", "-q", "-m", "エージェントのコミット"]);
            },
        );
        assert_eq!(attempts, 2);
        assert_eq!(errors[0].as_ref().unwrap().code, crate::error::ErrorCode::Stale);
        assert!(dir.join("n.txt").exists(), "コミット済みのファイルを消した");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
