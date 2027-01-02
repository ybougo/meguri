//! スクリプト（`scripts/*.sh`）の出力の形の表と、その読み取り。
//!
//! 出力は、種類と、種類ごとに決まった数のフィールドを NUL 区切りで並べたもの。並びはここの表だけで決め、読む側は表の
//! 名前でフィールドを取り出す。スクリプトは `meguri_record <種類> <フィールド>...` か git の `--format='<種類>%00…%00'` で
//! 出し、表と合っているかをテストで確かめる。

/// 1 件の形（種類と、フィールドの名前）
pub struct Shape(pub &'static str, pub &'static [&'static str]);

/// `status.sh` の出力。初めは `NODIR`・`NOGITCMD`・`NOGIT`・`REPO` のどれか 1 件で、`REPO` のときだけ後ろが続く
pub const STATUS: &[Shape] = &[
    // フォルダがない
    Shape("NODIR", &[]),
    // アプリが git を動かすのと同じ環境（`wsl.exe -e`。ログインシェルではない）に git がない。os は /etc/os-release の
    // ID と ID_LIKE を空白でつないだもの、uid はユーザー ID
    Shape("NOGITCMD", &["os", "uid"]),
    // git の管理外
    Shape("NOGIT", &[]),
    // 共通の .git、指定したフォルダの作業ツリーのルート（なければ空）、WSL_DISTRO_NAME（なければ空）
    Shape("REPO", &["common_dir", "toplevel", "distro"]),
    // worktree。flags は d=detached b=bare p=prunable l=locked f=filter を止めた、branch と upstream は名前、head と
    // upstream_hash は 40 桁、commit は `短いハッシュ \x1f 日時 \x1f 件名`、counts は `ahead\tbehind`、dirty は変更の数
    Shape("WT", &["path", "flags", "branch", "head", "commit", "upstream", "counts", "upstream_hash", "dirty"]),
    // worktree の一覧を取れなかった（状態の取得の失敗にする）
    Shape("WTFAIL", &[]),
    // 手元の branch（新しいコミットの順）。track は `ahead 1, behind 2` か `gone`、remote は上流の remote（手元の branch なら `.`）
    Shape("BR", &["ref", "upstream", "track", "remote", "hash", "time", "worktree", "subject"]),
    // remote の branch（新しいコミットの順）。symref は `origin/HEAD` のような別名の指す先（別名でなければ空）
    Shape("RB", &["symref", "ref", "hash", "time", "subject"]),
    // 既定のブランチと、そのコミット
    Shape("DB", &["ref", "hash"]),
    // 既定のブランチに入っている手元の branch と、reflog の行数（2 まで。残していなければ 0）
    Shape("MG", &["hash", "ref", "reflog"]),
    // 既定のブランチに入っている remote の branch
    Shape("MR", &["hash", "ref"]),
    // stash（新しい順。worktree で共有）
    Shape("SH", &["hash", "time", "subject"]),
];

/// `branch_changes.sh` の出力の初め。`BASE` の後ろには `git diff --raw -z` の出力、`UNTRACKED`、untracked のファイルの
/// 名前（NUL 区切り）が続く
pub const BRANCH_CHANGES: &[Shape] = &[
    // 比べる相手がない
    Shape("NOBASE", &[]),
    // 比べる相手の表示用の名前と、分岐点のコミット
    Shape("BASE", &["base", "merge_base"]),
    Shape("UNTRACKED", &[]),
];

/// `discard.sh` の出力。頼んだ順に 1 件ずつ、終了コード・標準エラー・標準出力の NUL 区切りの数と、続けてその数の標準出力
pub const DISCARD: &[Shape] = &[Shape("ITEM", &["code", "stderr", "count"])];

/// `pull_requests.sh` の出力
pub const PULL_REQUESTS: &[Shape] = &[
    // 手元の branch と、追跡先の remote と完全な ref 名（なければ空）
    Shape("BRANCH", &["ref", "remote", "merge"]),
    // ssh_host は、ssh の URL のときに `~/.ssh/config` の別名を直したホスト名（ssh でないか、分からなければ空）
    Shape("REMOTE", &["name", "url", "ssh_host"]),
    // `gh pr list --json` の出力（fork なら、fork 元のものがもう 1 件続く）
    Shape("PRS", &["json"]),
];

/// `chief_poll.sh` の出力
pub const CHIEF_POLL: &[Shape] = &[
    // チーフがまだ読んでいない知らせの数
    Shape("UNREAD", &["count"]),
    // CLI からの知らせ（送り主ごとに、名前の順＝置いた順）。a と b の意味は kind ごとに違う
    Shape("MSG", &["name", "from", "kind", "a", "b", "body"]),
    // claude の hook が知らせた状態（who は chief か、担当の実行回。session は会話の ID）
    Shape("STATE", &["name", "who", "state", "session"]),
];

/// 会話 1 つのトークン数（counts は、CLI の記録にある `"名前":数` を 1 行ずつ）
pub const USAGE: &[Shape] = &[Shape("USAGE", &["cli", "session", "counts"])];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError(pub String);

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "git の出力を読み取れません: {}", self.0)
    }
}

impl std::error::Error for ParseError {}

/// 出力を 1 件ずつ読む
pub struct Reader<'a> {
    rest: &'a [u8],
    table: &'static [Shape],
}

/// 読んだ 1 件
pub struct Record<'a> {
    pub tag: &'static str,
    names: &'static [&'static str],
    values: Vec<&'a [u8]>,
}

impl<'a> Reader<'a> {
    pub fn new(stdout: &'a [u8], table: &'static [Shape]) -> Self {
        Self { rest: stdout, table }
    }

