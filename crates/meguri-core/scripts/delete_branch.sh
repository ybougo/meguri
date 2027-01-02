# shellcheck shell=bash
# branch を消す。引数は worktree, 手元の branch・確認したときのコミット, remote・remote の branch・確認したときのコミット
# （消さないほうは -）。違えば MEGURI_STALE を出して 3 で止める
meguri_branch_in_use() (
  # worktree で使っている・rebase や bisect の途中（worktree は detached になる）の branch は使用中とする。
  # 調べられなければ使用中とする（消してから使っていたと分からないように）
  list=$(git worktree list --porcelain) || exit 0
  printf '%s\n' "$list" | grep -qxF "branch refs/heads/$1" && exit 0
  common=$(git rev-parse --path-format=absolute --git-common-dir) || exit 0
  for d in "$common" "$common"/worktrees/*; do
    for f in rebase-merge/head-name rebase-apply/head-name; do
      [ -f "$d/$f" ] && [ "$(cat -- "$d/$f")" = "refs/heads/$1" ] && exit 0
    done
    # rebase --update-refs が最後に動かす予定の branch
    [ -f "$d/rebase-merge/update-refs" ] && grep -qxF "refs/heads/$1" -- "$d/rebase-merge/update-refs" && exit 0
    [ -f "$d/BISECT_START" ] && [ "$(cat -- "$d/BISECT_START")" = "$1" ] && exit 0
  done
  exit 1
)
meguri_delete_branch() {
  local lhash='' rhash='' fetch err=''
  cd -- "$1" || exit 1
  [ "$2" = - ] && set -- "$1" "" "" "$4" "$5" "$6"
  [ "$4" = - ] && set -- "$1" "$2" "$3" "" "" ""
  if [ -n "$2" ]; then
    lhash=$(git rev-parse --verify --quiet "refs/heads/$2") || {
      printf 'branch「%s」が見つかりません\n' "$2" >&2
      exit 1
    }
    case "$lhash" in
      "$3"*) ;;
      *) printf 'MEGURI_STALE %s\n' "$lhash" >&2; exit 3 ;;
    esac
    if meguri_branch_in_use "$2"; then
      printf 'branch「%s」は worktree で使っている（rebase などの途中を含む）ので削除できません\n' "$2" >&2
      exit 1
    fi
  fi
  if [ -n "$4" ]; then
    fetch=$(git config --get-all "remote.$4.fetch")
    if [ "${fetch#+}" != "refs/heads/*:refs/remotes/$4/*" ]; then
      printf 'remote「%s」の fetch の設定が既定と違うので、remote の branch は削除できません\n' "$4" >&2
      exit 1
    fi
    rhash=$(git rev-parse --verify --quiet "refs/remotes/$4/$5") || {
      printf 'remote の branch「%s/%s」が見つかりません\n' "$4" "$5" >&2
      exit 1
    }
    case "$rhash" in
      "$6"*) ;;
      *) printf 'MEGURI_STALE %s\n' "$rhash" >&2; exit 3 ;;
    esac
    git push --force-with-lease="refs/heads/$5:$rhash" -- "$4" ":refs/heads/$5" || exit $?
  fi
  [ -n "$2" ] || exit 0
  # remote を消している間に、ほかの worktree がその branch に切り替えたかもしれないので、消す直前にも確かめる
  # git のエラーは後に出す（画面は最初の error: の行を出すので、remote だけ消えたことが埋もれないように）
  if meguri_branch_in_use "$2" || ! err=$(git update-ref -d "refs/heads/$2" "$lhash" 2>&1); then
    if [ -n "$4" ]; then
      printf 'error: remote の branch「%s/%s」は削除しましたが、branch「%s」は削除できなかったので残しました\n%s\n' "$4" "$5" "$2" "$err" >&2
      exit 1
    fi
    printf 'MEGURI_STALE %s\n' "$lhash" >&2
    exit 3
  fi
  git config --remove-section "branch.$2" 2>/dev/null
  printf 'branch「%s」を削除しました（%s）\n' "$2" "${lhash:0:7}"
}
meguri_delete_branch "$@"
