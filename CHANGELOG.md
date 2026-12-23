# Changelog

## [0.5.15] - 2026-12-23

### Changed

- Release-Härtung: README/DEPENDENCIES-Doku + Doc-Guard-Test; getrackter `node_modules`-Symlink entfernt; `SeekBar`-Scrubber in der Player-UI bestätigt (`vid:control` seek, Clamp auf [0, Dauer]).

## [0.5.14] - 2026-12-22

### Changed

- **Suite-Standard (siehe STANDARD.md):** explizites `ephemeral` an allen Befehlen (Admin-/private Ausgaben `true`,
  oeffentliche Wiedergabe-Befehle `false`); Log-Praefix `[sharkord-vid-with-friends]`; `errorMessage`-Util;
  `clampNumber` zentral in `utils/numbers.ts`; `DEPENDENCIES.md` + `STANDARD.md` aufgenommen.

All notable changes to this project will be documented in this file.

## [Unreleased]

## [0.5.13] - 2026-12-22

### Changed

- **Schemas across the plugin suite**: `vid-*` admin commands (`vid-cookies`,
  `vid-install-deps`, `vid-bugreport`, `vid-debug-cache`) now declare
  `requires: MANAGE_PLUGINS` in addition to the in-handler check, using a shared
  `utils/permissions.ts` helper (`isPluginAdmin`, `ADMIN_ONLY_MESSAGE`).
  `vid-bugreport` and `vid-debug-cache` now require admin rights at all.
- New settings `ffmpegPath` (override path; empty = auto) and
  `ffmpegTimeoutMin` (clamped 1-60, default 10) to match the dependency schema of
  the other suite plugins; `vid-install-deps` honours the timeout setting and
  marks its reply ephemeral.
- Settings wording: `githubToken` name/description now German like the rest.

## [0.5.12] - 2026-12-22

### Added

- **Self-install for ffmpeg and yt-dlp (`/vid-install-deps`)**: new settings
  - `dependencyInstall` — safety gate: enter exactly `install` (the command
    refuses to download while it is empty and clears the field after success),
  - `ffmpegDownloadUrl` / `ffmpegDownloadSha256` and `ytDlpDownloadUrl` /
    `ytDlpDownloadSha256` — pre-filled with platform-specific, pinned URLs and
    SHA-256 values (ffmpeg-static b6.1.1, yt-dlp 2026.12.12).
  The admin command requires MANAGE_PLUGINS and installs both binaries into
  `<pluginData>/bin` after checks: HTTPS URL, 64-hex SHA-256, size limit,
  SHA-256 match (nothing is written on mismatch), executable test run
  (`-version`), atomic temp-file+rename with 0755. Already-correct binaries
  are skipped. The binary lookups now check `<pluginData>/bin` first, so the
  installed files survive plugin updates (env overrides `FFMPEG_PATH` /
  `YT_DLP_PATH` and PATH still apply as fallback/override).

## [0.5.11] - 2026-12-22

### Added

- **YouTube-Cookies als Plugin-Einstellung** (`youtubeCookies`, Typ `secret`): im
  Settings-Tab des Plugins eintragen statt eine Datei auf dem Stack zu pflegen.
  Akzeptiert einen Netscape-Export (mehrzeilig oder mit `\n`) **oder** die
  Cookie-Zeile aus den Browser-DevTools (`name=value; anderes=value`) und
  wandelt sie automatisch in einen Netscape-Export für `.youtube.com` um. Wirkt
  sofort beim Setzen und beim Laden; leer = aus (dann greift die Datei auf dem
  Server). Alle yt-dlp-Aufrufe (Resolver, Video-/Audio-Download, HLS) nutzen
  jetzt denselben Pfad (`activeCookiesPath`: Einstellung zuerst, dann der alte
  Platz neben yt-dlp). `/vid-cookies` weist auf das Einstellungsfeld hin.

### Changed

- Audio-Probe der Quelle wird einmal vor dem Start ausgeführt und steuert
  sowohl den HLS-Tee als auch die „Video-Download teilen"-Entscheidung: hat die
  Quell-URL keine Audiospur, startet der Audio-Download sofort parallel statt
  erst nach dem kompletten Video-Download (gemessen ~40 s Wartezeit nur für die
  Probe).
