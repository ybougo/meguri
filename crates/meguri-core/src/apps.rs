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

#[cfg(test)]
mod tests {
    use super::*;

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
