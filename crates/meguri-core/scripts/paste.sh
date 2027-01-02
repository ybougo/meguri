# shellcheck shell=sh
# 標準入力の PNG を置き、パスを出す。引数はフォルダ, ファイルの名前, 古いものを消すまでの日数
set -eu
umask 077
# フォルダを使えるようにして、その中に入る。使えなければ（ほかの利用者のもの・シンボリックリンク）失敗する
enter() {
  [ -L "$1" ] && return 1
  mkdir -p "$1" 2>/dev/null || return 1
  cd "$1" 2>/dev/null || return 1
  # shellcheck disable=SC3067 # -O は POSIX にないが、dash・busybox・bash の sh にある
  [ -O . ] && [ ! -L "$1" ]
}
d=$1
# /tmp は共有なので、ほかの利用者が先に同じ名前を作っていれば、名前の決まらないフォルダに置く
if ! enter "$d"; then
  d=$(mktemp -d "$1.XXXXXX")
  cd "$d"
fi
# ここからは相対パスだけを使う（フォルダがシンボリックリンクに差し替えられても、その先には書かないように）
chmod 700 .
find . -maxdepth 1 -type f -name 'paste-*' -mtime +"$(($3 - 1))" -exec rm -f {} + 2>/dev/null || true
find "$(dirname "$1")" -maxdepth 1 -type d -user "$(id -u)" -name "$(basename "$1").??????" -mtime +"$(($3 - 1))" -exec rm -rf {} + 2>/dev/null || true
part=./$2.part
# 書きかけは 1 回だけ開き、開いたものに書く（作った後に名前で開き直すと、差し替えられたシンボリックリンクの先に書くため）
set -C
exec 3>"$part"
trap 'rm -f "$part"' EXIT
cat >&3
exec 3>&-
ln "$part" "./$2"
printf '%s\n' "$d/$2"
