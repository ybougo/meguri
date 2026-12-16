#!/usr/bin/env bash
# src-tauri（Windows でだけ動くコードを含む）を Windows 向けに clippy する。リンクはしないので exe は作らない。
# 道具がなければ windows-env.sh がそろえる（初回のみダウンロードする）。
set -euo pipefail
source "$(dirname "$0")/windows-env.sh"
cd "$ROOT"
cargo clippy -p meguri --target "$TARGET" --all-targets -- -D warnings
