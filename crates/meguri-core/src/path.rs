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

/// ターミナルに落としたファイルを、そのターミナルに貼る形にしたもの
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct DroppedPaths {
    /// WSL のパスをシェルの引数として引用し、空白で区切ってつないだもの（貼れるものがなければ空）
    pub text: String,
    /// そのターミナルから読めるパスに直せないので貼らなかったもの（Windows のパスのまま）
    pub skipped: Vec<String>,
    /// skipped のうち、`wslpath` を動かせて、直せないと答えたドライブのパス（WSL にマウントしていないドライブ）。
    /// `wslpath` を動かせなかったもの（ディストリビューションが分からない・時間切れなど）は含めない（マウントしていない
    /// と決めつけて、マウントを勧めないように）
    pub unmounted: Vec<String>,
}

/// ドライブのパスを `wslpath` で直した結果
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DriveResult {
    /// 直せた
    Converted(String),
    /// `wslpath` が直せないと答えた（マウントしていないドライブ）
    NotMounted,
    /// `wslpath` を動かせなかった（ディストリビューションが分からない・時間切れなど）
    Unknown,
}

/// 落としたファイル 1 つの直し方
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DropPlan {
    /// そのまま WSL のパスにできた（同じディストリビューションの `\\wsl.localhost\…`）
    Ready(String),
    /// ドライブのパス。ターミナルのディストリビューションの `wslpath` で直す（マウント先は WSL の設定で変わるため）
    Drive(String),
    /// 貼らない
    Skip,
}

/// エクスプローラーからターミナルに落としたファイル・フォルダ（Windows のパス）の直し方を決める。`distro` はターミナルの
/// ディストリビューション（分からなければ None）。次のものは、そのターミナルから同じパスでは読めない・貼ると入力を
/// 確定させてしまうので貼らない:
///
/// - ほかのディストリビューションの `\\wsl.localhost\…` のファイルと、ネットワーク共有（UNC）
/// - ディストリビューションが分からないときのファイル（どこで読むかが決まらないため）
/// - 制御文字（改行など）を含むパス（貼り付けを括弧で囲まないプログラムでは、改行で入力が確定するため）
pub fn plan_drop(paths: &[String], distro: Option<&str>) -> Vec<DropPlan> {
    paths
        .iter()
        .map(|p| {
            let Some(distro) = distro.filter(|_| crate::wsl::is_one_line(p)) else { return DropPlan::Skip };
            match from_windows(p) {
                Some(WslLocation { distro: Some(d), path }) if d.eq_ignore_ascii_case(distro) => DropPlan::Ready(path),
                Some(WslLocation { distro: None, .. }) => DropPlan::Drive(p.clone()),
                _ => DropPlan::Skip,
            }
        })
        .collect()
}

/// ドライブのパスを `wslpath -u` で WSL のパスに直すスクリプト（`bash -c` に渡し、引数に Windows のパスを並べる）。
/// パスごとに、直せたら `OK` と WSL のパス、直せなければ（マウントしていないドライブなど）`NG` と空を NUL 区切りで出す。
/// `wslpath` が見つからなければ、すべて `UNK` と空を出す（直せないのか分からないので、マウントしていないとは言わない）。
/// `wslpath` が失敗したら（途中まで出力していても）`NG` にする。出力の終わりに付ける改行は 1 つだけ除く（`$(...)` は
/// 末尾の改行をすべて除くので、`x` を足して守る。パスの中の改行は残し、貼る前の検査で止める）
pub const WSLPATH_SCRIPT: &str = r#"if ! command -v wslpath >/dev/null 2>&1; then for p; do printf 'UNK\0\0'; done; exit 0; fi; for p; do if q=$(wslpath -u "$p" 2>/dev/null; r=$?; printf x; exit $r) && q=${q%x} && q=${q%$'\n'} && [ -n "$q" ] && [ "${q:0:1}" = / ]; then printf 'OK\0%s\0' "$q"; else printf 'NG\0\0'; fi; done"#;

/// 1 回の `wsl.exe` に渡すパスの長さの合計の上限（Windows のコマンドラインは 32,767 文字まで。スクリプトなどの分を残す）
const WSLPATH_BATCH_CHARS: usize = 24_000;

