//! 設定（settings.json）の形と読み方。
//!
//! 一部の項目が読めない（壊れた・古い版や新しい版の形）ときも、ほかの項目は残す。読めない項目だけ既定値にし、
//! どれを捨てたかを返す（呼ぶ側は、上書きで消える前に元のファイルを退避する）。

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(default)]
pub struct Settings {
    /// 今のワークスペースで開いているリポジトリ（上段のタブの順）。ワークスペースを持たない版も読めるよう、
    /// workspaces の今のものと同じ中身を書く
    pub repos: Vec<RepoEntry>,
    /// 最後に表示していたリポジトリ（repos の添字）
    pub active: Option<usize>,
    /// 画面の言語（"ja"・"en"）
    pub language: String,
    /// 画面の明るさ（"system"・"light"・"dark"）
    pub theme: String,
    /// 自動 fetch の間隔（分）。0 なら自動では fetch しない
    pub fetch_interval_min: u32,
    /// 左の一覧の表示（"chief"・"branch"・"worktree"・"files"・"changes"・"search"）
    pub sidebar_mode: String,
    /// 左の一覧を隠している（左端に細い帯だけ出す）
    pub sidebar_hidden: bool,
    /// 左の一覧の幅（px）
    pub sidebar_width: u32,
    /// 差分の表示の形（"split"・"unified"）
    pub diff_mode: String,
    /// ターミナルの文字の大きさ（px）
    pub terminal_font_size: u32,
    /// エージェントに頼むときに起動する CLI（"claude"・"codex"・"copilot"・"opencode"・"agy"。最後に選んだもの）
    pub agent_cli: String,
    /// リポジトリを閉じても残す起動プリセット
    pub terminal_presets: Vec<RepoTerminalPresets>,
    /// 区画の並び（画面側の形のまま保存する。読めなければ区画 1 つで開く）
    pub layout: Option<Value>,
    /// ワークスペース（開いているリポジトリと区画の並びの組に名前を付けたもの）。空なら、repos・active・layout を
    /// 1 つ目のワークスペースとして開く
    pub workspaces: Vec<WorkspaceEntry>,
    /// 今のワークスペース（workspaces の添字）
    pub workspace: Option<usize>,
    /// worktree ごとの、頼んでいることのメモ（ワークスペースをまたいで共通）
    pub worktree_notes: Vec<WorktreeNote>,
    /// 左の一覧でピン留めした worktree と branch（ピン留めした順。ワークスペースをまたいで共通）
    pub pins: Vec<Pin>,
}

/// ワークスペース 1 つ。repos・active・layout の意味は Settings と同じ
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(default)]
pub struct WorkspaceEntry {
    /// 名前。空なら、開いているリポジトリの名前から作ったものを出す
    pub name: String,
    pub repos: Vec<RepoEntry>,
    pub active: Option<usize>,
    pub layout: Option<Value>,
    /// 開き直したら続けられるチーフ（依頼の記録は WSL の側に置く）
    pub chief: Option<ChiefEntry>,
}

