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

/// 利用者が操作を選ばずに裏で動かす git（状態・変更の一覧・差分・検索・自動 fetch）に足す環境変数。空白で区切った `名前=値`。
/// [`SAFE_CONFIG_ENV`] に加えて hooks・submodule の再帰・自動 maintenance・partial clone の lazy fetch（裏で remote と
/// 通信する）を切る。利用者が選んだ操作（pull・切り替え・reset・stash・破棄・手動の fetch）には付けず、ターミナルで git を
/// 動かしたときと同じにする（git-lfs などの hooks や submodule の設定がそのまま効くように）
macro_rules! background_env {
    () => {
        concat!(
            "GIT_OPTIONAL_LOCKS=0 LC_ALL=C.UTF-8 GIT_NO_LAZY_FETCH=1 ",
            "GIT_CONFIG_COUNT=6 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false ",
            "GIT_CONFIG_KEY_1=log.showSignature GIT_CONFIG_VALUE_1=false ",
            "GIT_CONFIG_KEY_2=core.hooksPath GIT_CONFIG_VALUE_2=/dev/null ",
            "GIT_CONFIG_KEY_3=submodule.recurse GIT_CONFIG_VALUE_3=false ",
            "GIT_CONFIG_KEY_4=fetch.recurseSubmodules GIT_CONFIG_VALUE_4=false ",
            "GIT_CONFIG_KEY_5=maintenance.auto GIT_CONFIG_VALUE_5=false",
        )
    };
}
pub(crate) use background_env;

/// 裏で動かすスクリプトの先頭に入れる。[`background_env`] を export し、次の関数を定義する。
///
/// - `meguri_git_guard <dir>`: ローカル・worktree の設定（include で読むものも含む）に、remote と通信するときに外部コマンドを
///   動かす設定（SSH・プロキシ・認証 helper・upload-pack・remote helper・`ext::` などを許す protocol の指定）があれば、
///   値は出さずに [`GIT_CONFIG_BLOCKED`] で終わる。受け取ったフォルダの `.git/config` に仕込まれたコマンドを、利用者が
///   操作していないのに動かさないため。利用者の設定（`~/.gitconfig` など）は調べない
/// - `meguri_allow_lazy_fetch <dir>`: `meguri_git_guard` を通れば lazy fetch を許す（partial clone で、手元にない
///   オブジェクトの差分も出せるように）
/// - `meguri_disable_local_filters <dir>`: ローカル・worktree の設定にある filter（clean・smudge・process）を、
///   空の値で上書きして無効にする（`GIT_CONFIG_*` に足して export する）。`git status` や `git diff` は、stat の情報が
///   index と合わないファイルごとに clean filter を動かすため。利用者の設定（`git lfs install` で入る filter など）はそのまま。
///   git-lfs と git-crypt が書く決まった形のコマンド（PATH か `/usr/bin` などにあるもの）は止めない（止めると、中身の
///   変わっていないファイルを変更ありと出すため）。ただしローカル・worktree の設定に `lfs.extension.*` があれば git-lfs の
///   filter も止める（git-lfs は clean のたびに extension のコマンドを動かすため）。呼ぶたびに、足した上書きを
///   [`background_env`] の分まで戻してから足し直す（worktree ごとに呼んでも、前の worktree の分を持ち越さない）。それ以外を止めたときは `MEGURI_FILTERS_OFF=1` にする（変更の数や一覧が
///   実際と違うことがあると画面で知らせる）
macro_rules! git_guard {
    () => {
        concat!(
            "export ",
            $crate::git::background_env!(),
            "; MEGURI_CONFIG_BASE=$GIT_CONFIG_COUNT; ",
            "meguri_git_guard() ( set -o pipefail; ",
            r#"git -C "$1" config --includes --null --show-scope --name-only --list 2>/dev/null | "#,
            "while IFS= read -r -d '' scope && IFS= read -r -d '' key; do ",
            r#"case "$scope" in local|worktree) ;; *) continue ;; esac; case "$key" in "#,
            "core.sshcommand|core.gitproxy|core.askpass|core.alternaterefscommand|credential.helper|credential.*.helper|",
            "remote.*.uploadpack|remote.*.vcs|protocol.allow|protocol.*.allow",
            ") exit 78 ;; esac; done; ",
            "if [ \"$?\" -ne 0 ]; then printf '%s\\n' ",
            "'リポジトリの git 設定に外部コマンドの指定があるため、自動では通信しません。' >&2; exit 78; fi; ); ",
            r#"meguri_allow_lazy_fetch() { if meguri_git_guard "$1" 2>/dev/null; then unset GIT_NO_LAZY_FETCH; fi; }; "#,
            "meguri_known_filter() { ",
            "local lfs='^git-lfs (clean -- %f|smudge( --skip)? -- %f|filter-process( --skip)?)$'; ",
            r#"local crypt='^(git-crypt|"(/usr/local/bin|/usr/bin|/bin)/git-crypt") (clean|smudge)( --key-name=[A-Za-z0-9_-]+)?$'; "#,
            r#"[[ ( $2 = 1 && $1 =~ $lfs ) || $1 =~ $crypt ]]; }; "#,
            "meguri_disable_local_filters() { local scope rec key value kv driver i n=$MEGURI_CONFIG_BASE lfs_ok=1; MEGURI_FILTERS_OFF=0; ",
            r#"local -a config=(); mapfile -d '' config < <(GIT_CONFIG_COUNT=$n git -C "$1" config --includes --null --show-scope --list 2>/dev/null); "#,
            r#"for ((i = 0; i + 1 < ${#config[@]}; i += 2)); do case "${config[i]}" in local|worktree) ;; *) continue ;; esac; "#,
            r#"case "${config[i + 1]%%$'\n'*}" in lfs.extension.*) lfs_ok=0 ;; esac; done; "#,
            "while IFS= read -r -d '' scope && IFS= read -r -d '' rec; do ",
            r#"case "$scope" in local|worktree) ;; *) continue ;; esac; key=${rec%%$'\n'*}; "#,
            r#"case "$key" in filter.*.clean|filter.*.smudge|filter.*.process) ;; *) continue ;; esac; "#,
            r#"value=; if [[ $rec == *$'\n'* ]]; then value=${rec#*$'\n'}; fi; meguri_known_filter "$value" "$lfs_ok" && continue; "#,
            "MEGURI_FILTERS_OFF=1; driver=${key%.*}; for kv in clean= smudge= process= required=false; do ",
            r#"export "GIT_CONFIG_KEY_$n=$driver.${kv%%=*}" "GIT_CONFIG_VALUE_$n=${kv#*=}"; n=$((n + 1)); done; "#,
            r#"done < <(printf '%s\0' "${config[@]}"); "#,
            "export GIT_CONFIG_COUNT=$n; }; ",
        )
    };
}
pub(crate) use git_guard;

/// 自動 fetch で、リポジトリの設定に外部コマンドの指定があった（か設定を読めなかった）ので通信しなかった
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
    // remote で消えたブランチの remote-tracking ref も消す（上流が消えた worktree に gone の印を出すため。手元のブランチは
    // 消さない）
    const FETCH: [&str; 3] = ["fetch", "--quiet", "--prune"];
    if !auto {
        return git_args(distro, path, &FETCH);
    }
    let script = concat!(git_guard!(), r#"meguri_git_guard "$3" || exit $?; exec "$@""#);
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
