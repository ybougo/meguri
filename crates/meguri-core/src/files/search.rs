//! 全文検索。worktree の中を `git grep` で探す。
//!
//! git のリポジトリでは untracked のファイルも含め（`--untracked`。無視しているファイルは除く）、git でないフォルダは
//! `--no-index` で探す。WSL に git がないときは `grep -r` で探す（ターミナルとファイルのモードと同じく、git がなくても使えるように）。
//! 結果の数と行の長さには上限を設ける（大きなリポジトリや、1 行の長い圧縮したファイルでも、画面に送る量が増えすぎないように）。

use crate::error::AppError;
use crate::wsl::{self, WslError};
use serde::{Deserialize, Serialize};

/// 結果の行の数の上限
pub const MAX_HITS: usize = 2000;

/// 1 行に出す文字の数の上限
pub const MAX_LINE_CHARS: usize = 1000;

/// WSL 側で 1 行（パスを含む）を切る長さ（バイト）。行の長さで出力が増えすぎないように、WSL の中で切ってから送る。
/// [`SEARCH_SCRIPT`] の `cut` と同じ値にする
const CUT_BYTES: usize = 4096;

/// 探す文字の長さの上限
const MAX_QUERY_CHARS: usize = 1000;

/// 探すもの
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct SearchQuery {
    pub text: String,
    /// 大文字と小文字を区別する
    pub case_sensitive: bool,
    /// 単語として一致するものだけ
    pub whole_word: bool,
    /// 正規表現（POSIX の拡張正規表現）として読む。でなければ文字どおり
    pub regex: bool,
}

/// 一致した行
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct SearchHit {
    /// 行番号（1 から）
    pub line: u32,
    /// 行の中身（長い行は切る。行末の改行は除く）
    pub text: String,
    /// 長いので行の途中で切った
    pub clipped: bool,
}

/// 一致した行のあるファイル
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct SearchFile {
    /// 探した場所（worktree）からのパス
    pub path: String,
    pub hits: Vec<SearchHit>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct SearchResult {
    pub files: Vec<SearchFile>,
    /// 上限（[`MAX_HITS`] 行）を超えたので、残りを出していない
    pub truncated: bool,
}

/// WSL 側で `bash -s` の標準入力に渡すスクリプト。引数は $1 が探す場所、$2 が読む行の数、残りが grep のオプションとパターン。
///
/// 出力は 1 行に 1 件で、`パス NUL 行番号 (NUL か :) 行の中身`（`git grep -z` は行番号の後も NUL、`grep -Z` は `:`）。
/// 行は [`CUT_BYTES`] で切り、読む行の数で打ち切る（`head` が閉じると grep も止まる。上限に達したら後ろのファイルは読まない）。
/// 一致がない（終了コード 1）・打ち切った（SIGPIPE の 141）は成功とし、それ以外は 2 で終わる（理由は stderr）。
///
/// アプリが開けない名前（パスの検査で拒むもの: UTF-8 として読めない・制御文字（C0・DEL・C1）・`\` を含む）のファイルの行は、
/// `head` の前で除く（読む側で除くと、それらの一致が打ち切りの行数を使い切り、後ろの一致が出なくなるため）。
/// 除くのは grep の出力を流しながら行うので、上限に達するまでに読んだ分だけで済む。判定はロケールによらないよう、
/// 行の先頭から NUL までが、開ける文字の UTF-8 のバイト列だけでできているかをバイトの正規表現（`LC_ALL=C`）で見る。
/// 開ける文字は、`\` を除く表示できる ASCII と、U+00A0 以上（サロゲートと長すぎる表し方を除く）。
///
/// 名前に改行を含むファイル・ディレクトリは、出力の 1 件が改行で分かれ、後ろの部分だけが別のパスの行に見えるので、grep が
/// 読む前に除く（git は除外の pathspec、grep は `--exclude`・`--exclude-dir`）。前もって除くのは改行だけにし、ほかの判定は
/// 後段に任せる（`[[:cntrl:]]` で除くと、grep は UTF-8 のロケールで U+2028・U+2029 も制御文字とみなし、パスの検査を
/// 通る名前まで除いてしまう）
pub const SEARCH_SCRIPT: &str = r#"
meguri_search() {
export GIT_OPTIONAL_LOCKS=0 LC_ALL=C.UTF-8
export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false GIT_CONFIG_KEY_1=log.showSignature GIT_CONFIG_VALUE_1=false
cd -- "$1" || exit 3
max=$2
shift 2
local keep=^\(
keep+=$'[\x5d-\x7e\x20-\x5b]'\|$'\xc2[\xa0-\xbf]'\|$'[\xc3-\xdf][\x80-\xbf]'\|$'\xe0[\xa0-\xbf][\x80-\xbf]'\|
keep+=$'[\xe1-\xec\xee\xef][\x80-\xbf][\x80-\xbf]'\|$'\xed[\x80-\x9f][\x80-\xbf]'\|$'\xf0[\x90-\xbf][\x80-\xbf][\x80-\xbf]'\|
keep+=$'[\xf1-\xf3][\x80-\xbf][\x80-\xbf][\x80-\xbf]'\|$'\xf4[\x80-\x8f][\x80-\xbf][\x80-\xbf]'
keep+=\)\*$'[^\x01-\xff]'
meguri_find "$@" | LC_ALL=C grep -a -E -e "$keep" | cut -b 1-4096 | head -n "$max"
case ${PIPESTATUS[0]} in 0|1|141) exit 0 ;; *) exit 2 ;; esac
}
meguri_find() {
local skip=($':(exclude,glob)**/*\n*' $':(exclude,glob)**/*\n*/**')
if ! command -v git >/dev/null 2>&1; then
  grep -r -n -I -Z --exclude-dir=.git --exclude=$'*\n*' --exclude-dir=$'*\n*' "$@" -- .
elif [ "$(git rev-parse --is-inside-work-tree 2>/dev/null)" = true ]; then
  git grep -z -n -I --no-color --no-column --untracked "$@" -- . "${skip[@]}"
else
  git grep -z -n -I --no-color --no-column --no-index --exclude-standard "$@" -- . "${skip[@]}"
fi
}
meguri_search "$@"
"#;

