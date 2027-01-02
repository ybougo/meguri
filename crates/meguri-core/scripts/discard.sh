# shellcheck shell=bash
# 変更を破棄する（か、確認の前に状態を調べる）。引数は worktree。対象は、このスクリプトに続けて標準入力に NUL 区切りで
# 渡す（1 件は、引数の数と meguri_discard の 2 つ目からの引数）。まとめて 1 つのプロセスで行うのは、ファイルごとに
# wsl.exe を起動すると多いときに時間がかかるため。1 件が失敗しても残りを続ける。出力の形は src/record.rs の DISCARD の表。
# record.sh と tmpdir.sh の後ろにつなげて動かす
meguri_discard_all() {
  local i=0 n code
  local -a input out
  mapfile -d '' -t input
  # git がこのスクリプトの標準入力を読まないようにする
  exec </dev/null
  # 利用者が破棄を決める前の調べでは、リポジトリの設定のコマンド（filter など）を動かさない
  if declare -F meguri_disable_local_filters >/dev/null; then meguri_disable_local_filters "$1"; fi
  tmp=
  meguri_tmpdir
  while [ "$i" -lt "${#input[@]}" ]; do
    n=${input[i]}
    # <(...) で受けて wait すると、負荷が高いときに bash が誤った終了コードを返すことがあるので、ファイルで受ける
    (meguri_discard "$1" "${input[@]:i+1:n}") >"$tmp/out" 2>"$tmp/err"
    code=$?
    mapfile -d '' -t out <"$tmp/out"
    meguri_record ITEM "$code" "$(<"$tmp/err")" "${#out[@]}"
    [ "${#out[@]}" -eq 0 ] || printf '%s\0' "${out[@]}"
    i=$((i + 1 + n))
  done
}
# meguri_discard <worktree> <照合する値（確認の前は prepare）> <パスの数（1 か 2）> <パス>... <git の引数>...
# 照合する値と今の状態が違えば 75（DISCARD_STALE）で止める
meguri_discard() {
  cd -- "$1" || exit 1
  top=$(git rev-parse --show-toplevel) || exit 1
  if [ "$(realpath -e -- "$top")" != "$(pwd -P)" ]; then
    printf '%s\n' '破棄するには worktree のルートが必要です' >&2
    exit 1
  fi
  expected=$2
  count=$3
  case "$count" in 1|2) ;; *) exit 1 ;; esac
  paths=("${@:4:count}")
  shift $((3 + count))
  action=("$@")
  # submodule は、index の記録を戻しても中身（checkout しているコミット）は戻らず、追加の取り消し（git rm -f）では
  # 中の repository ごと消えることがあるので、アプリでは破棄しない
  local path
  for path in "${paths[@]}"; do
    if meguri_is_gitlink "$path"; then
      printf '%s\n' 'submodule の変更はアプリでは破棄できません。ターミナルで git submodule update などを使ってください' >&2
      exit 1
    fi
  done
  before=$(meguri_discard_state "${paths[@]}") || exit $?
  before=${before%% *}
  if [ "$expected" != prepare ]; then
    [ "$before" = "$expected" ] || exit 75
    exec git "$@"
  fi
  printf '%s\0' "$before"
  git --literal-pathspecs status --porcelain=v2 -z --ignore-submodules=dirty --untracked-files=all -- "${paths[@]}" || exit $?
  after=$(meguri_discard_state "${paths[@]}") || exit $?
  [ "${after%% *}" = "$before" ] || exit 75
}
meguri_discard_state() (
  set -o pipefail
  {
    printf '%s\0' "$WSL_DISTRO_NAME" "$(pwd -P)" "${action[@]}"
    printf '%s\0' "$(git symbolic-ref -q HEAD)" "$(git rev-parse --verify -q HEAD)"
    git --literal-pathspecs ls-files --stage -z -- "$@" || exit 1
    for path; do
      meguri_real_parents "$path" || exit 1
      if [[ -L "$path" || -f "$path" ]]; then
        # デバイス・inode・モード・サイズ・最終更新と状態変更の時刻。リンクはリンク自体を調べる。
        stat --printf='%d:%i:%f:%s:%y:%z\0' -- "$path" || exit 75
      elif [[ -e "$path" ]]; then
        printf '%s\n' '通常のファイルかシンボリックリンクだけを破棄できます' >&2
        exit 1
      else
        printf 'missing\0'
      fi
    done
  } | sha256sum
)
# 途中のフォルダがシンボリックリンクやファイルに置き換わっていないか（git rm -f はリンクの先の、worktree の外のファイルを消し、
# restore はフォルダを作るために、置き換わったファイルを消すため）
meguri_real_parents() {
  local rest=$1 dir=
  while [[ $rest == */* ]]; do
    dir+=${rest%%/*}
    rest=${rest#*/}
    if [[ -L $dir || ( -e $dir && ! -d $dir ) ]]; then
      printf '途中のフォルダがシンボリックリンクかファイルに置き換わっているので、破棄できません: %s\n' "$dir" >&2
      return 1
    fi
    dir+=/
  done
}
# index か HEAD に submodule（mode 160000）として入っているパスか。中にある別のパスとは取り違えない
meguri_is_gitlink() {
  local rec re=$'^160000 [^\t]+\t(.*)$'
  while IFS= read -r -d '' rec; do
    [[ $rec =~ $re && ${BASH_REMATCH[1]} == "$1" ]] && return 0
  done < <(git --literal-pathspecs ls-files --stage -z -- "$1"; git --literal-pathspecs ls-tree -z HEAD -- "$1" 2>/dev/null)
  return 1
}
# 後ろは対象の一覧なので、読み終えたらスクリプトとして読まずに終わる
meguri_discard_all "$@"; exit
