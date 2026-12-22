# Deployment-Best-Practices

Diese Regeln gelten für dieses Plugin bei jedem Release. Sie stehen bewusst im
Repo und nicht nur im Kopf: die meisten Ausfälle der letzten Runden hatten eine
dieser Ursachen.

## 1. Artefakt klein halten - keine Laufzeit-Binaries

Kein ffmpeg, kein yt-dlp, kein node im `.tgz`. Das Artefakt enthält Code,
Manifest und UI - sonst nichts. Die Binaries holt der Compose-Stack beim
Deploy (`deploy/compose/tools-bootstrap.sh`, idempotent, prüft `--version`).

**Warum:** ein 230-MB-Artefakt pro Plugin-Version ist bei vier Plugins nicht
mehr zu pflegen, und Architektur-Binaries gehören nicht in ein Plugin.

## 2. Version aus der Quelle, nicht im Manifest von Hand

Version wird in `package.json` (bzw. der Quelle, die der Build liest) erhöht.
Nach dem Build prüfen:

```bash
python3 -c "import json;print(json.load(open('dist/<id>/manifest.json'))['version'])"
```

## 3. Vor jedem Deploy: Tests und Build grün

```bash
bun test          # 0 Failures, Anzahl wächst bei neuen Features
bun run build
```

Keine gelöschten, übersprungenen oder abgeschwächten Tests. Wenn sich
Verhalten bewusst ändert, wird die Erwartung angepasst und im Commit begründet.

## 4. Deploy ist deklarativ, nicht handarbeit

```bash
cd deploy/compose
./pack-plugins.sh     # baut alle Artefakte, prüft jede manifest.json
docker compose up -d  # Installer spiegelt ./plugins in das Volume
docker compose logs plugins | grep -E "installiert|entfernt"
```

Der Installer leert jedes Plugin-Verzeichnis vor dem Entpacken und entfernt
Verzeichnisse ohne Artefakt. Nach dem Datei-Update lädt ein Plugin-Toggle die
neue Version - ein Container-Neustart ist nicht nötig.

## 5. Nach dem Deploy verifizieren, nicht hoffen

Drei Belege, immer:

1. `curl -s -o /dev/null -w "%{http_code}" /healthz` → `200`
2. Log: `Plugin loaded: <id>@v<version>`
3. Die Befehle/Actions des Plugins sind registriert (`plugins.getCommands`)

Ein „installiert" im Installer-Log ist noch kein laufendes Plugin.

## 6. Ehrlichkeit im Fehlerfall

Wenn eine Voraussetzung fehlt (ffmpeg, MediaMTX, Publisher, Voice-Runtime),
sagt das Plugin das - und behauptet nicht „live". Fehlermeldungen nennen die
Ursache und einen nächsten Schritt, keine Zod-Rohtexte.

## 7. Keine Geheimnisse im Client

Das Client-Bundle ist anonym abrufbar. Keine Tokens, keine Secrets, keine
absoluten Pfade. Vor dem Release:

```bash
grep -c "/home/\|/opt/\|secret" dist/<id>/client/*.js
```

## 8. Rückweg ist ein Befehl

Alte `.tgz` behalten, `docker compose up -d`, fertig. Wer keinen Rückweg hat,
zögert im Ernstfall zu lange.

## 9. Laufzeit-Konfiguration gehört auf den Stack

Cookies, Config, Zeitlimits: in `deploy/compose/` (z. B. `yt-dlp/config`),
nicht ins Plugin. Dann ist eine Änderung ein Dateitausch plus Neustart - kein
Release.


## Plugin-spezifisch: vid-with-friends

- **yt-dlp braucht eine JS-Runtime** (`--js-runtime /opt/tools/node`), sonst
  scheitert schon das Auflösen mit „No title found in player responses".
- **YouTube-Bot-Wall:** ohne Cookies antwortet der Extractor mit „Sign in to
  confirm you're not a bot". Cookies liegen in `deploy/compose/yt-dlp/` und
  werden über `./set-cookies.sh` gesetzt - nie ins Repo.
- **Wartezeit auf die ersten Daten:** 90 s (nicht 30 s). Bei Drosselung
  tröpfeln die Daten, und ein zu früher Abbruch sieht wie ein Defekt aus.
- **HLS-Ausgang** muss Bild *und* Ton tragen; ein Segment ohne AAC ist stumm.
