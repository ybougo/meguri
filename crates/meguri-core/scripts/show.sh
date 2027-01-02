# shellcheck shell=bash
# あるコミットのときのファイルの中身を出す。引数は worktree, rev, path, 大きさの上限。終了コードは branch.rs の SHOW_*
cd -- "$1" || exit 1
meguri_allow_lazy_fetch .
commit=$(git rev-parse --verify --quiet "$2^{commit}") || {
  if [ "$2" = HEAD ]; then exit 4; fi
  exit 3
}
entry=$(git --literal-pathspecs ls-tree --full-tree --name-only "$commit" -- "$3") || exit 5
[ -n "$entry" ] || exit 4
object="$commit:$3"
size=$(git cat-file -s "$object") || exit 5
if [ "$size" -gt "$4" ]; then printf '%s\n' "$size"; exit 6; fi
exec git cat-file blob "$object"
