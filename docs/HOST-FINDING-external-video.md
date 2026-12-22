# Host-Befund: externer Videostream im Kanal ohne Bild

Stand: 2026-12-10 · Sharkord v0.0.33 (Plugin SDK 2) · Plugin `sharkord-vid-with-friends`

## Kurzfassung

- Der Host zieht für einen externen Stream eine Kachel auf (`external-stream-card.tsx`) und
  rendert darin eine `<video>`-Fläche – aber nur, wenn die Videospur auch im Client ankommt.
- Im echten Client gemessen: `Video Producer score=[]`, während der Audio-Producer
  `[{ssrc:…, score:10}]` meldet und die Video-RTP-Zähler bereits Bytes/Pakete zeigen.
  Ergebnis: im Kanal kein Bild, nur die Plugin-eigene Seite (HLS-Player) zeigt Video.
- **Dies ist ein Host-Thema und wird hier nicht gepatcht.** Das Plugin liefert die
  Dokumentation und zeigt Video auf seiner eigenen Seite.

## Messwerte (echter Client)

| Messung | Wert |
|---|---|
| Video Producer score | `[]` |
| Audio Producer score | `[{ssrc:…, score:10}]` |
| Video RTP Stats | `bytes=736019, packets=801` |

Gegenprobe in der Plugin-eigenen Wiedergabe: der HLS-Player spielt dasselbe Video mit Bild und
Audio ab – der Encoder-Ausgang ist also in Ordnung, es fehlt nur die Spur im Kanal.

Die Zeilen stammen aus dem Plugin-Monitoring (Debug-Log), nicht aus dem Host:

- Video-Score-Event: `src/services/monitoring.ts:28-29`
- Audio-Score-Event: `src/services/monitoring.ts:49-50`
- Health-Check `Video Producer … score=…`: `src/services/monitoring.ts:93`
- Health-Check `Video RTP Stats: bytes=…, packets=…`: `src/services/monitoring.ts:101`
- Audio-Gegenstücke: `src/services/monitoring.ts:118` und `:125`
- Aufgehängt beim Streamstart: `src/services/streaming.ts:248-249`

## Was die Zahlen bedeuten — und was nicht

Gemessen ist: Mediasoup hat für den Video-Producer zum Messzeitpunkt **keinen bewerteten
RTP-Strom** gemeldet, während `producer.getStats()` schon `bytes=736019, packets=801` zählte,
und der Audio-Producer wurde mit Score 10 bewertet.

Wichtig: Der **Producer-Score bewertet den Empfang vom Sender** (ffmpeg → Mediasoup), nicht, ob
ein Client den Stream abonniert hat. `score=[]` belegt also nicht direkt „der Client abonniert
nicht". Abgeleitet ist: die Kachel bleibt ohne Bild, weil die Videospur im Client nicht an der
`<video>`-Fläche ankommt (`hasExternalVideoStream` bleibt falsch, s. u.). Welcher Schritt genau
zwischen Producer und Client scheitert, ist ohne Client-Log offen – die Host-Stellen, an denen
es entschieden wird, stehen unten.

## Wo das im Host entschieden wird

Pfade relativ zum Host-Repo (Sharkord v0.0.33). Die Quellen wurden als Kopie geprüft, nicht
verändert.

**Server-Seite**

- `apps/server/src/runtimes/voice.ts:981-984` – der öffentliche Stream trägt
  `tracks: { audio, video }` aus den vorhandenen Producern.
- `apps/server/src/runtimes/voice.ts:1153-1157` – für einen neuen externen Video-Producer wird
  `VOICE_NEW_PRODUCER { kind: EXTERNAL_VIDEO }` veröffentlicht.
- `apps/server/src/runtimes/voice.ts:1168-1171` – die Track-Flags werden beim Update nachgeführt.
- `apps/server/src/runtimes/voice.ts:1238-1240` – `getRemoteIds` liefert die externen Stream-IDs
  an den Client.
- `apps/server/src/runtimes/voice.ts:1244-1254` – `getExternalStreamTracks(streamId)` kennt
  `audio`/`video` pro Stream.
