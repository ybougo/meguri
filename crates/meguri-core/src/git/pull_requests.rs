//! 手元の branch に対応する GitHub の PR。

use crate::record::{self, ParseError, Reader};
use crate::wsl::{self, WslError};
use serde::{Deserialize, Serialize};

/// [`pull_requests_args`] で動かすスクリプト。標準入力に渡す
pub const PULL_REQUESTS_SCRIPT: &str = concat!(
    super::git_guard!(),
    include_str!("../../scripts/record.sh"),
    include_str!("../../scripts/pull_requests.sh")
);

/// [`PULL_REQUESTS_SCRIPT`] を動かす `wsl.exe` の引数。auto は自動 fetch と一緒に動かすとき
pub fn pull_requests_args(distro: Option<&str>, path: &str, auto: bool) -> Result<Vec<String>, WslError> {
    wsl::exec_args(distro, &super::with_git_env(&["bash", "-s", "--", path, if auto { "1" } else { "0" }]))
}

/// 手元の branch と、対応する PR
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct PullRequest {
    /// 手元の branch の名前
    pub branch: String,
    pub number: u32,
    pub url: String,
    pub title: String,
    pub state: PullRequestState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "snake_case")]
pub enum PullRequestState {
    Open,
    Draft,
    Merged,
    Closed,
}

/// `gh pr list --json` の 1 件
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GhPullRequest {
    number: u32,
    url: String,
    title: String,
    state: String,
    is_draft: bool,
    /// UTC の ISO 8601（文字のまま比べられる）
    created_at: String,
    head_ref_name: String,
    /// fork が消えていれば null
    head_repository: Option<GhRepository>,
    head_repository_owner: Option<GhOwner>,
}

#[derive(Deserialize)]
struct GhRepository {
    name: String,
}

#[derive(Deserialize)]
struct GhOwner {
    login: String,
}

impl GhPullRequest {
    fn state(&self) -> PullRequestState {
        match self.state.as_str() {
            "MERGED" => PullRequestState::Merged,
            "CLOSED" => PullRequestState::Closed,
            _ if self.is_draft => PullRequestState::Draft,
            _ => PullRequestState::Open,
        }
    }

    /// head のリポジトリ（[`repo_of_url`] と同じ形）。PR と同じホストにある
    fn head_repo(&self) -> Option<String> {
        let (repo, owner) = (self.head_repository.as_ref()?, self.head_repository_owner.as_ref()?);
        let host = self.url.strip_prefix("https://")?.split(['/', ':']).next()?;
        Some(format!("{host}/{}/{}", owner.login, repo.name).to_lowercase())
    }
}

/// 手元の branch の追跡先
struct Local<'a> {
    name: &'a str,
    remote: &'a str,
    merge: &'a str,
}

/// [`PULL_REQUESTS_SCRIPT`] の出力から、手元の branch ごとに対応する PR を選ぶ（なければ含めない）
pub fn parse_pull_requests(stdout: &[u8]) -> Result<Vec<PullRequest>, ParseError> {
    let mut records = Reader::new(stdout, record::PULL_REQUESTS);
    let mut locals = Vec::new();
    let mut remotes: Vec<(&str, String)> = Vec::new();
    let mut prs: Vec<GhPullRequest> = Vec::new();
    while let Some(r) = records.read()? {
        match r.tag {
            "BRANCH" => {
                let name = r.utf8("ref").and_then(|n| n.strip_prefix("refs/heads/"));
                if let (Some(name), Some(remote), Some(merge)) = (name, r.utf8("remote"), r.utf8("merge")) {
                    locals.push(Local { name, remote, merge: merge.strip_prefix("refs/heads/").unwrap_or("") });
                }
            }
            "REMOTE" => {
                if let (Some(name), Some(repo)) =
                    (r.utf8("name"), r.utf8("url").and_then(|url| repo_of_url(url, r.utf8("ssh_host")?)))
                {
                    remotes.push((name, repo));
                }
            }
            _ => {
                let page: Vec<GhPullRequest> =
                    serde_json::from_slice(r.bytes("json")).map_err(|e| ParseError(e.to_string()))?;
                prs.extend(page);
            }
        }
    }
    Ok(locals.iter().filter_map(|b| find(b, &locals, &remotes, &prs)).collect())
}

