# shellcheck shell=bash
# branch の変更（分岐点から今の作業ツリーまでの差）を出す。引数は worktree。出力の形は src/record.rs の BRANCH_CHANGES の表
meguri_branch_changes() {
  local head remote upstream='' ref='' candidate base='' label pid index
  cd -- "$1" || exit 1
  meguri_allow_lazy_fetch .
  meguri_disable_local_filters .
  # untracked は、分岐点との差を調べている間に並べて調べておく。<(...) で受けて wait すると、負荷が高いときに
  # bash が誤った終了コードを返すことがあるので、ファイルで受ける
  tmp=
  meguri_tmpdir
  git ls-files --others --exclude-standard -z >"$tmp/untracked" &
  pid=$!
  # 比べる相手: 上流の remote（なければ origin）の HEAD、なければ次の候補のうち最初にあるもの
  head=$(git symbolic-ref --quiet HEAD 2>/dev/null)
  [ -n "$head" ] && upstream=$(git for-each-ref --format='%(upstream:remotename)' -- "$head" 2>/dev/null)
  for remote in "$upstream" origin; do
    [ -n "$remote" ] || continue
    ref=$(git symbolic-ref --quiet "refs/remotes/$remote/HEAD" 2>/dev/null) && break
    ref=
  done
  if [ -z "$ref" ]; then
    for candidate in refs/remotes/origin/main refs/remotes/origin/master refs/heads/main refs/heads/master; do
      git rev-parse --verify --quiet "$candidate^{commit}" >/dev/null && {
        ref=$candidate
        break
      }
    done
  fi
  [ -n "$ref" ] && base=$(git merge-base HEAD "$ref" 2>/dev/null)
  [ -n "$base" ] || {
    meguri_record NOBASE
    exit 0
  }
  label=${ref#refs/remotes/}
  meguri_record BASE "${label#refs/heads/}" "$base"
  # git diff は GIT_OPTIONAL_LOCKS=0 でも index のロックを取って書き直すので、写しを使わせる（エージェントの git とぶつからない
  # ように）。直前に書き換わったファイルを見分けるのに index の更新時刻も使うので、時刻ごと写す。最初の add の前は index がない
  index=$(git rev-parse --path-format=absolute --git-path index) || exit 1
  if [ -e "$index" ] || [ -L "$index" ]; then
    # 受け取ったリポジトリの index が /dev/zero へのシンボリックリンクなどだと、写し終わらずにディスクを埋めるので、
    # 通常のファイルだけを写す
    if [ -L "$index" ] || [ ! -f "$index" ] || [ "$(stat -c %s -- "$index")" -gt 1073741824 ]; then
      printf 'index が通常のファイルでないか大きすぎるので、変更を調べられません: %s\n' "$index" >&2
      exit 1
    fi
    cp -pP -- "$index" "$tmp/index" || exit 1
  fi
  GIT_INDEX_FILE=$tmp/index git diff --raw --no-ext-diff --no-textconv --ignore-submodules=dirty -z -M "$base" -- || exit 1
  meguri_record UNTRACKED
  wait "$pid" || exit $?
  cat -- "$tmp/untracked"
}
meguri_branch_changes "$@"
