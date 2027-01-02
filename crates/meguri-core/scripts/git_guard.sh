# shellcheck shell=bash
# 利用者が操作を選ばずに裏で動かすスクリプトの先頭に入れる（Rust の git_guard!）。環境変数を export し、関数を定義する。
# 利用者の設定ファイルは書き換えず、環境変数でこのプロセスの git にだけ渡す。

# index のロックを取らない。状態を読むだけでコマンドが動く fsmonitor と署名表示・hooks・submodule の再帰・自動 maintenance・
# partial clone の lazy fetch（裏で remote と通信する）を切る
export GIT_OPTIONAL_LOCKS=0 LC_ALL=C.UTF-8 GIT_NO_LAZY_FETCH=1
export GIT_CONFIG_COUNT=6
export GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false
export GIT_CONFIG_KEY_1=log.showSignature GIT_CONFIG_VALUE_1=false
export GIT_CONFIG_KEY_2=core.hooksPath GIT_CONFIG_VALUE_2=/dev/null
export GIT_CONFIG_KEY_3=submodule.recurse GIT_CONFIG_VALUE_3=false
export GIT_CONFIG_KEY_4=fetch.recurseSubmodules GIT_CONFIG_VALUE_4=false
export GIT_CONFIG_KEY_5=maintenance.auto GIT_CONFIG_VALUE_5=false
MEGURI_CONFIG_BASE=$GIT_CONFIG_COUNT

# GIT_NO_LAZY_FETCH を知らない版の git でも通信しないよう、使えるプロトコルもなくす（通信してよいときは meguri_allow_network を呼ぶ）
MEGURI_ALLOW_PROTOCOL=${GIT_ALLOW_PROTOCOL-unset}
export GIT_ALLOW_PROTOCOL=none

# git 2.36 未満では、リポジトリに触る前に止める。GIT_CONFIG_COUNT（2.31 から）を知らない版は、設定の上書きを黙って無視して
# リポジトリのコマンドを動かし、worktree list -z（2.36 から）のない版は状態を取れないため
if [[ "$(git version 2>/dev/null)" =~ ^git\ version\ ([0-9]+)\.([0-9]+) ]] &&
  ((BASH_REMATCH[1] < 2 || (BASH_REMATCH[1] == 2 && BASH_REMATCH[2] < 36))); then
  printf '%s\n' "git 2.36 以上が必要です（今は ${BASH_REMATCH[1]}.${BASH_REMATCH[2]}）" >&2
  exit 1
fi

meguri_allow_network() {
  unset GIT_NO_LAZY_FETCH
  if [ "$MEGURI_ALLOW_PROTOCOL" = unset ]; then
    unset GIT_ALLOW_PROTOCOL
  else
    export GIT_ALLOW_PROTOCOL=$MEGURI_ALLOW_PROTOCOL
  fi
}

# meguri_safe_network_key <設定のキー> <値>: ローカルの設定にあっても、通信するだけでは害にならないものか
#
# 通信に関わる設定の区分（credential・http・remote・protocol・hook）は、害のないと分かっているものだけを許す（git の版が
# 上がって増える設定を、知らないうちに通さないため）。害になるのは、外部コマンドを動かすもの、cookie の保存先（remote が
# 決めた文字を ~/.bashrc などの好きなファイルに書ける）、証明書の検証を緩めるものや接続先を変えるもの（proxy・
# curloptResolve など。利用者の認証 helper が出す認証情報を盗める）、認証情報の検査を緩めるもの
meguri_safe_network_key() {
  local section=${1%%.*} var=${1##*.} name
  case "$section" in
    core)
      case "$var" in sshcommand | gitproxy | askpass | alternaterefscommand) return 1 ;; esac
      ;;
    hook) return 1 ;;
    credential)
      case "$var" in username | usehttppath) ;; *) return 1 ;; esac
      ;;
    http)
      case "$var" in
        postbuffer | lowspeedlimit | lowspeedtime | version | maxrequests | minsessions | useragent | extraheader) ;;
        keepaliveidle | keepaliveinterval | keepalivecount | maxretries | retryafter | maxretrytime) ;;
        *) return 1 ;;
      esac
      ;;
    protocol) [ "$1" = protocol.version ] || return 1 ;;
    remote)
      # remote の名前は git が自分の引数に並べるので、- で始まる名前はオプションとして読まれる
      name=${1#remote.}
      [[ $name != -* ]] || return 1
      case "$var" in
        url | pushurl | fetch | push | mirror | tagopt | prune | prunetags | promisor | partialclonefilter) ;;
        skipdefaultupdate | skipfetchall | receivepack | followremotehead | pushdefault | gh-resolved) ;;
        *) return 1 ;;
      esac
      ;;
    # promisor remote の名前になる
    extensions) [[ $var != partialclone || $2 != -* ]] || return 1 ;;
  esac
}

