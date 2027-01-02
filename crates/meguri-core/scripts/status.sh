# shellcheck shell=bash
# worktree・branch・状態をまとめて出す。引数は調べるフォルダ（~ も可）。出力の形は src/record.rs の STATUS の表。
# 途中で動かすコマンドが標準入力を読んでも残りが壊れないよう、全体を関数にして、読み終えてから動かす
meguri_status() {
  local path=$1 common top
  [ "$path" = "~" ] && path=$HOME
  cd -- "$path" 2>/dev/null || {
    meguri_record NODIR
    exit 0
  }
  if ! command -v git >/dev/null 2>&1; then
    # shellcheck source=/dev/null
    meguri_record NOGITCMD "$(. /etc/os-release 2>/dev/null; printf '%s %s' "$ID" "$ID_LIKE")" "$EUID"
    exit 0
  fi
  common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || {
    meguri_record NOGIT
    exit 0
  }
  top=$(git rev-parse --show-toplevel 2>/dev/null)
  meguri_record REPO "$common" "$top" "${WSL_DISTRO_NAME:-}"
  # worktree を調べている間に、branch と stash も並べて調べておく（出すのは worktree の後）
  local fd
  local -a later=()
  exec {fd}< <(meguri_branches)
  later+=("$fd")
  exec {fd}< <(meguri_remote_branches)
  later+=("$fd")
  exec {fd}< <(meguri_default_branch "$common")
  later+=("$fd")
  exec {fd}< <(git stash list --format='SH%x00%H%x00%ct%x00%gs%x00' 2>/dev/null)
  later+=("$fd")
  meguri_worktrees || {
    # 一覧を取れなかったら、欠けた一覧と読まれないよう止める（worktree のメモを消してしまわないように）
    meguri_record WTFAIL
    exit 0
  }
  cat "${later[@]/#//dev/fd/}"
}

meguri_branches() {
  git for-each-ref --sort=-committerdate refs/heads \
    --format='BR%00%(refname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(upstream:remotename)%00%(objectname:short)%00%(committerdate:unix)%00%(worktreepath)%00%(subject)%00'
}

meguri_remote_branches() {
  git for-each-ref --sort=-committerdate refs/remotes \
    --format='RB%00%(symref)%00%(refname)%00%(objectname:short)%00%(committerdate:unix)%00%(subject)%00'
}

# 既定のブランチ（origin/HEAD、なければ次の候補のうち、コミットを指す最初のもの）と、それに入っている branch を出す。
# 引数は共通の .git
meguri_default_branch() {
  local ref tip=''
  for ref in "$(git symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null)" \
    refs/remotes/origin/main refs/remotes/origin/master refs/heads/main refs/heads/master; do
    [ -n "$ref" ] && tip=$(git rev-parse --verify --quiet "$ref^{commit}") && break
    tip=
  done
  [ -n "$tip" ] || return
  meguri_record DB "$ref" "$tip"
  git for-each-ref --merged="$tip" --format='%(objectname) %(refname)' refs/heads | meguri_merged "$1"
  git for-each-ref --merged="$tip" --format='MR%00%(objectname)%00%(refname)%00' refs/remotes
}

# worktree の一覧を読み、並べて調べて、一覧の順に出す。一覧のコマンドが失敗したら失敗で終わる
meguri_worktrees() {
  local line fd code='' wt='' flags='' branch='' head='' out
  local -a running=()
  # 終了コードは出力の最後に付けて受け取る（<(...) を wait すると、負荷が高いときに bash が誤った値を返すことがあるため）
  exec {fd}< <(git worktree list --porcelain -z; printf 'exit %s\0' "$?")
  while IFS= read -r -d '' line; do
    case $line in
      '')
        exec {out}< <(meguri_worktree "$wt" "$flags" "$branch" "$head")
        running+=("$out")
        # 多すぎるときは分けて動かす（CPU とディスクを取り合わないように）
        if [ "${#running[@]}" -ge 8 ]; then
          meguri_flush "${running[@]}"
          running=()
        fi
        wt='' flags='' branch='' head=''
        ;;
      'worktree '*) wt=${line#worktree } ;;
      'HEAD '*) head=${line#HEAD } ;;
      'branch '*) branch=${line#branch } ;;
      detached) flags+=d ;;
      bare) flags+=b ;;
      prunable*) flags+=p ;;
      locked*) flags+=l ;;
      'exit '*) code=${line#exit } ;;
    esac
  done <&"$fd"
  exec {fd}<&-
  [ "${#running[@]}" -eq 0 ] || meguri_flush "${running[@]}"
  [ "$code" = 0 ]
}

# 並べて動かしているものの出力を、渡した順に出して閉じる。引数は読む fd の番号
meguri_flush() {
  local fd
  cat "${@/#//dev/fd/}"
  for fd; do exec {fd}<&-; done
}

# 1 つの worktree の状態を出す。引数は パス, フラグ, branch（完全な ref 名）, HEAD
meguri_worktree() {
  local wt=$1 flags=$2 branch=$3 head=$4 log='' up='' counts='' uphash='' dirty='' changes
  # bare とフォルダのないものは、作業ツリーを調べない
  if [[ $flags != *[bp]* ]]; then
    meguri_disable_local_filters "$wt"
    [ "$MEGURI_FILTERS_OFF" = 1 ] && flags+=f
    # untracked はファイルごとに数える（変更の一覧と同じ数になるように）
    exec {changes}< <(git -C "$wt" status --porcelain --ignore-submodules=dirty --untracked-files=all 2>/dev/null | wc -l)
    log=$(git -C "$wt" log -1 --format='%h%x1f%ct%x1f%s' 2>/dev/null)
    up=$(git -C "$wt" rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null)
    if [ -n "$up" ]; then
      # 差は、出すのと同じ HEAD と上流のコミットで数える（別々に取ると、その間の fetch やコミットで食い違い、force push
      # の確認に出す消えるコミットの数が、送るときの上流と合わなくなるため）
      uphash=$(git -C "$wt" rev-parse --verify --quiet '@{upstream}' 2>/dev/null)
      [ -n "$uphash" ] && counts=$(git -C "$wt" rev-list --left-right --count "${head:-HEAD}...$uphash" 2>/dev/null)
    fi
    read -r dirty <&"$changes"
  fi
  meguri_record WT "$wt" "$flags" "$branch" "$head" "$log" "$up" "$counts" "$uphash" "$dirty"
}

# 既定のブランチに入っている手元の branch（標準入力に「コミット 完全な ref 名」の行）に、reflog の行数（2 まで。残して
# いなければ 0）を付けて出す。引数は共通の .git
meguri_merged() {
  local hash ref
  local -a log
  while read -r hash ref; do
    log=()
    # branch ごとにプロセスを起こさない
    { mapfile -n 2 -t log <"$1/logs/$ref"; } 2>/dev/null
    meguri_record MG "$hash" "$ref" "${#log[@]}"
  done
}

meguri_status "$@"
