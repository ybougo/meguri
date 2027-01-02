# shellcheck shell=bash
# branch を上流に送る。引数は worktree, branch, 確認したときの branch のコミット・上流のコミット・上流の名前（force push
# でなければ -）。違えば MEGURI_STALE を出して 3 で止める
meguri_push() {
  local lhash remote merge remotes
  cd -- "$1" || exit 1
  [ "$3" = - ] && set -- "$1" "$2" "" "" ""
  lhash=$(git rev-parse --verify --quiet "refs/heads/$2") || {
    printf 'branch「%s」が見つかりません\n' "$2" >&2
    exit 1
  }
  remote=$(git config --get "branch.$2.remote")
  merge=$(git config --get-all "branch.$2.merge")
  # merge が複数あると、上流（最初の値）と送り先がずれることがあるので送らない
  if [ "$(printf '%s\n' "$merge" | wc -l)" -gt 1 ]; then
    printf 'branch「%s」の上流の設定（branch.%s.merge）が複数あるので push しません\n' "$2" "$2" >&2
    exit 1
  fi
  if [ "$remote" = "." ]; then
    printf 'branch「%s」の上流は手元の branch なので push しません\n' "$2" >&2
    exit 1
  fi
  if [ -z "$3" ]; then
    if [ -n "$remote" ] && [ -n "$merge" ]; then
      exec git push -- "$remote" "refs/heads/$2:$merge"
    fi
    if git config --get remote.origin.url >/dev/null; then
      remote=origin
    else
      remotes=$(git remote)
      if [ -z "$remotes" ] || [ "$(printf '%s\n' "$remotes" | wc -l)" != 1 ]; then
        printf 'push する remote が 1 つに決まりません（origin がありません）\n' >&2
        exit 1
      fi
      remote=$remotes
    fi
    exec git push --set-upstream -- "$remote" "refs/heads/$2:refs/heads/$2"
  fi
  if [ -z "$remote" ] || [ -z "$merge" ]; then
    printf 'branch「%s」に上流がないので force push しません\n' "$2" >&2
    exit 1
  fi
  # 確認した後に上流の設定が変わっていれば送らない（確認に出していない branch を上書きしないように）
  if [ "$lhash" != "$3" ] || [ "$(git rev-parse --abbrev-ref --symbolic-full-name "$2@{upstream}" 2>/dev/null)" != "$5" ]; then
    printf 'MEGURI_STALE %s\n' "$lhash" >&2
    exit 3
  fi
  exec git push --force-with-lease="$merge:$4" -- "$remote" "$lhash:$merge"
}
meguri_push "$@"
