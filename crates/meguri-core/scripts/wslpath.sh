# shellcheck shell=bash
# Windows のパスを WSL のパスに直す。引数は Windows のパス。パスごとに、OK と直したパス・NG と空・UNK と空のどれかを
# NUL 区切りで出す（wslpath がなければ、すべて UNK）
if ! command -v wslpath >/dev/null 2>&1; then
  for p; do printf 'UNK\0\0'; done
  exit 0
fi
for p; do
  # $(...) は末尾の改行をすべて除くので、x を足して守り、wslpath が足す改行を 1 つだけ除く
  if q=$(wslpath -u "$p" 2>/dev/null; r=$?; printf x; exit $r) &&
    q=${q%x} && q=${q%$'\n'} && [ -n "$q" ] && [ "${q:0:1}" = / ]; then
    printf 'OK\0%s\0' "$q"
  else
    printf 'NG\0\0'
  fi
done
