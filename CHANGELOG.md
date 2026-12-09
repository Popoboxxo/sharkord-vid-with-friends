# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

## [0.3.3] - 2026-12-09

### Fixed

- The viewer stage now actually plays the HLS stream in Chromium, Chrome, Edge
  and Firefox: those browsers have no native HLS demuxer (`canPlayType` says
  "maybe", but a `<video>` fed a playlist stays at `videoWidth` 0), so the stage
  uses hls.js over Media Source Extensions when `Hls.isSupported()` and keeps
  `video.src` for Safari/iOS. hls.js 1.7.5 (light build, Apache-2.0) is vendored
  under `src/client/assets/` and inlined into the client bundle by the Bun
  build — no CDN, no runtime fetch
- hls.js `ERROR` (fatal) events now feed the stage state, so a failed playlist or
  segment shows its cause in plain words instead of only a silent "kein Bild";
  the no-image state also names which playback path was tried
- The hls.js instance is destroyed on unmount and rebuilt when the channel or
  playlist URL changes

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

- Own viewer player: `FULL_SCREEN` renders a `<video>` for the running stream
  instead of leaving display to the host (which showed nothing for this plugin's
  streams). The server tees the video into an HLS playlist and serves it on a
  plugin HTTP route; the stage reports `verbinde…`, `kein Bild` (with a frame
  counter after 5 s) and plain-words errors, and offers pause/fullscreen plus the
  host-only resume overlay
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