/// ワークスペースのチーフの置き場所
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct ChiefEntry {
    pub id: String,
    /// None なら既定のディストリビューション
    pub distro: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            repos: Vec::new(),
            active: None,
            language: "en".into(),
            theme: "system".into(),
            fetch_interval_min: 5,
            sidebar_mode: "branch".into(),
            sidebar_hidden: false,
            sidebar_width: 300,
            diff_mode: "split".into(),
            terminal_font_size: 14,
            agent_cli: "claude".into(),
            terminal_presets: Vec::new(),
            layout: None,
            workspaces: Vec::new(),
            workspace: None,
            worktree_notes: Vec::new(),
            pins: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct RepoEntry {
    /// None なら既定のディストリビューション
    pub distro: Option<String>,
    /// WSL 側のパス（git ならメインの作業ツリー）
    pub path: String,
    /// 最後に選んでいた worktree のパス
    #[serde(default)]
    pub selected: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct RepoTerminalPresets {
    pub distro: Option<String>,
    pub path: String,
    pub presets: Vec<TerminalPreset>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct TerminalPreset {
    pub name: String,
    pub command: String,
}

/// worktree で頼んでいることの 1 行のメモ。リポジトリ（ディストリビューションと共通の .git）と worktree のパスで
/// 結び付ける（リポジトリの中には書かない）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct WorktreeNote {
    /// ディストリビューション名（既定のものも名前で書く）
    pub distro: String,
    /// 共通の .git ディレクトリ
    pub common_dir: String,
    /// worktree のパス
    pub path: String,
    pub text: String,
    /// worktree がまだ一覧に出ていない（作成を AI に頼んだところ）。出るまでは、一覧になくても消さない
    #[serde(default)]
    pub pending: bool,
}

/// 左の一覧のピン留め 1 つ。メモと同じく、ディストリビューションと共通の .git でリポジトリに結び付ける
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct Pin {
    /// ディストリビューション名（既定のものも名前で書く）
    pub distro: String,
    /// 共通の .git ディレクトリ
    pub common_dir: String,
    pub kind: PinKind,
    /// worktree ならパス、branch なら名前
    pub name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "snake_case")]
pub enum PinKind {
    Worktree,
    Branch,
}

/// 設定ファイルを読んだ結果
#[derive(Debug, Clone, PartialEq)]
pub struct Loaded {
    pub settings: Settings,
    /// 読めずに捨てた項目（`repos[2]` のように一覧の中の 1 件のこともある）。空でなければ元のファイルを退避する
    pub dropped: Vec<String>,
}

/// 一覧の項目のうち、1 件ずつ読み、読めないものだけを捨てるもの
const LISTS: [&str; 5] = ["repos", "terminal_presets", "workspaces", "worktree_notes", "pins"];

/// 設定ファイルを読む。JSON のオブジェクトとして読めなければエラー（全体を既定値にするので、呼ぶ側で退避する）
pub fn parse(text: &str) -> Result<Loaded, String> {
    let Value::Object(file) = serde_json::from_str::<Value>(text).map_err(|e| e.to_string())? else {
        return Err("設定ファイルが JSON のオブジェクトではありません".into());
    };
    let mut dropped = Vec::new();
    let merged = read_fields::<Settings>(file, "", &mut dropped);
    let settings = serde_json::from_value(Value::Object(merged)).map_err(|e| e.to_string())?;
    Ok(Loaded { settings, dropped })
}

/// 項目ごとに読み、読めない項目だけを既定値にする（設定全体と、ワークスペース 1 つ）。
/// repos・active・layout を持つものは、リポジトリを指す添字を付け直す。prefix は dropped に書く名前の前に付ける
fn read_fields<T: Serialize + DeserializeOwned + Default>(
    file: Map<String, Value>,
    prefix: &str,
    dropped: &mut Vec<String>,
) -> Map<String, Value> {
    let mut merged = match serde_json::to_value(T::default()) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    };
    // リポジトリ・ワークスペースの一覧から読めないものを除いて詰めたときの、元の添字 → 新しい添字
    let mut repo_map: Option<IndexMap> = None;
    let mut repos_dropped = false;
    let mut workspace_map: Option<IndexMap> = None;
    let mut workspaces_dropped = false;
    for (key, value) in file {
        let value = if LISTS.contains(&key.as_str()) {
            let (value, kept) = keep_readable(&key, value, prefix, dropped);
            match key.as_str() {
                "repos" => repo_map = kept,
                "workspaces" => workspace_map = kept,
                _ => {}
            }
            value
        } else {
            value
        };
        let mut trial = merged.clone();
        trial.insert(key.clone(), value);
        if serde_json::from_value::<T>(Value::Object(trial.clone())).is_ok() {
            merged = trial;
        } else {
            match key.as_str() {
                "repos" => repos_dropped = true,
                "workspaces" => workspaces_dropped = true,
                _ => {}
            }
            dropped.push(format!("{prefix}{key}"));
        }
    }
    // 何も除かなかったときも、範囲の外を指す添字は除く（存在しないリポジトリの区画は開けない）
    let map = list_map(&merged, "repos", repos_dropped, repo_map);
    remap_index(&mut merged, "active", &map);
    if clean_layout(&mut merged, &map) {
        dropped.push(format!("{prefix}layout（壊れた区画）"));
    }
    let map = list_map(&merged, "workspaces", workspaces_dropped, workspace_map);
    remap_index(&mut merged, "workspace", &map);
    merged
}

/// 一覧を詰めたときの添字の対応。一覧ごと読めなかったら、どの添字も指せない
fn list_map(merged: &Map<String, Value>, key: &str, all_dropped: bool, kept: Option<IndexMap>) -> IndexMap {
    if all_dropped {
        return IndexMap::AllDropped;
    }
    let count = merged.get(key).and_then(Value::as_array).map_or(0, Vec::len);
    kept.unwrap_or_else(|| IndexMap::Kept { kept: (0..count).collect(), total: count })
}

