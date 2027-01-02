# shellcheck shell=bash
# エージェントからの知らせを出す。なければ、届くか、チーフの読んでいない知らせの数が変わるまで待つ。
# 知らせの送り主は、置かれていたフォルダで決める（エージェントは自分のフォルダにしか書けない）。
# CLI の状態（hook の知らせ）は、エージェントの書けないフォルダに置かれたものだけを使う。
# 引数はチーフの ID, 前に出した読んでいない数, 待つ秒数, 受け取り終えた知らせの名前（<送り主か state>.<名前>）...（消す）
set -u
home=$(cd "$HOME/.local/share/meguri" 2>/dev/null && pwd -P)
safe=$home/chiefs/$1
boxes=$home/boxes/$1
# enter <送り主>: 送り主の outbox に入る。中のフォルダは送り主が書けるので、別の場所へのシンボリックリンクに差し替えられて
# いないかを、入った後の実際の場所で確かめる（入った後は相対パスだけを使う）
enter() {
  cd "$boxes/$1.box/outbox" 2>/dev/null && [ "$(readlink /proc/self/cwd)" = "$boxes/$1.box/outbox" ]
}
if [ -z "$home" ] || ! (enter chief); then
  echo "受け渡しのフォルダを使えません: $boxes" >&2
  exit 3
fi
known=$2
left=$3
shift 3
for name in "$@"; do
  case $name in
    state.*) rm -f "$safe/outbox/${name#state.}" ;;
    # 送り主がフォルダを書き込めないようにしていても消す（残ると、同じ知らせを待たずに返し続けるので）
    *) (enter "${name%%.*}" && chmod u+rwx . && rm -rf -- "./${name#*.}") ;;
  esac
done
touch "$boxes" "$safe"
shopt -s nullglob
while :; do
  messages=()
  for box in "$boxes"/*.box; do
    # シンボリックリンクに差し替えられた outbox の先は、知らせとして数えない（読まないものがあるだけで、待たずに返り続けないように）
    if [ ! -L "$box" ] && [ ! -L "$box/outbox" ]; then messages+=("$box"/outbox/*); fi
  done
  states=("$safe"/outbox/*)
  unread=("$boxes"/chief.box/inbox/*)
  if ((${#messages[@]} + ${#states[@]} > 0 || ${#unread[@]} != known || left <= 0)); then break; fi
  sleep 1
  left=$((left - 1))
  [ -d "$boxes" ] || exit 3
done
meguri_record UNREAD "${#unread[@]}"
for file in "${states[@]:0:50}"; do
  {
    IFS= read -r -d '' _
    IFS= read -r -d '' first
    IFS= read -r -d '' second
    IFS= read -r -d '' session
  } <"$file"
  meguri_record STATE "state.${file##*/}" "$first" "$second" "$session"
done
# meguri_messages <送り主>: 今のフォルダの知らせを出す。1 件も出さなければ失敗にする
meguri_messages() {
  local file kind first second body told=1
  local -a files=(*)
  for file in "${files[@]:0:50}"; do
    # 知らせとして扱えないものは、残すと待たずに返り続けるので消す
    if [[ ! $file =~ ^[A-Za-z0-9_-]+$ || -L $file || ! -f $file ]]; then
      rm -rf -- "./$file"
      continue
    fi
    {
      IFS= read -r -d '' kind
      IFS= read -r -d '' first
      IFS= read -r -d '' second
      body=$(head -c 200000 | tr -d '\000')
      # 調べた後にシンボリックリンクに差し替えられても、その先を読まない（nofollow）
    } < <(dd if="./$file" iflag=nofollow,nonblock bs=64k status=none 2>/dev/null | head -c 201000)
    meguri_record MSG "$1.$file" "$1" "$kind" "$first" "$second" "$body"
    told=0
  done
  return "$told"
}
told=${#states[@]}
for box in "$boxes"/*.box; do
  who=${box##*/}
  who=${who%.box}
  if (enter "$who" && meguri_messages "$who"); then told=1; fi
done
# 扱えず、消せもしないものだけが残っているときに、待たずに返り続けないようにする
if ((${#messages[@]} > 0 && told == 0 && left > 0)); then sleep 5; fi
# 受け渡しのフォルダに入れない担当がいても、ほかの知らせは受け取れたので成功にする
exit 0
