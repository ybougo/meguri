//! チーフ・担当の CLI と Meguri の間の受け渡し。ディストリビューションの `~/.local/share/meguri` に、チーフごとのフォルダを作る。
//!
//! - `boxes/<ID>/chief.box`・`boxes/<ID>/w<番号>.box`: チーフと担当 1 人ずつのフォルダ。CLI の sandbox や許可には、自分のものだけを
//!   足す。送り主はどのフォルダに置かれたかで決めるので、担当はチーフやほかの担当を名乗れず、渡した文も書き換えられない
//!   - `outbox/`: CLI から Meguri への知らせ（作業案・報告など）。Meguri が受け取り終えたら消す
//!   - `inbox/`・`read/`: Meguri からチーフへの知らせ（読んでいないもの・読んだもの）
//!   - `tasks/`・`guide.md`: 担当の実行回ごとの依頼文と、チーフの指示文
//!   - `.agents/`・`.github/`: agy と copilot が起動時に読む、依頼文の読み方
//! - `chiefs/<ID>/`: どのエージェントにも書かせないもの（claude の hook が知らせた状態と、起動時の引数で読ませる指示文、
//!   アプリを開き直したときに使う依頼の記録）
//!
//! `/tmp` に置かないのは、Codex の sandbox がどの担当にも `/tmp` 全体への書き込みを許し、ほかの利用者も先に同じ名前を作れるため。
//! TCP で待ち受けず、常駐するプログラムも置かない。CLI が動かすスクリプト（[`AGENT_SCRIPT`]）は、許可なしで動かせるので、
//! エージェントに書かせない場所（`chief.sh`）に置く。フォルダの外を読めない CLI のために、それぞれのフォルダにも `run.sh` として
//! 写しを置く（書き換えられるのは、それを動かす本人だけ）。

use crate::error::AppError;
use crate::record::{CHIEF_POLL, Reader};
use crate::wsl;

/// 使っていないフォルダを消すまでの日数（チーフを起動するたびに消す）
const KEEP_DAYS: u32 = 7;

/// 知らせがないときに 1 回の問い合わせで待つ秒数（`wsl.exe` を何度も起動しないように）
const POLL_SECONDS: u32 = 20;

/// 依頼の記録のあるフォルダを、使わないまま消すまでの日数
const KEEP_RECORD_DAYS: u32 = 180;

/// 渡す相手のフォルダに置く、名前の決まったファイル（チーフの指示文と、agy・copilot が読む指示）
const BOX_FILES: [&str; 3] = ["guide.md", ".agents/rules/meguri.md", ".github/instructions/meguri.instructions.md"];

/// アプリを開き直したときに使う依頼の記録
const RECORD_FILE: &str = "record.json";

/// CLI が動かすスクリプト
pub const AGENT_SCRIPT: &str = include_str!("../scripts/chief_agent.sh");
const OPEN_SCRIPT: &str = include_str!("../scripts/chief_open.sh");
const POLL_SCRIPT: &str = concat!(include_str!("../scripts/record.sh"), include_str!("../scripts/chief_poll.sh"));
/// 受け渡しのフォルダと、エージェントの書けないフォルダを消す
const CLOSE_SCRIPT: &str = r#"cd "$HOME/.local/share/meguri" && rm -rf -- "boxes/$1" "chiefs/$1""#;
/// 依頼の記録を出す（なければ何も出さない）
const LOAD_SCRIPT: &str = r#"cd "$HOME/.local/share/meguri/chiefs/$1" 2>/dev/null || exit 0
touch .
if [ -f record.json ]; then cat record.json; fi"#;
const WRITE_SCRIPT: &str = include_str!("../scripts/chief_write.sh");

/// 状態の知らせの名前の、送り主の代わりに付けるもの（送り主の名前には使えない）
const STATE: &str = "state";

/// CLI からの知らせ 1 件
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct ChiefMessage {
    /// 受け取り終えたら、次の問い合わせに渡して消す
    pub name: String,
    /// 送り主（chief か、担当の w<番号>）
    pub from: String,
    pub kind: String,
    pub a: String,
    pub b: String,
    pub body: String,
}

