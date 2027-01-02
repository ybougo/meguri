//! 実際の git でスクリプトや引数を動かすテストの道具。

use crate::git::{Branch, RemoteBranch, RepoStatus, STATUS_SCRIPT, Worktree, parse_status, status_args};
use std::path::{Path, PathBuf};
use std::process::Command;

/// テスト用の作業場所。利用者の git の設定（署名など）を読まないようにする
pub(crate) struct Sandbox(pub(crate) PathBuf);

impl Sandbox {
    pub(crate) fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("meguri-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    pub(crate) fn git(&self, cwd: &str, args: &[&str]) -> String {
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

    pub(crate) fn path(&self, p: &str) -> String {
        self.0.join(p).to_string_lossy().into_owned()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// `wsl.exe` に渡す引数のうち `-e` 以降を、この環境でそのまま動かす
pub(crate) fn run_like_wsl(args: &[String], stdin: &str, cwd: &Path) -> std::process::Output {
    use std::io::Write;
    let i = args.iter().position(|a| a == "-e").unwrap();
    let mut child = Command::new(&args[i + 1])
        .args(&args[i + 2..])
        .current_dir(cwd)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        // スクリプトが一時ファイルを置く場所を、利用者のホームにしない
        .env("HOME", std::env::temp_dir().join("meguri-test-home"))
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(stdin.as_bytes()).unwrap();
    child.wait_with_output().unwrap()
}

pub(crate) fn status_of(sb: &Sandbox, path: &str) -> (Vec<Worktree>, Vec<Branch>, Vec<RemoteBranch>) {
    let out = run_like_wsl(&status_args(None, &sb.path(path)).unwrap(), STATUS_SCRIPT, &sb.0);
    let RepoStatus::Repo { worktrees, branches, remote_branches, .. } = parse_status(&out.stdout).unwrap() else {
        panic!()
    };
    (worktrees, branches, remote_branches)
}