- `tsconfig.check.json` schließt `tests/e2e` (Playwright-Typen nicht installiert)
  aus — `tsc --noEmit` ist jetzt ohne Ausnahmen clean; `vid:cookies-set`-Payload
  typisiert (`unknown` + Cast), Fehler weg.

## [0.5.10] - 2026-12-22

### Fixed

- **Stale progress of a replaced pipeline no longer moves the position**: a
  seek to 30 s showed 43 s because the old ffmpeg delivered one more progress
  tick after the position was set; progress callbacks now only act while
  their pipeline token is current (every start and every cancel bumps it).
- **Seek from the keyboard sends whole seconds**: the displayed position is
  interpolated between polls (20 → 20.001), so ArrowRight sent 25.001; `seekTo`
  rounds the target (the UI test flaked under load).
- Harness/SPEC: `/vid-queue` only shows the queue — queueing while playing is
  `/vid-watch` (REQ-004); the queue check adds via `/vid-watch` and removes the
  queued position 2.

## [0.5.9] - 2026-12-22

### Fixed

- **Pause/resume reach a pipeline that is still preparing**: the processes of a
  start are recorded as soon as each track spawns (`setPendingProcess`), so
  pause/resume freeze and continue them before the stream is registered as
  active; the registered stream re-applies a pending pause. Before, pause only
  answered "will be paused as soon as the video starts" and playback kept
  running until both tracks were ready.
- **No second pipeline for seek + volume**: `applyVolumeLive` skips while a
  restart is in flight or started less than 3 s ago (the seek restart already
  reads the new volume).
- **Direct-HLS items download once**: when `audioUrl === streamUrl` the audio
  track reuses the video temp file and waits for the video download to complete
  instead of downloading the whole video a second time (measured 571 MB extra,
  ~40 s start). The sync gate timeout rises to 60 s for that case and is
  released if a track fails.
- Harness/SPEC updated to the current commands and status fields
  (`hero-set-me/-reset-me/-files/-list`, `castmate-status`, `vid-remove`
  position 2), version expectations come from `EXPECTED_JSON`, video source
  from `VID_URL`.

## [0.5.8] - 2026-12-22

### Fixed

- **Viewer HLS tee no longer kills the RTP stream**: the audio source is probed
  for an audio stream first (a video-only HLS variant made ffmpeg exit 234 with
  "Stream map '' matches no streams") and the audio map is optional (`1:a:0?`).
  A failed probe costs the viewer HLS its audio, never the stream, and the
  probe also removes the second network read of the same CDN segments.
- **Live resync can no longer be a silent no-op**: `restartAt` reports whether
  it restarted (false when the queue has no current item) and the resync logs a
  skip instead of claiming a restart; the old pipeline's drift samples can no
  longer overwrite the delay the resync just set.
- **Resync no longer fires on the first noisy reading**: the lag must be over
  the threshold for two consecutive 5 s ticks and the audio must have played at
  least 8 s (the old check restarted the pipeline seconds after start during
  encoder warm-up).
- **Transcode declaration matches the router**: transcode mode declares
  Baseline 3.1 (`42e01f`) again and the encoder is pinned to it (`-level 3.1`,
  at most 1280x720, `-r 30` on the RTP output). A resolution-derived level
  (`42e028` for 1080p) matched no router codec; the producer fell back to the
  router's `42e01f` entry while the bitstream was level 4.0. The caps also cut
  encoder load (1080p60 transcode could not hold real time on the test box).