/// ドライブのパスを、1 回の `wsl.exe` のコマンドラインに収まるよう分ける（多くのファイルを落としたときに、起動できずに
/// すべて失敗しないように）
pub fn wslpath_batches<'a>(drive_paths: &[&'a str]) -> Vec<Vec<&'a str>> {
    let mut batches: Vec<Vec<&str>> = Vec::new();
    let mut size = 0;
    for &p in drive_paths {
        let len = p.encode_utf16().count() + 3;
        if batches.is_empty() || size + len > WSLPATH_BATCH_CHARS {
            batches.push(Vec::new());
            size = 0;
        }
        size += len;
        batches.last_mut().expect("直前に足した").push(p);
    }
    batches
}

/// [`WSLPATH_SCRIPT`] を動かす `wsl.exe` の引数
pub fn wslpath_args(distro: &str, drive_paths: &[&str]) -> Result<Vec<String>, crate::wsl::WslError> {
    let mut argv = vec!["bash", "-c", WSLPATH_SCRIPT, "meguri"];
    argv.extend(drive_paths);
    crate::wsl::exec_args(Some(distro), &argv)
}

/// [`WSLPATH_SCRIPT`] の出力を、パスごとの結果にする（UTF-8 として読めないパスは、直せなかったものとする）
pub fn parse_wslpath(stdout: &[u8]) -> Vec<DriveResult> {
    let fields: Vec<&[u8]> = stdout.split(|&b| b == 0).collect();
    fields
        .chunks(2)
        .filter(|pair| pair.len() == 2)
        .map(|pair| match pair[0] {
            b"OK" => String::from_utf8(pair[1].to_vec()).map_or(DriveResult::NotMounted, DriveResult::Converted),
            b"NG" => DriveResult::NotMounted,
            _ => DriveResult::Unknown,
        })
        .collect()
}

/// 直し方と、ドライブのパスを直した結果（[`DropPlan::Drive`] の順。足りなければ動かせなかったものとする）から、
/// 貼る文を作る。直した後のパスに制御文字があるもの（マウント先の名前など）も貼らない
pub fn finish_drop(paths: &[String], plans: &[DropPlan], drives: &[DriveResult]) -> DroppedPaths {
    let mut quoted = Vec::new();
    let mut skipped = Vec::new();
    let mut unmounted = Vec::new();
    let mut converted = drives.iter();
    for (p, plan) in paths.iter().zip(plans) {
        let path = match plan {
            DropPlan::Ready(path) => Some(path.clone()),
            DropPlan::Drive(_) => match converted.next() {
                Some(DriveResult::Converted(path)) => Some(path.clone()),
                Some(DriveResult::NotMounted) => {
                    unmounted.push(p.clone());
                    None
                }
                Some(DriveResult::Unknown) | None => None,
            },
            DropPlan::Skip => None,
        };
        match path.filter(|q| q.starts_with('/') && crate::wsl::is_one_line(q)) {
            Some(path) => quoted.push(shell_quote(&path)),
            None => skipped.push(p.clone()),
        }
    }
    DroppedPaths { text: quoted.join(" "), skipped, unmounted }
}