    /// 次の 1 件。終わりなら None。表にない種類や、途中で切れた出力は失敗にする
    pub fn read(&mut self) -> Result<Option<Record<'a>>, ParseError> {
        // git の --format は 1 件ごとに改行を足す
        while let Some(rest) = self.rest.strip_prefix(b"\n") {
            self.rest = rest;
        }
        if self.rest.is_empty() {
            return Ok(None);
        }
        let tag = self.field("種類")?;
        let Some(Shape(tag, names)) = self.table.iter().find(|s| s.0.as_bytes() == tag) else {
            return Err(ParseError("種類が分かりません".into()));
        };
        let values = names.iter().map(|name| self.field(name)).collect::<Result<_, _>>()?;
        Ok(Some(Record { tag, names, values }))
    }

    /// 表の外の、決まった数のフィールドを、区切りも含めてそのまま返す
    pub fn raw(&mut self, count: usize) -> Result<&'a [u8], ParseError> {
        let all = self.rest;
        for _ in 0..count {
            self.field("続きのフィールド")?;
        }
        Ok(&all[..all.len() - self.rest.len()])
    }

    /// まだ読んでいない残り
    pub fn rest(&self) -> &'a [u8] {
        self.rest
    }

    fn field(&mut self, name: &str) -> Result<&'a [u8], ParseError> {
        let end = self.rest.iter().position(|&b| b == 0).ok_or_else(|| ParseError(format!("{name} がない")))?;
        let value = &self.rest[..end];
        self.rest = &self.rest[end + 1..];
        Ok(value)
    }
}

impl<'a> Record<'a> {
    /// 表の名前のフィールド。表にない名前は書き間違いなので panic する
    pub fn bytes(&self, name: &str) -> &'a [u8] {
        let at = self.names.iter().position(|n| *n == name);
        self.values[at.unwrap_or_else(|| panic!("{} に {name} はない", self.tag))]
    }

    /// UTF-8 として読めるときだけ返す（操作に使う名前は、読めない所を置き換えると別のものを指す）
    pub fn utf8(&self, name: &str) -> Option<&'a str> {
        std::str::from_utf8(self.bytes(name)).ok()
    }

    /// 表示用の文。読めない所は置き換える
    pub fn text(&self, name: &str) -> String {
        String::from_utf8_lossy(self.bytes(name)).into_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `meguri_record` の後ろの引数の数。引用符と `$( )` の中の空白では区切らない
    fn count_args(rest: &str) -> usize {
        let (mut count, mut in_word, mut depth) = (0, false, 0);
        let mut quotes: Vec<(char, usize)> = Vec::new();
        for c in rest.chars() {
            let open = quotes.last().copied();
            match c {
                '\'' | '"' if open == Some((c, depth)) => drop(quotes.pop()),
                '"' | '\'' if open.is_none_or(|(_, d)| d < depth) => quotes.push((c, depth)),
                '(' if open.is_none_or(|(q, _)| q == '"') => depth += 1,
                ')' if open.is_none_or(|(_, d)| d < depth) => depth -= 1,
                ' ' | '\n' if depth == 0 && open.is_none() => {
                    in_word = false;
                    if c == '\n' {
                        break;
                    }
                    continue;
                }
                _ => {}
            }
            if !in_word {
                count += 1;
                in_word = true;
            }
        }
        count
    }

    #[test]
    fn スクリプトの出力が表の形と合っている() {
        for (table, script) in [
            (STATUS, include_str!("../scripts/status.sh")),
            (BRANCH_CHANGES, include_str!("../scripts/branch_changes.sh")),
            (DISCARD, include_str!("../scripts/discard.sh")),
            (PULL_REQUESTS, include_str!("../scripts/pull_requests.sh")),
            (CHIEF_POLL, include_str!("../scripts/chief_poll.sh")),
            (USAGE, include_str!("../scripts/usage.sh")),
        ] {
            let code: String =
                script.lines().filter(|l| !l.trim_start().starts_with('#')).map(|l| format!("{l}\n")).collect();
            let mut found: Vec<(&str, usize)> = Vec::new();
            for rest in code.split("meguri_record ").skip(1) {
                let tag = rest.split_whitespace().next().unwrap();
                found.push((tag, count_args(rest) - 1));
            }
            for format in code.split("--format='").skip(1) {
                let format = format.split('\'').next().unwrap().replace("%x00", "%00");
                let Some((tag, fields)) = format.split_once("%00") else { continue };
                let tag = table.iter().find(|s| s.0 == tag).unwrap_or_else(|| panic!("{tag} が表にない")).0;
                assert!(fields.ends_with("%00"), "{tag} の終わりに区切りがない");
                found.push((tag, fields.matches("%00").count()));
            }
            for Shape(tag, names) in table {
                let counts: Vec<usize> = found.iter().filter(|(t, _)| t == tag).map(|(_, n)| *n).collect();
                assert!(!counts.is_empty(), "{tag} を出していない");
                assert!(counts.iter().all(|n| *n == names.len()), "{tag}: {counts:?} と {names:?}");
            }
            assert!(found.iter().all(|(t, _)| table.iter().any(|s| s.0 == *t)), "{found:?}");
        }
    }

    #[test]
    fn 途中で切れた出力と知らない種類は失敗にする() {
        let read = |out: &'static [u8]| Reader::new(out, STATUS).read().map(|r| r.map(|r| r.tag));
        assert_eq!(read(b"DB\0r\0h\0"), Ok(Some("DB")));
        assert_eq!(read(b"\n"), Ok(None));
        assert!(read(b"DB\0r\0h").is_err());
        assert!(read(b"DB\0r\0").is_err());
        assert!(read(b"XX\0").is_err());
    }
}
