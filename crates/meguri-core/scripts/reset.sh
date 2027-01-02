# shellcheck shell=bash
# 上流に合わせる。引数は worktree, branch, head, upstream（確認したときのもの）。違えば MEGURI_STALE を出して 3 で止める。
# protect_untracked.sh の後ろにつなげて動かす
meguri_reset() {
  cd -- "$1" || exit 1
  meguri_check_head "$2" "$3" || exit $?
  meguri_protect_untracked "$4" '未追跡または ignore されたファイルが上流の内容と衝突するため、reset を止めました。' || exit $?
  meguri_check_head "$2" "$3" || exit $?
  exec git reset --hard --no-recurse-submodules "$4"
}
meguri_check_head() {
  local ref head
  ref=$(git symbolic-ref --quiet HEAD) || ref=
  head=$(git rev-parse --verify --quiet HEAD) || head=
  if [ "$ref" != "refs/heads/$1" ] || [ "$head" != "$2" ]; then
    printf 'MEGURI_STALE %s %s\n' "${ref:-(detached)}" "$head" >&2
    return 3
  fi
}
meguri_reset "$@"
