#!/usr/bin/env bash
# Packs one plugin as users install it: dist/<plugin>.tar.gz.
#     .github/package.sh murad
set -euo pipefail
cd "$(dirname "$0")/.."
plugin=$1
out="dist/$plugin"
rm -rf "$out" "$out.tar.gz"
mkdir -p "$out"

# The committed files, without what only developers need.
git archive "HEAD:$plugin" | tar -x -C "$out"
rm -rf "$out"/{.github,.claude,.gitignore,.gitattributes,test,tests,tools}

# A Go program is built for every platform.
if [[ -f "$out/process/go.mod" ]]; then
    rm -rf "$out/process"
    while read -r target goos goarch exe; do
        (cd "$plugin/process" && CGO_ENABLED=0 GOOS=$goos GOARCH=$goarch \
            go build -trimpath -ldflags="-s -w" -o "../../$out/bin/$target/$plugin${exe:-}" .)
    done <<'TARGETS'
macos-aarch64 darwin arm64
macos-x86_64 darwin amd64
linux-x86_64 linux amd64
linux-aarch64 linux arm64
windows-x86_64 windows amd64 .exe
TARGETS
fi
# macOS would add hidden "._" files.
export COPYFILE_DISABLE=1
tar -C dist -czf "$out.tar.gz" "$plugin"
echo "$out.tar.gz"
