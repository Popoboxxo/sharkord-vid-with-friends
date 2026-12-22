# sharkord-vid-with-friends

> **Alpha Release (v0.1.0-alpha.10)**
> This is an **early alpha release**. Most features are implemented but **many are still buggy or incomplete**.
> Expect rough edges, crashes, and unexpected behavior. This release is intended for **testing and feedback only** — not for production use.
> A complete stability refactor is planned before the first stable release.

A Sharkord plugin for watching YouTube videos together in voice channels.
Server-side streaming via **yt-dlp → ffmpeg → Mediasoup RTP** delivers one
shared stream to every participant in the channel, with an audio delay that is
measured and corrected per stream (see "Synchronisation" below).

> [!WARNING]
> ## VibeCoding Experiment — Read Before Using
> This repository is intentionally run as a **VibeCoding experiment**.
> The primary goal is to demonstrate both the **benefits** and **risks** of LLM-driven development on a real but minimal project around Sharkord.
>
> ### Ground rules of this repo
> - **Source code interventions should happen only in absolute emergencies.**
> - The preferred workflow is to explore how far we can get with LLM providers, agent orchestration, and prompt-driven iteration.
> - This project is a **sandbox/playground** for experimenting with different AI coding styles, tooling, and operational patterns.
> - "Production hardening" is not the primary objective; learning effects and transparent trade-offs are.
> - And yes: it is also just a fun way to spend an evening with the Dudes on Sharkord, trying out weird and funny plugin ideas. :)
>
> In short: this is a practical lab setup around Sharkord to evaluate VibeCoding methods, compare approaches, and optionally extend a cool project while making limitations visible.


## Known Issues & Limitations (Alpha)

- **Seek** restarts the pipeline at the target position; a completed download
  is reused from the download cache (up to 6 files). Seeking before the download
  has finished downloads the item again
- **Volume control** applies live only when the item's download is cached
  (restart at the current position, 3 s cooldown); otherwise it takes effect
  with the next video
- **Reconnect** is a restart at the current position when a producer closes
  (checked every 5 s) — not an in-place ICE/transport recovery
- **UI components** poll the server state every 3–5 seconds
- A failed `/vid-watch` (resolve or start error) is reported as a plugin message
  in the channel; there is no retry button in the UI

## Features

- **Synchronized Playback** — All users in a voice channel see the same video, frame-synced
- **Video Queue** — Per voice-channel queue with add, remove, skip, and view
- **Auto-Advance** — Automatically plays the next video when the current one ends
- **Volume Control** — Adjustable volume per channel (0–100)
- **Pause/Resume** — Pause and resume the stream
- **Hybrid-Sync** — Server-side RTP (primary) + optional client-side YouTube player

## Commands

| Command | Arguments | Description |
|---------|-----------|-------------|
| `/vid-watch` | `<query>` (string) | Play a YouTube video (URL or search query). If a video is already playing in the channel, the request is added to the queue. |
| `/vid-queue` | — | Display the current video queue with durations. |
| `/vid-skip` | — | Skip the current video and play the next in queue. |
| `/vid-remove` | `<position>` (number) | Remove a video from the queue by position (use `/vid-queue` to see positions). |
| `/vid-stop` | — | Stop playback and clear the queue. |
| `/vid-nowplaying` | — | Show the currently playing video. |
| `/vid-pause` | — | Pause or resume the current video (toggles state). |
| `/vid-resume` | — | Resume a paused video (only works when paused). |
| `/vid-volume` | `<level>` (number) | Set the playback volume (0–100). Applies to the next video. |
| `/vid-history` | — | Show the last 10 played videos in the channel. |
| `/vid-debug-cache` | — | List debug cache files (video/audio) for inspection. |
| `/vid-bugreport` | `<description>` (string) | Create an anonymized GitHub issue with debug info and logs. |

## Settings

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| **Video Bitrate** | Number | `3000` | Video bitrate (kbps) for RTP streaming (e.g., 3000, 4000) |
| **Audio Bitrate** | Number | `128` | Audio bitrate (kbps) for RTP streaming (e.g., 128, 192) |
| **Default Volume** | Number | `75` | Default playback volume (0-100) for channels that have not set a volume yet |
| **Full Download Mode** | Boolean | `false` | If enabled, wait for full video download before playback; if disabled, playback starts as soon as the initial buffer is there and the download continues in the background |
| **Video Pipeline** | Select | `transcode` | `transcode` = libx264 Baseline 3.1 (CPU-heavy, safe); `copy` = H.264 passthrough with the source's probed profile/level |

### Debug Output (REQ-026)

There is no plugin-side debug switch. All diagnostics go through the SDK-2
logger (`ctx.logger.log` / `ctx.logger.debug` / `ctx.logger.error`) and the
Sharkord host decides what it keeps: every `debug` entry lands in the
per-plugin log ring buffer (1000 entries) and the server console.

Diagnostics cover:
- Video resolution (yt-dlp queries and results)
- Stream lifecycle (start, stop, auto-advance)
- FFmpeg commands and exit codes
- RTP transport setup (ports, SSRCs)
- Queue operations (add, skip, remove)

**Usage:**
1. Execute commands (e.g., `/vid-watch eggs`)
2. Check Sharkord logs (plugin log view or server console) for `debug` entries

Signed CDN URLs are redacted before logging (origin + path + length only), so
no stream tokens end up in the log.

**Example Debug Output:**
```
[watch] Resolving: https://youtube.com/watch (39 chars, query keys redacted: v)
[stream:3] [SYNC] VIDEO ready (1/2)
[stream:3] [RTP Config] PT=96, SSRC=123456, dest=rtp://127.0.0.1:56802
```

## Synchronisation

