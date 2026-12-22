# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Fixed

- **Seek reuses the download**: completed downloads are moved to a small cache
  (video + audio per item, up to 6 files, 6 h max age) and reused when the
  pipeline restarts for a seek or live volume change; temp files are now really
  removed after playback (the spawn result carried no temp path).
- **Audio drain**: when one track ends, the other may finish its last packets
  (up to 1.5 s) instead of being cut off immediately.
- **Live volume**: a volume change during playback restarts the pipeline at the
  current position when the download is cached (3 s cooldown); otherwise it
  applies with the next video.
- **Reconnect**: a closed producer is detected by the 5 s health loop and the
  pipeline restarts at the current position (30 s cooldown).
- **Pause actually pauses**: `pause`/`resume` now freeze the ffmpeg pipelines
  (SIGSTOP/SIGCONT) in addition to the RTP producers, so the video no longer
  jumps ahead by the paused duration; teardown sends SIGCONT before SIGTERM so a
  frozen process can exit.
- **Short videos failed to start**: the progressive buffer wait demanded 10 MB
  (video) / 100 KB (audio) and ignored a finished download, so clips below the
  threshold timed out after 30 s. A finished download now counts as ready.
- **"Progressive" waited for the full download**: the 120 s wait-for-complete
  block was removed; ffmpeg starts on the initial buffer and reads the growing
  file while yt-dlp keeps downloading.
- **Mode flags ignored the setting**: `fullDownloadModePassed` was hardcoded to
  `true`, so progressive streams used full-download flags and never
  `-max_muxing_queue_size`. It now follows the setting.
- **Audio lag measurement fed its own correction back**: `time=` is the output
  timestamp, so `adelay` shifted the measured "drift" and the adaptive delay
  ratcheted upwards to the 1.8 s cap over consecutive videos. Lag is now
  derived from the delay-neutral pipeline start (`updatedAt - time`), corrected
  with the right sign, only adapted above 40 ms, and measured over the whole
  stream instead of the first 25 s. Full-download mode also adapts and uses a
  mode-aware base delay (600 ms transcode, 60 ms copy).
- **Live re-sync**: a lag above 900 ms during playback restarts the pipeline at
  the current position with a corrected delay (30 s cooldown).
- **Video payload type mismatch**: ffmpeg sent hardcoded PT 96 while the
  producer used the router's H.264 payload type; the negotiated PT is now passed
  through.
- **Copy mode codec probe**: the download is locked to the probed format and a
  failed probe falls back to transcode instead of declaring High 4.0.
- **Crash vs. end of video**: a non-clean ffmpeg exit no longer auto-advances;
  the watchdog retries at the current position (not from 0) and the fatal path
  skips to the next item instead of stopping silently.
- **Watchdog normal-end detection**: unknown duration and seeked streams no
  longer look like premature exits (remaining duration is passed).
- **Queue was unreachable**: `/vid-watch` while playing now queues the item
  (REQ-004); the host stays whoever started playback.
- **End of playback leaked resources**: skipping the last item or reaching the
  end of the queue now tears the pipeline down (producers, transports, stream
  tile, per-stream timers).
- **Removing the current item** skips to the next video instead of leaving the
  old stream running.
- **Host-only controls in slash commands**: `/vid-pause`, `/vid-resume`,
  `/vid-skip`, `/vid-stop`, `/vid-volume` and `/vid-remove` enforce the same
  host rule as the UI.
- **Settings**: `defaultVolume` is applied to new channels; the dead `syncMode`
  ("client") setting was removed; a failed start no longer clears the queue.
- **Disk growth**: temp files are cleaned up again (no unconditional debug
  copies); `debugEnabled` is no longer hardcoded to `true`.
- Removed dead HLS code (`ffmpeg-hls.ts`, `hls-server.ts`) and unused
  `monitorProcess*` helpers.

### Changed

- Logging now uses the Sharkord SDK-2 logger namespace (`ctx.logger.log`,
  `ctx.logger.debug`, `ctx.logger.error`) exclusively; the deprecated flat
  `ctx.log` / `ctx.debug` / `ctx.error` aliases are gone from the plugin's
  context types and every call site
- The plugin's own `debugMode` setting and its gate were removed: diagnostics
  always go to `ctx.logger.debug` and the host does the filtering (a stale
  `debugMode` value in the host DB is ignored). `/vid-debug-cache` no longer
  requires the setting
- Signed media/CDN URLs are redacted in logs (origin + path + length, query
  keys only), including the yt-dlp/ffmpeg command lines

### Added

- Host/viewer role model for the Vid panel: `vid:state` now returns `hostUserId`,
  `position`, `duration` and `canSeek`; only the host (whoever started playback)
  gets pause/resume/skip/stop/volume/seek, everyone else sees the synchronised
  state read-only plus a "Recommend a video" entry point
- `vid:control` op `seek` (seconds, clamped to `[0, duration]`); returns
  `seek_unsupported` instead of throwing when the pipeline cannot seek
- Seek support in the stream pipeline (input-side `-ss` for video and audio)
- Accessible control surface: `Seek` scrubber with `aria-valuetext` ("m:ss of m:ss"),
  one primary play/pause action, overflow menu (⋯) for skip/stop, mute with
  `aria-pressed`, keyboard shortcuts (Space, ArrowLeft/Right, M, Escape)

## [0.3.1] - 2026-07-14

### Documentation

- Added command reference to README (all commands with arguments, descriptions, and examples)

## [0.3.0] - 2026-07-13

### Added

- `/vid-history` command showing last 10 played videos per channel
- Per-channel queue history in QueueManager (max 10, FIFO, survives `/stop`)

### Fixed

- Removed dead UI components from `src/ui/components/`
- Resolved TS6059 rootDir lint error via `tsconfig.check.json`
- Added `jsx` compiler option and `@types/react-dom` devDependency
- Fixed false narrowing TypeScript bug in `streaming.ts`
- Added missing `sweepOrphanedTempFiles()` method in stream-manager
