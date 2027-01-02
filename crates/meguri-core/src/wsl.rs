//! `wsl.exe` の起動引数を組み立てる。

use std::fmt;

pub const PROGRAM: &str = "wsl.exe";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WslError {
    /// 作業ディレクトリが `~` でも絶対パスでもない
    InvalidCwd(String),
    /// ディストリビューション名に使えない文字がある
    InvalidDistro(String),
    /// 起動プリセットに空文字列や制御文字がある
    InvalidStartupCommand,
}

impl fmt::Display for WslError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidCwd(p) => write!(f, "作業ディレクトリは ~ か / で始まる WSL のパスにしてください: {p:?}"),
            Self::InvalidDistro(d) => write!(f, "ディストリビューション名が正しくありません: {d:?}"),
            Self::InvalidStartupCommand => write!(f, "起動コマンドは改行や制御文字を含まない 1 行にしてください"),
        }
    }
}

impl std::error::Error for WslError {}

impl From<WslError> for crate::error::AppError {
    fn from(e: WslError) -> Self {
        Self::other(e.to_string())
    }
}

/// 開いたシェル（画面に返す）
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct PtyOpened {
    pub id: u32,
    /// シェルを動かしているディストリビューション。既定のものを指したときも、開いた時点の既定の名前を引いて固定する
    /// （後で WSL の既定が変わっても、このターミナルがどこで動いているかを取り違えないように）。分からなければ None
    pub distro: Option<String>,
}

/// シェルの中のプログラムがブラウザを開くときに使うコマンド（環境変数 `BROWSER`）。WSL にはブラウザがなく、
/// `xdg-open` などは `BROWSER` がないと失敗する（Claude Code の「Couldn't open your browser」など）。
/// Windows の既定のブラウザに URL を渡す。`explorer.exe` は開けても終了コード 1 を返すので使わない
pub const BROWSER_ENV: &str = "BROWSER=rundll32.exe url.dll,FileProtocolHandler";

/// worktree でシェルを開くための引数。
///
/// `bash -li`（対話＋ログイン）で起動する。`bash -lc` では `~/.bashrc` が非対話として
/// 早く抜けるため、`~/.local/bin` や nvm 配下の CLI が PATH に入らない環境がある。
/// [`BROWSER_ENV`] は `env` で渡すので、`~/.bashrc` などで `BROWSER` を決めていればそちらが使われる
pub fn shell_args(distro: Option<&str>, cwd: &str) -> Result<Vec<String>, WslError> {
    let mut args = distro_args(distro)?;
    args.extend(["--cd", check_cwd(cwd)?, "-e", "env", BROWSER_ENV, "bash", "-li"].map(String::from));
    Ok(args)
}

/// 起動プリセットはプロンプトを出す前に実行する。コマンドは Bash に独立した引数で渡し、
/// 完了時や Ctrl+C で中断したときは、プロンプトに戻ったことを OSC 133 で画面に知らせてから、同じ端末でシェルを開く
pub fn startup_shell_args(distro: Option<&str>, cwd: &str, command: &str) -> Result<Vec<String>, WslError> {
    if command.trim().is_empty() || !is_one_line(command) {
        return Err(WslError::InvalidStartupCommand);
    }
    let mut args = shell_args(distro, cwd)?;
    args.extend(["-c", STARTUP_SCRIPT, "meguri", command].map(String::from));
    Ok(args)
}

const STARTUP_SCRIPT: &str = concat!(
    r#"meguri_shell() { builtin printf '\033]133;A\007'; exec bash -li; }; "#,
    r#"trap meguri_shell INT; builtin eval -- "$1"; meguri_shell"#
);

const PRESET_PROBE_PREFIX: &str = "MEGURI_PRESET_COMMANDS:";
const PRESET_PROBE: &str = concat!(
    "builtin printf '\\nMEGURI_PRESET_COMMANDS:'; ",
    "for name in claude codex copilot opencode agy; do case $(builtin type -t -- \"$name\") in ",
    "alias|function) ;; ",
    "file) executable=$(builtin command -v -- \"$name\"); [[ -f $executable && -x $executable ]] || continue ;; ",
    "*) continue ;; esac; builtin printf ' %s' \"$name\"; done; builtin printf '\\n'",
);

