#!/usr/bin/env bash
# Builds the starter for this computer, for `chad plugin dev .` and `--link`.
# Releases build every platform's (../.github/package.sh).
set -euo pipefail
cd "$(dirname "$0")/process"
os=$(go env GOOS) arch=$(go env GOARCH)
case $os in darwin) os=macos ;; esac
case $arch in arm64) arch=aarch64 ;; amd64) arch=x86_64 ;; esac
go build -trimpath -ldflags="-s -w" -o "../bin/$os-$arch/media-viewer$(go env GOEXE)" .
echo "bin/$os-$arch/media-viewer"
