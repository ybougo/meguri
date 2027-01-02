//! クリップボードの画像を、ターミナルのディストリビューションの一時フォルダにファイルとして置く（WSL で動く CLI は
//! Windows のクリップボードの画像を読めないので、パスを貼って渡す）。

use crate::path::shell_quote;
use crate::wsl::{self, WslError};

/// 画像を置くフォルダ。WSL を起動し直すと消える場所にし、置くたびに古いものも消す
pub const PASTE_DIR: &str = "/tmp/meguri-paste";

/// 置いた画像を消すまでの日数（置くたびに、これより古いものを消す）
pub const KEEP_DAYS: u32 = 7;

/// 標準入力の PNG を `$1/$2` に書き、書いたパスを出す。フォルダは自分だけが読めるようにし、ほかの利用者が作った
/// ものやシンボリックリンクには書かず、代わりに `$1.<6 文字>` のフォルダを作って置く（/tmp は共有なので）。同じ名前のファイルがあれば上書きせずに失敗する。
/// 書きかけ（`.part`）に書き終えてから名前を付け、途中で失敗したら（空き容量が尽きたなど）書きかけを消す（消すのは
/// 自分で作った書きかけだけ。同じ名前で並んで動いたほかの書きかけは消さない）。
/// 置くたびに、`$3` 日より古い画像（残った書きかけも）を消す
const SCRIPT: &str = include_str!("../../scripts/paste.sh");

/// 置くファイルの名前（`paste-<ミリ秒>.png`）
pub fn paste_name(millis: u128) -> String {
    format!("paste-{millis}.png")
}

/// 画像を置くコマンドの引数（PNG は標準入力で渡す）
pub fn paste_image_args(distro: Option<&str>, name: &str) -> Result<Vec<String>, WslError> {
    wsl::exec_args(distro, &["sh", "-c", SCRIPT, "meguri", PASTE_DIR, name, &KEEP_DAYS.to_string()])
}

/// 置いたファイルのパスを、ターミナルに貼る文にする（引用して、最後に空白を足す。落としたファイルと同じ形）。
/// 置いたフォルダの外のパスや、1 行でないものは貼らない
pub fn pasted_text(stdout: &[u8]) -> Option<String> {
    let out = String::from_utf8_lossy(stdout);
    let path = out.lines().last()?.trim_end_matches('\r');
    let rest = path.strip_prefix(PASTE_DIR)?;
    // ほかの利用者が先にフォルダを作っていたときの `<フォルダ>.<6 文字>`
    let other = |r: &str| r.len() == 6 && r.bytes().all(|b| b.is_ascii_alphanumeric());
    let (folder, inside) = rest.split_once('/')?;
    if !(folder.is_empty() || folder.strip_prefix('.').is_some_and(other)) {
        return None;
    }
    (!inside.is_empty() && !inside.contains('/') && wsl::is_one_line(path)).then(|| format!("{} ", shell_quote(path)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::process::{Command, Stdio};

    fn run(dir: &str, name: &str, input: &[u8]) -> std::process::Output {
        let mut child = Command::new("sh")
            .args(["-c", SCRIPT, "meguri", dir, name, "7"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        // 書く前にスクリプトが止まる（使えないフォルダなど）と、書き込みは失敗する
        let _ = child.stdin.take().unwrap().write_all(input);
        child.wait_with_output().unwrap()
    }

    #[test]
    fn 画像を書いてパスを出し古いものを消す() {
        let tmp = std::env::temp_dir().join(format!("meguri-paste-test-{}", std::process::id()));
        let dir = tmp.join("paste");
        std::fs::create_dir_all(&dir).unwrap();
        let old = dir.join("paste-1.png");
        std::fs::write(&old, b"old").unwrap();
        let touched = Command::new("touch").args(["-d", "8 days ago"]).arg(&old).status().unwrap();
        assert!(touched.success());
        let kept = dir.join("paste-2.png");
        std::fs::write(&kept, b"new").unwrap();

        let dir_s = dir.to_str().unwrap();
        let out = run(dir_s, "paste-3.png", b"\x89PNG");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), format!("{dir_s}/paste-3.png"));
        assert_eq!(std::fs::read(dir.join("paste-3.png")).unwrap(), b"\x89PNG");
        assert!(!old.exists());
        assert!(kept.exists());
        // 同じ名前があれば上書きしない。書きかけは残さない
        assert!(!run(dir_s, "paste-3.png", b"x").status.success());
        assert_eq!(std::fs::read(dir.join("paste-3.png")).unwrap(), b"\x89PNG");
        assert!(!dir.join("paste-3.png.part").exists());

        // シンボリックリンクのフォルダには書かない
        let link = tmp.join("link");
        std::os::unix::fs::symlink(&dir, &link).unwrap();
        let out = run(link.to_str().unwrap(), "paste-4.png", b"x");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(!dir.join("paste-4.png").exists());
        let placed = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        assert!(placed.starts_with(&format!("{}.", link.display())), "{placed}");
        assert_eq!(std::fs::read(&placed).unwrap(), b"x");
        std::fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn 置いたフォルダのパスだけを貼る文にする() {
        assert_eq!(pasted_text(b"/tmp/meguri-paste/paste-1.png\n").as_deref(), Some("/tmp/meguri-paste/paste-1.png "));
        assert_eq!(
            pasted_text(b"/tmp/meguri-paste.aB3xYz/paste-1.png\n").as_deref(),
            Some("/tmp/meguri-paste.aB3xYz/paste-1.png ")
        );
        assert_eq!(pasted_text(b"/tmp/meguri-paste.a/../x/paste-1.png\n"), None);
        assert_eq!(pasted_text(b"/tmp/other/paste-1.png\n"), None);
        assert_eq!(pasted_text(b"/tmp/meguri-paste/a/b.png\n"), None);
        assert_eq!(pasted_text(b"/tmp/meguri-paste/\n"), None);
        assert_eq!(pasted_text(b""), None);
    }

    #[test]
    fn 引数はディストリビューションを指して_sh_で動かす() {
        let args = paste_image_args(Some("Ubuntu"), "paste-1.png").unwrap();
        assert_eq!(&args[..4], ["-d", "Ubuntu", "-e", "sh"]);
        assert_eq!(&args[args.len() - 3..], [PASTE_DIR, "paste-1.png", "7"]);
        assert!(paste_image_args(Some("bad name;"), "x").is_err());
    }
}
