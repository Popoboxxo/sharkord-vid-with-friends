# Sharkord Plugin Standard (Suite-Konventionen)

Verbindliche Konventionen fuer alle Plugins der Suite (`sharkord-vid-with-friends`,
`sharkord-hero-introducer`, `sharkord-CastMate`). Vorschlag zur Uebernahme als
allgemeiner Sharkord-Plugin-Standard; Aenderungen nur in allen drei Repos zusammen.

## 1. Aufbau
- `src/index.ts` (Export `onLoad`/`onUnload`), `src/server.ts` (Runtime/Registrierung), `src/types.ts` (Contract/Typen).
- Unterordner: `src/commands/` (je Datei Registerfunktionen), `src/actions/`, `src/services/` (Fachlogik),
  `src/handlers/`, `src/utils/` (querschnittliche Helfer), `src/ui/` + `src/client/` (Frontend), `tests/unit|integration|ui`.
- Tests: `bun test`, Build: `bun run build`, Typpruefung: `bun run lint` (`tsc --noEmit`) — muss fehlerfrei sein.

## 2. Commands & Actions
- Namen: Commands `<plugin-prefix>-<verb>[-<objekt>]` (`vid-*`, `hero-*`, `castmate-*`), Actions `<plugin>:<verb>` (`vid:*`, `hero:*`, `castmate:*`).
- `ephemeral` immer explizit setzen: `true` fuer Admin-/persoenliche/Diagnose-Ausgaben (Pfade, IDs, Listen, Konfiguration), `false` fuer oeffentliche Wiedergabe-Statusbefehle.
- Args: `{ name, description, type: "string"|"number", required, ... }`; Pflichtangaben validieren und mit Hilfetext antworten.

## 3. Berechtigungen (zweistufig)
1. Registrierung: `requires: MANAGE_PLUGINS` (Host-Gate).
2. Handler: `if (!(await isPluginAdmin(ctx, invoker.userId))) return ADMIN_ONLY_MESSAGE;`
   aus `src/utils/permissions.ts` (`ADMIN_ONLY_MESSAGE = "You do not have access to this command."`).
   Gilt fuer alle Admin-Befehle; zusaetzliche fachliche Rechte (z. B. `SHARE_SCREEN`, Rollen) bleiben plugin-spezifisch.

## 4. Settings
- Keys: camelCase, englische technische Begriffe (`ffmpegPath`, `dependencyInstall`, `maxBitrateKbps`).
- Namen/Beschreibungen: **Deutsch** (einheitliche UI-Sprache der Suite); README bleibt Englisch, uebrige Doku Deutsch, Code-Kommentare/Commits Englisch.
- Typen: `string`, `number`, `boolean`, `enum`, `secret` (nur fuer Zugangsdaten).
- Zahlenwerte werden im Code geklemmt: `clampNumber(value, min, max, fallback)` aus `src/utils/numbers.ts`.
- Secrets/Defaults: keine echten Geheimnisse in Defaults; leere Werte erlauben und dokumentieren.

## 5. Dependency-Schema (ffmpeg / yt-dlp / ffprobe)
- Settings in jedem Plugin: `dependencyInstall` (Freigabe: exakt `install`, danach automatisch geleert),
  `ffmpegDownloadUrl`, `ffmpegDownloadSha256` (gepinnte Raw-Assets der Server-Plattform), `ffmpegPath` (Override),
  `ffmpegTimeoutMin` (1-60, Default 10); Plugins mit ffprobe zusaetzlich `ffprobeDownloadUrl`, `ffprobeDownloadSha256`.
- Befehl: `/<plugin>-install-deps` (Admin, ephemeral). Download nur bei gesetztem Gate; Pruefungen:
  HTTPS, 64-Hex-SHA-256, Groessengrenze, `-version`-Testlauf; atomar Temp+`rename`, Modus 0755; Mismatch schreibt nichts.
- Ziel: `<pluginData>/bin/<binary>`; Lookup-Reihenfolge Setting/Env -> `bin` -> PATH.
- Plugin-Archiv bleibt binary-frei. Gepinnte Versionen/Hashes stehen in `DEPENDENCIES.md` (alle drei Repos synchron pflegen).

## 6. Fehler, Logging, Sicherheit
- Fehlermeldungen normalisieren mit `errorMessage(err)` aus `src/utils/error.ts`; nie Secrets/Payloads loggen.
- Log-Praefix: `[<plugin-id>]`, z. B. `[sharkord-castmate]`, `[sharkord-hero-introducer]`, `[sharkord-vid-with-friends]`.
- Keine Pfad-Traversal-Luecken (Dateinamen aufloesen + innerhalb des Zielordners pruefen), URL-Redaktion in Logs (`redactUrl`-Muster), Auth-Vergleiche timing-safe.

## 7. Doku & Releases
- README Englisch (Befehle, Settings, Betrieb); `DEPLOYMENT.md`, `DEPENDENCIES.md`, `STANDARD.md`, Changelog Deutsch.
- CHANGELOG-Eintraege: `## [x.y.z] - YYYY-MM-DD` mit `Added/Changed/Fixed`.
- Version in `package.json` und Manifest synchron; Release ueber Feature-Branch + PR, nie direkt auf `main`.
- Jedes Release: Tests gruen, `bun run lint` sauber, Build, Deploy-Checkliste (`DEPLOYMENT.md`), Live-Check der Befehle.
