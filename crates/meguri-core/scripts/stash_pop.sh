# shellcheck shell=bash
# stash を pop する。引数は worktree, stash のコミット。番号は stash するたびにずれるので、直前にコミットから探す
meguri_stash_pop() {
  local hash n=0
  cd -- "$1" || exit 1
  while read -r hash; do
    [ "$hash" = "$2" ] && exec git stash pop "stash@{$n}"
    n=$((n + 1))
  done < <(git stash list --format=%H)
  printf '%s\n' 'その stash が見つかりません（ほかで pop か drop したのかもしれません）' >&2
  exit 1
}
meguri_stash_pop "$@"