/// 一覧（リポジトリ・ワークスペース）を詰めたときの、元の添字から新しい添字への対応
enum IndexMap {
    /// 残したものの元の添字（新しい添字の順）と、元の数
    Kept { kept: Vec<usize>, total: usize },
    /// 一覧ごと読めなかった（どの添字も指せない）
    AllDropped,
}

impl IndexMap {
    fn get(&self, old: u64) -> Option<usize> {
        match self {
            Self::Kept { kept, .. } => kept.iter().position(|&k| k as u64 == old),
            Self::AllDropped => None,
        }
    }

    /// 元の一覧の範囲の外を指す（読めなかったリポジトリではなく、もともと存在しないリポジトリ）
    fn out_of_range(&self, old: u64) -> bool {
        matches!(self, Self::Kept { total, .. } if old >= *total as u64)
    }
}

/// 一覧を指す添字（最後に表示していたリポジトリ・今のワークスペース）を、詰めた後の添字に付け直す
/// （除いたものを指していたら外す）
fn remap_index(settings: &mut Map<String, Value>, key: &str, map: &IndexMap) {
    if let Some(index) = settings.get_mut(key) {
        *index = index.as_u64().and_then(|old| map.get(old)).map_or(Value::Null, Value::from);
    }
}

/// 区画の並び（画面の形のまま保存している）を確かめる。
///
/// - 壊れた要素（null・形の違う区画・子のない分割）は除き、大きさの割合も同じ子の分を除く。壊れた要素があれば true
/// - 区画がリポジトリを指す添字を詰めた後の添字に付け直し、除いたリポジトリと存在しないリポジトリの区画も除く
///   （そのままだと後ろのリポジトリがずれて、別のリポジトリの区画として開くため）。存在しないものは壊れた要素とする
/// - 区画のファイルのタブのうち、区画と別のリポジトリのもの（`repo` を持つ。全文検索でほかのリポジトリのファイルを
///   開いたもの）も同じく付け直し、除いたリポジトリ・存在しないリポジトリのタブは除く（区画のリポジトリのファイルとして
///   開くと、別のディストリビューションの同じパスを開いてしまうため）
/// - フォーカスしていた区画（左上から何番目か）も、除いた区画の分だけ前に詰める
///
/// 区画が 1 つも残らなければ、区画の並びごと外す（開き直すときに区画 1 つで開く）
fn clean_layout(settings: &mut Map<String, Value>, map: &IndexMap) -> bool {
    let Some(layout) = settings.get_mut("layout") else { return false };
    if layout.is_null() {
        return false;
    }
    let Some(root) = layout.get_mut("root") else {
        *layout = Value::Null;
        return true;
    };
    let mut kept = Vec::new();
    pane_keeps(root, map, &mut kept);
    let mut broken = false;
    let keep_root = clean_node(root, map, &mut broken);
    let focused = layout.get("focused").and_then(Value::as_u64).map_or(0, |f| f as usize);
    let new_focused = match kept.get(focused) {
        Some(true) => kept[..focused].iter().filter(|&&k| k).count(),
        _ => 0,
    };
    if !keep_root {
        *layout = Value::Null;
    } else if let Some(obj) = layout.as_object_mut() {
        obj.insert("focused".into(), Value::from(new_focused));
    }
    broken
}

/// 区画の形（`{ "pane": { "repo": 数, "path": 文字列, ... } }`）か。区画でなければ None
fn pane_repo(node: &Value) -> Option<Option<u64>> {
    let pane = node.as_object()?.get("pane")?;
    let ok = pane.get("path").is_some_and(Value::is_string);
    Some(pane.get("repo").and_then(Value::as_u64).filter(|_| ok))
}

/// 区画（葉）ごとに、残すかどうかを左上からの順に並べる
fn pane_keeps(node: &Value, map: &IndexMap, out: &mut Vec<bool>) {
    if let Some(repo) = pane_repo(node) {
        out.push(repo.is_some_and(|old| map.get(old).is_some()));
    } else if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            pane_keeps(child, map, out);
        }
    }
}