/// 起動プリセットと同じディストリビューション・作業ディレクトリ・対話ログインシェルでコマンドを探す
pub fn preset_probe_args(distro: Option<&str>, cwd: &str) -> Result<Vec<String>, WslError> {
    let mut args = shell_args(distro, cwd)?;
    args.extend(["-c", PRESET_PROBE].map(String::from));
    Ok(args)
}

/// シェルの起動時などに出た文言を飛ばし、確認結果の行だけを読む
pub fn parse_preset_probe(stdout: &str) -> Option<Vec<String>> {
    let commands = stdout.lines().rev().find_map(|line| line.strip_prefix(PRESET_PROBE_PREFIX))?;
    Some(commands.split_ascii_whitespace().map(String::from).collect())
}

/// WSL 側でプログラムを直接実行するための引数（シェルを経由しない）
pub fn exec_args(distro: Option<&str>, argv: &[&str]) -> Result<Vec<String>, WslError> {
    let mut args = distro_args(distro)?;
    args.push("-e".into());
    args.extend(argv.iter().map(|a| a.to_string()));
    Ok(args)
}

/// 既定のディストリビューション名とホームディレクトリを 2 行で出すコマンド
pub const PRINT_DISTRO_AND_HOME: [&str; 3] = ["sh", "-c", "printf '%s\\n%s\\n' \"$WSL_DISTRO_NAME\" \"$HOME\""];

/// [`PRINT_DISTRO_AND_HOME`] の出力を (ディストリビューション, ホーム) に分ける
pub fn parse_distro_and_home(stdout: &str) -> Option<(String, String)> {
    let mut lines = stdout.lines().map(|l| l.trim_end_matches('\r'));
    let distro = lines.next()?.trim();
    let home = lines.next()?.trim();
    (!distro.is_empty() && home.starts_with('/')).then(|| (distro.into(), home.into()))
}

