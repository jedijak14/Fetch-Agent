/**
 * Bash program executed INSIDE the sandbox to push the final file or extracted
 * folder directly to cloud storage (HTTP PUT, S3/R2/B2, or any rclone remote).
 * Credentials arrive via environment variables or a chmod-600 rclone.conf that
 * is always removed on exit; secrets are never logged.
 *
 *   WORK_DIR      default "$HOME/job"
 *   UPLOAD_MODE   put | s3 | rclone
 *   FILE          absolute path of the final file OR directory
 *   put:    UPLOAD_URL, UPLOAD_HEADERS (newline separated "Name: value")
 *   s3:     BUCKET, OBJECT_KEY, RCLONE_CONFIG_DEST_* (set by server)
 *   rclone: RCLONE_DEST ("remote:path"), config written to ~/.config/rclone/rclone.conf
 *
 * NOTE: JS template literal — bash \${...} is escaped and backslashes are doubled.
 */
export const UPLOAD_SCRIPT = `#!/usr/bin/env bash
set -o pipefail
W="\${WORK_DIR:-$HOME/job}"
mkdir -p "$W" "$W/bin" "$W/state"
echo $$ > "$W/state/upload.pid"
echo uploading > "$W/upload_status"

cleanup() {
  rm -f "$HOME/.config/rclone/rclone.conf" "$W/secrets/gdrive-sa.json" "$W/state/upload.pid" 2>/dev/null || true
}
trap cleanup EXIT

log() { echo "[$(date +%H:%M:%S)] $*"; }
fail() { log "ERROR: $*"; echo failed > "$W/upload_status"; exit 1; }

[ -e "$FILE" ] || fail "The final artifact is no longer in the sandbox ($FILE)"
IS_DIR=0
[ -d "$FILE" ] && IS_DIR=1

log "Uploading $(basename "$FILE") ($(du -sh "$FILE" | cut -f1)) [$( [ "$IS_DIR" = "1" ] && echo "folder" || echo "single file" )]"

heartbeat() {
  while kill -0 "$1" 2>/dev/null; do
    sleep 15
    kill -0 "$1" 2>/dev/null && log "  still uploading..."
  done
}

install_rclone() {
  if command -v rclone >/dev/null 2>&1; then RCLONE="$(command -v rclone)"; return 0; fi
  if [ -x "$W/bin/rclone" ]; then RCLONE="$W/bin/rclone"; return 0; fi
  log "Installing rclone"
  case "$(uname -m)" in
    x86_64|amd64) RA=amd64 ;;
    aarch64|arm64) RA=arm64 ;;
    *) fail "Unsupported CPU architecture" ;;
  esac
  mkdir -p "$W/bin/rclone-dl"
  if curl -fsSL --retry 3 -o "$W/rclone.zip" "https://downloads.rclone.org/rclone-current-linux-$RA.zip"; then
    local SZ
    SZ=$(ls "$W"/bin/7z/7zz 2>/dev/null || command -v 7zz || command -v 7z)
    if [ -n "$SZ" ]; then
      "$SZ" x -y -bso0 -bsp0 "-o$W/bin/rclone-dl" "$W/rclone.zip" </dev/null
    elif command -v unzip >/dev/null 2>&1; then
      unzip -q -o "$W/rclone.zip" -d "$W/bin/rclone-dl"
    fi
    local bin
    bin=$(find "$W/bin/rclone-dl" -type f -name rclone | head -n1)
    rm -f "$W/rclone.zip"
    if [ -n "$bin" ]; then
      cp "$bin" "$W/bin/rclone"
      chmod +x "$W/bin/rclone"
      rm -rf "$W/bin/rclone-dl"
      RCLONE="$W/bin/rclone"
      return 0
    fi
  fi
  rm -rf "$W/rclone.zip" "$W/bin/rclone-dl"
  log "Direct download failed, trying official install script"
  curl -fsSL https://rclone.org/install.sh | sudo -n bash >/dev/null 2>&1
  command -v rclone >/dev/null 2>&1 || fail "Could not install rclone"
  RCLONE="$(command -v rclone)"
}

RCLONE_FLAGS=(
  --stats 10s
  --stats-one-line
  --stats-log-level NOTICE
  --log-level NOTICE
  --retries 5
  --low-level-retries 10
  --transfers 4
)

case "$UPLOAD_MODE" in
  put)
    [ "$IS_DIR" = "0" ] || fail "HTTP PUT only supports a single file. Use S3 or rclone for raw folder uploads."
    ARGS=(-sS -f --retry 3 --retry-delay 5 --connect-timeout 30 -T "$FILE" -X PUT)
    while IFS= read -r h; do
      [ -n "$h" ] && ARGS+=(-H "$h")
    done <<< "$UPLOAD_HEADERS"
    if ! printf '%s' "$UPLOAD_HEADERS" | grep -qi '^content-type:'; then
      ARGS+=(-H "Content-Type: application/octet-stream")
    fi
    curl "\${ARGS[@]}" "$UPLOAD_URL" -o "$W/upload_response.txt" &
    pid=$!
    heartbeat $pid &
    hb=$!
    wait $pid
    rc=$?
    kill $hb 2>/dev/null || true
    if [ $rc -ne 0 ]; then
      head -c 400 "$W/upload_response.txt" 2>/dev/null
      fail "Upload rejected or failed (curl exit $rc). Check that the URL hasn't expired and permits PUT."
    fi
    ;;
  s3)
    install_rclone
    S3_FLAGS=(--s3-no-check-bucket --s3-upload-concurrency 4 --s3-chunk-size 32M)
    if [ "$IS_DIR" = "1" ]; then
      "$RCLONE" copy "$FILE" "dest:$BUCKET/$OBJECT_KEY" "\${S3_FLAGS[@]}" "\${RCLONE_FLAGS[@]}" 2>&1 \\
        | sed -u 's/^/  /'
    else
      "$RCLONE" copyto "$FILE" "dest:$BUCKET/$OBJECT_KEY" "\${S3_FLAGS[@]}" "\${RCLONE_FLAGS[@]}" 2>&1 \\
        | sed -u 's/^/  /'
    fi
    [ "\${PIPESTATUS[0]}" -eq 0 ] || fail "rclone could not upload to the S3 bucket (verify endpoint, region, keys, and bucket permissions)"
    ;;
  gdrive)
    install_rclone
    GD_FLAGS=(--drive-chunk-size 64M --fast-list)
    "$RCLONE" copy "$FILE" "$RCLONE_DEST" "\${GD_FLAGS[@]}" "\${RCLONE_FLAGS[@]}" 2>&1 | sed -u 's/^/  /'
    [ "\${PIPESTATUS[0]}" -eq 0 ] || fail "rclone could not upload to Google Drive (check token expiration, folder permissions, or Shared Drive ID)"
    ;;
  rclone)
    install_rclone
    "$RCLONE" copy "$FILE" "$RCLONE_DEST" "\${RCLONE_FLAGS[@]}" 2>&1 | sed -u 's/^/  /'
    [ "\${PIPESTATUS[0]}" -eq 0 ] || fail "rclone could not upload to that remote (verify rclone.conf and remote:path)"
    ;;
  *) fail "Unknown upload mode: $UPLOAD_MODE" ;;
esac

log "Upload finished cleanly."
echo done > "$W/upload_status"
`;