/// bash の引数として 1 つに読まれるよう引用する。記号のない ASCII のパスはそのまま、それ以外は単一引用符で囲む
/// （中の `'` は `'\''` にする）
pub fn shell_quote(s: &str) -> String {
    let plain = !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_./+:@%,=-".contains(&b));
    if plain { s.into() } else { format!("'{}'", s.replace('\'', "'\\''")) }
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
    fn 落としたファイルはターミナルのディストリビューションで読めるものだけを引用して貼る() {
        let paths: Vec<String> = [
            r"C:\Users\me\shot.png",
            r"\\wsl.localhost\ubuntu\home\me\作業 用",
            r"\\wsl.localhost\Debian\tmp\x",
            r"\\server\share\a.txt",
            r"Z:\net.txt",
            "\\\\wsl.localhost\\Ubuntu\\tmp\\a\nb",
            r"D:\it's (1).txt",
        ]
        .map(String::from)
        .into();
        let plans = plan_drop(&paths, Some("Ubuntu"));
        assert_eq!(plans[0], DropPlan::Drive(paths[0].clone()));
        assert_eq!(plans[1], DropPlan::Ready("/home/me/作業 用".into()));
        assert_eq!(plans[2..4], [DropPlan::Skip, DropPlan::Skip]);
        assert_eq!(plans[5], DropPlan::Skip);
        // Z: はマウントしていない（wslpath が直せない）。D: はマウント先に改行がある
        let drives = parse_wslpath(b"OK\0/mnt/c/Users/me/shot.png\0NG\0\0OK\0/win/d\nx/it's (1).txt\0");
        let dropped = finish_drop(&paths, &plans, &drives);
        assert_eq!(dropped.text, "/mnt/c/Users/me/shot.png '/home/me/作業 用'");
        assert_eq!(dropped.skipped, [&paths[2], &paths[3], &paths[4], &paths[5], &paths[6]].map(|p| p.clone()));
        // マウントしていないと分かったのは Z: だけ（D: は直せたが改行があるので貼らない）
        assert_eq!(dropped.unmounted, [paths[4].clone()]);
    }

    #[test]
    fn ドライブのパスを直せなかったときも同じディストリビューションの_wsl_のパスは貼る() {
        let paths: Vec<String> = [r"C:\a.txt", r"\\wsl.localhost\Ubuntu\tmp"].map(String::from).into();
        let plans = plan_drop(&paths, Some("Ubuntu"));
        let dropped = finish_drop(&paths, &plans, &[DriveResult::Unknown]);
        assert_eq!(dropped.text, "/tmp");
        assert_eq!(dropped.skipped, [paths[0].clone()]);
        // wslpath を動かせなかったものは、マウントしていないと決めつけない
        assert!(dropped.unmounted.is_empty());
    }

    #[test]
    fn ディストリビューションが分からなければ貼らない() {
        let paths: Vec<String> = [r"C:\a.txt", r"\\wsl.localhost\Ubuntu\tmp"].map(String::from).into();
        assert_eq!(plan_drop(&paths, None), [DropPlan::Skip, DropPlan::Skip]);
    }

    #[test]
    fn スクリプトはパスごとに_wslpath_の結果を出す() {
        // wslpath を関数で差し替える（C: は直せる。D: は末尾に改行を含むパス。ほかは直せない）
        // E: は途中まで出力してから失敗する
        let fake = r#"wslpath() { case "$2" in C:*) printf '/mnt/c/x\n' ;; D:*) printf '/mnt/d/a\n\n' ;; E:*) printf '/mnt/e/box'; return 1 ;; *) return 1 ;; esac; }; "#;
        let out = std::process::Command::new("bash")
            .args(["-c", &format!("{fake}{WSLPATH_SCRIPT}"), "meguri", r"C:\x", r"Z:\y", r"D:\a", r"E:\b"])
            .output()
            .unwrap();
        assert_eq!(
            parse_wslpath(&out.stdout),
            [
                DriveResult::Converted("/mnt/c/x".into()),
                DriveResult::NotMounted,
                DriveResult::Converted("/mnt/d/a\n".into()),
                DriveResult::NotMounted
            ]
        );
    }

    #[test]
    fn wslpath_が見つからなければ_マウントしていないとは言わない() {
        let out = std::process::Command::new("bash")
            .args(["-c", &format!("command() {{ return 1; }}; {WSLPATH_SCRIPT}"), "meguri", r"C:\x", r"G:\y"])
            .output()
            .unwrap();
        assert_eq!(parse_wslpath(&out.stdout), [DriveResult::Unknown, DriveResult::Unknown]);
    }

    #[test]
    fn 長いパスの並びはコマンドラインに収まるよう分ける() {
        let long = "C:\\".to_owned() + &"a".repeat(10_000);
        let paths = [long.as_str(), long.as_str(), long.as_str(), "C:\\b"];
        let batches = wslpath_batches(&paths);
        assert_eq!(batches.iter().map(Vec::len).collect::<Vec<_>>(), [2, 2]);
        assert_eq!(batches.concat(), paths);
    }

    #[test]
    fn シェルの引数として引用する() {
        assert_eq!(shell_quote("/home/me/a-b_c.d"), "/home/me/a-b_c.d");
        assert_eq!(shell_quote("/a b"), "'/a b'");
        assert_eq!(shell_quote("/$HOME;`x`"), "'/$HOME;`x`'");
        assert_eq!(shell_quote("/a'b"), r"'/a'\''b'");
        assert_eq!(shell_quote(""), "''");
    }

    #[test]
    fn unc_に戻す() {
        assert_eq!(to_unc("Ubuntu", "/home/me"), r"\\wsl.localhost\Ubuntu\home\me");
        assert_eq!(to_unc("Ubuntu", "/"), r"\\wsl.localhost\Ubuntu\");
    }
}