# meguri_git_guard <dir>: ローカル・worktree の設定（include で読むものも含む）に、通信するだけで害になりうる設定
# （meguri_safe_network_key が許さないもの）があれば、値は出さずに 78（GIT_CONFIG_BLOCKED）で終わる。受け取ったフォルダの
# .git/config に仕込まれたものを、利用者が操作していないのに効かせないため。利用者の設定（~/.gitconfig など）は調べない
meguri_git_guard() (
  set -o pipefail
  git -C "$1" config --includes --null --show-scope --list 2>/dev/null |
    while IFS= read -r -d '' scope && IFS= read -r -d '' rec; do
      case "$scope" in
        local | worktree) ;;
        *) continue ;;
      esac
      value=
      if [[ $rec == *$'\n'* ]]; then value=${rec#*$'\n'}; fi
      meguri_safe_network_key "${rec%%$'\n'*}" "$value" || exit 78
    done
  # shellcheck disable=SC2181 # パイプラインの終わり方（設定を読めなかったときも含む）を見る
  if [ "$?" -ne 0 ]; then
    printf '%s\n' 'リポジトリの git 設定に外部コマンドなどの指定があるため、自動では通信しません。' >&2
    exit 78
  fi
)

# meguri_allow_lazy_fetch <dir>: meguri_git_guard を通れば lazy fetch を許す（partial clone で、手元にないオブジェクトの
# 差分も出せるように）
meguri_allow_lazy_fetch() {
  if meguri_git_guard "$1" 2>/dev/null; then meguri_allow_network; fi
}

# meguri_known_filter <コマンド> <git-lfs を許すなら 1>: git-lfs と git-crypt が書く、決まった形のコマンドか
meguri_known_filter() {
  local lfs='^git-lfs (clean -- %f|smudge( --skip)? -- %f|filter-process( --skip)?)$'
  local crypt='^(git-crypt|"(/usr/local/bin|/usr/bin|/bin)/git-crypt") (clean|smudge)( --key-name=[A-Za-z0-9_-]+)?$'
  [[ ($2 = 1 && $1 =~ $lfs) || $1 =~ $crypt ]]
}

# meguri_disable_local_filters <dir>: ローカル・worktree の設定にある filter（clean・smudge・process）を、空の値で上書き
# して無効にする。git status や git diff は、stat の情報が index と合わないファイルごとに clean filter を動かすため。
# 利用者の設定（git lfs install で入る filter など）はそのまま。
#
# 決まった形のコマンド（meguri_known_filter）は止めない（止めると、中身の変わっていないファイルを変更ありと出すため）。
# ただし lfs.extension.* の文字が設定のどこかにあれば git-lfs の filter も止める（git-lfs は clean のたびに extension のコマンドを動かすため）。
# このときは利用者の設定の filter も止める（git lfs install は利用者の設定に filter を書き、そこから動く git-lfs も
# リポジトリの extension を読むため）。キーだけでなく値も調べるのは、git-lfs が設定の一覧を行で区切って読み、改行を含む値の
# 続きを別の設定として読むため。大文字と小文字も区別しない。
# それ以外を止めたときは MEGURI_FILTERS_OFF=1 にする（変更の数や一覧が実際と違うことがあると画面で知らせる）。
#
# 設定に書かれた hook（git 2.54 から。hook.<名前>.command）も無効にする（core.hooksPath では止まらないため）。
#
# 呼ぶたびに、足した上書きを初めの分（MEGURI_CONFIG_BASE）まで戻してから足し直す（worktree ごとに呼んでも、前の
# worktree の分を持ち越さない）
meguri_disable_local_filters() {
  local scope rec key value kv driver i n=$MEGURI_CONFIG_BASE lfs_ok=1
  local -a config=()
  MEGURI_FILTERS_OFF=0
  # スコープと「キー 改行 値」が交互に並ぶ
  mapfile -d '' config < <(GIT_CONFIG_COUNT=$n git -C "$1" config --includes --null --show-scope --list 2>/dev/null)
  for ((i = 0; i + 1 < ${#config[@]}; i += 2)); do
    case "${config[i]}" in
      local | worktree) ;;
      *) continue ;;
    esac
    rec=${config[i + 1],,}
    case "$rec" in
      *lfs.extension.*) lfs_ok=0 ;;
    esac
  done
  for ((i = 0; i + 1 < ${#config[@]}; i += 2)); do
    scope=${config[i]}
    rec=${config[i + 1]}
    key=${rec%%$'\n'*}
    case "$key" in
      hook.*.command)
        export "GIT_CONFIG_KEY_$n=${key%.*}.enabled" "GIT_CONFIG_VALUE_$n=false"
        n=$((n + 1))
        # event の空の値は、それまでに読んだ event を消す
        export "GIT_CONFIG_KEY_$n=${key%.*}.event" "GIT_CONFIG_VALUE_$n="
        n=$((n + 1))
        continue
        ;;
    esac
    case "$scope" in
      local | worktree) ;;
      *) [ "$lfs_ok" = 0 ] || continue ;;
    esac
    case "$key" in
      filter.*.clean | filter.*.smudge | filter.*.process) ;;
      *) continue ;;
    esac
    value=
    if [[ $rec == *$'\n'* ]]; then value=${rec#*$'\n'}; fi
    meguri_known_filter "$value" "$lfs_ok" && continue
    # shellcheck disable=SC2034 # 後ろにつなげるスクリプト（status.sh）が使う
    MEGURI_FILTERS_OFF=1
    driver=${key%.*}
    for kv in clean= smudge= process= required=false; do
      export "GIT_CONFIG_KEY_$n=$driver.${kv%%=*}" "GIT_CONFIG_VALUE_$n=${kv#*=}"
      n=$((n + 1))
    done
  done
  export GIT_CONFIG_COUNT=$n
}
