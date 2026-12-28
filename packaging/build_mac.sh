#!/bin/bash
# Builds the Mac app people download: Apple silicon and Intel, with everything inside, into dist/Composer64-Mac.zip.
#   SIGN_ID="Developer ID Application: ..."  signs it;  NOTARY_KEY, NOTARY_KEY_ID, NOTARY_ISSUER  also have Apple check it.
# Needs: Xcode command line tools, a universal Python 3.12 from python.org with PyInstaller (PYTHON=path).
set -euo pipefail
cd "$(dirname "$0")/.."; PYTHON="${PYTHON:-python3}"; SIGN_ID="${SIGN_ID:--}"; VERSION="$(cat VERSION)"
APP="dist/mac/Composer 64.app"; TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
rm -rf dist/mac dist/Composer64-Mac.zip; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
"$PYTHON" packaging/get_64tass.py
C64_ARCH=universal2 "$PYTHON" -m PyInstaller --noconfirm --log-level WARN --distpath "$TMP/d" --workpath "$TMP/w" packaging/composer64.spec
cp -R "$TMP/d/composer64" "$APP/Contents/Resources/helper"
"$PYTHON" mac/make_icon.py "$TMP/AppIcon.iconset"; iconutil -c icns "$TMP/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"
for a in arm64 x86_64; do swiftc -O -swift-version 5 -target $a-apple-macos12.0 -o "$TMP/$a" mac/main.swift -framework Cocoa -framework WebKit -framework CoreMIDI; done
lipo -create "$TMP/arm64" "$TMP/x86_64" -output "$APP/Contents/MacOS/Composer64"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Composer 64</string><key>CFBundleDisplayName</key><string>Composer 64</string>
<key>CFBundleExecutable</key><string>Composer64</string><key>CFBundleIdentifier</key><string>com.thinknew.composer64</string>
<key>CFBundleIconFile</key><string>AppIcon</string><key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$VERSION</string><key>CFBundleVersion</key><string>$VERSION</string>
<key>LSMinimumSystemVersion</key><string>12.0</string><key>NSHighResolutionCapable</key><true/>
<key>LSApplicationCategoryType</key><string>public.app-category.music</string>
<key>NSLocalNetworkUsageDescription</key><string>Composer 64 looks for your C64 Ultimate on your network when you press Play on my C64.</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
OPT=(--force --sign "$SIGN_ID"); [ "$SIGN_ID" = "-" ] || OPT+=(--options runtime --timestamp)
find "$APP/Contents/Resources/helper" -type f | while read -r f; do if file -b "$f" | grep -q Mach-O; then codesign "${OPT[@]}" --entitlements packaging/mac.entitlements "$f" 2>/dev/null; fi; done
codesign "${OPT[@]}" "$APP"; codesign --verify --deep --strict "$APP"
if [ -n "${NOTARY_KEY:-}" ]; then
  ditto -c -k --keepParent "$APP" "$TMP/n.zip"
  xcrun notarytool submit "$TMP/n.zip" --key "$NOTARY_KEY" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER" --wait | grep -E "status|id:" | tail -2
  xcrun stapler staple "$APP"
fi
ditto -c -k --keepParent "$APP" dist/Composer64-Mac.zip; ls -l dist/Composer64-Mac.zip