/// claude の hook が知らせた状態 1 件
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct ChiefState {
    /// 受け取り終えたら、次の問い合わせに渡して消す
    pub name: String,
    /// `chief` か、担当の実行回
    pub who: String,
    pub state: String,
    /// 会話の ID。分からなければ空
    pub session: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct ChiefPoll {
    /// チーフがまだ読んでいない知らせの数
    pub unread: u32,
    pub messages: Vec<ChiefMessage>,
    pub states: Vec<ChiefState>,
}

/// チーフの受け渡しのフォルダと、CLI が動かすスクリプトのパス
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct ChiefBox {
    /// チーフと担当のフォルダ（`<名前>.box`）を並べる場所
    pub dir: String,
    pub script: String,
    /// エージェントが書けない場所の、このチーフのフォルダ
    pub safe: String,
}

/// 置くファイル
#[derive(Debug, Clone, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct ChiefFile {
    /// `record.json` か、渡す相手（chief か、担当の w<番号>）に続けて [`BOX_FILES`] か `inbox/<名前>`・`tasks/<名前>`
    pub name: String,
    pub text: String,
}

fn is_name(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// 受け渡しのフォルダの持ち主の名前（chief か、担当の w<番号>）か
fn is_member(name: &str) -> bool {
    name == "chief" || name.strip_prefix('w').is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// 知らせの名前（`<送り主か state>.<名前>`）か
fn is_message_name(name: &str) -> bool {
    name.split_once('.').is_some_and(|(from, rest)| (is_member(from) || from == STATE) && is_name(rest))
}

fn check_id(id: &str) -> Result<(), AppError> {
    if is_name(id) { Ok(()) } else { Err(format!("チーフの ID が正しくありません: {id:?}").into()) }
}

/// フォルダを用意するコマンドの引数（[`AGENT_SCRIPT`] は標準入力で渡す）。`places` はエージェントが作業する場所（スクリプトの置き場所が
/// その中になるなら、何も書かずに失敗する）。出力は [`parse_open`] で読む
pub fn open_args(distro: Option<&str>, id: &str, places: &[String]) -> Result<Vec<String>, AppError> {
    check_id(id)?;
    let (days, record_days) = (KEEP_DAYS.to_string(), KEEP_RECORD_DAYS.to_string());
    // /tmp は Codex の sandbox が書ける
    let mut argv = vec!["bash", "-c", OPEN_SCRIPT, "meguri", id, &days, &record_days, "/tmp"];
    argv.extend(places.iter().map(String::as_str));
    Ok(wsl::exec_args(distro, &argv)?)
}

pub fn parse_open(stdout: &str) -> Result<ChiefBox, AppError> {
    // 画面が引用せずにコマンドに入れるので、決まった文字だけのパスでなければ使わない
    let plain = |p: &&str| p.starts_with('/') && p.bytes().all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b));
    match stdout.lines().collect::<Vec<_>>()[..] {
        [dir, script, safe] if [dir, script, safe].iter().all(plain) => {
            Ok(ChiefBox { dir: dir.to_owned(), script: script.to_owned(), safe: safe.to_owned() })
        }
        _ => Err("チーフの受け渡しのフォルダを読み取れません".into()),
    }
}

/// 知らせを待って出すコマンドの引数。`done` は受け取り終えた知らせの名前、`unread` は前に受け取った読んでいない数
pub fn poll_args(distro: Option<&str>, id: &str, done: &[String], unread: u32) -> Result<Vec<String>, AppError> {
    if let Some(bad) = done.iter().find(|n| !is_message_name(n)) {
        return Err(format!("知らせの名前が正しくありません: {bad:?}").into());
    }
    check_id(id)?;
    let (unread, seconds) = (unread.to_string(), POLL_SECONDS.to_string());
    let mut argv = vec!["bash", "-c", POLL_SCRIPT, "meguri", id, &unread, &seconds];
    argv.extend(done.iter().map(String::as_str));
    Ok(wsl::exec_args(distro, &argv)?)
}

