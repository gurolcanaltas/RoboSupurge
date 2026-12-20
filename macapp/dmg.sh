#!/bin/bash
# RoboBar DMG: uygulamayı derler, sürüklenebilir bir disk görüntüsü üretir.
# Çıktı: macapp/build/RoboBar.dmg
set -euo pipefail
cd "$(dirname "$0")"
APP="build/RoboBar.app"
DMG="build/RoboBar.dmg"
STAGE="build/dmg"

./build.sh

rm -rf "$STAGE" "$DMG"
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/RoboBar.app"
ln -s /Applications "$STAGE/Applications"

hdiutil create -quiet -volname "RoboBar" -srcfolder "$STAGE" -ov -format UDZO "$DMG"
rm -rf "$STAGE"
echo "Tamam: $(pwd)/$DMG"