/// branch の PR。追跡先の branch が head のもの、なければ同じ名前の branch が head のものから選ぶ。
///
/// 名前の違う branch を追跡しているとき（`origin/main` から作って push していない branch など）は、同じ名前のほうを先に
/// 探し、追跡先の名前の branch が手元にあれば追跡先では探さない（main の PR を、main から作った branch に出さないように）
fn find(b: &Local, locals: &[Local], remotes: &[(&str, String)], prs: &[GhPullRequest]) -> Option<PullRequest> {
    let tracked: Vec<&str> = remotes.iter().filter(|(n, _)| *n == b.remote).map(|(_, repo)| repo.as_str()).collect();
    let any: Vec<&str> = remotes.iter().map(|(_, repo)| repo.as_str()).collect();
    let found = if !tracked.is_empty() && b.merge == b.name {
        latest(prs, &tracked, b.name)
    } else {
        latest(prs, &any, b.name).or_else(|| {
            let shared = locals.iter().any(|other| other.name == b.merge);
            if shared { None } else { latest(prs, &tracked, b.merge) }
        })
    }?;
    Some(PullRequest {
        branch: b.name.into(),
        number: found.number,
        url: found.url.clone(),
        title: found.title.clone(),
        state: found.state(),
    })
}

/// head がリポジトリ repos のどれかの branch である PR のうち、開いているもの（なければ、いちばん新しいもの）。
/// 別の fork の、たまたま同じ名前の branch のものは選ばない。番号はリポジトリごとなので、新しさは作った日時で比べる
fn latest<'a>(prs: &'a [GhPullRequest], repos: &[&str], branch: &str) -> Option<&'a GhPullRequest> {
    prs.iter()
        .filter(|p| p.head_ref_name == branch)
        .filter(|p| p.head_repo().is_some_and(|head| repos.contains(&head.as_str())))
        .max_by_key(|p| (matches!(p.state(), PullRequestState::Open | PullRequestState::Draft), &p.created_at))
}