- **Copy mode falls back to transcode** when the probed source profile-level-id
  is not offered by the router (instead of declaring the router's first entry).

## [0.5.7] - 2026-12-22

### Fixed

- **A/V lag measurement no longer feeds its own correction**: `time=` is the
  output timestamp, so the applied `adelay` showed up as "drift" and the delay
  ratcheted upward. Lag is derived from the delay-neutral pipeline start
  (`updatedAt - time`), corrected with the right sign, with a 40 ms tolerance
  and sampling across the stream; the first correction may jump, later ones stay
  step-limited. Full-download mode adapts as well and uses a mode-aware base
  delay (600 ms transcode / 60 ms copy). A lag above 900 ms during playback
  restarts the pipeline at the current position with a corrected delay (30 s
  cooldown).
- **Short clips failed to start**: the buffer wait demanded 10 MB and ignored a
  finished download; a completed download now counts as ready.
- **Progressive mode waited for the full download** (120 s block): removed; ffmpeg
  starts on the initial buffer while yt-dlp keeps writing.
- **Mode flags ignored the setting**: `fullDownloadModePassed` was hardcoded
  `true`, so progressive streams never used `-max_muxing_queue_size`.
- **Copy mode codec probe**: download is locked to the probed format; a failed
  probe falls back to transcode instead of declaring a guessed profile.
- **Pause actually pauses**: pause/resume freeze the ffmpeg pipelines
  (SIGSTOP/SIGCONT) in addition to the RTP producers; teardown sends SIGCONT
  before SIGTERM.
- **Seek reuses the download**: completed downloads move to a small cache
  (video + audio per item, max 6 files, 6 h) and are reused when a seek or live
  volume change restarts the pipeline; temp files are removed after playback.
- **Audio drain**: the second track may finish its last packets (up to 1.5 s)
  instead of being cut off.
- **Live volume**: a volume change during playback restarts at the current
  position when the download is cached (3 s cooldown), otherwise it applies with
  the next video.
- **Reconnect**: a closed producer is detected by the 5 s loop and the pipeline
  restarts at the current position (30 s cooldown).
- **Crash vs. end**: a non-clean ffmpeg exit no longer auto-advances; the
  watchdog retries at the current position, the fatal path skips to the next
  item. Watchdog end detection handles unknown duration and seeked streams.
- **Cancel during preparation**: stop / new start / voice close abort an
  in-flight start (AbortSignal, yt-dlp killed, partial files removed).
- **Failure message**: a `/vid-watch` resolve/start error is posted into the
  channel as a plugin reply (HTML-escaped).
- **End of playback**: skipping the last item or reaching the end of the queue
  tears the pipeline down; removing the current item skips to the next video.
- **Host-only commands**: `/vid-pause`, `/vid-resume`, `/vid-skip`, `/vid-stop`,
  `/vid-volume` and `/vid-remove` enforce the host rule like the UI.
- **Queue**: `/vid-watch` while playing queues the item (REQ-004); REQ-035
  updated accordingly.
- **Settings**: `defaultVolume` applies to new channels; the dead `syncMode`
  setting was removed; a failed start no longer clears the queue; the 2 s
  settings poll is gone (SDK 2 `setting:set` covers it).
- **Temp sweep is per channel**: active streams' temp files and files younger
  than 10 minutes are protected.
- Removed duplicate transport/producer code from `StreamManager` and unused
  `monitorProcess*` helpers.

## [0.4.4] - 2026-12-10

### Added

- **Position memory across evenings:** the position of a video is saved on pause, on stop and when it ends, keyed by the stable video id (`vid:resume:<videoKey>` in `ctx.storage`) and resumes automatically the next time the video starts (`/vid-watch`, queue, vote winner). `/vid-watch <query> --from-start` (or `restart`) starts from the beginning. Positions older than 30 days are pruned on every write, so the map stays bounded; malformed storage rows are ignored instead of crashing.
- **Vote winner starts automatically:** when a `/vid-vote` ballot expires, the winner is started through the same shared play path as an explicit play and the channel gets the winner line with its vote count. A tie goes to the option named first in ballot order. A ballot without votes posts one honest message and starts nothing; `/vid-vote cancel` closes a ballot early (and starts nothing).

### Fixed

- **`/vid-volume` without an argument** reports the current level instead of returning a Zod error; `/vid-volume 75%` is accepted too.

## [0.4.3] - 2026-12-10

### Dokumentiert (kein Code)

- **Host-Befund externes Video:** Im echten Client meldet der Video-Producer `score=[]`,
  während Audio `[{ssrc:…, score:10}]` zeigt und die Video-RTP-Zähler
  `bytes=736019, packets=801` bereits Bytes und Pakete belegen. Folge: im Kanal kein Bild,
  nur die Plugin-eigene Seite (HLS-Player) zeigt Video. Der Befund mit Messwerten und
  Host-Datei:Zeile-Verweisen steht in `docs/HOST-FINDING-external-video.md`. Dies ist ein
  Host-Thema und wird nicht gepatcht.
- **Kein „Player öffnen"-Knopf:** SDK 0.0.33 bietet Plugin-Code keine Action, um eine
  Plugin-Seite zu öffnen (`TPluginActions` in `packages/shared/src/plugins/client-sdk.ts:53-91`);
  der einzige Weg ist heute der Sidebar-Eintrag des Hosts. Deshalb wurde nichts gebaut, was
  nicht funktioniert – Details im selben Dokument.

## [0.4.0] - 2026-12-10

### Added

- **Filmabend-Vorbereitung** (`/vid-schedule <HH:MM> [url...]`): füllt die Queue vorab und startet die Wiedergabe zur Serverzeit automatisch. Funktioniert ohne laufenden Stream, übersteht einen Server-Neustart (Persistenz über `ctx.storage`) und wiederholt einen fehlgeschlagenen Start bis zu fünfmal im Minutentakt.
- **Wer hat pausiert?** (`/vid-pause`, `/vid-resume`, `/vid-skip`): merkt sich den auslösenden Nutzer und postet „Pausiert von X" / „Fortgesetzt von X" / „Übersprungen von X" - ohne Wiederholung bei der gleichen Aktion.
- **Weiterschauen**: merkt die Position pro Video (stabile Video-ID + Sekunde), schlägt beim erneuten `/vid-watch` „Weiter bei 12:34? /vid-resume" vor und startet ein neues Video bei 0.
- **Abstimmung** (`/vid-vote <url...>`, `/vid-vote <nummer>`): legt eine Abstimmung an, schließt sie nach Ablauf (`voteDuration`, Default 60 s) und startet den Gewinner automatisch. Bei Gleichstand gewinnt die zuerst genannte Option.
- **Marker** (`/vid-mark [name]`, `/vid-marks`, `/vid-jump <n>`): setzt einen Marker an der aktuellen Position, listet ihn und springt für alle Zuschauer über den bestehenden Seek-Pfad.
- **Plauderpause** (`/vid-talk [sekunden]`): pausiert das Video für X Sekunden (Default 120, Einstellung `talkPauseSeconds`) und setzt danach automatisch fort.

### Unchanged

- Die Medienpipeline (ffmpeg-Argumente, HLS-Ausgang, Per-Output-Mapping, Codec-Deklaration) ist unverändert.

## [0.3.8] - 2026-12-09

### Fixed

- The viewer player had no audio at all. Stream options in one ffmpeg call are
  per output, so the `-an` of the RTP output also muted the HLS output, and
  without an explicit `-map` ffmpeg's per-output default selection fed the
  audio into the RTP muxer instead ("Only one stream supported in the RTP
  muxer"). Both outputs now map explicitly: RTP `-map 0:v:0` (the room keeps
  hearing the separate audio producer), HLS `-map 0:v:0 -map 1:a:0` with AAC
  96k. Verified over the real stream route: the served segment carries
  `Video: h264` **and** `Audio: aac (LC), 44100 Hz, mono, 81 kb/s`
- Copy mode served the viewer player without its own video codec options, so
  the HLS output silently re-encoded with ffmpeg's default encoder while the
  RTP output copied. The HLS output now repeats `-c:v copy` in copy mode and
  the full libx264 settings in transcode mode

### Added

- `lowLatency` setting (boolean, default `false`): in transcode mode it forces
  a 1 s keyframe grid (`-g 25 -keyint_min 25`) so HLS segments really are 1 s
  (`#EXT-X-TARGETDURATION:1`, measured). In copy mode it changes nothing: HLS
  segments can only end on a source keyframe, so a YouTube source with an ~8 s
  GOP yields 8 s segments no matter what (`-hls_time 1` is unenforceable there
  without re-encoding). Documented in the README with measured numbers
- The viewer HLS output is covered by unit tests: per-output stream mapping in
  both pipelines, no audio map without an audio source, and `lowLatency` being
  a no-op in copy mode

### Hardened

- `getSettingValue` failures can no longer empty the UI: the `showPlayerStats`
  read is wrapped, so a throwing settings accessor costs one stat line instead
  of rejecting the whole `vid:state` snapshot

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
