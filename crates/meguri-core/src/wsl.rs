//! `wsl.exe` の起動引数を組み立てる。

use std::fmt;

pub const PROGRAM: &str = "wsl.exe";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WslError {
    /// 作業ディレクトリが `~` でも絶対パスでもない
    InvalidCwd(String),
    /// ディストリビューション名に使えない文字がある
    InvalidDistro(String),
}

impl fmt::Display for WslError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidCwd(p) => write!(f, "作業ディレクトリは ~ か / で始まる WSL のパスにしてください: {p:?}"),
            Self::InvalidDistro(d) => write!(f, "ディストリビューション名が正しくありません: {d:?}"),
        }
    }
}

impl std::error::Error for WslError {}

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

fn distro_args(distro: Option<&str>) -> Result<Vec<String>, WslError> {
    match distro.map(str::trim) {
        None | Some("") => Ok(Vec::new()),
        Some(d) if d.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) => {
            Ok(vec!["-d".into(), d.into()])
        }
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
        assert!(matches!(shell_args(Some("Ubuntu --exec rm"), "~"), Err(WslError::InvalidDistro(_))));
    }
}
