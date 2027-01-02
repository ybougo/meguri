#!/usr/bin/env bash
# Rust の型から作る画面の型（src/lib/ipc/bindings）を一時ディレクトリに作り、リポジトリにあるものと同じかを確かめる。
# 違えば、Rust の型を変えたのに作り直していない（npm run gen:bindings で作り直す）。
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=src/lib/ipc/bindings
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# .cargo/config.toml の TS_RS_EXPORT_DIR より、ここで渡した値が優先される
TS_RS_EXPORT_DIR="$tmp" cargo test -q -p meguri-core export_bindings >/dev/null
if ! diff -r "$tmp" "$DIR" >&2; then
  echo "画面の型（$DIR）が Rust の型と合っていません。npm run gen:bindings で作り直してください" >&2
  exit 1
fi