Both tracks run as separate ffmpeg pipelines released together. Audio is
delayed with `adelay` to compensate for the video pipeline's encoder start-up.
The applied delay is **measured, not guessed**: ffmpeg's `time=` is the output
timestamp, so `updatedAt - time` yields the pipeline start (independent of the
delay we applied). Audio lag = `audioStart + delay - videoStart`; a positive lag
reduces the delay for the next stream, a negative lag increases it (step-limited
to 220 ms per stream, clamped to 0–1800 ms). Full-download mode uses a fixed
mode-aware base delay (600 ms transcode, 60 ms copy) and also feeds the measured
lag back. During playback the lag is checked every 5 s; a lag above 900 ms
restarts the pipeline at the current position with a corrected delay.

`profile-level-id` of the video producer is coupled to the pipeline: transcode
declares Baseline 3.1, copy declares the probed source profile and locks the
download to that format. If a copy-mode probe fails, the stream falls back to
transcode instead of declaring a guessed profile.


## Tech Stack

- **Runtime:** [Bun](https://bun.sh)
- **Streaming:** [Mediasoup](https://mediasoup.org/) (WebRTC SFU)
- **Video:** yt-dlp + ffmpeg (H264 video + Opus audio via RTP)
- **Validation:** [Zod](https://zod.dev)
- **UI:** React + Sharkord Plugin Slots
- **Testing:** bun:test + Docker

## Architecture

```
src/
├── index.ts              # Plugin entry: onLoad, onUnload, components
├── queue/
│   ├── queue-manager.ts  # Queue logic (pure functional, no Sharkord deps)
│   └── types.ts          # QueueItem, QueueState
├── stream/
│   ├── stream-manager.ts # Mediasoup transport + producer lifecycle
│   ├── ffmpeg.ts         # ffmpeg HLS buffer + RTP streaming
│   └── yt-dlp.ts         # YouTube URL resolution
├── sync/
│   └── sync-controller.ts # Queue + stream orchestration
├── commands/              # All slash commands (including /resume)
├── ui/
│   └── components.tsx    # React UI for plugin slots
└── utils/
    └── constants.ts      # Codec config, defaults, plugin constants
```

## Prerequisites

- [Sharkord](https://github.com/nicanderhery/sharkord) >= 0.0.33
- **ffmpeg** and **yt-dlp** binaries (see below)

## Required Binaries

The plugin requires **ffmpeg** and **yt-dlp** as external binaries. They must be placed in the `bin/` directory inside the installed plugin folder.

```
<sharkord-plugins>/sharkord-vid-with-friends/
├── index.js          # Plugin bundle (from release)
├── package.json      # Plugin metadata (from release)
└── bin/
    ├── ffmpeg        # Linux: static binary (amd64)
    ├── ffmpeg.exe    # Windows: ffmpeg executable
    ├── yt-dlp        # Linux: standalone binary
    └── yt-dlp.exe    # Windows: yt-dlp executable
```

**The binaries are NOT included in the release.** You must provide them yourself:

| Binary | Linux | Windows | Source |
|--------|-------|---------|--------|
| **ffmpeg** | `bin/ffmpeg` | `bin/ffmpeg.exe` | [ffmpeg.org/download](https://ffmpeg.org/download.html) or [johnvansickle.com/ffmpeg](https://johnvansickle.com/ffmpeg/) (static build) |
| **yt-dlp** | `bin/yt-dlp` | `bin/yt-dlp.exe` | [github.com/yt-dlp/yt-dlp/releases](https://github.com/yt-dlp/yt-dlp/releases/latest) |

> **Tip:** When using the Docker development setup (`docker-compose.dev.yml`), binaries are downloaded automatically by the `init-binaries` service.

## Installation

### From Release (recommended)

1. Download `sharkord-vid-with-friends.zip` from the [latest release](https://github.com/Popoboxxo/sharkord-vid-with-friends/releases)
2. Extract into your Sharkord plugins directory:
   ```bash
   # Linux/macOS
   unzip sharkord-vid-with-friends.zip -d ~/.config/sharkord/plugins/sharkord-vid-with-friends

   # Windows
   # Extract to %APPDATA%\sharkord\plugins\sharkord-vid-with-friends
   ```
3. Place ffmpeg and yt-dlp binaries in the `bin/` folder (see above)
4. Restart Sharkord

### From Source

```bash
# Clone the repository
git clone https://github.com/Popoboxxo/sharkord-vid-with-friends.git
cd sharkord-vid-with-friends

# Install dependencies
bun install

# Build the plugin
bun run build

# Copy dist output to Sharkord plugins directory
cp -r dist/sharkord-vid-with-friends ~/.config/sharkord/plugins/

# Place ffmpeg & yt-dlp binaries in the plugin's bin/ directory
```

## Development

```bash
# Run all tests
bun test

# Unit tests only
bun run test:unit

# Integration tests only
bun run test:integration

# Docker tests (with ffmpeg/yt-dlp)
docker compose -f tests/docker/docker-compose.yml up --build

# Build
bun run build

# Cross-platform session bootstrap (Linux/Windows)
bun run dev:stack

# Reload Sharkord service after plugin changes
bun run dev:reload

# Fresh stack reset (down --volumes + up)
bun run dev:stack:fresh
```

## Test-Driven Development

Every change follows the TDD cycle:

1. Identify the requirement (REQ-xxx from `docs/REQUIREMENTS.md`)
2. **Write the test first** — it must fail
3. Minimal implementation until the test passes
4. Refactor without changing behavior
5. Commit: `feat(REQ-xxx): description`

### Test Naming

```typescript
describe("QueueManager", () => {
  it("[REQ-004] should add a video to the queue", () => { ... });
});
```

## Requirements

See [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) for the full requirements catalog (REQ-001 through REQ-051).

