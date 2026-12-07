/**
 * Resumable, parallel, multi-volume bash pipeline executed INSIDE the user's E2B sandbox.
 *
 * Unlike earlier versions, RAR URLs are NEVER passed through environment variables
 * (which hit Linux ARG_MAX / E2BIG with dozens or hundreds of long URLs). Instead,
 * the runner writes a tab-separated manifest file to:
 *   $WORK_DIR/manifest.tsv   ("<id>\t<safe-filename>\t<url>")
 *
 * Non-secret config arrives via environment variables:
 *   WORK_DIR             default "$HOME/job" (or mounted E2B Volume path)
 *   SRC_TYPE             rar | magnet | torrent
 *   MAGNET               magnet URI (when SRC_TYPE=magnet)
 *   TORRENT_URL          .torrent HTTP(S) URL (when SRC_TYPE=torrent)
 *   TORRENT_CLIENT       qbittorrent | aria2
 *   ARCHIVE_PASSWORD     optional password for encrypted archives (never logged)
 *   PAGE_URL             optional HTTP Referer
 *   BUNDLE_NAME          base filename when bundling multiple extracted files
 *   BUNDLE_MODE          auto | compressed | folder
 *   DELIVERY_MODE        sandbox | relay
 *   CONCURRENCY          1..6 parallel RAR downloads (default 3)
 *   RELAY_WATERMARK_MB   flush completed volumes to cloud when free disk < this (default 3072)
 *   RELAY_EXTRACT_SINGLE 1 to extract standalone archives before relaying (default 0)
 *   RELAY_TARGET         rclone target (e.g. "dest:bucket/prefix" or "remote:folder")
 *   RELAY_MODE           s3 | rclone | ""
 *   RESUME               1 when resuming an interrupted/paused checkpoint
 *   MAX_RETRIES          per-volume retry attempts (default 5)
 *
 * Optional secret files written by runner.ts (chmod 600, never logged, scrubbed on exit):
 *   $WORK_DIR/secrets/headers.txt    extra HTTP headers ("Name: value", one per line)
 *   $HOME/.config/rclone/rclone.conf rclone config (or RCLONE_CONFIG_DEST_* env vars)
 *
 * NOTE: JS template literal — bash \${...} is escaped and backslashes are doubled.
 */
