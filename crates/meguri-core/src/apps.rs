//! ほかのアプリで開く（WSL 側に入っている GUI アプリ。画面は WSLg が出す）。

use crate::wsl::{self, WslError};

/// GitKraken でリポジトリを開く `wsl.exe` の引数。
///
/// WSL 側の `gitkraken`（`/usr/bin/gitkraken` → `cli.js`）は GUI を切り離して起動し、すぐ終了する。
/// 起動済みなら、そのウィンドウでリポジトリを開く。
pub fn gitkraken_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, WslError> {
    if !path.starts_with('/') {
        return Err(WslError::InvalidCwd(path.into()));
    }
    wsl::exec_args(distro, &["gitkraken", "--path", path])
}

/// GitKraken が WSL 側に入っているかを確かめる `wsl.exe` の引数（入っていれば終了コード 0）
pub fn gitkraken_check_args(distro: Option<&str>) -> Result<Vec<String>, WslError> {
    wsl::exec_args(distro, &["sh", "-c", "command -v gitkraken >/dev/null"])
}

/// WSLg のウィンドウが GitKraken のものか。Windows 側のタイトルは `GitKraken Desktop (Ubuntu-24.04)` のように
/// 末尾にディストリビューション名が付く。distro が分からないときはディストリビューションを問わない
pub fn is_gitkraken_window(title: &str, distro: Option<&str>) -> bool {
    title.starts_with("GitKraken") && distro.is_none_or(|d| title.ends_with(&format!("({d})")))
}

/// 既定のブラウザで開いてよい URL か。http・https だけを受け付ける（ターミナルに流れてきた出力のリンクを開くので、
/// `file:` や `ms-settings:` のような、ブラウザ以外を動かす形式は開かない）。空白・制御文字を含むもの、長すぎるものも断る。
/// `"` も断る（ShellExecute はブラウザのコマンドラインの `"%1"` に URL を埋めるので、引用を閉じて引数を足せないように。
/// URL の中の `"` は本来 `%22` と書く）
pub fn check_web_url(url: &str) -> Result<&str, String> {
    let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    let scheme_ok = lower.starts_with("http://") || lower.starts_with("https://");
    let host_ok = url.split_once("://").is_some_and(|(_, rest)| !rest.is_empty() && !rest.starts_with('/'));
    if !scheme_ok || !host_ok {
        return Err("http・https のリンクだけを開きます".into());
    }
    if url.len() > 4096 || url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"') {
        return Err("リンクの形が正しくありません".into());
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ブラウザで開く_url_を確かめる() {
        for ok in ["https://example.com", "http://localhost:3000/a?b=c#d", "HTTPS://Example.com/日本"] {
            assert_eq!(check_web_url(ok), Ok(ok), "{ok}");
        }
        for bad in [
            "file:///C:/Windows/System32/calc.exe",
            "ms-settings:privacy",
            "javascript:alert(1)",
            "https://",
            "https:///path",
            "https://a b",
            "https://a\nb",
            r#"https://a"--x"#,
            "httpsx://a",
            "",
        ] {
            assert!(check_web_url(bad).is_err(), "{bad:?}");
        }
        assert!(check_web_url(&format!("https://a/{}", "x".repeat(5000))).is_err());
    }

    #[test]
    fn パスを渡して開く() {
        assert_eq!(
            gitkraken_args(Some("Ubuntu"), "/home/me/repo with space").unwrap(),
            ["-d", "Ubuntu", "-e", "gitkraken", "--path", "/home/me/repo with space"]
        );
        assert!(gitkraken_args(None, "~").is_err());
        assert!(gitkraken_args(None, "--help").is_err());
    }

    #[test]
    fn gitkraken_のウィンドウを見分ける() {
        assert!(is_gitkraken_window("GitKraken Desktop (Ubuntu-24.04)", Some("Ubuntu-24.04")));
        assert!(is_gitkraken_window("GitKraken Desktop (Ubuntu-24.04)", None));
        assert!(!is_gitkraken_window("GitKraken Desktop (Debian)", Some("Ubuntu-24.04")));
        assert!(!is_gitkraken_window("meguri - GitKraken", None));
    }
}