- `apps/server/src/routers/voice/consume.ts:36-58` – `router.canConsume(...)` entscheidet über das
  Abo; bei `false` antwortet der Host mit `PRECONDITION_FAILED` („Your browser can't play the
  video codec this stream uses."). Die Meldung nennt Codec-Parameter nur im Server-Log.
- `apps/server/src/routers/voice/produce.ts:64-68` – normales Producer-Event (zum Vergleich).

**Client-Seite**

- `apps/client/src/components/voice-provider/index.tsx:1449` – `consumeExistingProducers` wird
  **nur** mit den RTP-Capabilities aufgerufen.
- `apps/client/src/components/voice-provider/hooks/use-transports.ts:486-494` – dadurch ist
  `externalStreamTracks` immer `undefined`.
- `apps/client/src/components/voice-provider/hooks/use-transports.ts:530-539` – deshalb wird für
  externe Streams Audio **und** Video versucht (`tracks?.video !== false`).
- `apps/client/src/components/voice-provider/hooks/use-transports.ts:449-453` – erfolgreiche
  Consumer landen für externe Arten in `addExternalStreamTrack`.
- `apps/client/src/components/voice-provider/hooks/use-transports.ts:455-467` – ein
  `PRECONDITION_FAILED` wird nur als „unplayable" markiert, ohne Codec-Hinweis im UI.
- `apps/client/src/components/voice-provider/hooks/use-voice-events.ts:78` und `:116` – neue
  Producer werden über `onNewProducer` nachgezogen.
- `apps/client/src/components/voice-provider/hooks/use-remote-streams.ts:22-42` – dort entsteht
  `externalStreams[streamId].videoStream` (sonst nichts).
- `apps/client/src/components/channel-view/voice/hooks/use-voice-refs.ts:70-73` – liest genau
  diesen `videoStream`; `:158-164` weist ihn dem `<video>`-Element zu.
- `apps/client/src/components/channel-view/voice/external-stream-card.tsx:177-181` – die Kachel holt
  sich die Refs; `:247` `hasVideo = stream.tracks?.video && hasExternalVideoStream`;
  `:331-337` rendert die `<video>`-Fläche nur bei `hasVideo`.

## Einordnung

Der Host hat die Bausteine für ein Video-Abo, aber der Weg ist fragil: die Track-Flags aus
`getExternalStreamTracks` erreichen den Client nicht, und ein gescheitertes Abo (z. B. wegen
H.264-Profil/Level oder Payload-Type) bleibt für den Nutzer ein leeres Kachelfeld mit einer
generischen Fehlermeldung. Für den Betreiber ist das aus dem Plugin heraus nicht behebbar.

## Zusatz-Befund: kein Weg, eine Plugin-Seite aus Plugin-Code zu öffnen

Ein `chat_actions`-Knopf „Player oeffnen" wäre nur umsetzbar, wenn Plugin-Code die Plugin-Seite
des Hosts aktivieren könnte. In SDK 0.0.33 gibt es dafür keine Action:

- `packages/shared/src/plugins/client-sdk.ts:53-91` – `TPluginActions` kennt nur `sendMessage`,
  `selectChannel`, `executePluginAction`, `fetchPluginRoute`, `getUserData`, `setUserData`,
  `onPush`, `notify`, `onNotificationClick`. Keine Navigation.
- `packages/shared/src/plugins/client-sdk.ts:148-160` – `TPluginHooks` ebenso: kein Öffnen einer Seite.
- `apps/client/src/features/server/plugins/plugin-store.ts:21-74` – die Implementierung dieser Actions.
- `apps/client/src/features/server/plugins/plugin-store.ts:83-97` – der ganze an Plugins übergebene Store.
- `apps/client/src/components/left-sidebar/plugin-buttons.tsx:54-62` – **einziger** Aufrufer von
  `setActiveFullscreenPluginId`.
- `apps/client/src/features/server/actions.ts:64-73` und
  `apps/client/src/features/server/slice.ts:999-1007` – der Redux-Weg dahinter;
  `slice.ts:179-185` schließt dabei die Hauptansichten.
- `apps/client/src/screens/server-view/content-wrapper.tsx:63-77` – gerendert wird die Seite dort.

Deshalb wurde **kein Knopf** ergänzt: nichts Kaputtes bauen, keine erfundene API. Was heute geht:
der Player ist über den Host-Eintrag in der linken Sidebar erreichbar (FULL_SCREEN bzw.
`pages`). Was nicht geht: eine Abkürzung aus dem Composer, solange der Host keine
Navigations-Action anbietet. Sobald `TPluginActions` so etwas bekommt, ist der Knopf eine
Zeile in `src/client/index.tsx`.

## Konsequenz für das Plugin

- Kein Host-Patch, kein Umweg über interne Redux-Pfade.
- Der Player bleibt die Plugin-eigene Seite (HLS über `ctx.http`-Route,
  `src/server/index.ts:132`, Player in `src/client/video-stage.tsx`).
- **Dies ist ein Host-Thema und wird hier nicht gepatcht.**