pub fn parse_poll(stdout: &[u8]) -> Result<ChiefPoll, AppError> {
    let mut poll = ChiefPoll { unread: 0, messages: Vec::new(), states: Vec::new() };
    let mut reader = Reader::new(stdout, CHIEF_POLL);
    while let Some(record) = reader.read().map_err(|e| e.to_string())? {
        match record.tag {
            "UNREAD" => poll.unread = record.text("count").parse().unwrap_or(0),
            "STATE" => poll.states.push(ChiefState {
                name: record.text("name"),
                who: record.text("who"),
                state: record.text("state"),
                session: record.text("session"),
            }),
            _ => poll.messages.push(ChiefMessage {
                name: record.text("name"),
                from: record.text("from"),
                kind: record.text("kind"),
                a: record.text("a"),
                b: record.text("b"),
                body: record.text("body"),
            }),
        }
    }
    // 名前を次の問い合わせの引数にするので、スクリプトの付けた形でないものは扱わない
    poll.messages.retain(|m| is_message_name(&m.name) && is_member(&m.from));
    poll.states.retain(|s| is_message_name(&s.name));
    Ok(poll)
}

/// ファイルを置くコマンドの引数（中身は [`write_input`] を標準入力で渡す）
pub fn write_args(distro: Option<&str>, id: &str) -> Result<Vec<String>, AppError> {
    check_id(id)?;
    Ok(wsl::exec_args(distro, &["bash", "-c", WRITE_SCRIPT, "meguri", id])?)
}

pub fn write_input(files: &[ChiefFile]) -> Result<Vec<u8>, AppError> {
    let mut input = Vec::new();
    for file in files {
        let in_box = |name: &str| {
            let inside = ["inbox/", "tasks/"].iter().find_map(|dir| name.strip_prefix(dir));
            BOX_FILES.contains(&name) || inside.is_some_and(is_name)
        };
        let boxed = file.name.split_once('/').is_some_and(|(who, name)| is_member(who) && in_box(name));
        if file.name != RECORD_FILE && !boxed {
            return Err(format!("置けないファイルの名前です: {:?}", file.name).into());
        }
        input.extend_from_slice(file.name.as_bytes());
        input.push(0);
        input.extend(file.text.bytes().filter(|b| *b != 0));
        input.push(0);
    }
    Ok(input)
}

/// 依頼の記録を読むコマンドの引数
pub fn load_args(distro: Option<&str>, id: &str) -> Result<Vec<String>, AppError> {
    check_id(id)?;
    Ok(wsl::exec_args(distro, &["bash", "-c", LOAD_SCRIPT, "meguri", id])?)
}

