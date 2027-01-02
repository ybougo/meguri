# shellcheck shell=bash
# meguri_protect_untracked <ref> <止めたときの文> [<除くコミット>]: 作業ツリーを ref の内容にしたときに消えたり上書きされたりする
# untracked のファイル（ignore されたものも含む）があれば、文を出して止める。除くコミットを渡すと、それより後の今の branch の
# コミットが書くファイルとも比べる（rebase は 1 つずつ作業ツリーに書くので、後のコミットで消したファイルも途中で現れる）。
# tmpdir.sh の後ろにつなげて動かす
meguri_protect_untracked() (
  set -o pipefail
  export LC_ALL=C
  tmp=
  meguri_tmpdir
  # 消え得る untracked を調べる。ignore されたファイルも含める。
  git ls-files --full-name --others -z | sort -zu > "$tmp/untracked" || exit 1
  [ -s "$tmp/untracked" ] || exit 0
  # ref の index を一時ファイルに作ると、同名のファイルとファイル・フォルダの衝突を調べられる。
  GIT_INDEX_FILE="$tmp/index" git read-tree "$1" || exit 1
  {
    git ls-files --full-name --killed -z || exit 1
    GIT_INDEX_FILE="$tmp/index" git ls-files --full-name --cached --killed -z || exit 1
  } | sort -zu > "$tmp/candidates" || exit 1
  comm -z -12 "$tmp/untracked" "$tmp/candidates" > "$tmp/collisions" || exit 1
  # 入れ子のリポジトリと worktree は「dir/」の 1 件だけで出るので、ref がその中にファイルを持つかを調べる（submodule は中に書かない）
  grep -z '/$' "$tmp/untracked" |
    GIT_INDEX_FILE="$tmp/index" xargs -0r git --literal-pathspecs ls-files --stage -z -- |
    grep -zv '^160000 ' >> "$tmp/collisions"
  if [ -n "${3-}" ]; then
    git -c core.quotePath=false log --no-ext-diff --no-textconv --no-renames --diff-filter=d --name-only -z --format= "$3..HEAD" -- |
      sort -zu > "$tmp/written" || exit 1
    # 片方のファイルが、もう片方の途中のフォルダになる組も衝突とする
    sed -z 's|/$||' "$tmp/untracked" | sort -zu > "$tmp/files"
    meguri_with_parents "$tmp/written" | comm -z -12 "$tmp/files" - >> "$tmp/collisions" || exit 1
    meguri_with_parents "$tmp/files" | comm -z -12 "$tmp/written" - >> "$tmp/collisions" || exit 1
  fi
  if [ -s "$tmp/collisions" ]; then
    printf '%s\n' "$2" >&2
    exit 1
  fi
)
# NUL 区切りのパスと、その途中のフォルダをすべて出す
meguri_with_parents() {
  sed -z ':a;p;s|/[^/]*$||;ta;d' "$1" | sort -zu
}
