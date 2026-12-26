#!/bin/sh
# Installs the Linux package and checks that the app opens and stays open.
# Run it as root in a throwaway container.
# Usage: check-deb.sh PACKAGE.deb SCREENSHOT.png
set -eu
deb=$1
export SHOT=$2
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq --no-install-recommends "$deb" ca-certificates xvfb xauth dbus imagemagick x11-apps procps >/tmp/install.log 2>&1 || {
  tail -30 /tmp/install.log
  exit 1
}
ldd /usr/bin/bro-app | grep 'not found' && exit 1

export WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1
xvfb-run -a -s '-screen 0 1280x860x24' dbus-run-session -- sh -c '
  bro-app >/tmp/app.log 2>&1 &
  app=$!
  sleep 15
  xwd -root -silent | convert xwd:- "$SHOT"
  kill -0 $app && pgrep -f WebKitWebProcess >/dev/null
' || {
  cat /tmp/app.log 2>/dev/null | tail -40
  exit 1
}
colors=$(identify -format %k "$SHOT")
echo "The window shows $colors colors"
# A page that crashed leaves the window blank.
[ "$colors" -gt 50 ] || {
  grep -v xdg-desktop-portal /tmp/app.log | tail -40
  exit 1
}
