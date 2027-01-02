//! リポジトリの git を、画面のない所で安全に動かすための引数の組み立て。
//!
//! worktree・ブランチ・状態を 1 回の `wsl.exe` でまとめて取るのは [`status`]、
//! fetch・pull・リセット・ブランチの切り替え・stash は [`ops`]。

pub mod ops;
pub mod pull_requests;
pub mod status;
#[cfg(test)]
pub(crate) mod testutil;

pub use ops::*;
pub use pull_requests::*;
pub use status::*;

use crate::wsl::{self, WslError};

/// 画面のない所で動かす git の環境変数。認証を聞かれたら待たずに失敗させる。利用者の ssh や認証情報の設定は
/// 上書きしない（`GIT_TERMINAL_PROMPT=0`: git がパスワードを聞かない。`SSH_ASKPASS_REQUIRE=never`: ssh が
/// askpass の画面を出さない。`GCM_INTERACTIVE=never`: Git Credential Manager が画面を出さない。
/// `GIT_MERGE_AUTOEDIT=no`: エディタを開かない）
const NO_PROMPT_ENV: [&str; 5] = [
    "GIT_TERMINAL_PROMPT=0",
    "SSH_ASKPASS_REQUIRE=never",
    "GCM_INTERACTIVE=never",
    "GIT_MERGE_AUTOEDIT=no",
    "LC_ALL=C.UTF-8",
];

/// アプリが動かすすべての git に付ける。`GIT_OPTIONAL_LOCKS=0` で、`git status` などが index を書き直すためのロックを
/// 取らないようにする（定期的に動かすので、ターミナルで動いているエージェントの git 操作とぶつからないように。破棄や pull に
/// 必要なロックは取る）。状態を読むだけで `.git/config` のコマンドが動く `core.fsmonitor` と、`gpg.program` を呼ぶ
/// `log.showSignature` を切る。利用者の設定ファイルは書き換えず、環境変数でこのプロセスの git にだけ渡す
const SAFE_CONFIG_ENV: [&str; 6] = [
    "GIT_OPTIONAL_LOCKS=0",
    "GIT_CONFIG_COUNT=2",
    "GIT_CONFIG_KEY_0=core.fsmonitor",
    "GIT_CONFIG_VALUE_0=false",
    "GIT_CONFIG_KEY_1=log.showSignature",
    "GIT_CONFIG_VALUE_1=false",
];

/// 裏で動かすスクリプトの先頭に入れる（`scripts/git_guard.sh`）。[`SAFE_CONFIG_ENV`] に加えて hooks・submodule の再帰・自動
/// maintenance・lazy fetch を切り、リポジトリの設定の外部コマンドや filter を動かさないための関数を定義する。
///
/// 利用者が操作を選ばずに動かす git（状態・変更の一覧・差分・検索・自動 fetch）に付ける。利用者が選んだ操作（pull・切り替え・
/// reset・stash・破棄・手動の fetch）には付けず、ターミナルで git を動かしたときと同じにする（git-lfs などの hooks や
/// submodule の設定がそのまま効くように）
macro_rules! git_guard {
    () => {
        include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/scripts/git_guard.sh"))
    };
}
pub(crate) use git_guard;

/// 自動 fetch で、リポジトリの設定に外部コマンドなどの指定があった（か設定を読めなかった）ので通信しなかった
pub const GIT_CONFIG_BLOCKED: i32 = 78;

/// 利用者が選んだ操作で動かす git の `wsl.exe` の引数（[`SAFE_CONFIG_ENV`] だけを付ける）
pub(crate) fn git_args(distro: Option<&str>, path: &str, git: &[&str]) -> Result<Vec<String>, WslError> {
    let mut argv = vec!["git", "-C", path];
    argv.extend(git);
    wsl::exec_args(distro, &with_git_env(&argv))
}

