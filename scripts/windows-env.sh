#!/usr/bin/env bash
# Windows (x86_64-pc-windows-msvc) 向けにビルド・検査するための道具をそろえ、環境変数を設定する。
# build-windows.sh と check-windows.sh から source する（単独では動かさない）。
#
# sudo 不要。ツール類は ~/.cache/meguri-xbuild（MEGURI_XBUILD_DIR で変更可）に置く。
# 初回のみ Microsoft CRT / Windows SDK をダウンロードする（xwin。Microsoft のライセンスに同意したものとみなす）。

# shellcheck disable=SC2034 # source した側で使う
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE="${MEGURI_XBUILD_DIR:-$HOME/.cache/meguri-xbuild}"
TARGET=x86_64-pc-windows-msvc
LLVM_VER="${LLVM_VER:-20}"

mkdir -p "$CACHE"

# 1. Rust のターゲット
rustup target add "$TARGET" >/dev/null

# 2. llvm-rc（Windows リソースのコンパイル用）と clang-cl（リソースの前処理用。なければ cc クレートが gcc を選び、MSVC 向けに
# 対応していないという警告を出す）。apt からパッケージを取り出すだけで、インストールはしない
LLVM_DIR="$CACHE/llvm-$LLVM_VER"
LLVM_BIN="$LLVM_DIR/usr/lib/llvm-$LLVM_VER/bin"
if [[ ! -x "$LLVM_BIN/llvm-rc" || ! -x "$LLVM_BIN/clang" ]]; then
  echo "==> llvm-rc と clang-cl を取得"
  tmp="$(mktemp -d)"
  (cd "$tmp" && apt-get download "llvm-$LLVM_VER" "libllvm$LLVM_VER" "clang-$LLVM_VER" "libclang-cpp$LLVM_VER" >/dev/null)
  mkdir -p "$LLVM_DIR"
  for deb in "$tmp"/*.deb; do dpkg -x "$deb" "$LLVM_DIR"; done
  rm -rf "$tmp"
fi
BIN="$CACHE/bin"
mkdir -p "$BIN"
write_wrapper() {
  cat >"$BIN/$1" <<EOF
#!/bin/sh
LD_LIBRARY_PATH="$LLVM_DIR/usr/lib/x86_64-linux-gnu\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}" exec "$LLVM_BIN/$2" $3"\$@"
EOF
  chmod +x "$BIN/$1"
}
write_wrapper llvm-rc llvm-rc ""
write_wrapper clang-cl clang "--driver-mode=cl "

# 3. Microsoft CRT / Windows SDK
XWIN_DIR="$CACHE/xwin"
if [[ ! -d "$XWIN_DIR/crt/lib" ]]; then
  echo "==> MSVC CRT / Windows SDK を取得（xwin）"
  command -v xwin >/dev/null || cargo install xwin
  xwin --accept-license --cache-dir "$CACHE/xwin-cache" splat --output "$XWIN_DIR"
  rm -rf "$CACHE/xwin-cache"
fi

export PATH="$BIN:$PATH"
export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER=rust-lld
export CC_x86_64_pc_windows_msvc=clang-cl
export INCLUDE="$XWIN_DIR/crt/include;$XWIN_DIR/sdk/include/ucrt;$XWIN_DIR/sdk/include/um;$XWIN_DIR/sdk/include/shared"
XWIN_LIBS="-Lnative=$XWIN_DIR/crt/lib/x86_64 -Lnative=$XWIN_DIR/sdk/lib/um/x86_64 -Lnative=$XWIN_DIR/sdk/lib/ucrt/x86_64"
export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS="$XWIN_LIBS"
