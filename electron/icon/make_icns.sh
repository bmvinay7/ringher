#!/bin/sh
# Builds icon.icns from icon_1024.png with sips and iconutil.
set -e
cd "$(dirname "$0")"
rm -rf icon.iconset
mkdir icon.iconset
for size in 16 32 128 256 512; do
  double=$((size * 2))
  sips -z "$size" "$size" icon_1024.png --out "icon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$double" "$double" icon_1024.png --out "icon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns icon.iconset -o icon.icns
echo "$(pwd)/icon.icns"
