# Gepinnte Abhaengigkeiten

Gilt fuer alle drei Suite-Plugins gemeinsam; Aenderungen in **allen** Repos zur selben Zeit vornehmen
und danach `bun test` + `bun run build` laufen lassen.

| Abhaengigkeit | Version | Bezug | Verwendung |
|---|---|---|---|
| ffmpeg | ffmpeg-static `b6.1.1` | `https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-<platform>-<arch>` (Raw-Asset) | vid, hero, CastMate |
| ffprobe | ffmpeg-static `b6.1.1` | `.../ffprobe-<platform>-<arch>` (Raw-Asset) | hero, CastMate (intern gepinnt, bewusst ohne eigene Settings) |
| yt-dlp | `2026.12.12` (`yt-dlp_linux` / `yt-dlp.exe` / `yt-dlp_macos`) | `https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/...` | vid |

SHA-256- und Groessenwerte stehen in den Build-Tabellen der Installer
(`src/services/dependency-install.ts` bzw. `src/services/ffmpeg-install.ts`) und sind die Defaults der
Settings `ffmpegDownloadUrl` / `ffmpegDownloadSha256` (vid zusaetzlich `ytDlpDownloadUrl` / `ytDlpDownloadSha256`).

Regeln:
- Nur Raw-Assets (keine `.gz`), damit das Schema in allen Plugins identisch ist.
- Pruefung immer ueber HTTPS + SHA-256 + `-version`-Testlauf; Ziel `<pluginData>/bin`.
- Update-Prozedur: Release-Digests von GitHub pruefen, Tabellen in allen drei Repos anpassen, `DEPENDENCIES.md`
  aktualisieren, Tests/Build in allen drei Repos, dann ausrollen.