/// 区画の並びの要素を確かめて直す。残すなら true（壊れた要素・除いたリポジトリの区画・子がなくなった分割は false）
fn clean_node(node: &mut Value, map: &IndexMap, broken: &mut bool) -> bool {
    if let Some(repo) = pane_repo(node) {
        let Some(old) = repo else {
            *broken = true;
            return false;
        };
        let Some(new) = map.get(old) else {
            *broken |= map.out_of_range(old);
            return false;
        };
        if let Some(pane) = node.get_mut("pane").and_then(Value::as_object_mut) {
            pane.insert("repo".into(), Value::from(new));
            remap_docs(pane, map, broken);
        }
        return true;
    }
    let Some(obj) = node.as_object_mut() else {
        *broken = true;
        return false;
    };
    let Some(Value::Array(children)) = obj.remove("children") else {
        *broken = true;
        return false;
    };
    // 子のない分割は、もともと壊れている（子を除いた結果として空になったものとは分ける）
    if children.is_empty() {
        *broken = true;
        return false;
    }
    let mut kept_children = Vec::new();
    let mut keep_flags = Vec::new();
    for mut child in children {
        let keep = clean_node(&mut child, map, broken);
        keep_flags.push(keep);
        if keep {
            kept_children.push(child);
        }
    }
    // 大きさの割合も、残した子の分だけにする（合計は開き直すときに 1 にする）
    if let Some(Value::Array(sizes)) = obj.get_mut("sizes")
        && sizes.len() == keep_flags.len()
    {
        let mut flags = keep_flags.iter();
        sizes.retain(|_| *flags.next().unwrap_or(&true));
    }
    let any = !kept_children.is_empty();
    obj.insert("children".into(), Value::Array(kept_children));
    any
}

/// 区画のタブ（`docs`）のうち、リポジトリを指すもの（`repo`）を詰めた後の添字に付け直す。指せないタブは除き、
/// 表に出していたタブ（`activeDoc`）の添字も合わせる（除いたタブなら外す）
fn remap_docs(pane: &mut Map<String, Value>, map: &IndexMap, broken: &mut bool) {
    let active = pane.get("activeDoc").and_then(Value::as_u64);
    let Some(Value::Array(docs)) = pane.get_mut("docs") else { return };
    let mut new_active = None;
    let mut kept = Vec::new();
    for (i, mut doc) in std::mem::take(docs).into_iter().enumerate() {
        if let Some(repo) = doc.get("repo").filter(|r| !r.is_null()) {
            let new = repo.as_u64().and_then(|old| map.get(old));
            let Some(new) = new else {
                *broken |= repo.as_u64().is_none_or(|old| map.out_of_range(old));
                continue;
            };
            if let Some(obj) = doc.as_object_mut() {
                obj.insert("repo".into(), Value::from(new));
            }
        }
        if active == Some(i as u64) {
            new_active = Some(kept.len());
        }
        kept.push(doc);
    }
    *docs = kept;
    if active.is_some() {
        pane.insert("activeDoc".into(), new_active.map_or(Value::Null, Value::from));
    }
}

