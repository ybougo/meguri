# shellcheck shell=bash
# branch の追跡先・remote の URL・GitHub の PR の一覧を出す。引数はリポジトリのフォルダと、自動で動かすか（1 なら、
# 自動 fetch と同じ設定の検査を通ったときだけ通信する）。出力の形は src/record.rs の PULL_REQUESTS の表。
# gh がない・ログインしていない・GitHub のリポジトリでない・通信できないときは、失敗で終わる

# meguri_ssh_host <URL>: ssh の URL なら、~/.ssh/config の別名を直した接続先のホスト名（gh と同じ直し方。接続はしない）
meguri_ssh_host() {
  local host
  case "$1" in
    ssh://*) host=${1#ssh://} host=${host%%/*} ;;
    *://* | /* | .*) return ;;
    *:*) host=${1%%:*} ;;
    *) return ;;
  esac
  host=${host##*@}
  ssh -G -- "${host%%:*}" </dev/null 2>/dev/null | awk '$1 == "hostname" { print $2 }'
}

meguri_pull_requests() {
  local json name url parent parent_json=
  local fields=number,url,title,state,isDraft,createdAt,headRefName,headRepository,headRepositoryOwner
  cd -- "$1" 2>/dev/null || exit 1
  if [ "$2" = 1 ]; then meguri_git_guard "$1" || exit $?; fi
  # gh が中で git を呼ぶので、hook を止めておく
  meguri_disable_local_filters "$1"
  meguri_allow_network
  # wsl.exe -e はログインシェルではないので、よくある置き場所を足す
  PATH=$PATH:$HOME/.local/bin:/home/linuxbrew/.linuxbrew/bin
  command -v gh >/dev/null 2>&1 || exit 1
  export GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 NO_COLOR=1
  # 新しいものから。これより古い PR は出ない（1 回の問い合わせを軽くするため）
  json=$(gh pr list --state all --limit 200 --json "$fields" </dev/null) || exit 1
  # 問い合わせ先が fork なら、fork 元に出した PR も見る（fork 元には他人の PR が多いので、自分のものに絞る）。
  # 取れなくても（権限がない・遅いなど）、fork の PR は出す
  # shellcheck disable=SC2016 # jq の式
  parent=$(timeout 5 gh repo view --json url,parent \
    --jq 'select(.parent) | (.url | split("/")[2]) + "/" + .parent.owner.login + "/" + .parent.name' </dev/null) || parent=
  if [ -n "$parent" ]; then
    parent_json=$(timeout 5 gh pr list -R "$parent" --author '@me' --state all --limit 200 --json "$fields" </dev/null) || parent_json=
  fi
  git for-each-ref refs/heads --format='BRANCH%00%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)%00'
  while IFS= read -r name; do
    url=$(git remote get-url "$name" 2>/dev/null)
    meguri_record REMOTE "$name" "$url" "$(meguri_ssh_host "$url")"
  done < <(git remote)
  meguri_record PRS "$json"
  if [ -n "$parent_json" ]; then
    meguri_record PRS "$parent_json"
  fi
}

meguri_pull_requests "$@"