/// 裏で動かす git の `wsl.exe` の引数（[`git_guard`] の環境変数を付け、ローカルの filter を無効にする）
pub(crate) fn background_git_args(distro: Option<&str>, path: &str, git: &[&str]) -> Result<Vec<String>, WslError> {
    let script = concat!(git_guard!(), r#"meguri_disable_local_filters "$3"; exec "$@""#);
    let mut argv = vec!["bash", "-c", script, "meguri", "git", "-C", path];
    argv.extend(git);
    wsl::exec_args(distro, &with_git_env(&argv))
}

/// git を動かすコマンドの前に、[`git_args`] と同じ環境変数を付ける（`env` 経由で渡す）
pub(crate) fn with_git_env<'a>(argv: &[&'a str]) -> Vec<&'a str> {
    let mut with_env = vec!["env"];
    with_env.extend(NO_PROMPT_ENV);
    with_env.extend(SAFE_CONFIG_ENV);
    with_env.extend(argv);
    with_env
}

/// コミットのハッシュ（SHA-1 の 40 桁か SHA-256 の 64 桁の 16 進）か。`HEAD~1` や `@{u}` のような、git が解釈する
/// 指定は受け付けない（確認したときのコミットそのものを指すように）
pub fn is_commit_hash(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// [`git_args`] で動かしたとき、git が見つからなかったこと（終了コード 127）を示すか。
/// `wsl.exe` は WSL 側のプロセスの終了コードをそのまま返す
pub fn is_command_missing(code: Option<i32>) -> bool {
    code == Some(127)
}

/// `git fetch` の `wsl.exe` の引数。auto（定期的な自動 fetch）のときは裏で動かす git と同じ設定にし、
/// `meguri_git_guard` を通ったときだけ通信する（通らなければ [`GIT_CONFIG_BLOCKED`]）
pub fn fetch_args(distro: Option<&str>, path: &str, auto: bool) -> Result<Vec<String>, WslError> {
    // --prune は付けない（fetch の refspec によっては、手元の tag や branch まで消すため）
    const FETCH: [&str; 2] = ["fetch", "--quiet"];
    if !auto {
        return git_args(distro, path, &FETCH);
    }
    let script = concat!(
        git_guard!(),
        r#"meguri_git_guard "$3" || exit $?; meguri_disable_local_filters "$3"; meguri_allow_network; exec "$@""#
    );
    let mut argv = vec!["bash", "-c", script, "meguri", "git", "-C", path];
    argv.extend(FETCH);
    wsl::exec_args(distro, &with_git_env(&argv))
}

#[cfg(test)]
mod tests {
    use super::testutil::{Sandbox, run_like_wsl};
    use super::*;

    #[test]
    fn コミットのハッシュだけを受け付ける() {
        assert!(is_commit_hash(&"a".repeat(40)));
        assert!(is_commit_hash(&"0123456789ABCDEF".repeat(4)));
        for bad in ["", "HEAD", "@{u}", "--all", &"a".repeat(39), &"a".repeat(41), &"g".repeat(40)] {
            assert!(!is_commit_hash(bad), "{bad:?}");
        }
    }

    #[test]
    fn 仕込まれたコマンドを動かさない設定を渡す() {
        for auto in [false, true] {
            let args = fetch_args(None, "/r", auto).unwrap();
            for kv in SAFE_CONFIG_ENV {
                assert!(args.iter().any(|a| a == kv), "{kv}");
            }
        }
        assert!(fetch_args(None, "/r", true).unwrap().iter().any(|a| a.contains(git_guard!())));
        assert!(STATUS_SCRIPT.contains(git_guard!()));
        let args = background_git_args(None, "/r", &["status"]).unwrap();
        assert!(args.iter().any(|a| a.contains(git_guard!())));
    }

    #[test]
    fn git_lfs_と_git_crypt_の決まった形の_filter_だけを止めない() {
        let known_with = |value: &str, lfs_ok: &str| {
            let script = concat!(git_guard!(), r#"meguri_known_filter "$1" "$2""#);
            std::process::Command::new("bash").args(["-c", script, "meguri", value, lfs_ok]).status().unwrap().success()
        };
        let known = |value: &str| known_with(value, "1");
        // lfs.extension があるときは、git-lfs の filter も決まった形として扱わない
        assert!(!known_with("git-lfs filter-process", "0"));
        assert!(known_with("git-crypt clean", "0"));
        for ok in [
            "git-lfs clean -- %f",
            "git-lfs smudge -- %f",
            "git-lfs smudge --skip -- %f",
            "git-lfs filter-process",
            "git-lfs filter-process --skip",
            "git-crypt clean",
            r#""/usr/bin/git-crypt" smudge"#,
            r#""/usr/local/bin/git-crypt" clean --key-name=work"#,
        ] {
            assert!(known(ok), "{ok}");
        }
        for ng in [
            "",
            "cat",
            "git-lfs clean -- %f; touch x",
            "git-lfs clean -- %f\ntouch x",
            r#""/tmp/git-crypt" clean"#,
            r#""./git-crypt" clean"#,
            "git-crypt clean --key-name=$(touch x)",
            "sh -c 'git-lfs filter-process'",
        ] {
            assert!(!known(ng), "{ng:?}");
        }
    }

    /// filter を止める関数を、2 つのリポジトリで続けて呼ぶ（status のスクリプトが worktree ごとに呼ぶのと同じ）
    #[test]
    fn lfs_の_extension_があれば_lfs_の_filter_も止め_前の呼び出しの分は持ち越さない() {
        let sb = Sandbox::new("lfs-extension");
        for dir in ["ext", "plain"] {
            std::fs::create_dir(sb.0.join(dir)).unwrap();
            sb.git(dir, &["init", "-q"]);
            sb.git(dir, &["config", "filter.lfs.process", "git-lfs filter-process"]);
        }
        sb.git("ext", &["config", "lfs.extension.x.clean", "touch ran"]);
        let script = concat!(
            git_guard!(),
            r#"for d; do meguri_disable_local_filters "$d"; printf '%s %s %s\n' "$d" "$MEGURI_FILTERS_OFF" "$GIT_CONFIG_COUNT"; done; "#,
            r#"git -C "$2" config --get filter.lfs.process"#,
        );
        let out = std::process::Command::new("bash")
            .args(["-c", script, "meguri", &sb.path("ext"), &sb.path("plain")])
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        let lines: Vec<&str> = text.lines().collect();
        // ext: lfs の filter を止める（clean・smudge・process・required の 4 件を足す）
        assert_eq!(lines[0], format!("{} 1 10", sb.path("ext")), "{text}");
        // plain: 決まった形の lfs だけなので止めず、ext の分も持ち越さない
        assert_eq!(lines[1], format!("{} 0 6", sb.path("plain")), "{text}");
        assert_eq!(lines[2], "git-lfs filter-process");
    }

    /// `git lfs install` は利用者の設定に filter を書く。そこから動く git-lfs もリポジトリの extension のコマンドを動かす
    #[test]
    fn lfs_の_extension_があれば_利用者の設定の_filter_も止める() {
        let sb = Sandbox::new("lfs-extension-global");
        sb.git("", &["init", "-q"]);
        std::fs::write(sb.0.join("a.bin"), "x\n").unwrap();
        std::fs::write(sb.0.join(".gitattributes"), "a.bin filter=lfs\n").unwrap();
        sb.git("", &["add", "."]);
        sb.git("", &["commit", "-qm", "a"]);
        let ran = sb.path("ran");
        let global = sb.path("global.cfg");
        std::fs::write(&global, format!("[filter \"lfs\"]\n\tclean = \"touch '{ran}'; cat\"\n")).unwrap();
        let status = || {
            // stat の情報が index と合わないと、git status は clean filter を動かす
            let touched = std::process::Command::new("touch").args(["-d", "1 hour ago", &sb.path("a.bin")]).status();
            assert!(touched.unwrap().success());
            let _ = std::fs::remove_file(&ran);
            let args = background_git_args(None, &sb.path(""), &["status", "--porcelain"]).unwrap();
            let i = args.iter().position(|a| a == "-e").unwrap();
            let out = std::process::Command::new(&args[i + 1])
                .args(&args[i + 2..])
                .env("GIT_CONFIG_GLOBAL", &global)
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .output()
                .unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            std::path::Path::new(&ran).exists()
        };
        assert!(status(), "extension がなければ、利用者の設定の filter はそのまま動く");
        sb.git("", &["config", "lfs.extension.x.clean", "example-command"]);
        assert!(!status());
    }

    #[test]
    fn 通信するだけで害になる設定があるリポジトリは自動では_fetch_しない() {
        let sb = Sandbox::new("git-config-guard-http");
        sb.git("", &["init", "-q"]);
        let auto = || run_like_wsl(&fetch_args(None, &sb.path(""), true).unwrap(), "", &sb.0).status.code();
        for key in [
            "http.cookieFile",
            "http.saveCookies",
            "http.sslVerify",
            "http.sslCAInfo",
            "http.sslCAPath",
            "http.proxySSLCAInfo",
            "http.https://example.com/.sslVerify",
            "http.https://example.com/.cookieFile",
            "http.proxy",
            "http.curloptResolve",
            "http.someFutureKey",
            "credential.protectProtocol",
            "remote.origin.proxy",
            "remote.--upload-pack=x.promisor",
            "hook.x.command",
        ] {
            sb.git("", &["config", key, "false"]);
            assert_eq!(auto(), Some(GIT_CONFIG_BLOCKED), "{key}");
            sb.git("", &["config", "--unset", key]);
        }
        // ふつうの remote や、通信の速さなどの設定では止めない
        sb.git("", &["config", "http.postBuffer", "524288000"]);
        sb.git("", &["config", "remote.a.b.prune", "true"]);
        sb.git("", &["config", "branch.main.remote", "a.b"]);
        assert_eq!(auto(), Some(0));
    }

    /// git は lazy fetch で promisor remote の名前を引数に並べるので、- で始まる名前はオプションになる
    #[test]
    fn 手元にないオブジェクトを読んでも_remote_の名前に仕込まれたコマンドを動かさない() {
        let sb = Sandbox::new("promisor-name");
        sb.git("", &["init", "-q"]);
        std::fs::write(sb.0.join("a"), "x\n").unwrap();
        sb.git("", &["add", "."]);
        sb.git("", &["commit", "-qm", "a"]);
        let blob = sb.git("", &["rev-parse", "HEAD:a"]);
        std::fs::remove_file(sb.0.join(format!(".git/objects/{}/{}", &blob[..2], blob[2..].trim()))).unwrap();
        sb.git("", &["config", "remote.origin.url", "."]);
        sb.git("", &["config", "core.repositoryFormatVersion", "1"]);
        let evil = "--upload-pack=touch ran;";
        sb.git("", &["config", "extensions.partialClone", evil]);
        let show = concat!(git_guard!(), r#"meguri_allow_lazy_fetch .; git cat-file -p HEAD:a"#);
        let run = |script: &str| {
            let args = wsl::exec_args(None, &with_git_env(&["bash", "-c", script])).unwrap();
            assert!(!run_like_wsl(&args, "", &sb.0).status.success());
            sb.0.join("ran").exists()
        };
        assert!(!run(show));
        sb.git("", &["config", "--unset", "extensions.partialClone"]);
        sb.git("", &["config", &format!("remote.{evil}.promisor"), "true"]);
        assert!(!run(show));
        assert!(run("git cat-file -p HEAD:a"), "守りがなければ動く");
    }

    #[test]
    fn 改行を含む値に隠した_lfs_の_extension_も見つける() {
        let sb = Sandbox::new("lfs-extension-newline");
        sb.git("", &["init", "-q"]);
        sb.git("", &["config", "filter.lfs.clean", "git-lfs clean -- %f"]);
        sb.git("", &["config", "alias.x", "a\nlfs.Extension.x.clean=touch ran"]);
        let script = concat!(git_guard!(), r#"meguri_disable_local_filters .; echo "$MEGURI_FILTERS_OFF""#);
        let args = wsl::exec_args(None, &["bash", "-c", script]).unwrap();
        assert_eq!(String::from_utf8_lossy(&run_like_wsl(&args, "", &sb.0).stdout), "1\n");
    }

    #[test]
    fn 設定に書かれた_hook_を無効にする() {
        let sb = Sandbox::new("config-hook");
        sb.git("", &["init", "-q"]);
        sb.git("", &["config", "hook.a.b.command", "touch ran"]);
        let args = background_git_args(None, &sb.path(""), &["config", "--get", "hook.a.b.enabled"]).unwrap();
        assert_eq!(String::from_utf8_lossy(&run_like_wsl(&args, "", &sb.0).stdout), "false\n");
    }

    #[test]
    fn 守りの効かない古い_git_ではリポジトリに触らない() {
        let sb = Sandbox::new("old-git");
        let fake = sb.0.join("git");
        std::fs::write(&fake, "#!/bin/sh\n[ \"$1\" = version ] && echo 'git version 2.35.9' || touch ran\n").unwrap();
        std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let path = format!("PATH={}:/usr/bin:/bin", sb.path(""));
        let args = wsl::exec_args(None, &["env", &path, "bash", "-s", "--", "."]).unwrap();
        let out = run_like_wsl(&args, STATUS_SCRIPT, &sb.0);
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("2.35"));
        assert!(!sb.0.join("ran").exists());
    }

    #[test]
    fn 外部コマンドの設定があるリポジトリは自動では_fetch_しない() {
        let sandbox = Sandbox::new("git-config-guard");
        sandbox.git("", &["init", "-q"]);
        let root = sandbox.path("");
        // 外部コマンドの設定がなければ通る（remote がないので fetch は何もしない）
        let plain = run_like_wsl(&fetch_args(None, &root, true).unwrap(), "", &sandbox.0);
        assert!(plain.status.success(), "{}", String::from_utf8_lossy(&plain.stderr));
        // include で読む設定も調べる。状態の取得と手動の fetch は止めない
        let include = sandbox.path("included.cfg");
        std::fs::write(&include, "[core]\nsshCommand = example-command\n").unwrap();
        sandbox.git("", &["config", "include.path", &include]);
        let auto = run_like_wsl(&fetch_args(None, &root, true).unwrap(), "", &sandbox.0);
        assert_eq!(auto.status.code(), Some(GIT_CONFIG_BLOCKED));
        assert!(!String::from_utf8_lossy(&auto.stderr).contains("example-command"));
        let manual = run_like_wsl(&fetch_args(None, &root, false).unwrap(), "", &sandbox.0);
        assert!(manual.status.success(), "{}", String::from_utf8_lossy(&manual.stderr));
        let status = run_like_wsl(&status_args(None, &root).unwrap(), STATUS_SCRIPT, &sandbox.0);
        assert!(matches!(parse_status(&status.stdout), Ok(RepoStatus::Repo { .. })));
    }

    #[test]
    fn git_が見つからないことを終了コードで見分ける() {
        for auto in [false, true] {
            let args = fetch_args(None, "/r", auto).unwrap();
            let env = args.iter().position(|a| a == "env").unwrap();
            let out = std::process::Command::new("/usr/bin/env")
                .args(&args[env + 1..])
                .env("PATH", "/meguri-no-such-dir")
                .output()
                .unwrap();
            assert!(is_command_missing(out.status.code()), "{:?}", out.status);
        }
        assert!(!is_command_missing(Some(128)));
    }

    #[test]
    fn index_のロックを取らない() {
        for args in [git_args(None, "/r", &["status"]).unwrap(), background_git_args(None, "/r", &["status"]).unwrap()]
        {
            let lock = args.iter().position(|a| a == "GIT_OPTIONAL_LOCKS=0").expect("GIT_OPTIONAL_LOCKS=0 がない");
            assert!(lock < args.iter().position(|a| a == "git").unwrap(), "env の後に git");
        }
        assert!(STATUS_SCRIPT.contains("export GIT_OPTIONAL_LOCKS=0"));
    }
}
