//! リポジトリの git を、画面のない所で安全に動かすための引数の組み立て。
//!
//! worktree・ブランチ・状態を 1 回の `wsl.exe` でまとめて取るのは [`status`]、
//! fetch・pull・リセット・ブランチの切り替え・stash は [`ops`]。

pub mod ops;
pub mod status;
#[cfg(test)]
pub(crate) mod testutil;

pub use ops::*;
pub use status::*;

use crate::wsl::{self, WslError};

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
/// 利用者の設定ファイルは書き換えず、環境変数でこのプロセスの git にだけ渡す。[`status::STATUS_SCRIPT`] でも同じ値を export する
pub const SAFE_CONFIG_ENV: [&str; 5] = [
    "GIT_CONFIG_COUNT=2",
    "GIT_CONFIG_KEY_0=core.fsmonitor",
    "GIT_CONFIG_VALUE_0=false",
    "GIT_CONFIG_KEY_1=log.showSignature",
    "GIT_CONFIG_VALUE_1=false",
];

/// アプリが動かす git の `wsl.exe` の引数。[`status::STATUS_SCRIPT`] と同じく `GIT_OPTIONAL_LOCKS=0` を付け、
/// `git status` などが index を書き直すためのロックを取らないようにする（定期的に動かすので、ターミナルで動いている
/// エージェントの git 操作や、アプリ自身の破棄・pull とぶつからないように）。破棄や pull に必要なロックは取る
pub(crate) fn git_args(distro: Option<&str>, path: &str, git: &[&str]) -> Result<Vec<String>, WslError> {
    let mut argv = vec!["git", "-C", path];
    argv.extend(git);
    wsl::exec_args(distro, &with_git_env(&argv))
}

/// git を動かすコマンドの前に、[`git_args`] と同じ環境変数を付ける（`env` 経由で渡す）
pub(crate) fn with_git_env<'a>(argv: &[&'a str]) -> Vec<&'a str> {
    let mut with_env = vec!["env", "GIT_OPTIONAL_LOCKS=0"];
    with_env.extend(NO_PROMPT_ENV);
    with_env.extend(SAFE_CONFIG_ENV);
    with_env.extend(argv);
    with_env
}

/// [`git_args`] で動かした git の終了コードが、git が見つからなかったこと（`env` の 127）を示すか。
/// `wsl.exe` は WSL 側のプロセスの終了コードをそのまま返す
pub fn is_command_missing(code: Option<i32>) -> bool {
    code == Some(127)
}

pub fn fetch_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, WslError> {
    git_args(distro, path, &["fetch", "--quiet"])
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
    fn git_が見つからないことを終了コードで見分ける() {
        let args = fetch_args(None, "/r").unwrap();
        let env = args.iter().position(|a| a == "env").unwrap();
        let out = std::process::Command::new("/usr/bin/env")
            .args(&args[env + 1..])
            .env("PATH", "/meguri-no-such-dir")
            .output()
            .unwrap();
        assert!(is_command_missing(out.status.code()), "{:?}", out.status);
        assert!(!is_command_missing(Some(128)));
    }

    #[test]
    fn index_のロックを取らない() {
        let args = git_args(None, "/r", &["status"]).unwrap();
        let lock = args.iter().position(|a| a == "GIT_OPTIONAL_LOCKS=0").expect("GIT_OPTIONAL_LOCKS=0 がない");
        assert!(lock < args.iter().position(|a| a == "git").unwrap(), "env の後に git");
        assert!(STATUS_SCRIPT.contains("export GIT_OPTIONAL_LOCKS=0"));
    }
}
