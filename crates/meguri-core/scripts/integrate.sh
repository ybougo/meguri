# shellcheck shell=bash
# 今の branch に取り込む。引数は worktree, branch（確認したときの今の branch）, 取り込むもの（完全な ref 名）, rebase か merge。
# protect_untracked.sh の後ろにつなげて動かす
meguri_integrate() {
  local rest remote name fetch hash label
  cd -- "$1" || exit 1
  meguri_check_branch "$2" || exit $?
  label=${3#refs/remotes/}
  label=${label#refs/heads/}
  case "$3" in
    refs/remotes/*)
      rest=${3#refs/remotes/}
      remote=${rest%%/*}
      name=${rest#*/}
      fetch=$(git config --get-all "remote.$remote.fetch")
      # fetch の設定が既定でなければ取り込まない（手元の名前から remote の branch を組み立てると、別の branch を指すことが
      # あるため）
      if [ "${fetch#+}" != "refs/heads/*:refs/remotes/$remote/*" ]; then
        printf 'remote「%s」の fetch の設定が既定と違うので、取り込めません（ターミナルで取り込んでください）\n' "$remote" >&2
        exit 1
      fi
      # 取り込むものだけを名指しで取る（remote で消えていれば fetch が失敗するので、手元に残った古いものを取り込まない）
      git fetch -- "$remote" "+refs/heads/$name:$3" || exit $?
      hash=$(git rev-parse --verify --quiet "$3^{commit}")
      ;;
    *) hash=$(git rev-parse --verify --quiet "$3^{commit}") ;;
  esac
  [ -n "$hash" ] || {
    printf '取り込むものが見つかりません: %s\n' "$3" >&2
    exit 1
  }
  # 以下は決めたコミットだけを使う（確かめた後に自動 fetch で ref が進んでも、確かめていない内容を取り込まないように）。
  # fetch している間に切り替えられたり、変更が増えたりしていないか、取り込む直前にも確かめる
  # 未追跡のファイルは、ぶつからなければ merge でもそのまま残るので見ない
  git update-index -q --refresh >/dev/null 2>&1
  if ! git diff-index --quiet HEAD --; then
    printf '未コミットの変更があるので、取り込みませんでした\n' >&2
    exit 1
  fi
  local replayed=
  if [ "$4" = rebase ]; then replayed=$hash; fi
  meguri_protect_untracked "$hash" '未追跡または ignore されたファイルが取り込む内容と衝突するため、取り込みを止めました。' "$replayed" || exit $?
  # 衝突を調べた後は branch だけを確かめて、すぐに取り込む（reset と同じ並び）
  meguri_check_branch "$2" || exit $?
  if [ "$4" = rebase ]; then
    # 履歴の途中にある別の branch は動かさない（rebase.updateRefs の設定で、確認していない branch を書き換えないように）。
    # --no-update-refs は Git 2.38 から（それより前の git はこの設定を使わない）なので、設定があり 2.38 以上のときだけ付ける
    if [ "$(git config --type=bool --get rebase.updateRefs 2>/dev/null)" = true ] && meguri_git_at_least 2 38; then
      exec git rebase --no-autostash --no-update-refs "$hash"
    fi
    exec git rebase --no-autostash "$hash"
  fi
  exec git merge --no-edit --no-autostash --no-overwrite-ignore -m "Merge $label into $2" "$hash"
}
meguri_git_at_least() {
  local v major minor
  v=$(git version) || return 1
  v=${v#git version }
  major=${v%%.*}
  minor=${v#*.}
  minor=${minor%%.*}
  case "$major$minor" in *[!0-9]* | "") return 1 ;; esac
  [ "$major" -gt "$1" ] || { [ "$major" -eq "$1" ] && [ "$minor" -ge "$2" ]; }
}
meguri_check_branch() {
  local ref
  ref=$(git symbolic-ref --quiet HEAD) || ref=
  if [ "$ref" != "refs/heads/$1" ]; then
    printf 'MEGURI_STALE %s\n' "${ref:-(detached)}" >&2
    return 3
  fi
}
meguri_integrate "$@"
