# Fetch-Agent

An autonomous **E2B sandbox file & archive agent** with a conversational workspace interface. Scan download pages or paste up to **2,000** multi-part `.rar` / `.r00` / `.s00` / `.7z.001` archives, magnet links, or `.torrent` files — processed inside your own isolated E2B sandbox with automatic pause/resume cycling beyond the 1-hour limit and optional **Cloud Relay** streaming for 100GB+ archives.

## What's Fixed & New

### 1. Multi-RAR / Bulk Archive Reliability
- **2,000-volume limit** (replaced the previous hardcoded 30-volume cap).
- **Eliminated `ARG_MAX` / `E2BIG` crashes**: archive URLs are written directly to `$WORK_DIR/manifest.tsv` inside the sandbox instead of stuffed into shell environment variables.
- **Smart grouping & gap detection**: recognizes modern `.part01.rar`, classic `.rar` + `.r00`–`.r999` + `.s00`–`.z99`, `.7z.001`, `.zip.001`, and `.001` sets; sorts parts naturally (`part2 < part10 < part100`); flags missing volume numbers before booting a sandbox.
- **Parallel resumable downloads (1×–6×)**: per-volume byte-range resume (`curl -C -`), stalled-socket timeouts, exponential backoff retries, optional custom HTTP headers (`Cookie`/`Authorization`), and `Content-Disposition` filename resolution for opaque redirects.
- **Fail-fast per-volume validation**: catches HTML login/403/Cloudflare pages, empty responses, and invalid archive headers immediately on each volume.
- **Partial-failure preservation**: if a handful of parts out of 150 fail or expire, the sandbox **auto-pauses at $0/hr** instead of being destroyed — swap expired URLs in the **Volumes** inspector tab and click **Retry failed parts** without re-downloading completed files.
- **Multi-set extraction & 1× peak disk**: extracts *every* archive set (not just the first `.rar`), deletes each set's `.rar` volumes right after extraction, and bundles multi-file outputs using delete-as-added store ZIP (`7zz a -tzip -mx=0 -sdel`) or keeps a raw folder for `rclone` sync.

### 2. Going Past E2B's 1-Hour Sandbox Limit (and Disk Cap for 100GB+ Archives)
- **Endless Mode (official E2B Pause/Resume Lifecycle)**: E2B caps *continuous* runtime at 1 hour on Hobby (24 hours on Pro), not total lifetime — pausing and resuming resets the runtime clock (`docs.e2b.dev/faq/sandbox-lifetime`).
  - Every sandbox launches with `lifecycle: { onTimeout: "pause", autoResume: true, pausedRetentionMs }`.
  - Proactively checkpoints and calls `sandbox.pause()` at minute 53 (configurable), waits briefly, and reconnects via `Sandbox.connect()` for a fresh 60-minute window — repeating automatically for multi-hour or multi-day downloads.
  - Automatic `onResume: "reboot"` recovery if the guest agent was unresponsive, seamlessly restarting `run.sh` in `RESUME=1` mode skipping all completed volumes.
  - Manual **Pause ($0/hr compute)**, **Resume**, and **Fresh Sandbox Handoff** controls.
  - Includes a `POST /api/jobs/[id]/tick` heartbeat endpoint so serverless hosts (like Vercel) keep polling and rotating cycles automatically while the tab is open.
- **Cloud Relay Mode (100GB+ archives)**: Standard E2B sandboxes have ~10–25 GiB local disk (Hobby) / 20–50 GiB (Pro). Configure an **S3, Cloudflare R2, Backblaze B2, or rclone remote** upfront, and Fetch-Agent automatically streams completed volume batches directly to cloud storage (`rclone`) whenever free disk drops below your watermark, reclaiming local disk continuously.
- **Optional E2B Persistent Volume Mount**: mount any named E2B Volume at `/mnt/fetch-vol` right from the plan's Advanced settings.

### 3. Conversational Agent Interface
- Three-pane dark engineering workspace: **Sessions sidebar**, **Conversational Agent Thread + Composer**, and **Live Sandbox Inspector** (`Terminal`, `Telemetry`, and `Volumes` tabs).
- Supports natural-language prompts, slash commands (`/scan`, `/deep`, `/pause`, `/resume`, `/status`, `/stop`, `/sample`, `/help`), bulk URL pasting, drag-and-drop `.txt` manifests, and incremental merging (paste a missing `part14.rar` to patch an active set).

## Getting Started

```bash
npm install
npm run dev
```

Open `http://localhost:3000`, click **Add E2B API key** in the sidebar (from [e2b.dev/dashboard](https://e2b.dev/dashboard?tab=keys)), and paste a website URL, magnet link, or list of `.rar` links.

### Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Optional | PostgreSQL connection string (Drizzle ORM). Table & columns auto-initialize on first request. When unset, Fetch-Agent uses an atomic local JSON store in `.data/jobs.json` (or `/tmp/fetch-agent-jobs.json` on read-only filesystems). |
| `FETCH_AGENT_DATA_DIR` | Optional | Custom directory for the local JSON store when `DATABASE_URL` is not set. |

> **Security**: E2B API keys, archive passwords, custom HTTP headers, and S3/rclone credentials are never stored in the database and are scrubbed from the sandbox on completion.

## Scripts

```bash
npm run dev        # Start development server (0.0.0.0:3000)
npm run build      # Production Next.js build
npm run start      # Run production build
npm run typecheck  # TypeScript strict check
npm run lint       # ESLint check
npm test           # Unit tests + bash -n validation for sandbox scripts
```

## Notice

Only download and process content you have the legal right to access. Everything executes inside your own E2B sandbox.
