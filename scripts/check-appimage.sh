#!/bin/sh
# Checks that the AppImage gets past the small update window and opens the app.
# Test builds have an old version number, so they update to the newest release on the way.
# Usage: check-appimage.sh APP.AppImage FOLDER
set -eu
export APP=$(realpath "$1") OUT=$(realpath "$2")
chmod +x "$APP"
export APPIMAGE_EXTRACT_AND_RUN=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1
xvfb-run -a -s '-screen 0 1280x860x24' dbus-run-session -- sh -c '
  "$APP" >"$OUT/appimage.log" 2>&1 &
  for i in $(seq 180); do
    sleep 0.3
    [ "$i" -gt 24 ] || xwd -root -silent | convert xwd:- "$OUT/launcher-$i.png"
    # The app itself is 1200 wide. The small window is 300.
    if xwininfo -root -tree | grep -E "\"Bro app\".* 1200x[0-9]+"; then
      sleep 8
      xwd -root -silent | convert xwd:- "$OUT/appimage.png"
      exit 0
    fi
  done
  xwininfo -root -tree
  xwd -root -silent | convert xwd:- "$OUT/appimage.png"
  exit 1
' || {
  tail -40 "$OUT/appimage.log"
  exit 1
}
colors=$(identify -format %k "$OUT/appimage.png")
echo "The window shows $colors colors"
[ "$colors" -gt 50 ]
