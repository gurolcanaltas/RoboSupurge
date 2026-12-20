#!/bin/bash
# RoboBar derleme betiği: macapp/build/RoboBar.app üretir.
set -euo pipefail
cd "$(dirname "$0")"
APP="build/RoboBar.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cat > "$APP/Contents/Info.plist" <<'PL'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>RoboBar</string>
<key>CFBundleDisplayName</key><string>RoboBar</string>
<key>CFBundleIdentifier</key><string>com.local.robobar</string>
<key>CFBundleExecutable</key><string>RoboBar</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>LSMinimumSystemVersion</key><string>13.3</string>
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict>
  <key>NSAllowsLocalNetworking</key><true/>
</dict>
</dict></plist>
PL
# proje klasörü ve python yolu derlenen kopyaya yazılır (kaynakta kişisel yol tutulmaz)
ROOT_DIR="$(cd .. && pwd)"
PY="$ROOT_DIR/.venv/bin/python"; [ -x "$PY" ] || PY="$(command -v python3)"
SRC_DIR="$(mktemp -d)"; trap 'rm -rf "$SRC_DIR"' EXIT
sed -e "s|^let defaultRoot = .*|let defaultRoot = \"$ROOT_DIR\"|" -e "s|^let defaultPython = .*|let defaultPython = \"$PY\"|" RoboBar.swift > "$SRC_DIR/RoboBar.swift"
swiftc -O -swift-version 5 -target arm64-apple-macos13.3 -o "$APP/Contents/MacOS/RoboBar" "$SRC_DIR/RoboBar.swift" -framework AppKit -framework WebKit
codesign -s - --force "$APP" >/dev/null 2>&1 || echo "uyarı: codesign atlandı"
echo "Tamam: $(pwd)/$APP"
