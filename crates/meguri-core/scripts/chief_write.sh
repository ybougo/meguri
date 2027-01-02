# shellcheck shell=bash
# エージェントに渡すファイルを置く。標準入力は、名前と中身を NUL で区切って並べたもの。引数はチーフの ID。
# 名前の最初の部分は渡す相手（chief か、担当の w<番号>）で、相手ごとのフォルダに置く。record.json はアプリを開き直したときに
# 使う記録で、エージェントには渡さず、書けないフォルダに置く
# noclobber（-C）なら、すでにあるもの（シンボリックリンクも）には書かずに失敗する
set -euC
umask 077
home=$(cd "$HOME/.local/share/meguri" && pwd -P)
safe=$home/chiefs/$1
boxes=$home/boxes/$1

# into <フォルダ> <その中のパス>: 1 段ずつ作りながら入る。中のフォルダは渡す相手が書けるので、別の場所へのシンボリックリンクに
# 差し替えられていないかを、入った後の実際の場所で確かめる（bash の pwd -P はパスの文字をたどり直すので、入った場所と違いうる）。
# 入った後は相対パスだけを使う
into() {
  local at=$1 rest=$2 part
  cd "$at"
  while [ -n "$rest" ]; do
    part=${rest%%/*}
    case $rest in */*) rest=${rest#*/} ;; *) rest= ;; esac
    at=$at/$part
    mkdir "./$part" 2>/dev/null || true
    if ! cd "./$part" || [ "$(readlink /proc/self/cwd)" != "$at" ]; then
      echo "受け渡しのフォルダを使えません: $at" >&2
      exit 3
    fi
  done
}

# put <名前> <中身>: 今のフォルダに置く
put() {
  local part=./.write-$$-$RANDOM
  printf '%s\n' "$2" >"$part"
  mv -fT "$part" "./$1"
}

while IFS= read -r -d '' name && IFS= read -r -d '' text; do
  if [ "$name" = record.json ]; then
    into "$safe" ''
    put record.json "$text"
    continue
  fi
  who=${name%%/*}
  name=${name#*/}
  for dir in outbox inbox read tasks; do into "$boxes" "$who.box/$dir"; done
  into "$boxes" "$who.box"
  # フォルダの外を読めない CLI のための写し
  put run.sh "$(<"$home/chief.sh")"
  # 試し直しで、チーフがもう読んだ知らせを 2 度届けない
  if [[ $name = inbox/* && -e ./read/${name#inbox/} ]]; then continue; fi
  case $name in */*) into "$boxes" "$who.box/${name%/*}" ;; esac
  put "${name##*/}" "$text"
  if [ "$who/$name" = chief/guide.md ]; then
    into "$safe" ''
    put guide.md "$text"
  fi
done
