# shellcheck shell=bash
# 今の branch を上流まで早送りする。引数は worktree。マージコミットは作らない（作る必要があれば失敗させる）。
# git pull を使わないのは、ignore されたファイル（.env など）を黙って上書きするため。protect_untracked.sh の後ろにつなげて動かす
meguri_pull() {
  local hash
  cd -- "$1" || exit 1
  git rev-parse --verify --quiet --symbolic-full-name '@{upstream}' >/dev/null || {
    printf '今の branch に上流がないので、pull できません\n' >&2
    exit 1
  }
  git fetch || exit $?
  # 以下は決めたコミットだけを使う（確かめた後に自動 fetch で ref が進んでも、確かめていない内容を取り込まないように）
  hash=$(git rev-parse --verify --quiet '@{upstream}^{commit}') || {
    printf '上流の branch が見つかりません\n' >&2
    exit 1
  }
  # 早送りできなければ、衝突を調べるまでもなく git merge が理由を出して失敗する
  if git merge-base --is-ancestor HEAD "$hash"; then
    meguri_protect_untracked "$hash" '未追跡または ignore されたファイルが上流の内容と衝突するため、pull を止めました。' || exit $?
  fi
  git merge --ff-only --no-overwrite-ignore "$hash" || exit $?
  # git pull と同じく、submodule.recurse の設定があれば submodule も合わせる
  if [ "$(git config --type=bool --get submodule.recurse 2>/dev/null)" = true ]; then
    exec git submodule update --recursive --checkout
  fi
}
meguri_pull "$@"
