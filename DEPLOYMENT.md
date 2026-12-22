# Deployment — sharkord-vid-with-friends

Standard-Checkliste für jedes Release (Teststack sandbox120, `~/stacks/sharkord`).

## 1. Build und Tests

```bash
bun test tests/unit
bun run build (erzeugt dist/sharkord-vid-with-friends)
```

Das Plugin-Archiv bleibt binary-frei; ffmpeg/yt-dlp werden bei Bedarf vom Plugin selbst installiert.

## 2. Ausrollen

```bash
tar czf /tmp/sharkord-vid-with-friends.tgz -C dist/sharkord-vid-with-friends .
scp /tmp/sharkord-vid-with-friends.tgz sandbox120:~/stacks/sharkord/plugins/sharkord-vid-with-friends.tgz
ssh sandbox120 'cd ~/stacks/sharkord && docker compose up -d && docker compose restart sharkord'
```

Vor dem Update `plugins/` sichern (nicht innerhalb von `plugins/`), Plugin-Update nur als `.tgz` ablegen — kein manuelles Entpacken.

## 3. Verifizieren

```bash
ssh sandbox120 'docker logs sharkord-compose | grep 'Plugin loaded: sharkord-vid-with-friends''
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4991/healthz   # 200
```

Admin-Befehle prüfen: /vid-cookies, /vid-install-deps, /vid-bugreport, /vid-debug-cache (alle MANAGE_PLUGINS). ffmpeg/yt-dlp: in den Einstellungen dependencyInstall=install setzen, /vid-install-deps ausführen (prüft HTTPS, SHA-256, -version; optional ffmpegPath/ffmpegTimeoutMin).

## 4. Konventionen (Plugin-Suite)

- Admin-Befehle: `requires: MANAGE_PLUGINS` in der Registrierung **und** `isPluginAdmin(ctx, userId)` im Handler (`src/utils/permissions.ts`, Meldung `You do not have access to this command.`).
- Dependency-Schema: Settings `dependencyInstall` (Freigabe exakt `install`), `ffmpegDownloadUrl`, `ffmpegDownloadSha256`, `ffmpegPath`, `ffmpegTimeoutMin` (1–60, Default 10); Ziel `<dataPath>/bin`; Prüfungen HTTPS, SHA-256, `-version`, atomar 0755; Gate wird nach Erfolg geleert.
- CHANGELOG-Einträge als `## [x.y.z] - YYYY-MM-DD`; README Englisch, übrige Doku Deutsch; Commit-Messages Englisch.
