# shellcheck shell=bash
# 全文検索。引数は探す場所、読む行の数、残りが grep のオプションとパターン。
# 出力は 1 行に 1 件で、`パス NUL 行番号 (NUL か :) 行の中身`（git grep -z は行番号の後も NUL、grep -Z は `:`）
meguri_search() {
  local max=$2 keep
  cd -- "$1" || exit 3
  shift 2
  # 開けない名前（\ や制御文字を含む・UTF-8 として読めない）の行を除く。行の先頭から NUL までが、開ける文字の UTF-8 の
  # バイト列だけでできているかを、ロケールによらないようバイトの正規表現で見る。開ける文字は、\ を除く表示できる ASCII と、
  # U+00A0 以上（サロゲートと長すぎる表し方を除く）
  keep=$'^([\x5d-\x7e\x20-\x5b]|\xc2[\xa0-\xbf]|[\xc3-\xdf][\x80-\xbf]|\xe0[\xa0-\xbf][\x80-\xbf]'
  keep+=$'|[\xe1-\xec\xee\xef][\x80-\xbf][\x80-\xbf]|\xed[\x80-\x9f][\x80-\xbf]|\xf0[\x90-\xbf][\x80-\xbf][\x80-\xbf]'
  keep+=$'|[\xf1-\xf3][\x80-\xbf][\x80-\xbf][\x80-\xbf]|\xf4[\x80-\x8f][\x80-\xbf][\x80-\xbf])*[^\x01-\xff]'
  # head が閉じると grep も止まる。cut の長さは search.rs の CUT_BYTES と同じ値にする
  meguri_find "$@" | LC_ALL=C grep -a -E -e "$keep" | cut -b 1-4096 | head -n "$max"
  # 一致がない（1）・打ち切った（SIGPIPE の 141）は成功とする
  case ${PIPESTATUS[0]} in
    0 | 1 | 141) exit 0 ;;
    *) exit 2 ;;
  esac
}
# 名前に改行を含むものは、出力の 1 件が改行で分かれて別のパスの行に見えるので、読む前に除く
meguri_find() {
  local skip=($':(exclude,glob)**/*\n*' $':(exclude,glob)**/*\n*/**')
  if ! command -v git >/dev/null 2>&1; then
    grep -r -n -I -Z --exclude-dir=.git --exclude=$'*\n*' --exclude-dir=$'*\n*' "$@" -- .
  elif [ "$(git rev-parse --is-inside-work-tree 2>/dev/null)" = true ]; then
    git grep -z -n -I --no-color --no-column --untracked "$@" -- . "${skip[@]}"
  else
    git grep -z -n -I --no-color --no-column --no-index --exclude-standard "$@" -- . "${skip[@]}"
  fi
}
meguri_search "$@"
