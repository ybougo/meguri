//! worktree の変更（HEAD との差）の一覧と、変更の破棄。

use super::{PathError, check_rel};
use crate::error::AppError;
use crate::git;
use crate::wsl::WslError;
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
}

/// worktree の変更の一覧を出す `wsl.exe` の引数（HEAD との差。未追跡のファイルは 1 つずつ出す）
pub fn changes_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, WslError> {
    git::git_args(distro, path, &["status", "--porcelain=v1", "-z", "--untracked-files=all"])
}

/// `git status --porcelain=v1 -z` の出力を読む
pub fn parse_changes(stdout: &[u8]) -> Vec<Change> {
    let text = String::from_utf8_lossy(stdout);
    let mut fields = text.split('\0');
    let mut changes = Vec::new();
    while let Some(entry) = fields.next() {
        // `XY パス`。形の違う行は飛ばす（文字の途中で切ってパニックしないよう get で取る）
        let (Some(xy), Some(path)) = (entry.get(..2), entry.get(3..).filter(|p| !p.is_empty())) else {
            continue;
        };
        let mut xy = xy.chars();
        let (x, y) = (xy.next().unwrap_or(' '), xy.next().unwrap_or(' '));
        let path = path.to_owned();
        // 名前の変更・コピーは、次のフィールドが元のパス。index の側（X）だけでなく、作業ツリーの側（Y）の名前の変更
        // （`git add -N` した新しい名前と、消した元の名前の組）でも続く
        let renamed = matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C');
        let orig = if renamed { fields.next().map(str::to_owned) } else { None };
        let kind = match (x, y) {
            ('?', _) => ChangeKind::Untracked,
            ('U', _) | (_, 'U') | ('A', 'A') | ('D', 'D') => ChangeKind::Conflicted,
            ('R', _) | (_, 'R') => ChangeKind::Renamed,
            ('A', _) | ('C', _) => ChangeKind::Added,
            ('D', _) | (_, 'D') => ChangeKind::Deleted,
            _ => ChangeKind::Modified,
        };
        changes.push(Change { path, orig, kind, staged: !matches!(x, ' ' | '?') });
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
    changes
}

/// HEAD のときのファイルの中身を出す `wsl.exe` の引数。path はリポジトリのルートからのパス
pub fn show_head_args(distro: Option<&str>, worktree: &str, path: &str) -> Result<Vec<String>, PathError> {
    let spec = format!("HEAD:{}", check_rel(path)?);
    git::git_args(distro, worktree, &["show", &spec]).map_err(|e| PathError::InvalidPath(e.to_string()))
}

/// 破棄するファイルのパスを検査する。[`check_rel`] に加え、オプションと取り違えないよう `-` 始まりも拒む
fn check_discard_path(path: &str) -> Result<&str, String> {
    match check_rel(path) {
        Ok(p) if !p.starts_with('-') => Ok(p),
        _ => Err(PathError::InvalidPath(path.into()).to_string()),
    }
}

/// 破棄する前に、そのファイルの今の変更を調べる `wsl.exe` の引数（[`check_unchanged`] で読む）。
/// 名前の変更は元のパスも渡す（新しいパスだけだと、git は名前の変更として組にしない）
pub fn discard_check_args(distro: Option<&str>, worktree: &str, change: &Change) -> Result<Vec<String>, AppError> {
    let mut args = vec!["--literal-pathspecs", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--"];
    args.push(check_discard_path(&change.path)?);
    if let Some(orig) = &change.orig {
        args.push(check_discard_path(orig)?);
    }
    Ok(git::git_args(distro, worktree, &args)?)
}

/// 確認したときの変更（expected）と、[`discard_check_args`] で調べた今の変更が同じか。
///
/// 一覧は定期的に取り直すだけなので、確認している間にターミナルのエージェントがファイルを git add・コミット
/// していることがある。種類が変わったまま破棄すると、確認していないものを消す（コミット済みのファイルに
/// `git rm -f` する、など）ので、違えば破棄しない
pub fn check_unchanged(expected: &Change, status_stdout: &[u8]) -> Result<(), AppError> {
    let now = parse_changes(status_stdout);
    let Some(current) = now.iter().find(|c| c.path == expected.path) else {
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
pub fn discard_args(distro: Option<&str>, worktree: &str, change: &Change) -> Result<Vec<String>, AppError> {
    let path = check_discard_path(&change.path)?;
    let git = |args: &[&str]| -> Result<Vec<String>, AppError> {
        let args: Vec<&str> = std::iter::once("--literal-pathspecs").chain(args.iter().copied()).collect();
        Ok(git::git_args(distro, worktree, &args)?)
    };
    let restore = |paths: &[&str]| {
        let mut args = vec!["restore", "--source=HEAD", "--staged", "--worktree", "--"];
        args.extend_from_slice(paths);
        git(&args)
    };
    match change.kind {
        ChangeKind::Modified | ChangeKind::Deleted => restore(&[path]),
        ChangeKind::Added => git(&["rm", "-f", "-q", "--", path]),
        ChangeKind::Untracked => git(&["clean", "-f", "-q", "--", path]),
        ChangeKind::Renamed => {
            let orig = check_discard_path(change.orig.as_deref().ok_or("名前の変更の元のパスがありません")?)?;
            restore(&[orig, path])
        }
        ChangeKind::Conflicted => Err("conflict しているファイルは破棄できません。ターミナルで解決してください".into()),
    }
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
        Change { path: path.into(), orig: orig.map(Into::into), kind, staged: false }
    }

    #[test]
    fn 変更の一覧を読む() {
        let out = b" M src/a.ts\0M  src/b.ts\0R  new.ts\0old.ts\0?? memo.md\0 D gone.rs\0A  added.rs\0UU conflict.rs\0";
        let c = parse_changes(out);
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
    fn head_の中身の引数() {
        let args = show_head_args(None, "/r", "src/a b.ts").unwrap();
        assert_eq!(args.last().unwrap(), "HEAD:src/a b.ts");
        assert_eq!(show_head_args(None, "/r", "-a.ts").unwrap().last().unwrap(), "HEAD:-a.ts");
        for p in ["", "/etc/passwd", "../x", "a/../../b", "a\nb"] {
            assert!(show_head_args(None, "/r", p).is_err(), "{p:?}");
        }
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
        let c = parse_changes(b" R b.txt\0a.txt\0 M c.txt\0");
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
        let status = || git(&["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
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
        assert_eq!(changes, [Change { path: "old.txt".into(), orig: None, kind: M, staged: true }]);
        discard(&changes[0]);

        git(&["mv", "old.txt", "new.txt"]);
        let changes = parse_changes(&status());
        assert_eq!(changes, [Change { path: "new.txt".into(), orig: Some("old.txt".into()), kind: R, staged: true }]);
        discard(&changes[0]);

        std::fs::rename(dir.join("old.txt"), dir.join("new.txt")).unwrap();
        git(&["add", "-N", "new.txt"]);
        let changes = parse_changes(&status());
        assert_eq!(changes, [Change { path: "new.txt".into(), orig: Some("old.txt".into()), kind: R, staged: false }]);
        discard(&changes[0]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 形の違う変更の行は飛ばす() {
        assert_eq!(parse_changes("M日本\0 M \0?? ok.md\0".as_bytes()).len(), 1);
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
        use crate::error::ErrorCode;
        use crate::git::retry_while_index_locked;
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
        // `wsl.exe -e` の後ろを、そのまま WSL の中で動かすのと同じように動かす
        let run = |args: Vec<String>| {
            let argv = &args[args.iter().position(|a| a == "-e").unwrap() + 1..];
            std::process::Command::new(&argv[0]).args(&argv[1..]).output().unwrap()
        };
        git(&["init", "-q"]);
        git(&["commit", "-q", "--allow-empty", "-m", "最初"]);
        std::fs::write(dir.join("n.txt"), "x").unwrap();
        git(&["add", "n.txt"]);
        let confirmed = ch("n.txt", None, A);
        let worktree = dir.to_str().unwrap();
        // ほかの git が index のロックを持っている → 最初の git rm -f は失敗する
        let lock = dir.join(".git/index.lock");
        std::fs::write(&lock, "").unwrap();

        let mut attempts = 0;
        let result = retry_while_index_locked(
            || {
                attempts += 1;
                let status = run(discard_check_args(None, worktree, &confirmed)?);
                check_unchanged(&confirmed, &status.stdout)?;
                Ok(run(discard_args(None, worktree, &confirmed)?))
            },
            || {
                // 待っている間に、ほかの git がロックを外してファイルをコミットした
                std::fs::remove_file(&lock).unwrap();
                git(&["commit", "-q", "-m", "エージェントのコミット"]);
            },
        );
        assert_eq!(attempts, 2);
        assert_eq!(result.unwrap_err().code, ErrorCode::Stale);
        assert!(dir.join("n.txt").exists(), "コミット済みのファイルを消した");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