/// 改行・制御文字・行や段落の区切り（U+2028・U+2029）を含まない 1 行か。Windows のコマンドラインを経由して WSL に
/// 渡す引数は、これを満たすものに限る（行の区切りで、渡した先のシェルや CLI が別の行として読まないように）
pub fn is_one_line(text: &str) -> bool {
    !text.chars().any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

/// ディストリビューション名に使える形か（英数字と `-` `_` `.`。`.` と `..` は不可）
pub(crate) fn is_valid_distro(distro: &str) -> bool {
    !distro.is_empty()
        && distro != "."
        && distro != ".."
        && distro.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn distro_args(distro: Option<&str>) -> Result<Vec<String>, WslError> {
    match distro.map(str::trim) {
        None | Some("") => Ok(Vec::new()),
        Some(d) if is_valid_distro(d) => Ok(vec!["-d".into(), d.into()]),
        Some(d) => Err(WslError::InvalidDistro(d.into())),
    }
}

fn check_cwd(cwd: &str) -> Result<&str, WslError> {
    // `wsl.exe --cd` は `~` だけを特別扱いする（`~/foo` は展開しない）
    if (cwd == "~" || cwd.starts_with('/')) && !cwd.contains('\0') {
        Ok(cwd)
    } else {
        Err(WslError::InvalidCwd(cwd.into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 既定のディストリビューションでホームを開く() {
        assert_eq!(shell_args(None, "~").unwrap(), ["--cd", "~", "-e", "env", BROWSER_ENV, "bash", "-li"]);
        assert_eq!(shell_args(Some("  "), "~").unwrap(), ["--cd", "~", "-e", "env", BROWSER_ENV, "bash", "-li"]);
    }

    #[test]
    fn ディストリビューションと絶対パスを指定する() {
        assert_eq!(
            shell_args(Some("Ubuntu-24.04"), "/home/me/repo with space").unwrap(),
            ["-d", "Ubuntu-24.04", "--cd", "/home/me/repo with space", "-e", "env", BROWSER_ENV, "bash", "-li"]
        );
    }

    #[test]
    fn プリセットはシェルに独立した引数として渡す() {
        let command = r#"printf '%s\n' "文字と空白" | cat"#;
        assert_eq!(
            startup_shell_args(Some("Ubuntu"), "/home/me/repo with space", command).unwrap(),
            [
                "-d",
                "Ubuntu",
                "--cd",
                "/home/me/repo with space",
                "-e",
                "env",
                BROWSER_ENV,
                "bash",
                "-li",
                "-c",
                STARTUP_SCRIPT,
                "meguri",
                command,
            ]
        );
    }

    #[test]
    fn プリセットは空や制御文字を受け付けない() {
        for command in ["", "   ", "claude\ncodex", "claude\x1b", "claude\u{2028}codex"] {
            assert_eq!(startup_shell_args(None, "~", command), Err(WslError::InvalidStartupCommand));
        }
    }

    #[test]
    fn 一行の文字だけを受け付ける() {
        assert!(is_one_line("claude '日本語 と 空白'"));
        assert!(is_one_line(""));
        for bad in ["a\nb", "a\rb", "a\tb", "a\x1bb", "a\u{7f}b", "a\u{85}b", "a\u{2028}b", "a\u{2029}b"] {
            assert!(!is_one_line(bad), "{bad:?}");
        }
    }

    #[test]
    fn プリセットの確認はシェルが出したほかの文を読み飛ばす() {
        assert_eq!(
            parse_preset_probe("claude は起動・未定\r\nMEGURI_PRESET_COMMANDS: claude copilot\r\nログアウト\r\n"),
            Some(vec!["claude".into(), "copilot".into()])
        );
        assert_eq!(parse_preset_probe("MEGURI_PRESET_COMMANDS:\n"), Some(Vec::new()));
        assert_eq!(parse_preset_probe("シェルを開けません\n"), None);
    }

    #[cfg(unix)]
    #[test]
    fn プリセットの確認は実行できないファイルを除き関数は実行せずに見つける() {
        use std::os::unix::fs::PermissionsExt;

        let suffix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("meguri-preset-probe-{}-{suffix}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("codex"), "exit 1\n").unwrap();
        let copilot = dir.join("copilot");
        std::fs::write(&copilot, "exit 1\n").unwrap();
        std::fs::set_permissions(copilot, std::fs::Permissions::from_mode(0o700)).unwrap();
        let script = format!("PATH=$1; claude() {{ exit 1; }}; {PRESET_PROBE}");
        let output = std::process::Command::new("bash")
            .args(["--noprofile", "--norc", "-c", &script, "meguri"])
            .arg(&dir)
            .env_remove("BASH_ENV")
            .output()
            .unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        assert!(output.status.success());
        assert_eq!(
            parse_preset_probe(&String::from_utf8(output.stdout).unwrap()),
            Some(vec!["claude".into(), "copilot".into()])
        );
    }

    #[test]
    fn 相対パスやチルダ付きのパスは受け付けない() {
        for p in ["", "repo", "~/repo", "C:\\Users", "/a\0b"] {
            assert_eq!(shell_args(None, p), Err(WslError::InvalidCwd(p.into())), "{p:?}");
        }
    }

    #[test]
    fn プログラムを直接実行する() {
        assert_eq!(
            exec_args(Some("Ubuntu"), &PRINT_DISTRO_AND_HOME).unwrap(),
            ["-d", "Ubuntu", "-e", "sh", "-c", r#"printf '%s\n%s\n' "$WSL_DISTRO_NAME" "$HOME""#]
        );
    }

    #[test]
    fn ディストリビューション名とホームを読む() {
        assert_eq!(parse_distro_and_home("Ubuntu\n/home/me\n"), Some(("Ubuntu".into(), "/home/me".into())));
        assert_eq!(parse_distro_and_home("Ubuntu\r\n/home/me\r\n"), Some(("Ubuntu".into(), "/home/me".into())));
        assert_eq!(parse_distro_and_home("\n/home/me\n"), None);
        assert_eq!(parse_distro_and_home("Ubuntu\n"), None);
    }

    #[test]
    fn ディストリビューション名に記号を含めない() {
        for d in ["Ubuntu --exec rm", ".", ".."] {
            assert!(matches!(shell_args(Some(d), "~"), Err(WslError::InvalidDistro(_))), "{d:?}");
        }
    }
}
