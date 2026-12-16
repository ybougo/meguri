#!/usr/bin/env bash
# WSL / Linux から Windows (x86_64-pc-windows-msvc) 向けの meguri.exe をクロスビルドする。
# 道具の準備は windows-env.sh（sudo 不要。~/.cache/meguri-xbuild に置く）。
#
#   scripts/build-windows.sh            # exe をビルド
#   scripts/build-windows.sh --copy DIR # exe とライセンスを DIR（例: /mnt/c/Users/me/Apps/meguri）へコピー
set -euo pipefail

COPY_TO=""
if [[ "${1:-}" == "--copy" ]]; then COPY_TO="${2:?コピー先を指定してください}"; fi

# 1〜3. Rust のターゲット・llvm-rc・Microsoft CRT / Windows SDK
source "$(dirname "$0")/windows-env.sh"

# 4. フロントエンド
echo "==> フロントエンドをビルド"
(cd "$ROOT" && { [[ -d node_modules ]] || npm ci; } && npm run build)

# 5. Rust（リンカは rust-lld）
echo "==> meguri.exe をビルド"
# exe に埋め込まれるソースのパス（パニック時の表示用）からユーザー名・ホームディレクトリを消す。
# 複数一致したときは後の指定が優先されるので、広い置き換えを先に書く。
REMAP="--remap-path-prefix=$HOME=/home/user"
REMAP="$REMAP --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}/registry/src=/cargo/registry/src"
REMAP="$REMAP --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}/git/checkouts=/cargo/git"
REMAP="$REMAP --remap-path-prefix=${RUSTUP_HOME:-$HOME/.rustup}=/rustup"
REMAP="$REMAP --remap-path-prefix=$ROOT=/meguri"
export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS="$XWIN_LIBS $REMAP"
(cd "$ROOT" && cargo build --release -p meguri --target "$TARGET" --features tauri/custom-protocol)

EXE="$ROOT/target/$TARGET/release/meguri.exe"
echo "==> $EXE"
# 念のため、ビルドした環境のパスが残っていないか確認する
if strings -n 6 "$EXE" | grep -q -F "$HOME"; then
  echo "警告: exe にホームディレクトリのパスが残っています（$HOME）" >&2
  exit 1
fi
if [[ -n "$COPY_TO" ]]; then
  mkdir -p "$COPY_TO"
  cp "$EXE" "$ROOT/LICENSE" "$ROOT/THIRD_PARTY_NOTICES.txt" "$COPY_TO/"
  echo "==> $COPY_TO に meguri.exe とライセンスをコピーしました"
fi