export const PIPELINE_SCRIPT = `#!/usr/bin/env bash
set -o pipefail

W="\${WORK_DIR:-$HOME/job}"
mkdir -p "$W/dl" "$W/out" "$W/bin" "$W/meta" "$W/final" "$W/state" \\
         "$W/state/done" "$W/state/relayed" "$W/state/failed" "$W/state/active" "$W/state/sizes" \\
         "$W/state/names" "$W/secrets"
cd "$W" || exit 1

CONCURRENCY="\${CONCURRENCY:-3}"
[[ "$CONCURRENCY" =~ ^[1-6]$ ]] || CONCURRENCY=3
MAX_RETRIES="\${MAX_RETRIES:-5}"
[[ "$MAX_RETRIES" =~ ^[1-9][0-9]?$ ]] || MAX_RETRIES=5
BUNDLE_MODE="\${BUNDLE_MODE:-auto}"
DELIVERY_MODE="\${DELIVERY_MODE:-sandbox}"
RELAY_WATERMARK_MB="\${RELAY_WATERMARK_MB:-3072}"
RELAY_EXTRACT_SINGLE="\${RELAY_EXTRACT_SINGLE:-0}"
CURRENT_PHASE="boot"
TORRENT_PCT=""
TORRENT_STATE=""
TORRENT_SEEDS=""
LAST_BYTES=0
LAST_TS=$(date +%s)
SPEED_BPS=0
TOTAL_VOLUMES=0

rm -f "$W/state/pause_requested"
echo $$ > "$W/state/worker.pid"
echo running > "$W/status"

log() { echo "[$(date +%H:%M:%S)] $*"; }
human() { du -sh "$1" 2>/dev/null | cut -f1; }

free_mb() {
  df -Pm "$W" 2>/dev/null | awk 'NR==2{print $4+0}'
}

scrub_secrets() {
  rm -rf "$W/secrets" "$HOME/.config/rclone/rclone.conf" "$W/state"/gd_cookie_* 2>/dev/null || true
}

write_progress() {
  local phase="\${1:-$CURRENT_PHASE}"
  CURRENT_PHASE="$phase"
  local done_cnt=0 relayed_cnt=0 fail_cnt=0 dl_bytes=0
  done_cnt=$(find "$W/state/done" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')
  relayed_cnt=$(find "$W/state/relayed" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')
  fail_cnt=$(find "$W/state/failed" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')

  local sz_sum=0 active_sum=0 f v
  for f in "$W/state/sizes"/*; do
    [ -f "$f" ] || continue
    v=$(cat "$f" 2>/dev/null)
    [[ "$v" =~ ^[0-9]+$ ]] && sz_sum=$((sz_sum + v))
  done
  for f in "$W/dl"/*.part "$W/dl"/*.aria2; do
    [ -f "$f" ] || continue
    case "$f" in
      *.part)
        v=$(stat -c %s "$f" 2>/dev/null || echo 0)
        [[ "$v" =~ ^[0-9]+$ ]] && active_sum=$((active_sum + v))
        ;;
    esac
  done
  if [ "$SRC_TYPE" != "rar" ] && [ -d "$W/dl" ]; then
    dl_bytes=$(du -sb "$W/dl" 2>/dev/null | awk '{print $1+0}')
  else
    dl_bytes=$((sz_sum + active_sum))
  fi

  local now dt db
  now=$(date +%s)
  dt=$((now - LAST_TS))
  if [ "$dt" -ge 3 ]; then
    db=$((dl_bytes - LAST_BYTES))
    if [ "$db" -ge 0 ]; then
      SPEED_BPS=$((db / dt))
    fi
    LAST_BYTES=$dl_bytes
    LAST_TS=$now
  fi

  local df_line d_total d_used d_free
  df_line=$(df -PB1 "$W" 2>/dev/null | awk 'NR==2{print $2, $3, $4}')
  read -r d_total d_used d_free <<< "$df_line"

  if command -v python3 >/dev/null 2>&1; then
    python3 - "$W" "$phase" "$TOTAL_VOLUMES" "$done_cnt" "$relayed_cnt" "$fail_cnt" \\
      "$dl_bytes" "$SPEED_BPS" "\${d_total:-0}" "\${d_used:-0}" "\${d_free:-0}" \\
      "\${TORRENT_PCT}" "\${TORRENT_STATE}" "\${TORRENT_SEEDS}" <<'PYEOF'
import json, os, sys, glob, time
W, phase, total, done_c, rel_c, fail_c, dl_b, spd, dtot, dused, dfree, tpct, tstate, tseeds = sys.argv[1:15]
done_ids = sorted(os.path.basename(p) for p in glob.glob(os.path.join(W, "state/done/*")) if os.path.isfile(p))
rel_ids = sorted(os.path.basename(p) for p in glob.glob(os.path.join(W, "state/relayed/*")) if os.path.isfile(p))
active = []
for p in sorted(glob.glob(os.path.join(W, "state/active/*"))):
    if os.path.isfile(p):
        try:
            active.append(open(p, "r", errors="replace").read().strip())
        except Exception:
            pass
failed = []
for p in sorted(glob.glob(os.path.join(W, "state/failed/*"))):
    if os.path.isfile(p):
        try:
            parts = open(p, "r", errors="replace").read().strip().split("\\t", 4)
            if len(parts) >= 4:
                failed.append({
                    "id": parts[0],
                    "name": parts[1],
                    "url": parts[2],
                    "reason": parts[3],
                    "attempts": int(parts[4]) if len(parts) > 4 and parts[4].isdigit() else 1,
                })
        except Exception:
            pass
is_folder = os.path.isfile(os.path.join(W, "is_folder"))
fcount = None
fc_path = os.path.join(W, "result_count.txt")
if os.path.isfile(fc_path):
    try:
        fcount = int(open(fc_path).read().strip())
    except Exception:
        pass
total_i, done_i, spd_i, dl_i = int(total), int(done_c), int(spd), int(dl_b)
eta = None
if total_i > 0 and done_i > 0 and done_i < total_i and spd_i > 0 and dl_i > 0:
    avg_vol = dl_i / max(done_i, 1)
    rem_bytes = avg_vol * (total_i - done_i)
    eta = int(rem_bytes / spd_i)
payload = {
    "phase": phase,
    "totalVolumes": total_i,
    "completedVolumes": done_i,
    "relayedVolumes": int(rel_c),
    "failedVolumes": int(fail_c),
    "downloadedBytes": dl_i,
    "speedBytesPerSec": spd_i,
    "etaSeconds": eta,
    "activeFiles": [a for a in active if a][:8],
    "diskTotalBytes": int(dtot) if dtot.isdigit() and int(dtot) > 0 else None,
    "diskUsedBytes": int(dused) if dused.isdigit() else None,
    "diskFreeBytes": int(dfree) if dfree.isdigit() else None,
    "torrentPct": float(tpct) if tpct else None,
    "torrentState": tstate or None,
    "torrentSeeds": int(tseeds) if tseeds.isdigit() else None,
    "doneIds": done_ids,
    "relayedIds": rel_ids,
    "failedDetails": failed[:200],
    "isFolderResult": is_folder,
    "resultFileCount": fcount,
    "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
}
tmp = os.path.join(W, "state/progress.json.tmp")
with open(tmp, "w") as fh:
    json.dump(payload, fh)
os.replace(tmp, os.path.join(W, "state/progress.json"))
PYEOF
  else
    printf '{"phase":"%s","totalVolumes":%s,"completedVolumes":%s,"relayedVolumes":%s,"failedVolumes":%s,"downloadedBytes":%s,"speedBytesPerSec":%s,"activeFiles":[],"doneIds":[],"relayedIds":[],"failedDetails":[],"isFolderResult":false,"updatedAt":"%s"}\n' \\
      "$phase" "$TOTAL_VOLUMES" "$done_cnt" "$relayed_cnt" "$fail_cnt" "$dl_bytes" "$SPEED_BPS" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \\
      > "$W/state/progress.json.tmp" && mv "$W/state/progress.json.tmp" "$W/state/progress.json"
  fi
}

fail() {
  log "ERROR: $*"
  write_progress "failed"
  rm -f "$W/state/worker.pid" 2>/dev/null || true
  echo failed > "$W/status"
  exit 1
}

checkpoint_exit() {
  log "CYCLE: Checkpoint pause requested — flushing active transfers safely."
  jobs -p | xargs -r kill -TERM 2>/dev/null || true
  wait 2>/dev/null || true
  rm -rf "$W/state/active"/* 2>/dev/null || true
  rm -f "$W/state/worker.pid" 2>/dev/null || true
  sync 2>/dev/null || true
  write_progress "paused"
  echo paused_checkpoint > "$W/status"
  log "CYCLE: Checkpoint saved cleanly. Ready for sandbox pause/resume."
  exit 0
}

trap 'touch "$W/state/pause_requested"' USR1

SUDO=""
if [ "$(id -u)" != "0" ]; then SUDO="sudo -n"; fi

apt_install() {
  log "apt: installing $*"
  $SUDO apt-get update -qq -o Acquire::Retries=3 >"$W/apt.log" 2>&1
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq -o Acquire::Retries=3 "$@" >>"$W/apt.log" 2>&1 || { tail -n 8 "$W/apt.log"; return 1; }
}

if [ "$SRC_TYPE" = "rar" ] && [ -f "$W/manifest.tsv" ]; then
  TOTAL_VOLUMES=$(grep -cvE '^[[:space:]]*$' "$W/manifest.tsv" 2>/dev/null || echo 0)
fi

if [ "\${RESUME:-0}" = "1" ]; then
  local_done=$(find "$W/state/done" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')
  local_rel=$(find "$W/state/relayed" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')
  log "RESUME: Continuing pipeline in $W ($local_done completed, $local_rel relayed, $(df -h "$W" | awk 'NR==2{print $4}') free disk)"
else
  log "Sandbox ready: $(uname -sm), workspace $W, $(df -h "$W" | awk 'NR==2{print $4}') free of $(df -h "$W" | awk 'NR==2{print $2}') disk"
fi
write_progress "tools"

case "$(uname -m)" in
  x86_64|amd64) A7=x64; RA=amd64 ;;
  aarch64|arm64) A7=arm64; RA=arm64 ;;
  *) fail "Unsupported CPU architecture: $(uname -m)" ;;
esac

# Simple helper for downloading toolchain binaries
dl_tool() { # url outfile
  curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 -sS \\
    -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" \\
    -o "$2" "$1"
}

# ---------------------------------------------------------------- 7-Zip (cached across resume)
SZ=""
install_7zip() {
  if [ -x "$W/bin/7z/7zz" ]; then SZ="$W/bin/7z/7zz"; return 0; fi
  local c
  for c in 7zz 7z; do
    if command -v "$c" >/dev/null 2>&1; then SZ="$(command -v "$c")"; log "7-Zip ready ($SZ)"; return 0; fi
  done
  log "Installing 7-Zip (official Linux build with RAR5 support)"
  local u
  for u in \\
    "https://www.7-zip.org/a/7z2501-linux-$A7.tar.xz" \\
    "https://github.com/ip7z/7zip/releases/download/25.01/7z2501-linux-$A7.tar.xz" \\
    "https://www.7-zip.org/a/7z2409-linux-$A7.tar.xz"; do
    if dl_tool "$u" "$W/7z.tar.xz" && mkdir -p "$W/bin/7z" && tar -xJf "$W/7z.tar.xz" -C "$W/bin/7z" && [ -x "$W/bin/7z/7zz" ]; then
      rm -f "$W/7z.tar.xz"
      SZ="$W/bin/7z/7zz"
      log "7-Zip installed ($SZ)"
      return 0
    fi
  done
  rm -f "$W/7z.tar.xz"
  log "Direct 7-Zip download failed, trying apt packages"
  apt_install 7zip || apt_install p7zip-full p7zip-rar || true
  for c in 7zz 7z 7za; do
    if command -v "$c" >/dev/null 2>&1; then SZ="$(command -v "$c")"; log "7-Zip installed ($SZ)"; return 0; fi
  done
  fail "Could not install 7-Zip"
}

# ---------------------------------------------------------------- rclone (for Cloud Relay)
RCLONE=""
install_rclone() {
  if [ -n "$RCLONE" ] && [ -x "$RCLONE" ]; then return 0; fi
  if [ -x "$W/bin/rclone" ]; then RCLONE="$W/bin/rclone"; return 0; fi
  if command -v rclone >/dev/null 2>&1; then RCLONE="$(command -v rclone)"; return 0; fi
  log "Installing rclone for Cloud Relay streaming"
  mkdir -p "$W/bin/rclone-dl"
  if dl_tool "https://downloads.rclone.org/rclone-current-linux-$RA.zip" "$W/rclone.zip"; then
    if [ -n "$SZ" ]; then
      "$SZ" x -y -bso0 -bsp0 "-o$W/bin/rclone-dl" "$W/rclone.zip" </dev/null
    elif command -v unzip >/dev/null 2>&1; then
      unzip -q -o "$W/rclone.zip" -d "$W/bin/rclone-dl"
    fi
    local bin
    bin=$(find "$W/bin/rclone-dl" -type f -name rclone | head -n1)
    rm -rf "$W/rclone.zip"
    if [ -n "$bin" ]; then
      cp "$bin" "$W/bin/rclone"
      chmod +x "$W/bin/rclone"
      rm -rf "$W/bin/rclone-dl"
      RCLONE="$W/bin/rclone"
      log "rclone installed ($RCLONE)"
      return 0
    fi
  fi
  rm -rf "$W/rclone.zip" "$W/bin/rclone-dl"
  curl -fsSL https://rclone.org/install.sh | $SUDO bash >/dev/null 2>&1 || true
  command -v rclone >/dev/null 2>&1 || fail "Could not install rclone for Cloud Relay"
  RCLONE="$(command -v rclone)"
  log "rclone installed ($RCLONE)"
}

install_7zip
if [ "$DELIVERY_MODE" = "relay" ]; then
  [ -n "$RELAY_TARGET" ] || fail "Cloud Relay mode requires a configured cloud destination."
  install_rclone
  log "RELAY: Enabled -> $RELAY_TARGET (flush watermark: \${RELAY_WATERMARK_MB} MB free)"
fi

# ---------------------------------------------------------------- Extract helper
extract_archive() { # archive outdir errlog
  local errlog="\${3:-$W/state/7z_err.log}"
  local args=(x -y -bso0 -bsp0 "-o$2")
  if [ -n "$ARCHIVE_PASSWORD" ]; then
    args+=("-p$ARCHIVE_PASSWORD")
  else
    args+=("-p-")
  fi
  "$SZ" "\${args[@]}" "$1" </dev/null 2>"$errlog"
  local rc=$?
  if [ $rc -le 1 ]; then
    return 0
  fi
  return $rc
}

# ---------------------------------------------------------------- Relay flush helper
relay_flush() { # force (0|1)
  local force="\${1:-0}"
  [ "$DELIVERY_MODE" = "relay" ] || return 0
  local fmb
  fmb=$(free_mb)
  if [ "$force" != "1" ] && [ "\${fmb:-99999}" -gt "$RELAY_WATERMARK_MB" ]; then
    return 0
  fi

  # Non-blocking check unless forced; wait if forced
  local lockdir="$W/state/relay.lock"
  if [ "$force" = "1" ]; then
    while ! mkdir "$lockdir" 2>/dev/null; do sleep 2; done
  else
    mkdir "$lockdir" 2>/dev/null || return 0
  fi

  local pending=() vid fname fpath
  for f in "$W/state/done"/*; do
    [ -f "$f" ] || continue
    vid=$(basename "$f")
    [ -f "$W/state/relayed/$vid" ] && continue
    fname=$(cat "$W/state/names/$vid" 2>/dev/null)
    [ -z "$fname" ] && continue
    fpath="$W/dl/$fname"
    [ -e "$fpath" ] || continue
    pending+=("$vid")
  done

  if [ "\${#pending[@]}" -eq 0 ]; then
    rmdir "$lockdir" 2>/dev/null || true
    return 0
  fi

  log "RELAY: Flushing \${#pending[@]} completed volume(s) to $RELAY_TARGET (free disk: \${fmb} MB)"
  write_progress "relay"
  local rflags=(--stats 15s --stats-one-line --stats-log-level NOTICE --log-level NOTICE --retries 4 --low-level-retries 10 --transfers 3)
  if [ "$RELAY_MODE" = "s3" ]; then
    rflags+=(--s3-no-check-bucket --s3-upload-concurrency 4 --s3-chunk-size 32M)
  elif [ "$RELAY_MODE" = "gdrive" ]; then
    rflags+=(--drive-chunk-size 64M --fast-list)
  fi

  local ok_cnt=0
  for vid in "\${pending[@]}"; do
    [ -f "$W/state/pause_requested" ] && break
    fname=$(cat "$W/state/names/$vid" 2>/dev/null)
    fpath="$W/dl/$fname"
    [ -e "$fpath" ] || continue

    # Folder item (e.g. from a shared Google Drive folder)
    if [ -d "$fpath" ]; then
      if "$RCLONE" move "$fpath" "$RELAY_TARGET" "\${rflags[@]}" --delete-empty-src-dirs 2>&1 | sed -u 's/^/  [relay] /'; then
        rm -rf "$fpath"
        touch "$W/state/relayed/$vid"
        ok_cnt=$((ok_cnt + 1))
        log "RELAY: Offloaded folder $fname -> cleared local disk (now $(free_mb) MB free)"
      else
        log "RELAY: WARNING — upload failed for folder $fname, keeping local copy for retry"
      fi
      continue
    fi

    # Optionally extract standalone archives before relaying
    if [ "$RELAY_EXTRACT_SINGLE" = "1" ] && echo "$fname" | grep -qiE '[.](rar|7z)$' && ! echo "$fname" | grep -qiE '([.]part[0-9]+[.]rar|[.][r-z][0-9]{2,3}|[.]7z[.][0-9]{3}|[.]zip[.][0-9]{3}|[.][0-9]{3})$'; then
      local tmpext="$W/out/rel_$vid"
      mkdir -p "$tmpext"
      if extract_archive "$fpath" "$tmpext" "$W/state/7z_rel_$vid.err"; then
        if "$RCLONE" move "$tmpext" "$RELAY_TARGET" "\${rflags[@]}" --delete-empty-src-dirs 2>&1 | sed -u 's/^/  [relay] /'; then
          rm -f "$fpath"
          rm -rf "$tmpext"
          touch "$W/state/relayed/$vid"
          ok_cnt=$((ok_cnt + 1))
          continue
        fi
      fi
      rm -rf "$tmpext"
    fi

    local target_file
    if [[ "$RELAY_TARGET" == *: ]]; then
      target_file="\${RELAY_TARGET}\${fname}"
    else
      target_file="\${RELAY_TARGET}/\${fname}"
    fi
    if "$RCLONE" copyto "$fpath" "$target_file" "\${rflags[@]}" 2>&1 | sed -u 's/^/  [relay] /'; then
      rm -f "$fpath"
      touch "$W/state/relayed/$vid"
      ok_cnt=$((ok_cnt + 1))
      log "RELAY: Offloaded $fname -> cleared local disk (now $(free_mb) MB free)"
    else
      log "RELAY: WARNING — upload failed for $fname, keeping local copy for retry"
    fi
  done

  rmdir "$lockdir" 2>/dev/null || true
  log "RELAY: Batch complete ($ok_cnt/\${#pending[@]} uploaded, $(free_mb) MB free)"
  write_progress "download"
  return 0
}

# ---------------------------------------------------------------- Google Drive helpers
GDOWN=""
install_gdown() {
  if [ -n "$GDOWN" ] && [ -x "$GDOWN" ]; then return 0; fi
  for c in "$HOME/.local/bin/gdown" "$(command -v gdown 2>/dev/null)"; do
    if [ -n "$c" ] && [ -x "$c" ]; then GDOWN="$c"; return 0; fi
  done
  local lockdir="$W/state/gdown_install.lock"
  while ! mkdir "$lockdir" 2>/dev/null; do sleep 1; done
  for c in "$HOME/.local/bin/gdown" "$(command -v gdown 2>/dev/null)"; do
    if [ -n "$c" ] && [ -x "$c" ]; then GDOWN="$c"; rmdir "$lockdir" 2>/dev/null || true; return 0; fi
  done
  log "Installing gdown for Google Drive direct transfer"
  if command -v python3 >/dev/null 2>&1; then
    python3 -m pip install --user -q --break-system-packages gdown >/dev/null 2>&1 \\
      || python3 -m pip install --user -q gdown >/dev/null 2>&1 \\
      || true
  fi
  for c in "$HOME/.local/bin/gdown" "$(command -v gdown 2>/dev/null)"; do
    if [ -n "$c" ] && [ -x "$c" ]; then
      GDOWN="$c"
      log "gdown ready ($GDOWN)"
      rmdir "$lockdir" 2>/dev/null || true
      return 0
    fi
  done
  rmdir "$lockdir" 2>/dev/null || true
  return 1
}

parse_gdrive_url() { # url -> stdout "file\t<id>\t<rkey>" or "folder\t<id>\t<rkey>" or empty
  if ! command -v python3 >/dev/null 2>&1; then return 0; fi
  python3 - "$1" <<'PYEOF'
import re, sys
from urllib.parse import urlparse, parse_qs
raw = sys.argv[1].strip()
try:
    u = urlparse(raw)
except Exception:
    sys.exit(0)
host = (u.hostname or "").lower()
if host not in ("drive.google.com", "drive.usercontent.google.com", "docs.google.com"):
    sys.exit(0)
qs = parse_qs(u.query)
rkey = (qs.get("resourcekey") or [""])[0].strip()
path = u.path or ""
if host == "drive.google.com":
    m = re.search(r"/drive(?:/u/\\d+)?(?:/mobile)?/folders/([A-Za-z0-9_-]{10,120})", path, re.I)
    if m:
        print(f"folder\\t{m.group(1)}\\t{rkey}")
        sys.exit(0)
    if re.match(r"^/(?:embeddedfolderview|folderview)$", path, re.I):
        fid = (qs.get("id") or [""])[0].strip()
        if re.match(r"^[A-Za-z0-9_-]{10,120}$", fid):
            print(f"folder\\t{fid}\\t{rkey}")
            sys.exit(0)
    m = re.search(r"/file(?:/u/\\d+)?/d/([A-Za-z0-9_-]{10,120})", path, re.I)
    if m:
        print(f"file\\t{m.group(1)}\\t{rkey}")
        sys.exit(0)
if host == "drive.usercontent.google.com" or re.match(r"^/(?:u/\\d+/)?(?:uc|open|download)$", path, re.I):
    fid = (qs.get("id") or [""])[0].strip()
    if re.match(r"^[A-Za-z0-9_-]{10,120}$", fid):
        print(f"file\\t{fid}\\t{rkey}")
        sys.exit(0)
PYEOF
}

extract_cd_filename() { # hdr_dump -> clean filename
  local hf="$1"
  [ -f "$hf" ] || return 0
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$hf" <<'PYEOF'
import os, re, sys
from urllib.parse import unquote
raw = open(sys.argv[1], "r", errors="replace").read()
cds = re.findall(r"(?im)^content-disposition\\s*:\\s*(.+)$", raw)
if not cds:
    sys.exit(0)
hdr = cds[-1].strip()
name = ""
m_star = re.search(r"filename\\*\\s*=\\s*(?:UTF-8''|utf-8'')?\\"?([^\\";\\r\\n]+)", hdr, re.I)
if m_star:
    name = unquote(m_star.group(1).strip().strip('"'))
else:
    m_plain = re.search(r"filename\\s*=\\s*\\"([^\\"]+)\\"", hdr, re.I) or re.search(r"filename\\s*=\\s*([^;\\r\\n]+)", hdr, re.I)
    if m_plain:
        name = m_plain.group(1).strip().strip('"')
name = os.path.basename(name.replace("\\\\", "/")).strip()
name = re.sub(r"[\\r\\n\\t\\x00/]", "_", name)
name = re.sub(r"[^A-Za-z0-9._ -]+", "_", name).replace(" ", "_")
name = re.sub(r"_+", "_", name).lstrip("._-")[:180]
if name:
    print(name)
PYEOF
  else
    grep -i '^content-disposition:' "$hf" 2>/dev/null | tail -n1 | sed -nE 's/.*filename\\*?=(UTF-8'\'''\'')?"?([^";\\r\\n]+)"?.*/\\2/ip' | xargs -r basename | tr -cd 'A-Za-z0-9._-'
  fi
}

parse_gdrive_confirm_html() { # html_file -> prints "ERROR:<msg>" OR "URL:<url>" OR ""
  command -v python3 >/dev/null 2>&1 || return 0
  python3 - "$1" <<'PYEOF'
import html, re, sys
from urllib.parse import urlencode
data = open(sys.argv[1], "r", errors="replace").read(262144)
low = data.lower()
if "too many users have viewed or downloaded" in low or "quota exceeded" in low:
    print("ERROR:Google Drive download quota exceeded for this file. Connect a Google Drive OAuth token or copy the file to your own Drive.")
    sys.exit(0)
if "accounts.google.com/v3/signin" in low or "servicelogin" in low or "you need access" in low or "request access" in low:
    print("ERROR:Google Drive file is private. Set sharing to 'Anyone with the link' or provide a Google Drive OAuth token.")
    sys.exit(0)
if "sorry, the file you have requested does not exist" in low or "page not found" in low:
    print("ERROR:Google Drive file does not exist or was deleted (404).")
    sys.exit(0)
fm = re.search(r'<form[^>]*id=["\\']download-form["\\'][^>]*action=["\\']([^"\\']+)["\\'][^>]*>(.*?)</form>', data, re.I | re.S)
if not fm:
    fm = re.search(r'<form[^>]*action=["\\'](https://drive\\.usercontent\\.google\\.com/download[^"\\']*)["\\'][^>]*>(.*?)</form>', data, re.I | re.S)
if fm:
    action = html.unescape(fm.group(1))
    body = fm.group(2)
    params = []
    for im in re.finditer(r'<input[^>]+type=["\\']hidden["\\'][^>]*>', body, re.I):
        tag = im.group(0)
        nm = re.search(r'name=["\\']([^"\\']+)["\\']', tag, re.I)
        vm = re.search(r'value=["\\']([^"\\']*)["\\']', tag, re.I)
        if nm:
            params.append((html.unescape(nm.group(1)), html.unescape(vm.group(1) if vm else "")))
    sep = "&" if "?" in action else "?"
    print("URL:" + (action + sep + urlencode(params) if params else action))
    sys.exit(0)
PYEOF
}

unique_dl_name() { # preferred_name
  local base="$1"
  if [ ! -e "$W/dl/$base" ]; then
    echo "$base"
    return 0
  fi
  local stem ext n=2
  if [[ "$base" == *.* ]]; then
    stem="\${base%.*}"
    ext=".\${base##*.}"
  else
    stem="$base"
    ext=""
  fi
  while [ -e "$W/dl/\${stem}_\${n}\${ext}" ]; do n=$((n + 1)); done
  echo "\${stem}_\${n}\${ext}"
}

download_gdrive_file() { # vid name url gid rkey
  local vid="$1" name="$2" url="$3" gid="$4" rkey="$5"
  local cookie="$W/state/gd_cookie_$vid.txt"
  local hdr_dump="$W/state/hdr_$vid.txt"
  local err_dump="$W/state/err_$vid.txt"
  local part_path="$W/dl/\${vid}_gdrive.part"
  local resolved_name="$name"
  local rk_qs=""
  [ -n "$rkey" ] && rk_qs="&resourcekey=$rkey"

  log "GDRIVE [$vid] Fetching file ID $gid directly..."

  # Path 1: Authenticated Google Drive REST API v3 when user supplied an OAuth access token
  if [ -n "\${GDRIVE_ACCESS_TOKEN:-}" ]; then
    local meta_json api_name
    meta_json=$(curl -sfL --connect-timeout 20 \\
      -H "Authorization: Bearer $GDRIVE_ACCESS_TOKEN" \\
      "https://www.googleapis.com/drive/v3/files/\${gid}?fields=name,size,mimeType&supportsAllDrives=true" 2>/dev/null || true)
    if [ -n "$meta_json" ] && command -v python3 >/dev/null 2>&1; then
      api_name=$(python3 -c 'import json,os,re,sys; d=json.loads(sys.argv[1]); n=os.path.basename(d.get("name","")); n=re.sub(r"[^A-Za-z0-9._-]+","_",n).lstrip("._-")[:180]; print(n)' "$meta_json" 2>/dev/null || true)
      [ -n "$api_name" ] && resolved_name="$api_name"
    fi
    local api_code
    api_code=$(curl -L -sS -f -C - --connect-timeout 25 --speed-limit 1024 --speed-time 90 \\
      -H "Authorization: Bearer $GDRIVE_ACCESS_TOKEN" \\
      -D "$hdr_dump" -o "$part_path" -w "%{http_code}" \\
      "https://www.googleapis.com/drive/v3/files/\${gid}?alt=media&supportsAllDrives=true&acknowledgeAbuse=true" 2>"$err_dump")
    if [ "$?" -eq 0 ] && [ -s "$part_path" ]; then
      local final_n
      final_n=$(unique_dl_name "$resolved_name")
      mv -f "$part_path" "$W/dl/$final_n"
      local fsz
      fsz=$(stat -c %s "$W/dl/$final_n" 2>/dev/null || echo 0)
      echo "$final_n" > "$W/state/names/$vid"
      echo "$fsz" > "$W/state/sizes/$vid"
      touch "$W/state/done/$vid"
      rm -f "$cookie" "$hdr_dump" "$err_dump" "$W/state/active/$vid"
      local done_now
      done_now=$(find "$W/state/done" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')
      log "OK [$done_now/$TOTAL_VOLUMES] Saved $final_n via Drive API ($(human "$W/dl/$final_n"))"
      return 0
    fi
    log "GDRIVE [$vid] Authenticated API attempt returned HTTP \${api_code:-000}; trying public direct endpoint..."
    rm -f "$part_path"
  fi

  # Path 2: Direct drive.usercontent.google.com download (handles large-file confirm=t)
  local dl_url="https://drive.usercontent.google.com/download?id=\${gid}&export=download&confirm=t\${rk_qs}"
  local attempt=1 last_err="Google Drive download failed" backoff=5
  while [ "$attempt" -le "$MAX_RETRIES" ]; do
    [ -f "$W/state/pause_requested" ] && { rm -f "$W/state/active/$vid" "$cookie" "$hdr_dump" "$err_dump"; return 0; }
    local http_code rc
    http_code=$(curl -L -sS -f -C - --connect-timeout 25 --speed-limit 1024 --speed-time 90 \\
      -c "$cookie" -b "$cookie" -D "$hdr_dump" \\
      -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" \\
      -o "$part_path" -w "%{http_code}" "$dl_url" 2>"$err_dump")
    rc=$?
    if [ "$rc" -eq 33 ] || [ "$http_code" = "416" ]; then
      rm -f "$part_path"
      http_code=$(curl -L -sS -f --connect-timeout 25 --speed-limit 1024 --speed-time 90 \\
        -c "$cookie" -b "$cookie" -D "$hdr_dump" \\
        -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" \\
        -o "$part_path" -w "%{http_code}" "$dl_url" 2>"$err_dump")
      rc=$?
    fi

    if [ "$rc" -eq 0 ] && [ -s "$part_path" ]; then
      local head_txt
      head_txt=$(head -c 512 "$part_path" 2>/dev/null | tr '\\0' ' ')
      if echo "$head_txt" | grep -qiE '^[[:space:]]*(<!doctype[[:space:]]+html|<html\\b)'; then
        local parsed_html
        parsed_html=$(parse_gdrive_confirm_html "$part_path")
        rm -f "$part_path"
        if [[ "$parsed_html" == ERROR:* ]]; then
          last_err="\${parsed_html#ERROR:}"
          log "WARN [$vid] $last_err"
          break
        elif [[ "$parsed_html" == URL:* ]]; then
          dl_url="\${parsed_html#URL:}"
          log "GDRIVE [$vid] Bypassing virus-scan confirmation form..."
          http_code=$(curl -L -sS -f --connect-timeout 25 --speed-limit 1024 --speed-time 90 \\
            -c "$cookie" -b "$cookie" -D "$hdr_dump" \\
            -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" \\
            -o "$part_path" -w "%{http_code}" "$dl_url" 2>"$err_dump")
          rc=$?
        fi
      fi
    fi

    if [ "$rc" -eq 0 ] && [ -s "$part_path" ]; then
      local cd_name
      cd_name=$(extract_cd_filename "$hdr_dump")
      if [ -n "$cd_name" ]; then resolved_name="$cd_name"; fi
      local vmsg
      if vmsg=$(validate_downloaded_file "$part_path" "$resolved_name"); then
        local final_n
        final_n=$(unique_dl_name "$resolved_name")
        mv -f "$part_path" "$W/dl/$final_n"
        local fsz
        fsz=$(stat -c %s "$W/dl/$final_n" 2>/dev/null || echo 0)
        echo "$final_n" > "$W/state/names/$vid"
        echo "$fsz" > "$W/state/sizes/$vid"
        touch "$W/state/done/$vid"
        rm -f "$cookie" "$hdr_dump" "$err_dump" "$W/state/active/$vid"
        local done_now
        done_now=$(find "$W/state/done" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')
        log "OK [$done_now/$TOTAL_VOLUMES] Saved $final_n from Google Drive ($(human "$W/dl/$final_n"))"
        return 0
      else
        last_err="$vmsg"
        rm -f "$part_path"
        break
      fi
    else
      local cerr
      cerr=$(tail -n1 "$err_dump" 2>/dev/null | tr '\\t\\r\\n' ' ' | cut -c1-140)
      last_err="Google Drive HTTP \${http_code:-000} (curl $rc)\${cerr:+: $cerr}"
      log "WARN [$vid] $last_err (attempt $attempt/$MAX_RETRIES)"
    fi
    attempt=$((attempt + 1))
    sleep "$backoff"
    backoff=$((backoff * 2))
    [ "$backoff" -gt 45 ] && backoff=45
  done

  # Path 3: Fallback to gdown if Google Drive returned an unrecognized confirmation wall
  if [[ "$last_err" != *"quota exceeded"* ]] && [[ "$last_err" != *"is private"* ]] && [[ "$last_err" != *"does not exist"* ]]; then
    if install_gdown; then
      local gdir="$W/dl/_gd_$vid"
      mkdir -p "$gdir"
      log "GDRIVE [$vid] Retrying with gdown fallback..."
      if (cd "$gdir" && "$GDOWN" --fuzzy --continue --id "$gid" >/dev/null 2>"$err_dump"); then
        local gf
        gf=$(find "$gdir" -maxdepth 1 -type f | head -n1)
        if [ -n "$gf" ] && [ -s "$gf" ]; then
          local gbase final_n fsz
          gbase=$(basename "$gf" | tr ' ' '_' | tr -cd 'A-Za-z0-9._-')
          [ -z "$gbase" ] && gbase="$resolved_name"
          final_n=$(unique_dl_name "$gbase")
          mv -f "$gf" "$W/dl/$final_n"
          rm -rf "$gdir"
          fsz=$(stat -c %s "$W/dl/$final_n" 2>/dev/null || echo 0)
          echo "$final_n" > "$W/state/names/$vid"
          echo "$fsz" > "$W/state/sizes/$vid"
          touch "$W/state/done/$vid"
          rm -f "$cookie" "$hdr_dump" "$err_dump" "$W/state/active/$vid"
          local done_now
          done_now=$(find "$W/state/done" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')
          log "OK [$done_now/$TOTAL_VOLUMES] Saved $final_n via gdown ($(human "$W/dl/$final_n"))"
          return 0
        fi
      else
        local gerr
        gerr=$(tail -n 2 "$err_dump" 2>/dev/null | tr '\\t\\r\\n' ' ' | cut -c1-160)
        [ -n "$gerr" ] && last_err="gdown: $gerr"
      fi
      rm -rf "$gdir"
    fi
  fi

  rm -f "$W/state/active/$vid" "$cookie" "$hdr_dump" "$err_dump" "$part_path"
  printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$vid" "$name" "$url" "$last_err" "$attempt" > "$W/state/failed/$vid"
  log "FAIL [$vid] $name: $last_err"
  return 1
}

download_gdrive_folder() { # vid name url fid rkey
  local vid="$1" name="$2" url="$3" fid="$4" rkey="$5"
  local fdir="$W/dl/_gdf_$vid"
  mkdir -p "$fdir"
  log "GDRIVE [$vid] Fetching shared folder $fid directly..."
  local ok=0 last_err="Could not download Google Drive folder"

  if [ -n "\${GDRIVE_ACCESS_TOKEN:-}" ]; then
    install_rclone
    local tconf="$W/secrets/gd_src_$vid.conf"
    cat > "$tconf" <<EOF
[gdsrc]
type = drive
scope = drive.readonly
root_folder_id = $fid
token = {"access_token":"$GDRIVE_ACCESS_TOKEN","token_type":"Bearer","expiry":"2099-01-01T00:00:00Z"}
EOF
    chmod 600 "$tconf"
    if "$RCLONE" copy --config "$tconf" gdsrc: "$fdir" --transfers 4 --stats 15s --stats-one-line --stats-log-level NOTICE 2>&1 | sed -u 's/^/  [gdrive] /'; then
      ok=1
    fi
    rm -f "$tconf"
  fi

  if [ "$ok" -ne 1 ] && install_gdown; then
    local gerrf="$W/state/gerr_$vid.txt"
    if "$GDOWN" --folder --remaining-ok --continue "https://drive.google.com/drive/folders/$fid" -O "$fdir" 2>&1 | tee "$gerrf" | sed -u 's/^/  [gdown] /'; then
      ok=1
    else
      local cnt
      cnt=$(find "$fdir" -type f 2>/dev/null | wc -l | tr -d ' ')
      [ "$cnt" -gt 0 ] && ok=1
      last_err=$(tail -n 3 "$gerrf" 2>/dev/null | tr '\\t\\r\\n' ' ' | cut -c1-180)
    fi
    rm -f "$gerrf"
  fi

  local fcnt
  fcnt=$(find "$fdir" -type f 2>/dev/null | wc -l | tr -d ' ')
  if [ "$ok" -eq 1 ] && [ "$fcnt" -gt 0 ]; then
    local fsz
    fsz=$(du -sb "$fdir" 2>/dev/null | awk '{print $1+0}')
    # If sandbox mode contains archive volumes inside the folder, flatten them into $W/dl so 7-Zip extracts sets together
    if [ "$DELIVERY_MODE" != "relay" ]; then
      local has_arch
      has_arch=$(find "$fdir" -type f \\( -iname '*.rar' -o -iname '*.r00' -o -iname '*.7z' -o -iname '*.7z.001' -o -iname '*.zip.001' \\) | head -n1)
      if [ -n "$has_arch" ]; then
        while IFS= read -r af; do
          local ab target_n
          ab=$(basename "$af" | tr ' ' '_')
          target_n=$(unique_dl_name "$ab")
          mv -f "$af" "$W/dl/$target_n"
        done < <(find "$fdir" -type f)
        rm -rf "$fdir"
        echo "" > "$W/state/names/$vid"
      else
        echo "_gdf_$vid" > "$W/state/names/$vid"
      fi
    else
      echo "_gdf_$vid" > "$W/state/names/$vid"
    fi
    echo "$fsz" > "$W/state/sizes/$vid"
    touch "$W/state/done/$vid"
    rm -f "$W/state/active/$vid"
    log "OK [$vid] Downloaded Google Drive folder ($fcnt file(s), $(awk -v b="$fsz" 'BEGIN{printf "%.1f MB", b/1048576}'))"
    return 0
  fi

  rm -rf "$fdir" "$W/state/active/$vid"
  printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$vid" "$name" "$url" "\${last_err:-Empty or private Google Drive folder}" "1" > "$W/state/failed/$vid"
  log "FAIL [$vid] Google Drive folder $fid: $last_err"
  return 1
}

# ---------------------------------------------------------------- Build curl auth headers
validate_downloaded_file() { # filepath displayname is_first_check
  local fp="$1" name="$2"
  if [ ! -f "$fp" ]; then echo "file missing after download"; return 1; fi
  local sz
  sz=$(stat -c %s "$fp" 2>/dev/null || echo 0)
  if [ "$sz" -eq 0 ]; then echo "empty response (0 bytes)"; return 1; fi

  # Check first 512 bytes for HTML login/error/captcha pages
  local head_txt
  head_txt=$(head -c 512 "$fp" 2>/dev/null | tr '\\0' ' ')
  if echo "$head_txt" | grep -qiE '^[[:space:]]*(<!doctype[[:space:]]+html|<html\\b|<head\\b|<title>.*(403|404|error|cloudflare|login|captcha))'; then
    echo "received an HTML webpage instead of an archive (expired link, login, or anti-bot page)"
    return 1
  fi
  if [ "$sz" -lt 4096 ] && echo "$head_txt" | grep -qiE '^[[:space:]]*\\{[[:space:]]*"(error|message|code|status)"'; then
    echo "received a small JSON error response instead of an archive"
    return 1
  fi

  # For first RAR volume, check RAR magic signature (Rar!) when file ends in .rar (and isn't part2+)
  if echo "$name" | grep -qiE '[.]rar$' && ! echo "$name" | grep -qiE '[.]part0*([2-9]|[1-9][0-9]+)[.]rar$'; then
    local magic
    magic=$(head -c 4 "$fp" 2>/dev/null | od -An -tx1 | tr -d ' \\n')
    # Accept RAR (52617221), old RAR (52457e5e), 7z (377abcaf), ZIP (504b0304), GZIP (1f8b), XZ (fd377a58)
    case "$magic" in
      52617221|52457e5e|377abcaf|504b0304|1f8b*|fd377a58) ;;
      *)
        if [ "$sz" -lt 65536 ]; then
          echo "file header (0x$magic) is not a valid RAR/7z/ZIP archive"
          return 1
        fi
        log "  NOTE: $name has non-standard header (0x$magic, $sz bytes) — keeping for 7-Zip check" >&2
        ;;
    esac
  fi
  return 0
}

download_one_volume() { # vid name url
  local vid="$1" name="$2" url="$3"
  [ -f "$W/state/done/$vid" ] && return 0
  [ -f "$W/state/relayed/$vid" ] && return 0
  [ -f "$W/state/pause_requested" ] && return 0

  rm -f "$W/state/failed/$vid"
  echo "$name" > "$W/state/active/$vid"

  # Handle Google Drive direct file & shared folder URLs natively (bypasses virus-scan confirm HTML!)
  local gd_info
  gd_info=$(parse_gdrive_url "$url")
  if [ -n "$gd_info" ]; then
    local gd_kind gd_id gd_rkey
    IFS=$'\\t' read -r gd_kind gd_id gd_rkey <<< "$gd_info"
    if [ "$gd_kind" = "folder" ]; then
      download_gdrive_folder "$vid" "$name" "$url" "$gd_id" "$gd_rkey"
      return $?
    elif [ "$gd_kind" = "file" ]; then
      download_gdrive_file "$vid" "$name" "$url" "$gd_id" "$gd_rkey"
      return $?
    fi
  fi

  local final_name="$name"
  local part_path="$W/dl/$name.part"
  local hdr_dump="$W/state/hdr_$vid.txt"
  local err_dump="$W/state/err_$vid.txt"
  local attempt=1
  local last_err="download failed"
  local backoff=5

  while [ "$attempt" -le "$MAX_RETRIES" ]; do
    if [ -f "$W/state/pause_requested" ]; then
      rm -f "$W/state/active/$vid" "$hdr_dump" "$err_dump"
      return 0
    fi

    # Wait briefly if disk is getting tight in relay mode
    if [ "$DELIVERY_MODE" = "relay" ]; then
      local fmb
      fmb=$(free_mb)
      if [ "\${fmb:-99999}" -lt "$RELAY_WATERMARK_MB" ]; then
        relay_flush 0
      fi
    fi

    local args=(
      -L -sS -f
      -C -
      --connect-timeout 25
      --speed-limit 1024
      --speed-time 90
      --retry 2
      --retry-delay 3
      --retry-connrefused
      -D "$hdr_dump"
      -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
      -o "$part_path"
      -w "%{http_code}"
    )
    if [ -n "$PAGE_URL" ]; then args+=(-e "$PAGE_URL"); fi
    if [ -f "$W/secrets/headers.txt" ]; then
      while IFS= read -r hline; do
        [ -n "$hline" ] && args+=(-H "$hline")
      done < "$W/secrets/headers.txt"
    fi

    local http_code rc
    http_code=$(curl "\${args[@]}" "$url" 2>"$err_dump")
    rc=$?

    # curl exit 33 = server does not support Range resume; restart clean from byte 0
    if [ "$rc" -eq 33 ] || [ "$http_code" = "416" ]; then
      rm -f "$part_path"
      args=(
        -L -sS -f
        --connect-timeout 25
        --speed-limit 1024
        --speed-time 90
        -D "$hdr_dump"
        -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        -o "$part_path"
        -w "%{http_code}"
      )
      if [ -n "$PAGE_URL" ]; then args+=(-e "$PAGE_URL"); fi
      if [ -f "$W/secrets/headers.txt" ]; then
        while IFS= read -r hline; do
          [ -n "$hline" ] && args+=(-H "$hline")
        done < "$W/secrets/headers.txt"
      fi
      http_code=$(curl "\${args[@]}" "$url" 2>"$err_dump")
      rc=$?
    fi

    if [ -f "$W/state/pause_requested" ]; then
      rm -f "$W/state/active/$vid" "$hdr_dump" "$err_dump"
      return 0
    fi

    if [ "$rc" -eq 0 ] && [ -f "$part_path" ]; then
      # If URL was opaque (didn't have explicit part number), inspect Content-Disposition
      if ! echo "$name" | grep -qiE '([.]part[0-9]+[.]rar|[.][r-z][0-9]{2,3}|[.]7z[.][0-9]{3}|[.]zip[.][0-9]{3})$'; then
        local cd_name
        cd_name=$(extract_cd_filename "$hdr_dump")
        if [ -n "$cd_name" ] && [ ! -e "$W/dl/$cd_name" ]; then
          final_name="$cd_name"
        fi
      fi

      local vmsg
      if vmsg=$(validate_downloaded_file "$part_path" "$final_name"); then
        mv -f "$part_path" "$W/dl/$final_name"
        local fsz
        fsz=$(stat -c %s "$W/dl/$final_name" 2>/dev/null || echo 0)
        echo "$final_name" > "$W/state/names/$vid"
        echo "$fsz" > "$W/state/sizes/$vid"
        touch "$W/state/done/$vid"
        rm -f "$W/state/active/$vid" "$hdr_dump" "$err_dump"
        local done_now
        done_now=$(find "$W/state/done" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')
        log "OK [$done_now/$TOTAL_VOLUMES] Saved $final_name ($(human "$W/dl/$final_name"))"
        return 0
      else
        last_err="$vmsg"
        rm -f "$part_path"
        log "WARN [$vid] $name: $last_err (attempt $attempt/$MAX_RETRIES)"
        # Don't burn all 5 retries on clear HTML login/404 page
        if [ "$attempt" -ge 2 ]; then break; fi
      fi
    else
      local cerr
      cerr=$(tail -n1 "$err_dump" 2>/dev/null | tr '\\t\\r\\n' ' ' | cut -c1-160)
      last_err="HTTP \${http_code:-000} / curl exit $rc\${cerr:+: $cerr}"
      # Fast-fail 404/410 expired links after 2 tries
      if [ "$http_code" = "404" ] || [ "$http_code" = "410" ] || [ "$http_code" = "401" ]; then
        log "WARN [$vid] $name failed ($last_err) — attempt $attempt/2"
        if [ "$attempt" -ge 2 ]; then break; fi
      else
        log "WARN [$vid] $name failed ($last_err) — retrying in \${backoff}s (attempt $attempt/$MAX_RETRIES)"
      fi
    fi

    attempt=$((attempt + 1))
    sleep "$backoff"
    backoff=$((backoff * 2))
    [ "$backoff" -gt 60 ] && backoff=60
  done

  rm -f "$W/state/active/$vid" "$hdr_dump" "$err_dump"
  printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$vid" "$name" "$url" "$last_err" "$attempt" > "$W/state/failed/$vid"
  log "FAIL [$vid] $name: $last_err"
  return 1
}

# ---------------------------------------------------------------- RAR / Archive flow
handle_rar() {
  [ -f "$W/manifest.tsv" ] || fail "Missing manifest.tsv inside sandbox"
  [ "$TOTAL_VOLUMES" -gt 0 ] || fail "No archive links were provided in manifest"

  log "Starting archive download: $TOTAL_VOLUMES volume(s), concurrency=$CONCURRENCY, retries=$MAX_RETRIES, mode=$DELIVERY_MODE"
  write_progress "download"

  # Background progress ticker so UI gets smooth telemetry every 4s
  (
    while [ ! -f "$W/state/dl_loop_done" ] && [ ! -f "$W/state/pause_requested" ]; do
      sleep 1
      [ -f "$W/state/dl_loop_done" ] || [ -f "$W/state/pause_requested" ] && break
      sleep 1
      [ -f "$W/state/dl_loop_done" ] || [ -f "$W/state/pause_requested" ] && break
      sleep 1
      [ -f "$W/state/dl_loop_done" ] || [ -f "$W/state/pause_requested" ] && break
      sleep 1
      [ -f "$W/state/dl_loop_done" ] && break
      write_progress "download"
    done
  ) >/dev/null 2>&1 &
  local ticker_pid=$!

  rm -f "$W/state/dl_loop_done"
  local running_pids=()
  local vid name url

  while IFS=$'\\t' read -r vid name url; do
    [ -z "$vid" ] && continue
    [ -z "$url" ] && continue
    [ -f "$W/state/done/$vid" ] && continue
    [ -f "$W/state/relayed/$vid" ] && continue

    if [ -f "$W/state/pause_requested" ]; then
      touch "$W/state/dl_loop_done"
      kill "$ticker_pid" 2>/dev/null || true
      checkpoint_exit
    fi

    # Wait until a slot opens in the concurrency pool
    while [ "\${#running_pids[@]}" -ge "$CONCURRENCY" ]; do
      local next_pids=() pid
      for pid in "\${running_pids[@]}"; do
        if kill -0 "$pid" 2>/dev/null; then
          next_pids+=("$pid")
        fi
      done
      running_pids=("\${next_pids[@]}")
      if [ "\${#running_pids[@]}" -ge "$CONCURRENCY" ]; then
        sleep 0.6
        if [ -f "$W/state/pause_requested" ]; then
          touch "$W/state/dl_loop_done"
          kill "$ticker_pid" 2>/dev/null || true
          checkpoint_exit
        fi
      fi
    done

    # Check disk headroom in sandbox (non-relay) mode to warn early
    local fmb
    fmb=$(free_mb)
    if [ "$DELIVERY_MODE" = "relay" ] && [ "\${fmb:-99999}" -lt "$RELAY_WATERMARK_MB" ]; then
      relay_flush 0
    elif [ "$DELIVERY_MODE" != "relay" ] && [ "\${fmb:-99999}" -lt 256 ]; then
      log "ERROR: Sandbox disk nearly full (\${fmb} MB left). Enable Cloud Relay mode for archives exceeding sandbox disk size."
      touch "$W/state/dl_loop_done"
      kill "$ticker_pid" 2>/dev/null || true
      wait 2>/dev/null || true
      fail "Out of sandbox disk space (\${fmb} MB remaining). Enable Cloud Relay mode (S3/R2/rclone) or mount an E2B Volume for huge archives."
    fi

    download_one_volume "$vid" "$name" "$url" &
    running_pids+=($!)
  done < "$W/manifest.tsv"

  # Wait for remaining active downloads
  local pid
  for pid in "\${running_pids[@]}"; do
    wait "$pid" 2>/dev/null || true
  done

  touch "$W/state/dl_loop_done"
  kill "$ticker_pid" 2>/dev/null || true

  if [ -f "$W/state/pause_requested" ]; then
    checkpoint_exit
  fi

  # Final relay flush if enabled
  if [ "$DELIVERY_MODE" = "relay" ]; then
    relay_flush 1
  fi

  write_progress "download"

  local fail_cnt done_cnt relayed_cnt
  fail_cnt=$(find "$W/state/failed" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')
  done_cnt=$(find "$W/state/done" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')
  relayed_cnt=$(find "$W/state/relayed" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' ')

  if [ "$fail_cnt" -gt 0 ]; then
    log "WARNING: $fail_cnt of $TOTAL_VOLUMES volume(s) failed ($done_cnt saved safely in sandbox)."
    log "Keeping sandbox checkpoint alive so you can retry failed parts or update expired URLs without re-downloading $done_cnt completed parts."
    write_progress "failed"
    rm -f "$W/state/worker.pid" 2>/dev/null || true
    echo partial_failed > "$W/status"
    exit 2
  fi

  # If Cloud Relay handled everything, we're done!
  if [ "$DELIVERY_MODE" = "relay" ]; then
    if [ "$relayed_cnt" -lt "$TOTAL_VOLUMES" ]; then
      fail "Cloud Relay finished with $relayed_cnt/$TOTAL_VOLUMES volumes uploaded. Retry to push the remaining local volumes."
    fi
    log "RELAY: All $relayed_cnt/$TOTAL_VOLUMES volumes delivered directly to $RELAY_TARGET"
    echo "$RELAY_TARGET" > "$W/result.txt"
    echo "$relayed_cnt" > "$W/result_count.txt"
    scrub_secrets
    rm -f "$W/state/worker.pid" 2>/dev/null || true
    write_progress "done"
    echo done_relayed > "$W/status"
    exit 0
  fi

  # Multi-set archive extraction (handles BOTH multi-volume sets AND multiple independent archives!)
  write_progress "extract"
  cd "$W/dl" || fail "missing download directory"

  # Discover entry-point archives using natural sort:
  # 1) *.part0*1.rar  2) *.7z.001 / *.zip.001 / *.001  3) *.rar (excluding *.part*.rar)  4) *.7z
  mapfile -t entry_archives < <(
    find "$W/dl" -maxdepth 1 -type f \\( \\
      -iname '*.part1.rar' -o -iname '*.part01.rar' -o -iname '*.part001.rar' -o -iname '*.part0001.rar' \\
      -o -iname '*.7z.001' -o -iname '*.zip.001' -o -iname '*.001' \\
      -o \\( -iname '*.rar' ! -iname '*.part*.rar' \\) \\
      -o -iname '*.7z' \\
    \\) | sort -V
  )

  local extracted_sets=0 arch abase errf target_dir
  if [ "\${#entry_archives[@]}" -gt 0 ]; then
    log "Extracting \${#entry_archives[@]} archive set(s) with 7-Zip ($(free_mb) MB free disk)"
  fi
  for arch in "\${entry_archives[@]}"; do
    [ -f "$arch" ] || continue
    [ -f "$W/state/pause_requested" ] && checkpoint_exit
    abase=$(basename "$arch")
    errf="$W/state/7z_err.log"
    target_dir="$W/out"
    if [ "\${#entry_archives[@]}" -gt 1 ]; then
      local stem
      stem=$(echo "$abase" | sed -E 's/(\\.part[0-9]+\\.rar|\\.7z\\.[0-9]+|\\.zip\\.[0-9]+|\\.rar|\\.7z|\\.[0-9]{3})$//I')
      target_dir="$W/out/$stem"
      mkdir -p "$target_dir"
    fi

    log "Extracting $abase -> $target_dir"
    extract_archive "$arch" "$target_dir" "$errf" &
    local xp=$!
    local xticks=0
    while kill -0 "$xp" 2>/dev/null; do
      sleep 0.5
      xticks=$((xticks + 1))
      if [ $((xticks % 20)) -eq 0 ] && kill -0 "$xp" 2>/dev/null; then
        log "  extracting $abase... $(human "$W/out") unpacked ($(free_mb) MB free)"
        write_progress "extract"
      fi
    done
    wait "$xp"
    local xrc=$?
    if [ "$xrc" -ne 0 ]; then
      local detail
      detail=$(grep -iE 'error|wrong password|cannot open|no space|missing|headers error|data error|crc' "$errf" 2>/dev/null | head -n 6 | tr '\\n' ' ')
      [ -z "$detail" ] && detail=$(tail -n 6 "$errf" 2>/dev/null | tr '\\n' ' ')
      log "7-Zip stderr: $detail"
      if echo "$detail" | grep -qi "no space"; then
        fail "Disk full while extracting $abase. Switch to Cloud Relay mode (or mount a larger E2B Volume) for archives larger than sandbox disk."
      elif echo "$detail" | grep -qi "wrong password\\|encrypted"; then
        fail "7-Zip needs the correct password to extract $abase."
      elif echo "$detail" | grep -qi "missing\\|cannot find.*volume\\|unexpected end"; then
        fail "Missing or truncated volume while extracting $abase ($detail)"
      else
        fail "7-Zip failed on $abase (exit $xrc): $detail"
      fi
    fi

    extracted_sets=$((extracted_sets + 1))
    log "Extracted $abase cleanly ($(human "$target_dir"))"

    # Immediately delete this set's source volumes to reclaim disk space!
    local stem_path
    if echo "$abase" | grep -qiE '[.]part0*1[.]rar$'; then
      stem_path=$(echo "$arch" | sed -E 's/\\.part0*1\\.rar$//I')
      rm -f "\${stem_path}".part*.rar "\${stem_path}".PART*.RAR 2>/dev/null || true
    elif echo "$abase" | grep -qiE '[.]7z[.]001$'; then
      stem_path="\${arch%.001}"
      rm -f "\${stem_path}".[0-9][0-9][0-9]* 2>/dev/null || true
    elif echo "$abase" | grep -qiE '[.]zip[.]001$'; then
      stem_path="\${arch%.001}"
      rm -f "\${stem_path}".[0-9][0-9][0-9]* 2>/dev/null || true
    elif echo "$abase" | grep -qiE '[.]001$'; then
      stem_path="\${arch%.001}"
      rm -f "\${stem_path}".[0-9][0-9][0-9] 2>/dev/null || true
    elif echo "$abase" | grep -qiE '[.]rar$'; then
      stem_path="\${arch%.*}"
      rm -f "$arch" "\${stem_path}".[r-zR-Z][0-9][0-9] "\${stem_path}".[rR][0-9][0-9][0-9] 2>/dev/null || true
    else
      rm -f "$arch" 2>/dev/null || true
    fi
    log "  freed archive volumes ($(free_mb) MB free disk)"
  done

  if [ "$extracted_sets" -gt 0 ]; then
    log "All $extracted_sets archive set(s) extracted ($(human "$W/out"))"
  fi

  # Move any remaining direct/non-archive files or Google Drive folders cleanly into $W/out
  local extra_cnt=0 item ibase
  shopt -s nullglob dotglob
  for item in "$W/dl"/*; do
    ibase=$(basename "$item")
    case "$ibase" in
      *.part|*.aria2) continue ;;
    esac
    if [[ "$ibase" == _gdf_* ]] && [ -d "$item" ]; then
      for sub in "$item"/*; do
        mv -f "$sub" "$W/out/" 2>/dev/null || true
        extra_cnt=$((extra_cnt + 1))
      done
      rm -rf "$item"
    else
      mv -f "$item" "$W/out/" 2>/dev/null || true
      extra_cnt=$((extra_cnt + 1))
    fi
  done
  shopt -u nullglob dotglob
  if [ "$extra_cnt" -gt 0 ]; then
    log "Staged $extra_cnt direct file(s)/folder(s) without re-extraction ($(human "$W/out"))"
  fi

  rm -rf "$W/dl"
}

# ---------------------------------------------------------------- Torrent flow
TRACKERS="udp://tracker.opentrackr.org:1337/announce,udp://open.stealth.si:80/announce,udp://tracker.torrent.eu.org:451/announce,udp://exodus.desync.com:6969/announce,udp://tracker.openbittorrent.com:6969/announce,udp://tracker.tiny-vps.com:6969/announce"
QB="http://127.0.0.1:8080/api/v2"
TSRC=""

run_qbittorrent() {
  command -v qbittorrent-nox >/dev/null 2>&1 || apt_install qbittorrent-nox curl || return 1
  command -v qbittorrent-nox >/dev/null 2>&1 || return 1
  mkdir -p "$HOME/.config/qBittorrent"
  cat > "$HOME/.config/qBittorrent/qBittorrent.conf" <<'EOF'
[LegalNotice]
Accepted=true

[Preferences]
WebUI\\Port=8080
WebUI\\Address=127.0.0.1
WebUI\\LocalHostAuth=false
WebUI\\CSRFProtection=false
WebUI\\HostHeaderValidation=false
EOF
  log "Starting qBittorrent (headless, resumable fastresume enabled)"
  pkill -f qbittorrent-nox 2>/dev/null || true
  sleep 1
  nohup qbittorrent-nox >"$W/qb.log" 2>&1 </dev/null &
  local qbpid=$!
  local ready=0 i
  for i in $(seq 1 30); do
    if curl -sf -o /dev/null "$QB/app/version"; then ready=1; break; fi
    kill -0 $qbpid 2>/dev/null || break
    sleep 2
  done
  if [ $ready -ne 1 ]; then
    log "qBittorrent web API did not come up"
    tail -n 5 "$W/qb.log" 2>/dev/null
    kill $qbpid 2>/dev/null
    return 1
  fi

  local existing
  existing=$(curl -sf "$QB/torrents/info" 2>/dev/null || echo "[]")
  if [ -z "$existing" ] || [ "$existing" = "[]" ]; then
    local res
    if [ "$SRC_TYPE" = "torrent" ]; then
      res=$(curl -s -X POST -F "torrents=@$TSRC" -F "savepath=$W/dl" "$QB/torrents/add")
    else
      res=$(curl -s -X POST -F "urls=$MAGNET" -F "savepath=$W/dl" "$QB/torrents/add")
    fi
    if ! echo "$res" | grep -qi "ok"; then
      log "qBittorrent refused the torrent: $res"
      kill $qbpid 2>/dev/null
      return 1
    fi
    log "Torrent added, waiting for peers and metadata"
  else
    log "RESUME: Reattached to existing qBittorrent session"
  fi

  local last="" lastchange now info state progress speed seeds pct mbs finished
  lastchange=$(date +%s)
  while true; do
    if [ -f "$W/state/pause_requested" ]; then
      log "CYCLE: Gracefully shutting down qBittorrent to flush fastresume state"
      curl -sf -X POST "$QB/app/shutdown" >/dev/null 2>&1 || kill -TERM $qbpid 2>/dev/null
      wait $qbpid 2>/dev/null || true
      checkpoint_exit
    fi
    sleep 8
    info=$(curl -sf "$QB/torrents/info") || { log "  (waiting for qBittorrent...)"; continue; }
    [ -z "$info" ] || [ "$info" = "[]" ] && { log "  (torrent not listed yet)"; continue; }
    state=$(echo "$info" | grep -o '"state":"[^"]*"' | head -n1 | cut -d'"' -f4)
    progress=$(echo "$info" | grep -o '"progress":[0-9.e+-]*' | head -n1 | cut -d: -f2)
    speed=$(echo "$info" | grep -o '"dlspeed":[0-9]*' | head -n1 | cut -d: -f2)
    seeds=$(echo "$info" | grep -o '"num_seeds":[0-9]*' | head -n1 | cut -d: -f2)
    pct=$(awk -v p="\${progress:-0}" 'BEGIN{printf "%.1f", p*100}')
    mbs=$(awk -v s="\${speed:-0}" 'BEGIN{printf "%.2f", s/1048576}')
    TORRENT_PCT="$pct"
    TORRENT_STATE="$state"
    TORRENT_SEEDS="\${seeds:-0}"
    SPEED_BPS="\${speed:-0}"
    write_progress "download"
    log "  qBittorrent: $state $pct% at $mbs MB/s (seeds: \${seeds:-0}, $(free_mb) MB free)"
    finished=$(awk -v p="\${progress:-0}" 'BEGIN{print (p>=0.9999)?1:0}')
    case "$state" in
      uploading|stalledUP|pausedUP|stoppedUP|queuedUP|forcedUP|checkingUP) finished=1 ;;
      error|missingFiles)
        kill $qbpid 2>/dev/null
        return 2 ;;
    esac
    [ "$finished" = "1" ] && break
    now=$(date +%s)
    if [ "$progress" != "$last" ]; then last="$progress"; lastchange=$now; fi
    if [ $((now-lastchange)) -gt 1800 ]; then
      log "No torrent progress for 30 minutes, giving up"
      kill $qbpid 2>/dev/null
      return 2
    fi
  done
  log "Download complete, stopping qBittorrent"
  curl -s -X POST -d "hashes=all&deleteFiles=false" "$QB/torrents/delete" >/dev/null
  sleep 1
  curl -sf -X POST "$QB/app/shutdown" >/dev/null 2>&1 || kill $qbpid 2>/dev/null
  return 0
}

run_aria2() {
  command -v aria2c >/dev/null 2>&1 || apt_install aria2 || return 1
  command -v aria2c >/dev/null 2>&1 || return 1
  log "Starting aria2c (resumable session enabled)"
  (
    aria2c -c --seed-time=0 --summary-interval=10 --console-log-level=warn --file-allocation=none \\
      --bt-stop-timeout=1800 --enable-dht=true --bt-enable-lpd=true --human-readable=true \\
      --bt-tracker="$TRACKERS" -d "$W/dl" "$TSRC" 2>&1 \\
      | { grep --line-buffered -E '^\\[#|rror|ERR|OK|complete' || true; }
    exit "\${PIPESTATUS[0]}"
  ) &
  local apid=$!
  while kill -0 "$apid" 2>/dev/null; do
    if [ -f "$W/state/pause_requested" ]; then
      kill -TERM "$apid" 2>/dev/null || true
      pkill -TERM aria2c 2>/dev/null || true
      wait "$apid" 2>/dev/null || true
      checkpoint_exit
    fi
    write_progress "download"
    sleep 5
  done
  wait "$apid"
  local rc=$?
  [ $rc -eq 0 ] || return 2
  return 0
}

extract_nested_rars() {
  local r
  while IFS= read -r r; do
    [ -z "$r" ] && continue
    log "Found nested archive: $(basename "$r") — extracting"
    if extract_archive "$r" "$(dirname "$r")" "$W/state/7z_nested.err"; then
      rm -f "$r" "\${r%.*}".[r-zR-Z][0-9][0-9]
      case "$r" in
        *.part1.rar|*.part01.rar|*.part001.rar|*.part0001.rar) rm -f "\${r%.part*}".part*.rar ;;
      esac
    else
      log "  could not extract $(basename "$r") (password needed?) — keeping as is"
    fi
  done < <(find "$W/dl" -type f -iname '*.rar' | grep -ivE '[.]part0*([2-9]|[1-9][0-9]+)[.]rar$' | sort -V)
  return 0
}

handle_torrent() {
  TOTAL_VOLUMES=1
  write_progress "download"
  if [ "$SRC_TYPE" = "torrent" ]; then
    if [ ! -f "$W/meta/source.torrent" ]; then
      log "Fetching the .torrent file"
      dl_tool "$TORRENT_URL" "$W/meta/source.torrent" || fail "Could not download the .torrent file"
    fi
    if ! head -c 1 "$W/meta/source.torrent" | grep -q 'd'; then
      fail "That link did not return a valid .torrent file"
    fi
    TSRC="$W/meta/source.torrent"
  else
    TSRC="$MAGNET"
  fi

  local rc=1
  if [ "$TORRENT_CLIENT" != "aria2" ]; then
    run_qbittorrent; rc=$?
    if [ $rc -eq 1 ]; then log "qBittorrent unavailable, falling back to aria2"; fi
  fi
  if [ $rc -eq 1 ]; then run_aria2; rc=$?; fi
  [ $rc -eq 0 ] || fail "The torrent download did not finish (no peers, stalled, or client error)"

  log "Torrent finished ($(human "$W/dl"))"
  touch "$W/state/done/v0001"
  write_progress "extract"
  extract_nested_rars
  rm -rf "$W/out"
  mv "$W/dl" "$W/out"
}

# ---------------------------------------------------------------- Finalize
finalize() {
  local dir="$1"
  write_progress "bundle"
  find "$dir" -type f -name '*.aria2' -delete 2>/dev/null || true
  find "$dir" -type f -name '*.!qB' -delete 2>/dev/null || true
  find "$dir" -type d -name '.unwanted' -prune -exec rm -rf {} + 2>/dev/null || true

  local count
  count=$(find "$dir" -type f | wc -l | tr -d ' ')
  [ "$count" -gt 0 ] || fail "The job finished but produced no files"
  echo "$count" > "$W/result_count.txt"

  # If relay mode was enabled for a torrent, push the extracted folder directly!
  if [ "$DELIVERY_MODE" = "relay" ]; then
    log "RELAY: Uploading $count extracted file(s) ($(human "$dir")) to $RELAY_TARGET"
    write_progress "relay"
    local rflags=(--stats 15s --stats-one-line --stats-log-level NOTICE --log-level NOTICE --retries 4 --transfers 4)
    if [ "$RELAY_MODE" = "s3" ]; then
      rflags+=(--s3-no-check-bucket --s3-upload-concurrency 4 --s3-chunk-size 32M)
    elif [ "$RELAY_MODE" = "gdrive" ]; then
      rflags+=(--drive-chunk-size 64M --fast-list)
    fi
    "$RCLONE" move "$dir" "$RELAY_TARGET" "\${rflags[@]}" 2>&1 | sed -u 's/^/  [relay] /'
    [ "\${PIPESTATUS[0]}" -eq 0 ] || fail "Cloud Relay upload failed for extracted torrent files"
    echo "$RELAY_TARGET" > "$W/result.txt"
    touch "$W/state/relayed/v0001"
    scrub_secrets
    rm -f "$W/state/worker.pid" 2>/dev/null || true
    write_progress "done"
    echo done_relayed > "$W/status"
    exit 0
  fi

  local result
  rm -f "$W/is_folder"
  if [ "$count" -eq 1 ]; then
    local f
    f=$(find "$dir" -type f | head -n1)
    result="$W/final/$(basename "$f")"
    mv "$f" "$result"
  elif [ "$BUNDLE_MODE" = "folder" ]; then
    log "Keeping $count extracted files as a raw directory (skipping ZIP bundling — zero extra disk)"
    result="$W/final/$BUNDLE_NAME"
    rm -rf "$result"
    mv "$dir" "$result"
    touch "$W/is_folder"
  else
    local mx="0"
    local label="store (0-compression, instant)"
    if [ "$BUNDLE_MODE" = "compressed" ]; then
      mx="1"
      label="fast compression"
    fi
    log "Bundling $count files into $BUNDLE_NAME.zip using $label + delete-as-added (saves peak disk)"
    result="$W/final/$BUNDLE_NAME.zip"
    ( cd "$dir" && "$SZ" a -tzip "-mx=$mx" -sdel -bso0 -bsp0 "$result" . ) 2>"$W/state/zip_err.log" \\
      || fail "Could not create zip bundle: $(tail -n 4 "$W/state/zip_err.log" | tr '\\n' ' ')"
  fi
  echo "$result" > "$W/result.txt"
  log "Final artifact ready: $(basename "$result") ($(human "$result"), $count file(s))"
  scrub_secrets
  rm -f "$W/state/worker.pid" 2>/dev/null || true
  write_progress "done"
  echo done > "$W/status"
}

case "$SRC_TYPE" in
  rar) handle_rar ;;
  magnet|torrent) handle_torrent ;;
  *) fail "Unknown source type: $SRC_TYPE" ;;
esac
finalize "$W/out"
`;
