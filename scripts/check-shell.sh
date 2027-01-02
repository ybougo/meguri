#!/usr/bin/env bash
# シェルのスクリプト（アプリが WSL で動かす crates/meguri-core/scripts と、開発用の scripts）を shellcheck にかける。
# 版で指摘が変わるので、決めた版を ~/.cache/meguri-xbuild（MEGURI_XBUILD_DIR で変更可）に置いて使う（初回のみダウンロードする）。
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=v0.11.0
case "$(uname -s).$(uname -m)" in
  Linux.x86_64) platform=linux.x86_64 sha256=8c3be12b05d5c177a04c29e3c78ce89ac86f1595681cab149b65b97c4e227198 ;;
  Linux.aarch64) platform=linux.aarch64 sha256=12b331c1d2db6b9eb13cfca64306b1b157a86eb69db83023e261eaa7e7c14588 ;;
  *)
    echo "この環境向けの shellcheck を用意していません: $(uname -sm)" >&2
    exit 1
    ;;
esac
dir="${MEGURI_XBUILD_DIR:-$HOME/.cache/meguri-xbuild}/shellcheck-$VERSION"
if [[ ! -x "$dir/shellcheck" ]]; then
  echo "==> shellcheck $VERSION を取得"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  name="shellcheck-$VERSION.$platform.tar.xz"
  curl -fsSL -o "$tmp/$name" "https://github.com/koalaman/shellcheck/releases/download/$VERSION/$name"
  echo "$sha256  $tmp/$name" | sha256sum --check --quiet
  tar -C "$tmp" -xf "$tmp/$name"
  mkdir -p "$dir"
  mv "$tmp/shellcheck-$VERSION/shellcheck" "$dir/shellcheck"
fi
"$dir/shellcheck" -x -P SCRIPTDIR scripts/*.sh crates/meguri-core/scripts/*.sh
