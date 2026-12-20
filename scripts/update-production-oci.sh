#!/usr/bin/env bash
# In-place production update for one OCI API or Worker VM.
# Run on the VM after a bastion SSH session. Deploy a git tag, not a branch.
#
# Usage:
#   sudo RELEASE_TAG=oci-prod-2026-12-19 bash /tmp/update-production-oci.sh
#
# The script updates /opt/arivu/src, then starts the service from the directory
# systemd is actually configured to use. If a drop-in points WorkingDirectory at
# /opt/arivu/releases/<sha>/server, it publishes a new release directory and
# updates that drop-in. After restart it fails unless the process cwd matches.
#
# Frontend stays on Vercel. Env changes still come from Vault + instance replace.

set -euo pipefail

SRC_DIR="${SRC_DIR:-/opt/arivu/src}"
SERVER_DIR="${SERVER_DIR:-$SRC_DIR/server}"
APP_USER="${APP_USER:-arivu}"
APP_HOME="${APP_HOME:-/opt/arivu}"
RELEASES_DIR="${RELEASES_DIR:-/opt/arivu/releases}"
GIT_KEY="${GIT_KEY:-$APP_HOME/.ssh/id_ed25519}"
KNOWN_HOSTS="${KNOWN_HOSTS:-$APP_HOME/.ssh/known_hosts}"
RELEASE_TAG="${RELEASE_TAG:-${1:-}}"
ROLE="${ROLE:-}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:5000/health/ready}"
READY_ATTEMPTS="${READY_ATTEMPTS:-90}"

die() {
  echo "ERROR: $*" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is not installed."
}

if [ "$(id -u)" -ne 0 ]; then
  die "run as root (sudo)."
fi

[ -n "$RELEASE_TAG" ] || die "set RELEASE_TAG to a git tag that already exists on the remote (example: oci-prod-2026-12-19)."
[[ "$RELEASE_TAG" =~ ^[A-Za-z0-9._/-]+$ ]] || die "RELEASE_TAG contains unsupported characters."

need_cmd git
need_cmd npm
need_cmd node
need_cmd systemctl
need_cmd curl
need_cmd readlink

[ -d "$SRC_DIR/.git" ] || die "$SRC_DIR is not a git checkout. This script is for the OCI VM layout, not the legacy PM2 VM."
[ -d "$SERVER_DIR" ] || die "server directory not found: $SERVER_DIR"
[ -f "$GIT_KEY" ] || die "git deploy key not found: $GIT_KEY"
id -u "$APP_USER" >/dev/null 2>&1 || die "user $APP_USER does not exist."

if [ -z "$ROLE" ]; then
  if systemctl cat arivu-api.service >/dev/null 2>&1 && systemctl cat arivu-worker.service >/dev/null 2>&1; then
    die "both arivu-api and arivu-worker exist; set ROLE=api or ROLE=worker."
  elif systemctl cat arivu-api.service >/dev/null 2>&1; then
    ROLE="api"
  elif systemctl cat arivu-worker.service >/dev/null 2>&1; then
    ROLE="worker"
  else
    die "neither arivu-api nor arivu-worker is installed."
  fi
fi

case "$ROLE" in
  api)
    UNIT_NAME="arivu-api"
    ;;
  worker)
    UNIT_NAME="arivu-worker"
    ;;
  *)
    die "ROLE must be api or worker."
    ;;
esac

DROPIN_DIR="/etc/systemd/system/${UNIT_NAME}.service.d"
DROPIN_FILE="$DROPIN_DIR/release.conf"

node -e 'const p=process.versions.node.split(".").map(Number); if (!(p[0]===22 && (p[1]>12 || (p[1]===12 && p[2]>=0)))) { console.error("Node.js "+process.versions.node+" is not 22.12.0 or newer on the Node 22 line"); process.exit(1); }'

as_app() {
  sudo -u "$APP_USER" env HOME="$APP_HOME" \
    GIT_SSH_COMMAND="ssh -i $GIT_KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$KNOWN_HOSTS" \
    "$@"
}

unit_working_directory() {
  systemctl show -p WorkingDirectory --value "$UNIT_NAME"
}

process_cwd() {
  local pid
  pid="$(systemctl show -p MainPID --value "$UNIT_NAME")"
  [ -n "$pid" ] && [ "$pid" != "0" ] || return 1
  readlink -f "/proc/$pid/cwd"
}

write_dropin() {
  local server_dir="$1"
  install -d -m 0755 "$DROPIN_DIR"
  cat > "$DROPIN_FILE" <<EOF
[Service]
WorkingDirectory=${server_dir}
EOF
  systemctl daemon-reload
}

restore_dropin() {
  if [ "${PREV_DROPIN_EXISTED}" = "1" ]; then
    install -d -m 0755 "$DROPIN_DIR"
    printf '%s' "$PREV_DROPIN_CONTENT" > "$DROPIN_FILE"
  elif [ -f "$DROPIN_FILE" ]; then
    rm -f "$DROPIN_FILE"
  fi
  systemctl daemon-reload
}