/// 一覧のうち、読める項目だけを残す（読めないものは `key[i]` として dropped に足す）。
/// ワークスペースは、中の読めない項目だけを既定値にして残す（オブジェクトでなければ除く）。
/// 残したものの元の添字（元の添字 → 新しい添字の対応）も返す
fn keep_readable(key: &str, value: Value, prefix: &str, dropped: &mut Vec<String>) -> (Value, Option<IndexMap>) {
    let Value::Array(items) = value else { return (value, None) };
    let total = items.len();
    let mut kept = Vec::new();
    let mut kept_index = Vec::new();
    for (i, item) in items.into_iter().enumerate() {
        let name = format!("{prefix}{key}[{i}]");
        let item = match key {
            "repos" => serde_json::from_value::<RepoEntry>(item.clone()).is_ok().then_some(item),
            "workspaces" => match item {
                Value::Object(obj) => {
                    Some(Value::Object(read_fields::<WorkspaceEntry>(obj, &format!("{name}."), dropped)))
                }
                _ => None,
            },
            "pins" => serde_json::from_value::<Pin>(item.clone()).is_ok().then_some(item),
            "worktree_notes" => serde_json::from_value::<WorktreeNote>(item.clone()).is_ok().then_some(item),
            _ => serde_json::from_value::<RepoTerminalPresets>(item.clone()).is_ok().then_some(item),
        };
        if let Some(item) = item {
            kept.push(item);
            kept_index.push(i);
        } else {
            dropped.push(name);
        }
    }
    (Value::Array(kept), Some(IndexMap::Kept { kept: kept_index, total }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 保存した形をそのまま読む() {
        let mut s = Settings::default();
        s.repos.push(RepoEntry { distro: Some("Ubuntu".into()), path: "/r".into(), selected: Some("/r.wt/a".into()) });
        s.language = "ja".into();
        s.layout = Some(serde_json::json!({ "root": { "pane": { "repo": 0, "path": "/r" } }, "focused": 0 }));
        let loaded = parse(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(loaded, Loaded { settings: s, dropped: Vec::new() });
    }

    #[test]
    fn 読めない項目だけを既定値にしてほかは残す() {
        let text = r#"{
            "repos": [{ "distro": null, "path": "/a" }, { "path": 3 }, { "distro": "Ubuntu", "path": "/b" }],
            "fetch_interval_min": -1,
            "sidebar_width": 301.5,
            "language": "ja",
            "unknown_from_newer_version": true
        }"#;
        let loaded = parse(text).unwrap();
        let paths: Vec<_> = loaded.settings.repos.iter().map(|r| r.path.as_str()).collect();
        assert_eq!(paths, ["/a", "/b"]);
        assert_eq!(loaded.settings.language, "ja");
        assert_eq!(loaded.settings.fetch_interval_min, 5, "既定値に戻す");
        assert_eq!(loaded.settings.sidebar_width, 300);
        let mut dropped = loaded.dropped.clone();
        dropped.sort();
        assert_eq!(dropped, ["fetch_interval_min", "repos[1]", "sidebar_width"]);
    }

    #[test]
    fn worktree_のメモは読めないものだけを捨てる() {
        let text = r#"{
            "worktree_notes": [
                { "distro": "Ubuntu", "common_dir": "/r/.git", "path": "/r.wt/a", "text": "ログインを直す" },
                { "distro": "Ubuntu", "common_dir": "/r/.git", "path": 1, "text": "x" },
                { "distro": "Ubuntu", "common_dir": "/r/.git", "path": "/r.wt/b", "text": "作成中", "pending": true }
            ]
        }"#;
        let loaded = parse(text).unwrap();
        let notes = &loaded.settings.worktree_notes;
        assert_eq!(notes.len(), 2);
        assert_eq!(notes[0].text, "ログインを直す");
        assert!(!notes[0].pending, "pending がなければ false");
        assert!(notes[1].pending);
        assert_eq!(loaded.dropped, ["worktree_notes[1]"]);
    }

    #[test]
    fn ピン留めは読めないものだけを捨てる() {
        let text = r#"{
            "pins": [
                { "distro": "Ubuntu", "common_dir": "/r/.git", "kind": "worktree", "name": "/r.wt/a" },
                { "distro": "Ubuntu", "common_dir": "/r/.git", "kind": "tag", "name": "v1" },
                { "distro": "Ubuntu", "common_dir": "/r/.git", "kind": "branch", "name": "feat/a" }
            ]
        }"#;
        let loaded = parse(text).unwrap();
        let pins: Vec<_> = loaded.settings.pins.iter().map(|p| (p.kind, p.name.as_str())).collect();
        assert_eq!(pins, [(PinKind::Worktree, "/r.wt/a"), (PinKind::Branch, "feat/a")]);
        assert_eq!(loaded.dropped, ["pins[1]"]);
    }

    #[test]
    fn 項目のない古い設定は既定値で補う() {
        let loaded = parse(r#"{ "repos": [] }"#).unwrap();
        assert_eq!(loaded.settings, Settings::default());
        assert!(loaded.dropped.is_empty());
    }

    #[test]
    fn json_として読めなければエラー() {
        for text in ["", "{", "[]", "null", "\"x\""] {
            assert!(parse(text).is_err(), "{text:?}");
        }
    }

    #[test]
    fn 読めないリポジトリを除いたら添字で指すものを付け直す() {
        // [A, 読めない, C]。最後に表示していたのは C、区画は A・読めないもの・C の 3 つで、C にフォーカス
        let text = r#"{
            "repos": [{ "distro": null, "path": "/a" }, { "path": 3 }, { "distro": null, "path": "/c" }],
            "active": 2,
            "layout": {
                "root": {
                    "dir": "row",
                    "sizes": [0.2, 0.3, 0.5],
                    "children": [
                        { "pane": { "repo": 0, "path": "/a" } },
                        { "pane": { "repo": 1, "path": "/b" } },
                        { "dir": "column", "sizes": [0.5, 0.5], "children": [
                            { "pane": { "repo": 2, "path": "/c" } },
                            { "pane": { "repo": 1, "path": "/b" } }
                        ] }
                    ]
                },
                "focused": 2
            }
        }"#;
        let loaded = parse(text).unwrap();
        let s = loaded.settings;
        assert_eq!(s.repos.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(), ["/a", "/c"]);
        assert_eq!(s.active, Some(1), "C は詰めた後の 1");
        assert_eq!(
            s.layout,
            Some(serde_json::json!({
                "root": {
                    "dir": "row",
                    "sizes": [0.2, 0.5],
                    "children": [
                        { "pane": { "repo": 0, "path": "/a" } },
                        { "dir": "column", "sizes": [0.5], "children": [{ "pane": { "repo": 1, "path": "/c" } }] }
                    ]
                },
                "focused": 1
            }))
        );
    }

    #[test]
    fn ほかのリポジトリのファイルのタブも付け直す() {
        // [読めない, B, C]。B の区画に、C のファイルと差分・読めないリポジトリのファイル・存在しないリポジトリのファイルのタブ
        let text = r#"{
            "repos": [{ "path": 1 }, { "distro": null, "path": "/b" }, { "distro": "Debian", "path": "/c" }],
            "layout": {
                "root": { "pane": { "repo": 1, "path": "/b", "activeDoc": 3, "docs": [
                    { "kind": "file", "path": "/b/x" },
                    { "kind": "file", "path": "/a/y", "repo": 0 },
                    { "kind": "file", "path": "/z", "repo": 9 },
                    { "kind": "file", "path": "/c/z", "repo": 2 },
                    { "kind": "diff", "path": "z", "worktree": "/c", "repo": 2 }
                ] } },
                "focused": 0
            }
        }"#;
        let loaded = parse(text).unwrap();
        assert!(loaded.dropped.contains(&"layout（壊れた区画）".to_owned()), "{:?}", loaded.dropped);
        assert_eq!(
            loaded.settings.layout,
            Some(serde_json::json!({
                "root": { "pane": { "repo": 0, "path": "/b", "activeDoc": 1, "docs": [
                    { "kind": "file", "path": "/b/x" },
                    { "kind": "file", "path": "/c/z", "repo": 1 },
                    { "kind": "diff", "path": "z", "worktree": "/c", "repo": 1 }
                ] } },
                "focused": 0
            }))
        );

        // 表に出していたタブを除いたら、表に出すタブを外す
        let text = r#"{
            "repos": [{ "path": 1 }, { "distro": null, "path": "/b" }],
            "layout": { "root": { "pane": { "repo": 1, "path": "/b", "activeDoc": 0, "docs": [
                { "kind": "file", "path": "/a/y", "repo": 0 }
            ] } } }
        }"#;
        let layout = parse(text).unwrap().settings.layout.unwrap();
        assert_eq!(layout["root"]["pane"]["activeDoc"], Value::Null);
        assert_eq!(layout["root"]["pane"]["docs"], serde_json::json!([]));
    }

    #[test]
    fn 除いたリポジトリを指していた項目は外す() {
        let text = r#"{
            "repos": [{ "path": 1 }, { "distro": null, "path": "/b" }],
            "active": 0,
            "layout": { "root": { "pane": { "repo": 0, "path": "/a" } }, "focused": 0 }
        }"#;
        let s = parse(text).unwrap().settings;
        assert_eq!(s.active, None);
        assert_eq!(s.layout, None);

        // 一覧ごと読めなければ、どの添字も指せない
        let s = parse(r#"{ "repos": 3, "active": 0, "layout": { "root": { "pane": { "repo": 0, "path": "/a" } } } }"#)
            .unwrap()
            .settings;
        assert_eq!((s.repos.len(), s.active, s.layout), (0, None, None));
    }

    #[test]
    fn 区画の並びの壊れた要素は除いて残りを開く() {
        let text = r#"{
            "repos": [{ "distro": null, "path": "/a" }, { "distro": null, "path": "/b" }],
            "layout": {
                "root": {
                    "dir": "row",
                    "sizes": [0.25, 0.25, 0.25, 0.25],
                    "children": [
                        null,
                        { "pane": { "repo": 0, "path": "/a" } },
                        { "pane": { "repo": "x", "path": "/b" } },
                        { "dir": "column", "children": [7, { "pane": { "repo": 1, "path": "/b" } }] }
                    ]
                },
                "focused": 2
            }
        }"#;
        let loaded = parse(text).unwrap();
        assert!(loaded.dropped.contains(&"layout（壊れた区画）".to_owned()), "{:?}", loaded.dropped);
        assert_eq!(
            loaded.settings.layout,
            Some(serde_json::json!({
                "root": {
                    "dir": "row",
                    "sizes": [0.25, 0.25],
                    "children": [
                        { "pane": { "repo": 0, "path": "/a" } },
                        { "dir": "column", "children": [{ "pane": { "repo": 1, "path": "/b" } }] }
                    ]
                },
                "focused": 1
            }))
        );
        // 区画が 1 つも残らない・形が違うときは、区画の並びごと外す
        for layout in [r#"{ "root": null }"#, r#"{ "root": { "children": [null] } }"#, r#"{ "focused": 0 }"#, "3"] {
            let s = parse(&format!(r#"{{ "layout": {layout} }}"#)).unwrap().settings;
            assert_eq!(s.layout, None, "{layout}");
        }
    }

    #[test]
    fn 存在しないリポジトリを指す区画は除きフォーカスを合わせる() {
        // [A, 範囲外, B] の B にフォーカス
        let text = r#"{
            "repos": [{ "distro": null, "path": "/a" }, { "distro": null, "path": "/b" }],
            "active": 5,
            "layout": {
                "root": {
                    "dir": "row",
                    "sizes": [1, 1, 1],
                    "children": [
                        { "pane": { "repo": 0, "path": "/a" } },
                        { "pane": { "repo": 9, "path": "/x" } },
                        { "pane": { "repo": 1, "path": "/b" } }
                    ]
                },
                "focused": 2
            }
        }"#;
        let loaded = parse(text).unwrap();
        assert!(loaded.dropped.contains(&"layout（壊れた区画）".to_owned()), "{:?}", loaded.dropped);
        assert_eq!(loaded.settings.active, None);
        let layout = loaded.settings.layout.unwrap();
        assert_eq!(layout["focused"], 1, "B は残った区画の 2 番目");
        assert_eq!(layout["root"]["children"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn ワークスペースの中も項目ごとに読み添字を付け直す() {
        // 1 つ目は読めないリポジトリを含む。2 つ目はオブジェクトでないので除き、今のワークスペース（3 つ目）を詰める
        let text = r#"{
            "workspaces": [
                {
                    "name": "仕事",
                    "repos": [{ "path": 1 }, { "distro": null, "path": "/b" }],
                    "active": 1,
                    "layout": { "root": { "pane": { "repo": 1, "path": "/b" } }, "focused": 0 }
                },
                3,
                { "name": 7, "repos": [{ "distro": null, "path": "/c" }], "active": 4 }
            ],
            "workspace": 2
        }"#;
        let loaded = parse(text).unwrap();
        let s = loaded.settings;
        assert_eq!(s.workspaces.len(), 2);
        assert_eq!(s.workspace, Some(1));
        let first = &s.workspaces[0];
        assert_eq!(first.name, "仕事");
        assert_eq!(first.repos.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(), ["/b"]);
        assert_eq!(first.active, Some(0));
        assert_eq!(
            first.layout,
            Some(serde_json::json!({ "root": { "pane": { "repo": 0, "path": "/b" } }, "focused": 0 }))
        );
        let second = &s.workspaces[1];
        assert_eq!((second.name.as_str(), second.active), ("", None), "読めない名前は既定値、範囲の外の添字は外す");
        let mut dropped = loaded.dropped.clone();
        dropped.sort();
        assert_eq!(dropped, ["workspaces[0].repos[0]", "workspaces[1]", "workspaces[2].name"]);

        // 今のワークスペースを除いたら外す
        let s = parse(r#"{ "workspaces": [{ "name": "a" }, null], "workspace": 1 }"#).unwrap().settings;
        assert_eq!((s.workspaces.len(), s.workspace), (1, None));
    }

    #[test]
    fn 子が空の分割も壊れた区画として記録する() {
        let loaded = parse(r#"{ "layout": { "root": { "dir": "row", "sizes": [], "children": [] } } }"#).unwrap();
        assert_eq!(loaded.settings.layout, None);
        assert!(loaded.dropped.contains(&"layout（壊れた区画）".to_owned()), "{:?}", loaded.dropped);
    }
}
