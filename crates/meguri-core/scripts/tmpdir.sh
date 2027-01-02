# shellcheck shell=bash
# meguri_tmpdir: 一時ファイルを置くフォルダを作って変数 tmp に入れ、シェル（か、呼んだサブシェル）が終わるときに消す。
# /tmp に置かないのは、Codex の sandbox がエージェントに /tmp への書き込みを許すため。同じ利用者で動くので 0700 でも防げず、
# シンボリックリンクを置かれると、sandbox の外のファイルに書いてしまう
meguri_tmpdir() {
  local base=$HOME/.local/share/meguri/tmp
  (umask 077 && mkdir -p -- "$base") || exit 1
  # 途中で止められて残ったもの
  find "$base" -mindepth 1 -maxdepth 1 -type d -mtime +0 -exec rm -rf -- {} + 2>/dev/null
  # 終わるときの trap は関数の外で動くので、local にしない
  tmp=$(mktemp -d -- "$base/XXXXXXXXXX") || exit 1
  trap 'rm -rf -- "$tmp"' EXIT
}