/// スクリプトの終了コード: 探す場所に入れない（消えた・名前が変わった）
pub const SEARCH_NO_DIR: i32 = 3;

/// [`SEARCH_SCRIPT`] を動かす `wsl.exe` の引数。スクリプトは標準入力に渡す。
/// 探す文字は 1 行（制御文字なし）に限る（Windows のコマンドライン経由で渡すため）
pub fn search_args(distro: Option<&str>, root: &str, query: &SearchQuery) -> Result<Vec<String>, AppError> {
    let text = &query.text;
    if text.is_empty() || text.chars().count() > MAX_QUERY_CHARS {
        return Err(AppError::other(format!("探す文字は 1 文字以上 {MAX_QUERY_CHARS} 文字以下にしてください")));
    }
    if text.chars().any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')) {
        return Err(AppError::other("探す文字は改行や制御文字を含まない 1 行にしてください"));
    }
    let max = (MAX_HITS + 1).to_string();
    let mut argv = vec!["bash", "-s", "--", root, &max];
    if !query.case_sensitive {
        argv.push("-i");
    }
    if query.whole_word {
        argv.push("-w");
    }
    argv.push(if query.regex { "-E" } else { "-F" });
    argv.extend(["-e", text]);
    wsl::exec_args(distro, &argv).map_err(|e: WslError| e.into())
}

/// [`SEARCH_SCRIPT`] の出力を読む。同じファイルの行をまとめる（grep はファイルごとに続けて出す）。
///
/// 1 件は `パス NUL 行番号 (NUL か :) 行の中身 改行` で、パスには改行も含められる（`-z` はパスをそのまま出す）。
/// 改行で先に分けると、`first<改行>second.txt` の一致を `second.txt` のものと読み違えるので、NUL までをパスとして読む。
/// UTF-8 として読めない・制御文字や `\` を含むパスのファイルはアプリで開けない（パスの検査で拒む）ので、結果に出さない
/// （スクリプトでも除く）。
/// 行の数が上限を超えていれば（`head` が打ち切った）、読めた件数によらず打ち切ったとする
pub fn parse_search(stdout: &[u8]) -> SearchResult {
    let mut files: Vec<SearchFile> = Vec::new();
    let mut count = 0;
    let mut truncated = stdout.iter().filter(|&&b| b == b'\n').count() > MAX_HITS;
    let mut rest = stdout;
    while let Some(nul) = rest.iter().position(|&b| b == 0) {
        let path = &rest[..nul];
        let after = &rest[nul + 1..];
        let end = after.iter().position(|&b| b == b'\n').unwrap_or(after.len());
        let record = &after[..end];
        rest = after.get(end + 1..).unwrap_or_default();
        let digits = record.iter().take_while(|b| b.is_ascii_digit()).count();
        let Ok(line) = std::str::from_utf8(&record[..digits]).unwrap_or_default().parse::<u32>() else { continue };
        if !matches!(record.get(digits), Some(b'\0' | b':')) {
            continue;
        }
        // UTF-8 として読めない名前は、読めない所を置き換えると別のファイルを指すので出さない
        let Ok(path) = std::str::from_utf8(path) else { continue };
        if path.chars().any(|c| c.is_control() || c == '\\') {
            continue;
        }
        if count == MAX_HITS {
            truncated = true;
            break;
        }
        count += 1;
        // WSL の中の cut は、改行で区切った 1 行（パスの後ろの部分から行の中身まで）を切る
        let cut = path.len() + 1 + record.len() >= CUT_BYTES;
        let (text, clipped) = clip(&record[digits + 1..], cut);
        let path = path.strip_prefix("./").unwrap_or(path);
        let hit = SearchHit { line, text, clipped };
        match files.last_mut() {
            Some(f) if f.path == path => f.hits.push(hit),
            _ => files.push(SearchFile { path: path.into(), hits: vec![hit] }),
        }
    }
    SearchResult { files, truncated }
}