/// remote の URL（`https://host/owner/name.git`・`git@host:owner/name` など）の `host/owner/name`（小文字）。
/// ホストも比べる（社内の GitLab などに、GitHub と同じ `owner/name` があっても取り違えないように）。
/// ssh_host は ssh の別名を直したホスト名で、空なら URL のものを使う
fn repo_of_url(url: &str, ssh_host: &str) -> Option<String> {
    let url = url.trim_end_matches('/');
    let url = url.strip_suffix(".git").unwrap_or(url);
    let mut parts = url.rsplit(['/', ':']);
    let (name, owner) = (parts.next()?, parts.next()?);
    let authority = url.split_once("://").map_or(url, |(_, rest)| rest).split('/').next()?;
    let in_url = authority.rsplit('@').next()?.split(':').next()?;
    // 443 番で ssh をつなぐときのホスト
    let host = match if ssh_host.is_empty() { in_url } else { ssh_host } {
        "ssh.github.com" => "github.com",
        host => host,
    };
    [host, owner, name].iter().all(|s| !s.is_empty()).then(|| format!("{host}/{owner}/{name}").to_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::testutil::{Sandbox, run_like_wsl};

    fn pr(number: u32, state: &str, head: &str, owner: &str) -> serde_json::Value {
        serde_json::json!({
            "number": number, "url": format!("https://github.com/me/app/pull/{number}"), "title": format!("PR {number}"),
            "state": state, "isDraft": false, "createdAt": format!("2026-01-01T00:00:{number:02}Z"), "headRefName": head,
            "headRepository": { "id": "x", "name": "App" }, "headRepositoryOwner": { "id": "y", "login": owner },
        })
    }

    /// branch は（名前, remote, 追跡先の名前）
    fn found(branches: &[(&str, &str, &str)], prs: Vec<serde_json::Value>) -> Vec<(String, u32)> {
        let mut out = String::new();
        for (name, remote, merge) in branches {
            let merge = if merge.is_empty() { String::new() } else { format!("refs/heads/{merge}") };
            out += &format!("BRANCH\0refs/heads/{name}\0{remote}\0{merge}\0\n");
        }
        out += "REMOTE\0origin\0git@work:me/app.git\0github.com\0REMOTE\0up\0https://github.com/org/app\0\0REMOTE\0lab\0https://gitlab.example/me/app\0\0";
        // 1 件ずつ分けて渡す（fork と fork 元のように、複数に分かれていても合わせて読む）
        for pr in prs {
            out += &format!("PRS\0{}\0", serde_json::Value::from(vec![pr]));
        }
        parse_pull_requests(out.as_bytes()).unwrap().into_iter().map(|p| (p.branch, p.number)).collect()
    }

    #[test]
    fn 追跡先が_head_の_pr_を選び_ほかの_fork_の同じ名前は選ばない() {
        let one = |b: (&str, &str, &str), prs| found(&[b], prs).first().map(|p| p.1);
        let feat = ("feat", "origin", "feat");
        assert_eq!(one(feat, vec![pr(1, "OPEN", "feat", "Me"), pr(2, "OPEN", "feat", "stranger")]), Some(1));
        assert_eq!(one(feat, vec![pr(3, "OPEN", "feat", "org")]), None, "追跡していない remote");
        assert_eq!(one(("feat", "lab", "feat"), vec![pr(3, "OPEN", "feat", "me")]), None, "別のホスト");
        // 開いているものを先に、なければ新しいもの
        assert_eq!(one(feat, vec![pr(1, "OPEN", "feat", "me"), pr(2, "MERGED", "feat", "me")]), Some(1));
        assert_eq!(one(feat, vec![pr(1, "CLOSED", "feat", "me"), pr(2, "MERGED", "feat", "me")]), Some(2));
        // fork と fork 元の両方に出したものは、番号ではなく作った日時で比べる
        let mut old = pr(50, "CLOSED", "feat", "me");
        old["createdAt"] = "2025-01-01T00:00:00Z".into();
        assert_eq!(one(feat, vec![old, pr(2, "MERGED", "feat", "me")]), Some(2));
        // 手元の名前が違う・追跡していない
        assert_eq!(one(("mine", "up", "feat"), vec![pr(4, "OPEN", "feat", "org")]), Some(4));
        assert_eq!(one(("feat", "", ""), vec![pr(5, "OPEN", "feat", "org")]), Some(5));
    }

    #[test]
    fn main_から作って_push_していない_branch_に_main_の_pr_を出さない() {
        let branches = [("main", "origin", "main"), ("new", "origin", "main")];
        assert_eq!(found(&branches, vec![pr(1, "OPEN", "main", "me")]), [("main".to_string(), 1)]);
    }

    #[test]
    fn 状態と消えた_fork_を読む() {
        let mut draft = pr(1, "OPEN", "a", "me");
        draft["isDraft"] = true.into();
        let mut gone = pr(2, "MERGED", "a", "me");
        gone["headRepository"] = serde_json::Value::Null;
        let prs: Vec<GhPullRequest> = serde_json::from_value(vec![draft, gone].into()).unwrap();
        assert_eq!(prs[0].state(), PullRequestState::Draft);
        assert_eq!(prs[1].state(), PullRequestState::Merged);
        assert_eq!(prs[1].head_repo(), None);
    }

    #[test]
    fn remote_の_url_からリポジトリを読む() {
        for (url, ssh_host) in [
            ("https://github.com/Me/App.git", ""),
            ("https://user:x@github.com/me/app/", ""),
            ("git@github.com:me/app.git", ""),
            ("git@work:me/app.git", "github.com"),
            ("ssh://git@ssh.github.com:443/me/app", "ssh.github.com"),
        ] {
            assert_eq!(repo_of_url(url, ssh_host).as_deref(), Some("github.com/me/app"), "{url}");
        }
        assert_eq!(repo_of_url("https://gitlab.example/me/app", "").as_deref(), Some("gitlab.example/me/app"));
        assert_eq!(repo_of_url("app", ""), None);
    }

    #[test]
    fn 偽の_gh_で動かし_危ない設定があれば自動では動かさない() {
        use std::os::unix::fs::PermissionsExt;
        let s = Sandbox::new("pull-requests");
        std::fs::create_dir(s.0.join("r")).unwrap();
        s.git("r", &["init", "-q", "-b", "feat"]);
        s.git("r", &["commit", "-q", "--allow-empty", "-m", "x"]);
        s.git("r", &["remote", "add", "origin", "https://github.com/me/app.git"]);
        s.git("r", &["config", "branch.feat.remote", "origin"]);
        s.git("r", &["config", "branch.feat.merge", "refs/heads/feat"]);
        let gh = s.0.join("gh");
        // fork には PR がなく、fork 元に出している
        let json = serde_json::Value::from(vec![pr(7, "OPEN", "feat", "me")]);
        let fake = format!(
            "#!/bin/sh\ncase \"$*\" in\n'repo view'*) echo github.com/org/app ;;\n\
             *'-R github.com/org/app'*) cat <<'EOF'\n{json}\nEOF\n;;\n*) echo '[]' ;;\nesac\n"
        );
        std::fs::write(&gh, &fake).unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
        let run = |auto: bool| {
            let args = pull_requests_args(None, &s.path("r"), auto).unwrap();
            let script = format!("PATH={}:$PATH\n{PULL_REQUESTS_SCRIPT}", s.path(""));
            run_like_wsl(&args, &script, &s.0)
        };
        let out = run(true);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let prs = parse_pull_requests(&out.stdout).unwrap();
        assert_eq!((prs[0].branch.as_str(), prs[0].number), ("feat", 7));
        // fork 元の PR を取れなくても、失敗にしない
        let failing =
            format!("#!/bin/sh\ncase \"$*\" in\n*org/app*) exit 1 ;;\nesac\n{}", &fake["#!/bin/sh\n".len()..]);
        std::fs::write(&gh, failing).unwrap();
        let out = run(true);
        assert!(out.status.success());
        assert_eq!(parse_pull_requests(&out.stdout).unwrap(), []);
        s.git("r", &["config", "core.sshCommand", "touch /tmp/x"]);
        assert!(!run(true).status.success());
        assert!(run(false).status.success());
    }
}
