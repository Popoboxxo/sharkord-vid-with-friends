# Gepinnte Abhaengigkeiten (kanonische Tabelle)

Gilt fuer alle drei Suite-Plugins gemeinsam; Aenderungen in **allen** Repos zur selben Zeit vornehmen
und danach `bun test` + `bun run build` laufen lassen. Die Tabellen unten sind die Quelle, gegen die
`tests/unit/dependencies-doc.test.ts` die Build-Konstanten prueft.

Bezugs-URL-Muster:
- ffmpeg/ffprobe: `https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/<asset>` (Raw-Asset, kein .gz)
- yt-dlp: `https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/<asset>`

## ffmpeg (ffmpeg-static b6.1.1)

| tool | platform | asset | sha256 | bytes |
|---|---|---|---|---|
| ffmpeg | linux-x64 | ffmpeg-linux-x64 | e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99 | 79826272 |
| ffmpeg | linux-arm64 | ffmpeg-linux-arm64 | 6bb182d0d75d23028db82e9e4f723ca69b853d055698486e6984ddb2c06fb8ce | 51134160 |
| ffmpeg | win32-x64 | ffmpeg-win32-x64 | 04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00 | 82797568 |
| ffmpeg | darwin-arm64 | ffmpeg-darwin-arm64 | a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584 | 45568216 |
| ffmpeg | darwin-x64 | ffmpeg-darwin-x64 | ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894 | 78862176 |

## ffprobe (ffmpeg-static b6.1.1; Settings ffprobeDownloadUrl / ffprobeDownloadSha256)

| tool | platform | asset | sha256 | bytes |
|---|---|---|---|---|
| ffprobe | linux-x64 | ffprobe-linux-x64 | 4f231a1960d83e403d08f7971e271707bec278a9ae18e21b8b5b03186668450d | 79665792 |
| ffprobe | linux-arm64 | ffprobe-linux-arm64 | d17ae9b4c297d48e2521ba14e417bb0537c6ff77c584cdbcd6bb0d8d0307a2e8 | 50994160 |
| ffprobe | win32-x64 | ffprobe-win32-x64 | 3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4 | 82668032 |
| ffprobe | darwin-arm64 | ffprobe-darwin-arm64 | bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64 | 45528808 |
| ffprobe | darwin-x64 | ffprobe-darwin-x64 | fa3add0ce901f7241abe0dfc0155d958fc834aca3f8ce61f87cc712ae669c1e0 | 78780408 |

## yt-dlp 2026.12.12 (nur vid)

| tool | platform | asset | sha256 | bytes |
|---|---|---|---|---|
| yt-dlp | linux-x64 | yt-dlp_linux | 57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a | 41443808 |
| yt-dlp | linux-arm64 | yt-dlp_linux_aarch64 | 13bfe554bc33a4c476a57f95484ddc3003a67d57381002ce2193005b84cbb81a | 40853744 |
| yt-dlp | win32-x64 | yt-dlp.exe | 4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6 | 23676803 |
| yt-dlp | darwin-arm64 | yt-dlp_macos | 1f5896e8d8f6a29c97ce1b9831923284cbe852d086a52b9d7286065e5bbed619 | 37929376 |
| yt-dlp | darwin-x64 | yt-dlp_macos | 1f5896e8d8f6a29c97ce1b9831923284cbe852d086a52b9d7286065e5bbed619 | 37929376 |

Regeln:
- Nur Raw-Assets, Ziel `<pluginData>/bin`, Pruefung HTTPS + SHA-256 + `-version` vor dem Schreiben.
- `tests/unit/dependencies-doc.test.ts` bricht, sobald Code-Tabellen und diese Datei auseinanderlaufen.
