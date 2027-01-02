//! CLI が会話ごとに残した記録（`~/.claude`・`~/.codex`・`~/.copilot`）から、使ったトークン数を読む。読むだけで、書き換えない。
//! opencode と agy は会話をデータベースに置くので読まない。

use crate::error::AppError;
use crate::record::{Reader, USAGE};
use crate::wsl;
use std::collections::HashMap;

const SCRIPT: &str = concat!(include_str!("../scripts/record.sh"), include_str!("../scripts/usage.sh"));

/// トークン数を読む会話
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct UsageSession {
    pub cli: String,
    pub id: String,
}

/// 会話 1 つで使ったトークン数の合計
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct TokenUsage {
    pub id: String,
    /// 入力（キャッシュから読んだ分・キャッシュに書いた分も含む）
    #[cfg_attr(test, ts(type = "number"))]
    pub input: u64,
    /// 入力のうち、キャッシュから読んだ分
    #[cfg_attr(test, ts(type = "number"))]
    pub cached: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub output: u64,
}

pub fn args(distro: Option<&str>, sessions: &[UsageSession]) -> Result<Vec<String>, AppError> {
    let plain = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if let Some(bad) = sessions.iter().find(|s| !plain(&s.cli) || !plain(&s.id)) {
        return Err(format!("会話の ID が正しくありません: {:?}", bad.id).into());
    }
    let mut argv = vec!["bash", "-c", SCRIPT, "meguri"];
    argv.extend(sessions.iter().flat_map(|s| [s.cli.as_str(), s.id.as_str()]));
    Ok(wsl::exec_args(distro, &argv)?)
}

pub fn parse(stdout: &[u8]) -> Result<Vec<TokenUsage>, AppError> {
    let mut found = Vec::new();
    let mut reader = Reader::new(stdout, USAGE);
    while let Some(record) = reader.read().map_err(|e| e.to_string())? {
        let text = record.text("counts");
        let counts = text.lines().filter_map(|l| l.trim_start_matches('"').split_once("\":"));
        let (input, cached, output) = match record.text("cli").as_str() {
            "claude" => claude(counts),
            _ => sum(counts),
        };
        found.push(TokenUsage { id: record.text("session"), input, cached, output });
    }
    Ok(found)
}

/// codex（合計 1 件）と copilot（問い合わせごと）。どちらも、入力の数にキャッシュの分を含む
fn sum<'a>(counts: impl Iterator<Item = (&'a str, &'a str)>) -> (u64, u64, u64) {
    let mut total = (0, 0, 0);
    for (name, value) in counts {
        let n: u64 = value.parse().unwrap_or(0);
        match name {
            "input_tokens" | "inputTokens" => total.0 += n,
            "cached_input_tokens" | "cacheReadTokens" => total.1 += n,
            "output_tokens" | "outputTokens" => total.2 += n,
            _ => {}
        }
    }
    total
}

/// 1 つの応答が、中身のかたまりごとに同じ ID で何行も残るので、ID ごとに最後のものだけを足す。行の中で同じ名前が続くのは
/// 内訳なので、初めのものを使う。入力の数はキャッシュの分を含まない
fn claude<'a>(counts: impl Iterator<Item = (&'a str, &'a str)>) -> (u64, u64, u64) {
    let mut messages: HashMap<&str, HashMap<&str, u64>> = HashMap::new();
    let mut current = "";
    for (name, value) in counts {
        if name == "id" {
            current = value;
            messages.insert(current, HashMap::new());
        } else if let Some(message) = messages.get_mut(current) {
            message.entry(name).or_insert(value.parse().unwrap_or(0));
        }
    }
    messages.values().fold((0, 0, 0), |total, message| {
        let get = |name| message.get(name).copied().unwrap_or(0);
        let read = get("cache_read_input_tokens");
        let input = get("input_tokens") + get("cache_creation_input_tokens") + read;
        (total.0 + input, total.1 + read, total.2 + get("output_tokens"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn 会話の記録から使ったトークン数を合計する() {
        let home = std::env::temp_dir().join(format!("meguri-usage-test-{}", std::process::id()));
        let put = |path: &str, text: &str| {
            let path = home.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        let claude = |id: &str, output: u32| {
            format!(
                r#"{{"type":"assistant","message":{{"id":"msg_{id}","content":[{{"text":"\"output_tokens\":999"}}],"usage":{{"input_tokens":2,"cache_creation_input_tokens":10,"cache_read_input_tokens":100,"output_tokens":{output},"iterations":[{{"input_tokens":2,"output_tokens":{output}}}]}}}}}}"#
            ) + "\n"
        };
        // 同じ応答が 2 行に分かれている
        put(".claude/projects/-r/c-1.jsonl", &(claude("a", 1) + &claude("a", 5) + &claude("b", 7)));
        put(".claude/projects/-r/c-1/subagents/agent-x.jsonl", &claude("s", 3));
        put(
            ".codex/sessions/2026/01/02/rollout-2026-01-02T00-00-00-x-1.jsonl",
            concat!(
                r#"{"payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":10,"cached_input_tokens":4,"output_tokens":1,"total_tokens":11}}}}"#,
                "\n",
                r#"{"payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":30,"cached_input_tokens":14,"output_tokens":3,"total_tokens":33},"last_token_usage":{"input_tokens":20}}}}"#,
                "\n"
            ),
        );
        let record = r#"{"type":"session.usage_record","data":{"usage":{"inputTokens":20,"outputTokens":2,"cacheReadTokens":5}}}"#;
        put(".copilot/session-state/p-1/events.jsonl", &format!("{record}\n{{\"type\":\"x\"}}\n{record}\n"));
        put(".copilot/session-state/old/events.jsonl", "{\"type\":\"session.shutdown\"}\n");
        let out = Command::new("bash")
            .args(["-c", SCRIPT, "meguri"])
            .args([
                "claude", "c-1", "codex", "x-1", "copilot", "p-1", "opencode", "o-1", "claude", "none", "copilot",
                "none", "copilot", "old",
            ])
            .env("HOME", &home)
            .env_remove("CLAUDE_CONFIG_DIR")
            .env_remove("CODEX_HOME")
            .env_remove("COPILOT_HOME")
            .output()
            .unwrap();
        std::fs::remove_dir_all(&home).unwrap();
        let usage = |id: &str, input, cached, output| TokenUsage { id: id.into(), input, cached, output };
        assert_eq!(
            parse(&out.stdout).unwrap(),
            [usage("c-1", 336, 300, 15), usage("x-1", 30, 14, 3), usage("p-1", 40, 10, 4)]
        );
    }

    #[test]
    fn 決まった形の会話だけを扱う() {
        let session = |id: &str| [UsageSession { cli: "claude".into(), id: id.into() }];
        assert!(args(None, &session("../x")).is_err());
        assert!(args(None, &session("*")).is_err());
        assert!(args(None, &session("a-1")).is_ok());
    }
}
