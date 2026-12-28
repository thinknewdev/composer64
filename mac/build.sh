#!/bin/bash
# Rebuilds build/Composer 64.app for development: it runs server.py from this folder. For the app people download: packaging/build_mac.sh
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(dirname "$HERE")"
APP="$ROOT/build/Composer 64.app"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
python3 "$HERE/make_icon.py" "$TMP/AppIcon.iconset"
/usr/bin/iconutil -c icns "$TMP/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"
/usr/bin/swiftc -O -swift-version 5 -o "$APP/Contents/MacOS/Composer64" "$HERE/main.swift" -framework Cocoa -framework WebKit -framework CoreMIDI
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Composer 64</string>
<key>CFBundleDisplayName</key><string>Composer 64</string>
<key>CFBundleExecutable</key><string>Composer64</string>
<key>CFBundleIdentifier</key><string>com.thinknew.composer64</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>12.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>Composer64Root</key><string>$ROOT</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
/usr/bin/codesign --force --sign - "$APP" >/dev/null 2>&1
echo "built: $APP"
