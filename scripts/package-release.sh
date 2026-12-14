#!/bin/bash
# Builds, zips and signs the current version, ready for a GitHub release.
# Usage: scripts/package-release.sh <output folder>
# Attach BOTH files it makes: without the .sig, Goofier can't install the update.
set -euo pipefail
OUT=$(mkdir -p "$1" && cd "$1" && pwd)
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}

VERSION=$(grep -m1 'MARKETING_VERSION = ' goofy.xcodeproj/project.pbxproj | sed 's/.*= //; s/;.*//')
ZIP="$OUT/Goofy-$VERSION.zip"
BUILD=$(mktemp -d)
CHECK=$(mktemp -d)
trap 'rm -rf "$BUILD" "$CHECK"' EXIT

xcodebuild -quiet -project goofy.xcodeproj -scheme goofy -configuration Release \
  -derivedDataPath "$BUILD" ARCHS="arm64 x86_64" ONLY_ACTIVE_ARCH=NO \
  CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM="" CODE_SIGN_IDENTITY=- build

# zip rather than ditto: ditto stores extra attributes that can break the
# signature when unzipped
rm -f "$ZIP" "$ZIP.sig"
(cd "$BUILD/Build/Products/Release" && zip -q -r -y "$ZIP" Goofier.app)
unzip -q "$ZIP" -d "$CHECK"
codesign --verify --deep --strict "$CHECK/Goofier.app"

swift scripts/sign-update.swift sign "$ZIP" "$VERSION"
echo "Ready: $ZIP and $ZIP.sig"
