# shellcheck shell=bash
# branch を作って切り替える。引数は worktree, branch, 作成元。失敗したら、解決した作成元のコミットを MEGURI_START の行で出す
# （index のロック待ちでやり直すときに使う）
meguri_create_branch() {
  local hash status out
  cd -- "$1" || exit 1
  hash=$(git rev-parse --verify --quiet --end-of-options "$3^{commit}") || {
    printf '作成元が見つかりません: %s\n' "$3" >&2
    exit 1
  }
  if [ "$(git rev-parse --verify --quiet "refs/heads/$2")" != "$hash" ]; then
    git -c submodule.propagateBranches=false branch --no-track -- "$2" "$hash" || {
      status=$?
      printf 'MEGURI_START %s\n' "$hash" >&2
      exit $status
    }
  fi
  out=$(set -o pipefail; git -c submodule.propagateBranches=false switch --no-overwrite-ignore "$2" 2>&1 | tail -c 65536)
  status=$?
  if [ "$status" -eq 0 ]; then
    printf '%s\n' "$out" >&2
    exit 0
  fi
  if [ "$(git symbolic-ref --quiet HEAD)" = "refs/heads/$2" ]; then
    printf '%s\npost-checkout の hook が失敗しました（終了コード %s）\n' "$out" "$status" >&2
    exit 0
  fi
  printf 'error: branch「%s」は作りましたが、切り替えられませんでした\n%s\n' "$2" "$out" >&2
  printf 'MEGURI_START %s\n' "$hash" >&2
  exit $status
}
meguri_create_branch "$@"
