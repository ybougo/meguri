//! Windows 側のパス（フォルダ選択ダイアログの結果）と WSL 側のパスの変換。

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WslLocation {
    /// ディストリビューション。Windows のドライブを指すときは None（既定のディストリビューションで開く）
    pub distro: Option<String>,
    /// WSL 側の絶対パス
    pub path: String,
}

/// UNC で WSL のファイルを指すときの接頭辞。大文字・小文字は区別しない
const WSL_PREFIXES: [&str; 2] = ["\\\\wsl.localhost\\", "\\\\wsl$\\"];

/// Windows のパスを WSL のパスに直す。
///
/// - `\\wsl.localhost\Ubuntu\home\me` → Ubuntu の `/home/me`（`\\wsl$\` も同じ）
/// - `C:\Users\me` → `/mnt/c/Users/me`（WSL の自動マウント先が既定の `/mnt` である前提）
///
/// それ以外（ネットワーク共有など）は None。
pub fn from_windows(path: &str) -> Option<WslLocation> {
    let path = path.strip_prefix("\\\\?\\UNC\\").map(|rest| format!("\\\\{rest}")).unwrap_or_else(|| path.into());
    let path = path.strip_prefix("\\\\?\\").unwrap_or(&path).replace('/', "\\");

    for prefix in WSL_PREFIXES {
        if path.get(..prefix.len()).is_some_and(|head| head.eq_ignore_ascii_case(prefix)) {
            let rest = &path[prefix.len()..];
            let (distro, tail) = rest.split_once('\\').unwrap_or((rest, ""));
            if distro.is_empty() {
                return None;
            }
            return Some(WslLocation { distro: Some(distro.into()), path: to_slash_path(tail) });
        }
    }

    let mut chars = path.chars();
    let (drive, colon) = (chars.next()?, chars.next()?);
    let rest = chars.as_str();
    if drive.is_ascii_alphabetic() && colon == ':' && (rest.is_empty() || rest.starts_with('\\')) {
        let tail = to_slash_path(rest);
        let drive = drive.to_ascii_lowercase();
        let path = if tail == "/" { format!("/mnt/{drive}") } else { format!("/mnt/{drive}{tail}") };
        return Some(WslLocation { distro: None, path });
    }
    None
}

/// WSL のパスを、Windows から開ける UNC パスにする（ダイアログの初期フォルダ用）
pub fn to_unc(distro: &str, linux_path: &str) -> String {
    let tail = linux_path.trim_start_matches('/').replace('/', "\\");
    format!("\\\\wsl.localhost\\{distro}\\{tail}")
}

/// `a\b\` → `/a/b`。空なら `/`
fn to_slash_path(tail: &str) -> String {
    let parts: Vec<&str> = tail.split('\\').filter(|s| !s.is_empty()).collect();
    format!("/{}", parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn loc(distro: Option<&str>, path: &str) -> Option<WslLocation> {
        Some(WslLocation { distro: distro.map(Into::into), path: path.into() })
    }

    #[test]
    fn wsl_localhost_のパスを直す() {
        assert_eq!(from_windows(r"\\wsl.localhost\Ubuntu\home\me\repo"), loc(Some("Ubuntu"), "/home/me/repo"));
        assert_eq!(from_windows(r"\\WSL.LOCALHOST\Ubuntu\home\me\"), loc(Some("Ubuntu"), "/home/me"));
        assert_eq!(from_windows(r"\\wsl.localhost\Ubuntu"), loc(Some("Ubuntu"), "/"));
        assert_eq!(from_windows(r"\\wsl$\Ubuntu-24.04\tmp"), loc(Some("Ubuntu-24.04"), "/tmp"));
        assert_eq!(from_windows(r"\\?\UNC\wsl.localhost\Ubuntu\srv"), loc(Some("Ubuntu"), "/srv"));
    }

    #[test]
    fn 日本語や空白を含むパスもそのまま残す() {
        assert_eq!(from_windows(r"\\wsl.localhost\Ubuntu\home\me\作業 用"), loc(Some("Ubuntu"), "/home/me/作業 用"));
    }

    #[test]
    fn ドライブのパスは_mnt_に直す() {
        assert_eq!(from_windows(r"C:\Users\me"), loc(None, "/mnt/c/Users/me"));
        assert_eq!(from_windows(r"d:\"), loc(None, "/mnt/d"));
        assert_eq!(from_windows(r"\\?\C:\work"), loc(None, "/mnt/c/work"));
    }

    #[test]
    fn それ以外は扱わない() {
        for p in [r"\\server\share\x", r"\\wsl.localhost\", "relative", "", "C:relative", r"\\wsl.local日本"] {
            assert_eq!(from_windows(p), None, "{p:?}");
        }
    }

    #[test]
    fn unc_に戻す() {
        assert_eq!(to_unc("Ubuntu", "/home/me"), r"\\wsl.localhost\Ubuntu\home\me");
        assert_eq!(to_unc("Ubuntu", "/"), r"\\wsl.localhost\Ubuntu\");
    }
}
