# shellcheck shell=bash
# チーフの受け渡しのフォルダと、エージェントが書けないフォルダを用意し、エージェントが動かすスクリプト（標準入力）を置いて、
# 受け渡しのフォルダ・スクリプト・書けないフォルダのパスを出す。すでにあれば中身を残す。
# 引数は ID, 使っていないものを消すまでの日数, 記録のあるものを消すまでの日数, エージェントが書ける場所...
set -eu
umask 077
# 許可なしで動かす CLI には、エージェントに書き込みを許すフォルダ（sandbox なら /tmp も）の外に置いたものを使わせる
# （書き換えられないように）。何かを書く前に、シンボリックリンクの先まで見て、書ける場所の中でないことを確かめる
mkdir -p "$HOME/.local/share/meguri"
cd "$HOME/.local/share/meguri"
home=$(pwd -P)
case $home in
  *[!a-zA-Z0-9/._-]*)
    echo "ホームのパスに使えない文字があるので、チーフのスクリプトを置けません: $home" >&2
    exit 3
    ;;
esac
if [ ! -O "$home" ]; then
  echo "チーフのスクリプトを置けません（ほかの利用者のもの）: $home" >&2
  exit 3
fi
for place in "${@:4}"; do
  if [[ $home/ = "${place%/}"/* || ${place%/}/ = "$home"/* ]]; then
    echo "$place の中に、確認なしで動かす Meguri のスクリプト（$home）があり、書き換えられるので使えません" >&2
    exit 3
  fi
done
for dir in "chiefs/$1/outbox" "boxes/$1"; do
  mkdir -p "$dir"
  if [ "$(cd "$dir" && pwd -P)" != "$home/$dir" ]; then
    echo "チーフのフォルダを使えません（シンボリックリンク）: $home/$dir" >&2
    exit 3
  fi
done

# 使っている間は poll が更新時刻を新しくする
touch "chiefs/$1" "boxes/$1"
# 記録のあるものは、まだ開いていないワークスペースのチーフのことがあるので、長く残す
for old in chiefs/*/; do
  days=$2
  if [ -e "${old}record.json" ]; then days=$3; fi
  find "${old%/}" -maxdepth 0 -type d -mtime +"$((days - 1))" -exec rm -rf {} + 2>/dev/null || true
done
find boxes -mindepth 1 -maxdepth 1 -type d -mtime +"$(($2 - 1))" -exec rm -rf {} + 2>/dev/null || true
part=./.chief-$$-$RANDOM
(set -C && cat >"$part")
chmod 500 "$part"
mv -fT "$part" chief.sh
printf '%s\n%s\n%s\n' "$home/boxes/$1" "$home/chief.sh" "$home/chiefs/$1"