/// フォルダを消すコマンドの引数
pub fn close_args(distro: Option<&str>, id: &str) -> Result<Vec<String>, AppError> {
    check_id(id)?;
    Ok(wsl::exec_args(distro, &["bash", "-c", CLOSE_SCRIPT, "meguri", id])?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Output, Stdio};

    struct Folder(PathBuf);

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn run(program: &str, args: &[&str], input: &[u8]) -> Output {
        let mut child = Command::new(program)
            .args(args)
            // テストを動かしている CLI の会話の ID を使わない
            .env_remove("CLAUDE_CODE_SESSION_ID")
            .env_remove("CODEX_THREAD_ID")
            .env_remove("COPILOT_AGENT_SESSION_ID")
            .env_remove("ANTIGRAVITY_CONVERSATION_ID")
            .env_remove("OPENCODE_SESSION_ID")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let _ = child.stdin.take().unwrap().write_all(input);
        child.wait_with_output().unwrap()
    }

    /// 用意した受け渡しのフォルダ（dir は boxes/c1）
    fn open(name: &str) -> (Folder, String) {
        let root = std::env::temp_dir().join(format!("meguri-chief-test-{}-{name}", std::process::id()));
        let folder = Folder(root.clone());
        std::fs::create_dir_all(&root).unwrap();
        let out = bash(&folder, OPEN_SCRIPT, &["c1", "7", "180"], AGENT_SCRIPT.as_bytes());
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let place = parse_open(&String::from_utf8(out.stdout).unwrap()).unwrap();
        assert_eq!(Path::new(&place.dir), home(&folder).join("boxes/c1"));
        assert_eq!(Path::new(&place.script), home(&folder).join("chief.sh"));
        assert_eq!(Path::new(&place.safe), home(&folder).join("chiefs/c1"));
        assert_eq!(std::fs::read_to_string(&place.script).unwrap(), AGENT_SCRIPT);
        // 書き換えられず、もう一度用意しても置き直せる
        assert!(std::fs::metadata(&place.script).unwrap().permissions().readonly());
        assert!(bash(&folder, OPEN_SCRIPT, &["c1", "7", "180"], AGENT_SCRIPT.as_bytes()).status.success());
        write(&folder, "chief/guide.md", "指示");
        write(&folder, "w1/tasks/w1-r1", "依頼文");
        (folder, place.dir)
    }

    fn home(folder: &Folder) -> PathBuf {
        folder.0.join("home/.local/share/meguri")
    }

    fn safe(folder: &Folder) -> String {
        home(folder).join("chiefs/c1").to_string_lossy().into_owned()
    }

    fn bash(folder: &Folder, script: &str, args: &[&str], input: &[u8]) -> Output {
        let home = format!("HOME={}/home", folder.0.display());
        run("env", &[&[&home, "bash", "-c", script, "meguri"], args].concat(), input)
    }

    /// who（chief か w<番号>）のフォルダを渡してスクリプトを動かす
    fn agent(folder: &Folder, who: &str, args: &[&str], input: &str) -> Output {
        let place = home(folder).join(format!("boxes/c1/{who}.box"));
        let script = home(folder).join("chief.sh");
        run("sh", &[&[script.to_str().unwrap(), place.to_str().unwrap()], args].concat(), input.as_bytes())
    }

    fn poll(folder: &Folder, unread: &str, done: &[&str]) -> ChiefPoll {
        let out = bash(folder, POLL_SCRIPT, &[&["c1", unread, "0"], done].concat(), b"");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        parse_poll(&out.stdout).unwrap()
    }

    fn try_write(folder: &Folder, name: &str, text: &str) -> Output {
        let input = write_input(&[ChiefFile { name: name.into(), text: text.into() }]).unwrap();
        bash(folder, WRITE_SCRIPT, &["c1"], &input)
    }

    fn write(folder: &Folder, name: &str, text: &str) {
        let out = try_write(folder, name, text);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn 報告を受け取り受け取り終えたら消す() {
        let (folder, _) = open("report");
        let out = agent(&folder, "w1", &["report", "w1-r1", "done"], "直した\n2 行目 'x' $HOME\n");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(agent(&folder, "chief", &["finish", "r1"], "まとめ").status.success());
        let got = poll(&folder, "0", &[]);
        assert_eq!(got.messages.len(), 2);
        let (finish, report) = (&got.messages[0], &got.messages[1]);
        assert_eq!((finish.from.as_str(), finish.kind.as_str(), finish.a.as_str()), ("chief", "finish", "r1"));
        assert_eq!((report.from.as_str(), report.kind.as_str()), ("w1", "report"));
        assert_eq!((report.a.as_str(), report.b.as_str()), ("w1-r1", "done"));
        assert_eq!(report.body, "直した\n2 行目 'x' $HOME");
        // 受け取り終えるまでは、何度でも同じものが届く
        assert_eq!(poll(&folder, "0", &[]), got);
        assert_eq!(poll(&folder, "0", &[&finish.name]).messages, got.messages[1..]);
    }

    #[test]
    fn 担当はチーフのコマンドを使えない() {
        let (folder, _) = open("role");
        for args in [&["plan"][..], &["message", "r1", "w"], &["inbox"], &["guide"], &["state", "chief", "idle"]] {
            assert_eq!(agent(&folder, "w1", args, "x").status.code(), Some(2), "{args:?}");
        }
        assert_eq!(agent(&folder, "chief", &["report", "w1-r1", "done"], "x").status.code(), Some(2));
        // ほかのフォルダを回り込んで渡しても使えない
        assert_eq!(agent(&folder, "w1.box/../chief", &["plan"], "x").status.code(), Some(3));
        assert!(poll(&folder, "0", &[]).messages.is_empty());
    }

    #[test]
    fn 状態の知らせはエージェントの書けないフォルダのものだけを使う() {
        let (folder, dir) = open("state");
        let script = home(&folder).join("chief.sh");
        let out = run("sh", &[script.to_str().unwrap(), &safe(&folder), "state", "chief", "idle"], b"{}");
        assert!(out.status.success() && out.stdout.is_empty() && out.stderr.is_empty());
        std::fs::write(format!("{dir}/w1.box/outbox/1"), "state\0chief\0working\0x").unwrap();
        let got = poll(&folder, "0", &[]);
        assert_eq!(got.states.len(), 1);
        assert_eq!((got.states[0].who.as_str(), got.states[0].state.as_str()), ("chief", "idle"));
        assert!(poll(&folder, "0", &[&got.states[0].name]).states.is_empty());
    }

    #[test]
    fn 会話の番号を知らせ使えない文字のものは知らせない() {
        let (folder, dir) = open("session");
        let (script, place) = (home(&folder).join("chief.sh"), format!("{dir}/w1.box"));
        let script = script.to_str().unwrap();
        let run_as = |var: &str, args: &[&str]| run("env", &[&[var, "sh", script], args].concat(), b"{}");
        let out = run_as("CODEX_THREAD_ID=01-ab", &[&place, "task", "w1-r1"]);
        assert_eq!(String::from_utf8(out.stdout).unwrap(), "依頼文\n");
        let got = poll(&folder, "0", &[]).messages;
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].kind.as_str(), got[0].a.as_str(), got[0].b.as_str()), ("session", "w1-r1", "01-ab"));
        assert!(run_as("CODEX_THREAD_ID=a;b", &[&place, "task", "w1-r1"]).status.success());
        assert_eq!(poll(&folder, "0", &[&got[0].name]).messages.len(), 0);
        assert!(run_as("CLAUDE_CODE_SESSION_ID=c1", &[&safe(&folder), "state", "chief", "idle"]).status.success());
        assert_eq!(poll(&folder, "0", &[]).states[0].session, "c1");
    }

    #[test]
    fn 依頼の記録はエージェントの書けないフォルダにだけ置き長く残す() {
        let (folder, dir) = open("record");
        let load = |id: &str| String::from_utf8(bash(&folder, LOAD_SCRIPT, &[id], b"").stdout).unwrap();
        assert_eq!(load("c1") + &load("none"), "");
        write(&folder, "record.json", "{\"v\":1}");
        assert!(!Path::new(&dir).join("record.json").exists());
        assert_eq!(load("c1"), "{\"v\":1}\n");
        let chiefs = home(&folder).join("chiefs");
        std::fs::create_dir(chiefs.join("old")).unwrap();
        for path in [chiefs.join("c1"), chiefs.join("old"), dir.clone().into()] {
            assert!(run("touch", &["-d", "20 days ago", path.to_str().unwrap()], b"").status.success());
        }
        let out = bash(&folder, OPEN_SCRIPT, &["c2", "7", "180"], AGENT_SCRIPT.as_bytes());
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(load("c1"), "{\"v\":1}\n");
        assert!(!chiefs.join("old").exists() && !Path::new(&dir).exists());
    }

    #[test]
    fn シンボリックリンクのファイルの中身は出さない() {
        let (folder, dir) = open("secret");
        let secret = folder.0.join("secret");
        std::fs::write(&secret, "秘密").unwrap();
        for (who, file, command) in [
            ("chief", "inbox/0001", &["inbox"][..]),
            ("w1", "tasks/w1-r2", &["task", "w1-r2"]),
            ("chief", "guide.md", &["guide"]),
        ] {
            let _ = std::fs::remove_file(format!("{dir}/{who}.box/{file}"));
            std::os::unix::fs::symlink(&secret, format!("{dir}/{who}.box/{file}")).unwrap();
            let out = agent(&folder, who, command, "");
            assert!(!String::from_utf8_lossy(&out.stdout).contains("秘密"), "{file}");
        }
        std::os::unix::fs::symlink(&secret, format!("{dir}/w1.box/outbox/1")).unwrap();
        let got = poll(&folder, "0", &[]);
        assert!(got.messages.is_empty());
        assert_eq!(std::fs::read_to_string(&secret).unwrap(), "秘密");
    }

    #[test]
    fn 書ける場所の中には何も置かずに断る() {
        let (folder, _) = open("exposed");
        let script = home(&folder).join("chief.sh");
        std::fs::remove_file(&script).unwrap();
        std::fs::write(&script, "元の中身").unwrap();
        let place = folder.0.join("home");
        let args = ["c2", "7", "180", place.to_str().unwrap()];
        assert_eq!(bash(&folder, OPEN_SCRIPT, &args, AGENT_SCRIPT.as_bytes()).status.code(), Some(3));
        // 中のフォルダだけを書ける場所に向けていても断る
        let chiefs = home(&folder).join("chiefs");
        std::fs::remove_dir_all(&chiefs).unwrap();
        std::fs::create_dir(folder.0.join("outside")).unwrap();
        std::os::unix::fs::symlink(folder.0.join("outside"), &chiefs).unwrap();
        let out = bash(&folder, OPEN_SCRIPT, &["c2", "7", "180"], AGENT_SCRIPT.as_bytes());
        assert_eq!(out.status.code(), Some(3));
        assert_eq!(std::fs::read_to_string(&script).unwrap(), "元の中身");
    }

    #[test]
    fn 指示文はエージェントの書けないフォルダにも置き片付けたら消す() {
        let (folder, dir) = open("guide");
        for place in [format!("{dir}/chief.box"), safe(&folder)] {
            assert_eq!(std::fs::read_to_string(format!("{place}/guide.md")).unwrap(), "指示\n");
        }
        // 担当のフォルダにも、外を読めない CLI のための写しを置く
        assert_eq!(std::fs::read_to_string(format!("{dir}/w1.box/run.sh")).unwrap().trim(), AGENT_SCRIPT.trim());
        assert!(bash(&folder, CLOSE_SCRIPT, &["c1"], b"").status.success());
        assert!(!Path::new(&dir).exists() && !Path::new(&safe(&folder)).exists());
    }

    #[test]
    fn 本文のない報告や知らない引数は置かない() {
        let (folder, dir) = open("bad");
        for args in [
            &["report", "w1-r1", "done"][..],
            &["report", "w1-r1", "maybe"],
            &["report", "../x", "done"],
            &["task", "../run.sh"],
            &["nothing"],
            &[],
        ] {
            assert_eq!(agent(&folder, "w1", args, "").status.code(), Some(2), "{args:?}");
        }
        assert_eq!(agent(&folder, "chief", &["inbox", "x"], "").status.code(), Some(2));
        assert!(poll(&folder, "0", &[]).messages.is_empty());
        assert_eq!(std::fs::read_dir(format!("{dir}/w1.box/outbox")).unwrap().count(), 0);
    }

    #[test]
    fn 扱えない名前の知らせは消して待ち続けられるようにする() {
        let (folder, dir) = open("junk");
        let outbox = format!("{dir}/w1.box/outbox");
        std::fs::write(format!("{outbox}/a b"), "plan\0\0\0x").unwrap();
        std::fs::create_dir(format!("{outbox}/dir")).unwrap();
        assert!(poll(&folder, "0", &[]).messages.is_empty());
        assert_eq!(std::fs::read_dir(&outbox).unwrap().count(), 0);
    }

    #[test]
    fn チーフへの知らせは一度だけ出し読んでいない数を返す() {
        let (folder, dir) = open("inbox");
        write(&folder, "chief/inbox/0001", "承認しました\n次へ");
        assert_eq!(poll(&folder, "0", &[]).unread, 1);
        let text = || String::from_utf8(agent(&folder, "chief", &["inbox"], "").stdout).unwrap();
        assert!(text().starts_with("承認しました\n次へ\n"));
        assert!(!text().contains("承認しました"));
        assert_eq!(poll(&folder, "1", &[]).unread, 0);
        // 書く側の確認の後に読まれて受信箱に戻った知らせも、もう一度は出さずに捨てる
        std::fs::write(format!("{dir}/chief.box/inbox/0001"), "承認しました").unwrap();
        assert!(!text().contains("承認しました"));
        assert_eq!(poll(&folder, "1", &[]).unread, 0);
        // 試し直しで同じ知らせを書いても、読んだものは届けない
        write(&folder, "chief/inbox/0001", "承認しました\n次へ");
        assert_eq!(poll(&folder, "0", &[]).unread, 0);
    }

    #[test]
    fn 開き直しても残っている知らせは消さない() {
        let (folder, _) = open("again");
        write(&folder, "chief/inbox/0001", "x");
        let out = bash(&folder, OPEN_SCRIPT, &["c1", "7", "180"], AGENT_SCRIPT.as_bytes());
        assert!(out.status.success());
        assert_eq!(poll(&folder, "0", &[]).unread, 1);
    }

    #[test]
    fn シンボリックリンクに差し替えられたフォルダの先は消さず書かない() {
        let (folder, dir) = open("link");
        let outside = folder.0.join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("keep"), "x").unwrap();
        for sub in ["outbox", "tasks", ".github"] {
            let _ = std::fs::remove_dir_all(format!("{dir}/w1.box/{sub}"));
            std::os::unix::fs::symlink(&outside, format!("{dir}/w1.box/{sub}")).unwrap();
        }
        // 差し替えた先に何かあっても、知らせが届くまで待つ
        let started = std::time::Instant::now();
        let out = bash(&folder, POLL_SCRIPT, &["c1", "0", "1"], b"");
        assert!(parse_poll(&out.stdout).unwrap().messages.is_empty());
        assert!(started.elapsed().as_millis() >= 1000);
        assert!(agent(&folder, "chief", &["finish", "r1"], "まとめ").status.success());
        // 差し替えた担当のものだけを飛ばし、ほかの知らせは受け取る
        assert_eq!(poll(&folder, "0", &["w1.keep"]).messages.len(), 1);
        assert_eq!(agent(&folder, "w1", &["report", "w1-r1", "done"], "x").status.code(), Some(3));
        for name in ["w1/tasks/keep", "w1/.github/instructions/meguri.instructions.md"] {
            assert_eq!(try_write(&folder, name, "y").status.code(), Some(3), "{name}");
        }
        assert_eq!(std::fs::read_to_string(outside.join("keep")).unwrap(), "x");
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 1);
    }

    #[test]
    fn 決まった形の名前だけを扱う() {
        assert!(open_args(None, "../x", &[]).is_err());
        assert!(close_args(None, "").is_err());
        assert!(close_args(None, "a/b").is_err());
        for bad in ["../run.sh", "x.1", "w1.../x", "w.1", "1"] {
            assert!(poll_args(None, "a", &[bad.into()], 0).is_err(), "{bad}");
        }
        assert!(poll_args(None, "a", &["w1.1-2".into(), "chief.1".into(), "state.1".into()], 0).is_ok());
        for name in ["run.sh", "guide.md", "w1/run.sh", "x/guide.md", "w1/inbox/../run.sh", "w1/inbox/", "/etc/x"] {
            assert!(write_input(&[ChiefFile { name: name.into(), text: String::new() }]).is_err(), "{name}");
        }
    }
}
