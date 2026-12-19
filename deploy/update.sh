#!/bin/bash
# Installs the newest MHS Today release (vX.Y.Z) from GitHub, restarts the service and checks
# /api/health; if the new release doesn't come up healthy, it goes back to the one before.
# Run it from a timer or by hand, as root. See DOCS.md, "Hosting on your own server".
#
#   /etc/mhs-today/repo   owner/name of the GitHub repository (one line), so a moved repo is a one-line change
#   /etc/mhs-today/env    the app's settings (PORT is read from it for the health check)
#   /etc/mhs-today/hold   if this file exists, nothing is updated
#   /opt/mhs-today/releases/vX.Y.Z   each installed release; /opt/mhs-today/current points at the live one
set -euo pipefail
ROOT=${MHS_ROOT:-/opt/mhs-today}
CONF=${MHS_CONF:-/etc/mhs-today}
SERVICE=${MHS_SERVICE:-mhs-today}
[ -e "$CONF/hold" ] && { echo "updates are on hold ($CONF/hold)"; exit 0; }
REPO=$(tr -d '[:space:]' < "$CONF/repo")
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "bad repository name in $CONF/repo"; exit 1; }
PORT=$(sed -n 's/^PORT=//p' "$CONF/env" | tail -1); PORT=${PORT:-8080}

TAG=$(curl -fsS "https://api.github.com/repos/$REPO/releases/latest" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -1)
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "unexpected release tag '$TAG'"; exit 1; }
CUR=$(basename "$(readlink -f "$ROOT/current" 2>/dev/null || echo none)")
[ "$CUR" = "$TAG" ] && exit 0

mkdir -p "$ROOT/releases"
NEW="$ROOT/releases/$TAG"
rm -rf "$NEW.tmp"; mkdir -p "$NEW.tmp"
curl -fsSL "https://github.com/$REPO/archive/refs/tags/$TAG.tar.gz" | tar -xz --strip-components=1 -C "$NEW.tmp"
[ -f "$NEW.tmp/server.js" ] || { echo "$TAG has no server.js"; rm -rf "$NEW.tmp"; exit 1; }
chmod -R u+rwX,go+rX "$NEW.tmp"
rm -rf "$NEW"; mv "$NEW.tmp" "$NEW"
swap() { ln -sfn "$1" "$ROOT/current.new" && mv -T "$ROOT/current.new" "$ROOT/current"; }
swap "$NEW"

# a stopped service (a standby copy) just gets the files
systemctl is-active --quiet "$SERVICE" || { echo "installed $TAG ($SERVICE is not running)"; exit 0; }
systemctl restart "$SERVICE"
for _ in $(seq 1 30); do
  sleep 2
  if curl -fsS "http://127.0.0.1:$PORT/api/health" | grep -Eq "\"version\": *\"${TAG#v}\""; then
    echo "updated $CUR -> $TAG"
    # keep the three newest releases
    ls -1dt "$ROOT"/releases/v* | tail -n +4 | xargs -r rm -rf
    exit 0
  fi
done
echo "$TAG did not come up healthy; going back to $CUR"
if [ -d "$ROOT/releases/$CUR" ]; then swap "$ROOT/releases/$CUR"; systemctl restart "$SERVICE"; fi
exit 1