/// 行の中身を [`MAX_LINE_CHARS`] 文字までにする。WSL の中で切った行（cut）は、切れ目で壊れた文字を落とす
fn clip(bytes: &[u8], cut: bool) -> (String, bool) {
    let bytes = bytes.strip_suffix(b"\r").unwrap_or(bytes);
    let mut text = String::from_utf8_lossy(bytes).into_owned();
    if cut {
        while text.ends_with('\u{FFFD}') {
            text.pop();
        }
    }
    match text.char_indices().nth(MAX_LINE_CHARS) {
        Some((at, _)) => {
            text.truncate(at);
            (text, true)
        }
        None => (text, cut),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::SAFE_CONFIG_ENV;
    use crate::git::testutil::{Sandbox, run_like_wsl};

    fn query(text: &str) -> SearchQuery {
        SearchQuery { text: text.into(), case_sensitive: false, whole_word: false, regex: false }
    }

    fn run(sb: &Sandbox, dir: &str, q: &SearchQuery) -> std::process::Output {
        run_like_wsl(&search_args(None, &sb.path(dir), q).unwrap(), SEARCH_SCRIPT, &sb.0)
    }

    fn hits(result: &SearchResult) -> Vec<(String, u32, String)> {
        result.files.iter().flat_map(|f| f.hits.iter().map(|h| (f.path.clone(), h.line, h.text.clone()))).collect()
    }

    #[test]
    fn 仕込まれたコマンドを動かさない設定を渡す() {
        for kv in SAFE_CONFIG_ENV {
            assert!(SEARCH_SCRIPT.contains(kv), "{kv}");
        }
        assert!(SEARCH_SCRIPT.contains(&format!("cut -b 1-{CUT_BYTES} ")));
    }

    #[test]
    fn 探す文字を検査する() {
        assert!(search_args(None, "/r", &query("")).is_err());
        assert!(search_args(None, "/r", &query("a\nb")).is_err());
        assert!(search_args(None, "/r", &query(&"a".repeat(MAX_QUERY_CHARS + 1))).is_err());
        let args = search_args(None, "/r", &query("-n")).unwrap();
        assert_eq!(args[args.len() - 4..], ["-i", "-F", "-e", "-n"]);
        let q = SearchQuery { text: "a.c".into(), case_sensitive: true, whole_word: true, regex: true };
        let args = search_args(Some("Ubuntu"), "/r", &q).unwrap();
        assert_eq!(args[args.len() - 4..], ["-w", "-E", "-e", "a.c"]);
    }

    #[test]
    fn 出力を読む() {
        let out = b"a.txt\x001\x00hello\r\na.txt\x003\x00x:hello\nd ir/b.txt\x0012\x00\n./c.txt\x007:grep\nbad\n";
        let got = parse_search(out);
        assert!(!got.truncated);
        assert_eq!(
            hits(&got),
            [
                ("a.txt".into(), 1, "hello".into()),
                ("a.txt".into(), 3, "x:hello".into()),
                ("d ir/b.txt".into(), 12, String::new()),
                ("c.txt".into(), 7, "grep".into()),
            ]
        );
        assert_eq!(got.files.len(), 3);
    }

    #[test]
    fn 改行を含むパスを別のファイルと読み違えない() {
        let out = b"first\nsecond.txt\x001\x00hit\nsecond.txt\x002\x00hit2\n";
        assert_eq!(hits(&parse_search(out)), [("second.txt".into(), 2, "hit2".into())]);
        // `\` を含むパスも開けないので出さない
        assert!(parse_search(b"a\\b.txt\x001\x00hit\n").files.is_empty());

        let sb = Sandbox::new("search-newline");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        std::fs::write(sb.0.join("repo/first\nsecond.txt"), "hello\n").unwrap();
        std::fs::write(sb.0.join("repo/second.txt"), "other\nhello\n").unwrap();
        let out = run(&sb, "repo", &query("hello"));
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(hits(&parse_search(&out.stdout)), [("second.txt".into(), 2, "hello".into())]);
    }

    #[test]
    fn 長い行と多い結果を切る() {
        let long = format!("f\x001\x00{}\n", "あ".repeat(MAX_LINE_CHARS + 5));
        let got = parse_search(long.as_bytes());
        let hit = &got.files[0].hits[0];
        assert!(hit.clipped);
        assert_eq!(hit.text.chars().count(), MAX_LINE_CHARS);

        // WSL の中で切った行は、切れ目で壊れた文字を落とす
        let mut cut = b"f\x001\x00".to_vec();
        cut.extend("あ".repeat(CUT_BYTES / 3).as_bytes());
        cut.truncate(CUT_BYTES);
        let hit = &parse_search(&cut).files[0].hits[0];
        assert!(hit.clipped);
        assert!(!hit.text.contains('\u{FFFD}'));

        let many: String = (1..=MAX_HITS + 1).map(|i| format!("f\x00{i}\x00x\n")).collect();
        let got = parse_search(many.as_bytes());
        assert!(got.truncated);
        assert_eq!(got.files[0].hits.len(), MAX_HITS);
    }

    #[test]
    fn リポジトリを探す() {
        let sb = Sandbox::new("search");
        std::fs::create_dir_all(sb.0.join("repo/sub dir")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        std::fs::write(sb.0.join("repo/a.txt"), "Hello world\nfoo\nhello: again\n").unwrap();
        std::fs::write(sb.0.join("repo/sub dir/b.txt"), "xhello\n").unwrap();
        std::fs::write(sb.0.join("repo/bin.dat"), b"hello\0\x01").unwrap();
        std::fs::write(sb.0.join("repo/.gitignore"), "ignored.txt\n").unwrap();
        std::fs::write(sb.0.join("repo/ignored.txt"), "hello\n").unwrap();
        sb.git("repo", &["add", "a.txt", ".gitignore"]);
        // untracked のファイルも探す（無視しているもの・バイナリは除く）
        std::fs::write(sb.0.join("repo/u.txt"), "hello untracked\n").unwrap();

        let out = run(&sb, "repo", &query("hello"));
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let got = parse_search(&out.stdout);
        assert_eq!(
            hits(&got),
            [
                ("a.txt".into(), 1, "Hello world".into()),
                ("a.txt".into(), 3, "hello: again".into()),
                ("sub dir/b.txt".into(), 1, "xhello".into()),
                ("u.txt".into(), 1, "hello untracked".into()),
            ]
        );

        // 大文字と小文字の区別・単語・正規表現
        let q = SearchQuery { text: "hello".into(), case_sensitive: true, whole_word: true, regex: false };
        let got = parse_search(&run(&sb, "repo", &q).stdout);
        assert_eq!(hits(&got).iter().map(|h| (h.0.as_str(), h.1)).collect::<Vec<_>>(), [("a.txt", 3), ("u.txt", 1)]);
        let q = SearchQuery { text: "^h.l+o:".into(), case_sensitive: false, whole_word: false, regex: true };
        assert_eq!(hits(&parse_search(&run(&sb, "repo", &q).stdout)).len(), 1);
        // 文字どおりに探すときは、正規表現の記号もそのまま
        assert!(parse_search(&run(&sb, "repo", &query("h.llo")).stdout).files.is_empty());

        // 一致しないときは成功で空。正規表現の誤りは失敗
        let out = run(&sb, "repo", &query("nothing-here"));
        assert!(out.status.success());
        assert!(parse_search(&out.stdout).files.is_empty());
        let q = SearchQuery { text: "(".into(), case_sensitive: false, whole_word: false, regex: true };
        let out = run(&sb, "repo", &q);
        assert_eq!(out.status.code(), Some(2));
        assert!(!out.stderr.is_empty());

        // 探す場所がない
        assert_eq!(run(&sb, "gone", &query("x")).status.code(), Some(SEARCH_NO_DIR));
    }

    #[test]
    fn git_でないフォルダを探す() {
        let sb = Sandbox::new("search-noindex");
        std::fs::create_dir_all(sb.0.join("plain/d")).unwrap();
        std::fs::write(sb.0.join("plain/d/x.md"), "one\nfind me\n").unwrap();
        let out = run(&sb, "plain", &query("FIND"));
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(hits(&parse_search(&out.stdout)), [("d/x.md".into(), 2, "find me".into())]);
    }

    #[test]
    fn git_がないときは_grep_で探す() {
        use std::os::unix::ffi::OsStrExt;
        let sb = Sandbox::new("search-nogit");
        std::fs::create_dir_all(sb.0.join("plain/.git")).unwrap();
        std::fs::create_dir_all(sb.0.join("bin")).unwrap();
        std::fs::write(sb.0.join("plain/a.txt"), "x\nFind me\n").unwrap();
        std::fs::write(sb.0.join("plain/c\tx.txt"), "find me\n").unwrap();
        let bad = std::ffi::OsStr::from_bytes(b"plain/bad\xff.txt");
        std::fs::write(sb.0.join(bad), "find me\n").unwrap();
        std::fs::write(sb.0.join("plain/.git/config"), "find me\n").unwrap();
        // パスの検査を通る名前は探す（UTF-8 のロケールの grep は U+2028・U+2029 を制御文字とみなすが、除かない）
        std::fs::write(sb.0.join("plain/ls\u{2028}.txt"), "find me\n").unwrap();
        std::fs::write(sb.0.join("plain/ps\u{2029}.txt"), "find me\n").unwrap();
        // 改行を含む名前のファイル・ディレクトリは、別のパスの行に見えないよう除く（読めないバイトとの組み合わせも）
        std::fs::write(sb.0.join("plain/nl\nsecond.txt"), "find me\n").unwrap();
        std::fs::create_dir_all(sb.0.join(std::ffi::OsStr::from_bytes(b"plain/d\xff\nir"))).unwrap();
        std::fs::write(sb.0.join(std::ffi::OsStr::from_bytes(b"plain/d\xff\nir/in.txt")), "find me\n").unwrap();
        std::fs::write(sb.0.join("plain/second.txt"), "other\n").unwrap();
        std::fs::write(sb.0.join("plain/in.txt"), "other\n").unwrap();
        // git を除いた PATH（スクリプトが使うものだけを置く）
        let which = |tool: &str| {
            let found =
                std::process::Command::new("bash").args(["-c", &format!("command -v {tool}")]).output().unwrap();
            String::from_utf8_lossy(&found.stdout).trim().to_owned()
        };
        for tool in ["grep", "cut", "head"] {
            std::os::unix::fs::symlink(which(tool), sb.0.join("bin").join(tool)).unwrap();
        }
        let args = search_args(None, &sb.path("plain"), &query("find")).unwrap();
        let i = args.iter().position(|a| a == "bash").unwrap();
        let mut child = std::process::Command::new(which("bash"))
            .args(&args[i + 1..])
            .env("PATH", sb.path("bin"))
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        std::io::Write::write_all(&mut child.stdin.take().unwrap(), SEARCH_SCRIPT.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        // grep -r はディレクトリの読み出しの順に出すので、並べてから比べる
        let mut got = hits(&parse_search(&out.stdout));
        got.sort();
        assert_eq!(
            got,
            [
                ("a.txt".into(), 2, "Find me".into()),
                ("ls\u{2028}.txt".into(), 1, "find me".into()),
                ("ps\u{2029}.txt".into(), 1, "find me".into()),
            ]
        );
    }

    #[test]
    fn 制御文字を含むパスは探さず_上限を使い切らない() {
        let sb = Sandbox::new("search-cntrl");
        std::fs::create_dir_all(sb.0.join("repo/d\tir")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        std::fs::write(sb.0.join("repo/a\tb.txt"), "hit\n".repeat(MAX_HITS + 100)).unwrap();
        std::fs::write(sb.0.join("repo/d\tir/x.txt"), "hit\n").unwrap();
        std::fs::write(sb.0.join("repo/z.txt"), "hit\n").unwrap();
        // 改行を含む名前のディレクトリ（中のファイルは、後ろの部分だけを見ると ir/y.txt に見える）
        std::fs::create_dir_all(sb.0.join("repo/d\nir")).unwrap();
        std::fs::write(sb.0.join("repo/d\nir/y.txt"), "hit\n").unwrap();
        std::fs::create_dir_all(sb.0.join("repo/ir")).unwrap();
        std::fs::write(sb.0.join("repo/ir/y.txt"), "other\n").unwrap();
        sb.git("repo", &["add", "."]);
        let check = |out: std::process::Output| {
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            let got = parse_search(&out.stdout);
            assert!(!got.truncated);
            assert_eq!(hits(&got), [("z.txt".into(), 1, "hit".into())]);
        };
        // 追跡しているもの・git でないフォルダ（--no-index）
        check(run(&sb, "repo", &query("hit")));
        std::fs::remove_dir_all(sb.0.join("repo/.git")).unwrap();
        check(run(&sb, "repo", &query("hit")));
    }

    #[test]
    fn 開けない名前のファイルは上限を使わず_別のファイルとも読み違えない() {
        use std::os::unix::ffi::OsStrExt;
        let sb = Sandbox::new("search-names");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        let repo = sb.0.join("repo");
        let name = |bytes: &[u8]| repo.join(std::ffi::OsStr::from_bytes(bytes));
        // UTF-8 として読めない名前・U+0085（C1 の制御文字）を含む名前に、上限を超える数の一致
        std::fs::write(name(b"bad\xff.txt"), "hit\n".repeat(MAX_HITS + 100)).unwrap();
        std::fs::write(name("c1\u{85}.txt".as_bytes()), "hit\n".repeat(MAX_HITS + 100)).unwrap();
        // `\` を含む名前（Windows から開けない）にも上限を超える数の一致
        std::fs::write(repo.join("back\\slash.txt"), "hit\n".repeat(MAX_HITS + 100)).unwrap();
        // 読めない所を置き換えた名前と同じ名前のファイル（一致しない）
        std::fs::write(name("bad\u{FFFD}.txt".as_bytes()), "other\n").unwrap();
        // パスの検査を通る名前は、表示できない文字（U+2028）を含んでいても探す
        std::fs::write(repo.join("ls\u{2028}.txt"), "hit\n").unwrap();
        std::fs::write(repo.join("に ほん.txt"), "hit\n").unwrap();
        std::fs::write(repo.join("z.txt"), "hit\n").unwrap();
        // 名前はバイトの順（git の並び）
        let check = |out: std::process::Output| {
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            let got = parse_search(&out.stdout);
            assert!(!got.truncated);
            assert_eq!(
                hits(&got),
                [
                    ("ls\u{2028}.txt".into(), 1, "hit".into()),
                    ("z.txt".into(), 1, "hit".into()),
                    ("に ほん.txt".into(), 1, "hit".into())
                ]
            );
        };
        // untracked・追跡しているもの・git でないフォルダ（--no-index）
        check(run(&sb, "repo", &query("hit")));
        sb.git("repo", &["add", "."]);
        check(run(&sb, "repo", &query("hit")));
        std::fs::remove_dir_all(repo.join(".git")).unwrap();
        check(run(&sb, "repo", &query("hit")));
    }

    #[test]
    fn 名前に_glob_の文字があっても文字どおりに探す() {
        let sb = Sandbox::new("search-glob");
        std::fs::create_dir_all(sb.0.join("repo")).unwrap();
        sb.git("repo", &["init", "-q", "-b", "main"]);
        std::fs::write(sb.0.join("repo/[a].txt"), "hit\n").unwrap();
        std::fs::write(sb.0.join("repo/a.txt"), "hit\n").unwrap();
        std::fs::write(sb.0.join("repo/*.md"), "no\n").unwrap();
        std::fs::write(sb.0.join("repo/x.md"), "hit\n").unwrap();
        let got = parse_search(&run(&sb, "repo", &query("hit")).stdout);
        assert_eq!(hits(&got).iter().map(|h| h.0.as_str()).collect::<Vec<_>>(), ["[a].txt", "a.txt", "x.md"]);
    }

    #[test]
    fn 上限で打ち切る() {
        let sb = Sandbox::new("search-many");
        std::fs::create_dir_all(sb.0.join("plain")).unwrap();
        std::fs::write(sb.0.join("plain/many.txt"), "hit\n".repeat(MAX_HITS + 50)).unwrap();
        let out = run(&sb, "plain", &query("hit"));
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let got = parse_search(&out.stdout);
        assert!(got.truncated);
        assert_eq!(got.files[0].hits.len(), MAX_HITS);
    }
}