publish_runtime() {
  local live_wd new_short new_release
  live_wd="$(unit_working_directory)"
  echo "Live WorkingDirectory : $live_wd"

  case "$live_wd" in
    "$SRC_DIR/server")
      EXPECTED_SERVER="$SRC_DIR/server"
      ;;
    "$RELEASES_DIR"/*/server)
      new_short="$(as_app git -C "$SRC_DIR" rev-parse --short=7 HEAD)"
      new_release="$RELEASES_DIR/$new_short"
      EXPECTED_SERVER="$new_release/server"
      echo "==> Publishing $new_release"
      install -d -o "$APP_USER" -g "$APP_USER" -m 0750 "$RELEASES_DIR"
      rm -rf "$new_release"
      cp -a "$SRC_DIR" "$new_release"
      chown -R "$APP_USER:$APP_USER" "$new_release"
      write_dropin "$EXPECTED_SERVER"
      DROPIN_CHANGED=1
      ;;
    *)
      die "unsupported WorkingDirectory '$live_wd'. Expected $SRC_DIR/server or $RELEASES_DIR/<sha>/server."
      ;;
  esac
}

verify_runtime() {
  local cwd attempt
  for attempt in $(seq 1 20); do
    cwd="$(process_cwd || true)"
    if [ "$cwd" = "$EXPECTED_SERVER" ]; then
      echo "Process cwd : $cwd"
      return 0
    fi
    sleep 1
  done
  echo "ERROR: $UNIT_NAME cwd is '${cwd:-unknown}', expected '$EXPECTED_SERVER'" >&2
  return 1
}

echo "==> Arivu production update"
echo "Role        : $ROLE"
echo "Unit        : $UNIT_NAME"
echo "Source      : $SRC_DIR"
echo "Release tag : $RELEASE_TAG"
echo

PREV_SHA="$(as_app git -C "$SRC_DIR" rev-parse HEAD)"
PREV_WD="$(unit_working_directory)"
PREV_DROPIN_EXISTED=0
PREV_DROPIN_CONTENT=""
DROPIN_CHANGED=0
EXPECTED_SERVER=""
if [ -f "$DROPIN_FILE" ]; then
  PREV_DROPIN_EXISTED=1
  PREV_DROPIN_CONTENT="$(cat "$DROPIN_FILE")"
fi
echo "Current SHA : $PREV_SHA"
echo "Current dir : $PREV_WD"

echo "==> Fetching tag $RELEASE_TAG"
as_app git -C "$SRC_DIR" fetch --depth 1 origin "+refs/tags/${RELEASE_TAG}:refs/tags/${RELEASE_TAG}"
as_app git -C "$SRC_DIR" rev-parse --verify "refs/tags/${RELEASE_TAG}^{commit}" >/dev/null \
  || die "tag $RELEASE_TAG was not found after fetch."

echo "==> Checking out $RELEASE_TAG"
as_app git -C "$SRC_DIR" checkout --force --detach "refs/tags/${RELEASE_TAG}"
NEW_SHA="$(as_app git -C "$SRC_DIR" rev-parse HEAD)"
echo "New SHA     : $NEW_SHA"

echo "==> Installing backend dependencies"
as_app env HOME="$APP_HOME" NPM_CONFIG_CACHE="$APP_HOME/.npm" \
  npm ci --omit=dev --prefix "$SERVER_DIR"

wait_for_api() {
  local attempt
  for attempt in $(seq 1 "$READY_ATTEMPTS"); do
    if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
      curl -fsS "$HEALTH_URL"
      echo
      return 0
    fi
    sleep 2
  done
  return 1
}

wait_for_worker() {
  local attempt journal all_ready expected
  local required_logs=(
    "MongoDB connected"
    "Scheduled jobs started"
    "Email queue worker is running"
    "Inbound email worker is running"
    "Import CSV worker is running"
    "Analytics execute worker is running"
    "Analytics schedule worker is running"
    "Campaign send worker is running"
    "AI embed worker is running"
    "Tally sync worker is running"
    "Telephony worker is running"
  )

  for attempt in $(seq 1 "$READY_ATTEMPTS"); do
    systemctl is-active --quiet "$UNIT_NAME" || return 1
    journal="$(journalctl -u "$UNIT_NAME" --since "$(systemctl show -p ActiveEnterTimestamp --value "$UNIT_NAME")" --no-pager -o cat 2>/dev/null || true)"
    all_ready=1
    for expected in "${required_logs[@]}"; do
      if ! grep -Fq "$expected" <<< "$journal"; then
        all_ready=0
        break
      fi
    done
    if [ "$all_ready" -eq 1 ]; then
      return 0
    fi
    sleep 2
  done
  return 1
}

rollback() {
  echo "==> Update failed; rolling back to $PREV_SHA" >&2
  as_app git -C "$SRC_DIR" checkout --force --detach "$PREV_SHA"
  as_app env HOME="$APP_HOME" NPM_CONFIG_CACHE="$APP_HOME/.npm" \
    npm ci --omit=dev --prefix "$SERVER_DIR"
  if [ "$DROPIN_CHANGED" = "1" ]; then
    restore_dropin
  fi
  systemctl restart "$UNIT_NAME"
}

publish_runtime

echo "==> Restarting $UNIT_NAME"
systemctl restart "$UNIT_NAME"

echo "==> Verifying process directory"
if ! verify_runtime; then
  journalctl -u "$UNIT_NAME" -n 80 --no-pager || true
  rollback
  die "$UNIT_NAME restarted from the wrong directory"
fi

echo "==> Waiting for $ROLE readiness"
if [ "$ROLE" = "api" ]; then
  if ! wait_for_api; then
    journalctl -u "$UNIT_NAME" -n 80 --no-pager || true
    rollback
    die "API did not become ready at $HEALTH_URL"
  fi
else
  if ! wait_for_worker; then
    journalctl -u "$UNIT_NAME" -n 100 --no-pager || true
    rollback
    die "Worker did not report queue consumers after restart"
  fi
fi

echo
echo "==> Update completed"
echo "Role        : $ROLE"
echo "Release tag : $RELEASE_TAG"
echo "SHA         : $NEW_SHA"
echo "Runtime dir : $EXPECTED_SERVER"
systemctl --no-pager --full status "$UNIT_NAME" | sed -n '1,12p'
