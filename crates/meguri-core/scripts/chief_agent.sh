# shellcheck shell=sh
# チーフと担当の CLI が動かすスクリプト。最初の引数の、Meguri との受け渡しのフォルダを読み書きする。フォルダは動かす相手ごとに
# 分かれていて（chief.box・w<番号>.box）、Meguri はどのフォルダに置かれたかで送り主を決める。
# Meguri への知らせは outbox に 1 件 1 ファイルで置く（種類・引数 2 つ・本文を NUL で区切る。書き終えてから名前を付ける）
set -eu
umask 077
usage() {
  echo "使い方: <フォルダ> guide | task <実行回> | plan | ready <依頼> <担当> | message <依頼> <担当> | ask <依頼> | finish <依頼> | report <実行回> <done|failed|question> | inbox [待つ秒数]" >&2
  exit 2
}

name_ok() {
  case $1 in
    '' | *[!a-zA-Z0-9_-]*)
      echo "名前には英数字と - _ だけを使ってください: $1" >&2
      exit 2
      ;;
  esac
}

# enter [フォルダ]: 受け渡しのフォルダか、その中のフォルダに入る。sandbox の外で動くことがあるので、シンボリックリンクに差し替え
# られていても別の場所を読み書きしないように、入った後の実際の場所を確かめ、入った後は相対パスだけを使う
enter() {
  place=$base${1:+/$1}
  if ! cd "$place" || [ "$(readlink /proc/self/cwd)" != "$place" ]; then
    echo "受け渡しのフォルダを使えません: $place" >&2
    exit 3
  fi
}

# only <chief か worker か hook>: このフォルダの持ち主が使えるコマンドか
only() {
  case ${base##*/} in
    chief.box) role=chief ;;
    w*.box) role=worker ;;
    *) role=hook ;;
  esac
  if [ "$role" != "$1" ]; then
    echo "このコマンドは使えません: $command" >&2
    exit 2
  fi
}

# show <ファイル>: 今のフォルダのファイルを出す。シンボリックリンクなら、担当が読めないものを会話に出させないように失敗する
show() {
  dd if="./$1" iflag=nofollow,nonblock bs=64k status=none
}

# read_body: 標準入力を body に読む
read_body() {
  body=$(tr -d '\000')
  if [ -z "$body" ]; then
    echo "本文を標準入力（<<'MEGURI_END' など）で渡してください" >&2
    exit 2
  fi
}

# session_id: 動かした CLI が環境変数で渡す、会話の ID（なければ空）
session_id() {
  id=${CLAUDE_CODE_SESSION_ID:-${CODEX_THREAD_ID:-${COPILOT_AGENT_SESSION_ID:-${ANTIGRAVITY_CONVERSATION_ID:-${OPENCODE_SESSION_ID:-}}}}}
  case $id in *[!a-zA-Z0-9_-]*) id= ;; esac
}

# tell_session <チーフか実行回>: 後で続きから開けるように、会話の ID を知らせる。置けなくても、頼まれたことは続ける
tell_session() {
  session_id
  if [ -n "$id" ]; then (put session "$1" "$id" '') 2>/dev/null || true; fi
}

# put <種類> <引数 1> <引数 2> <本文>: outbox に置く
put() {
  enter outbox
  name=$(date +%s%N)-$$
  # 開き直す間に差し替えられないように、新しく作ったものに 1 度で書く（-C は、すでにあるものには書かない）
  (set -C && printf '%s\0%s\0%s\0%s' "$1" "$2" "$3" "$4" >"./.part-$name")
  mv -T "./.part-$name" "./$name"
}

# show_inbox <待つ秒数>: まだ読んでいない知らせを出し、読んだ印（read の中の空のフォルダ）を付けて消す
show_inbox() {
  left=$1
  while :; do
    found=no
    enter inbox
    for f in *; do
      if [ -L "$f" ]; then rm -f "./$f"; fi
      [ -f "$f" ] || continue
      # Meguri の試し直しで、もう読んだ知らせがまた置かれたら捨てる
      if [ ! -e "../read/$f" ]; then
        found=yes
        show "$f"
        printf '\n\n'
        enter read
        mkdir "./$f"
        enter inbox
      fi
      rm -f "./$f"
    done
    if [ "$found" = yes ]; then return; fi
    if [ "$left" -le 0 ]; then break; fi
    sleep 1
    left=$((left - 1))
  done
  echo "まだ読んでいない知らせはありません。"
}

[ $# -gt 1 ] || usage
base=$1
enter
command=$2
shift 2
case $command in
  guide)
    only chief
    tell_session chief
    enter
    show guide.md
    ;;
  task)
    only worker
    [ $# -eq 1 ] || usage
    name_ok "$1"
    tell_session "$1"
    enter tasks
    show "$1"
    ;;
  plan)
    only chief
    read_body
    tell_session chief
    put plan '' '' "$body"
    echo "作業案を Meguri に渡しました。利用者の確認を待っています。"
    show_inbox 90
    echo "（利用者の確認がまだなら、ここで作業を止めて待ってください。答えが出たら Meguri か利用者が知らせます）"
    ;;
  ready | message)
    only chief
    [ $# -eq 2 ] || usage
    name_ok "$1"
    name_ok "$2"
    body=
    if [ "$command" = message ]; then read_body; fi
    put "$command" "$1" "$2" "$body"
    show_inbox 10
    ;;
  ask | finish)
    only chief
    [ $# -eq 1 ] || usage
    name_ok "$1"
    read_body
    put "$command" "$1" '' "$body"
    echo "Meguri に渡しました。"
    ;;
  report)
    only worker
    [ $# -eq 2 ] || usage
    name_ok "$1"
    case $2 in done | failed | question) ;; *) usage ;; esac
    read_body
    tell_session "$1"
    put report "$1" "$2" "$body"
    echo "報告を Meguri に渡しました。"
    ;;
  # hook が、エージェントの書けないフォルダを渡して動かす（claude の状態。受け渡しのフォルダに置いても使わない）。出力は会話に
  # 入り、失敗は入力を止めうるので、何も出さない
  state)
    only hook
    [ $# -eq 2 ] || usage
    name_ok "$1"
    case $2 in idle | working) ;; *) usage ;; esac
    session_id
    put state "$1" "$2" "$id"
    ;;
  inbox)
    only chief
    seconds=${1:-0}
    case $seconds in '' | *[!0-9]*) usage ;; esac
    if [ "$seconds" -gt 90 ]; then seconds=90; fi
    tell_session chief
    show_inbox "$seconds"
    ;;
  *) usage ;;
esac
