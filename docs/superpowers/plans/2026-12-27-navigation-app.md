# Piano Implementativo — App Navigatore (RenaultMMI)

> **Stato:** Pianificato (non ancora implementato) — Data: 2026-12-27
> **Obiettivo:** sostituire lo slot 2 della Home (`equalizer`) con un **Navigatore turn-by-turn ibrido** pensato per il display **1920×480 touch** e il **Raspberry Pi 5**, riutilizzando `gpsd`, la cache tile OSM offline-first e SQLite già presenti in `trip-service`.

---

## 1. Architettura complessiva

```mermaid
flowchart LR
  subgraph Pi5["trip-service (:4500)"]
    GPS["gpsd / DriveSimulator\n(LocationSource)"] --> NM["NavManager\n(guidance + off-route)"]
    NM --> DB["SQLite trips.db\n(nav_places v3)"]
    NM --> OSRM["OsrmRoutingProvider\n(online / locale)"]
    NM --> NOM["NominatimProvider\n(ricerca + POI)"]
    NM --> PF["TilePrefetcher\n(corridoio rotta)"]
    TC["TileCache\n/api/map/tiles/:z/:x/:y"]
  end

  subgraph UI["Frontend (1920×480)"]
    NM -- "SSE /api/events + /api/nav/*" --> HOOK["useNavigation()"]
    TC --> MAP["NavMapCanvas\n(SVG/CSS, no WebGL)"]
    HOOK --> VIEW["NavigationView\n(Crociera / Ricerca / TBT)"]
    HOOK --> VOICE["Voice & Chime Engine\n(WebAudio + TTS)"]
  end

  subgraph Main["Electron Main"]
    VOICE -- "IPC set-ducking" --> AUDIO["EntertainmentVolumeController\n(attenua musica, mai master)"]
  end
```

### Decisioni chiave
- **Zero nuovi processi sul Pi 5:** la navigazione vive nel modulo `services/trip-service/nav/` e condivide `LocationSource`, `TileCache`, `TilePrefetcher` e `trips.db`.
- **Zero dipendenze pesanti / zero WebGL:** la mappa live usa la stessa matematica Web Mercator (`services/shared/map-tiles.ts`) e gli stessi tile OSM scuri di `RouteMap.tsx`, evitando un secondo contesto WebGL sul Pi 5.
- **SSE leggero:** il frame `TripState` porta solo posizione live, stato guida compatto, step attivo, distanza alla svolta e `routeRevision` / `placesRevision`. La geometria completa della rotta viene caricata su `GET /api/nav/route` solo quando cambia `routeRevision`.
- **Ibrido vero + pronto al 100% offline futuro:** `RoutingProvider` e `GeocodingProvider` sono porte iniettabili con URL configurabili (`TRIP_NAV_OSRM_URL`, `TRIP_NAV_NOMINATIM_URL`). Se manca rete durante la scelta meta, il sistema attiva automaticamente la modalità `offline-bearing` (linea retta tratteggiata, bussola, distanza e tile dalla cache locale).
- **Audio indipendente:** gli annunci di svolta non toccano mai il volume di sistema (`master`); attenuano temporaneamente solo la sorgente entertainment attiva (ducking).

---

## 2. Moduli e file coinvolti

### A. Contratti condivisi & Matematica (`services/shared/`)
- **[NEW] `services/shared/nav-types.ts`** (browser-safe, zero import Node):
  - `LiveLocation`, `NavPlace`, `NavPlaceCategory` (`"home" | "favorite" | "recent" | "search" | "poi" | "pin"`).
  - `ManeuverType`, `ManeuverModifier`, `NavStep`, `NavRoute`.
  - `NavGuidanceState`, `NavAnnouncement` (evento discreto `id`, `kind`, `stepIndex`, `text`, `distanceM`), `NavVoiceMode` (`"voice" | "chime" | "muted"`).
  - `NavStateSummary` (incluso in `TripState` via `services/shared/trip-types.ts`).
- **[MODIFY] `services/shared/map-tiles.ts`**:
  - Aggiungere `planWebMercatorViewport(center, zoom, viewport, overscan?)` per mappe libere con pan/zoom continuo (`zoom 10..17`) e margine overscan per la rotazione *Direzione-Su*.
  - Aggiungere `projectGeoPoint(...)` e `viewportPointToGeo(...)` per posizionare marker e gestire il tap sulla mappa.

### B. Backend Navigazione (`services/trip-service/`)
- **[MODIFY] `services/trip-service/store/schema.ts`**:
  - Migrazione SQLite **v3** (`nav_places`: `id`, `label`, `subtitle`, `lat`, `lon`, `category`, `is_favorite`, `created_at`, `last_used_at`, `use_count`, con indici su `is_favorite` e `last_used_at DESC`).
  - La destinazione **Casa** viene letta live da `settings-service` (`homeGeofenceLat` / `homeGeofenceLon`) per mantenere una sola fonte di verità.
- **[NEW] `services/trip-service/nav/store.ts`**:
  - CRUD preferiti e cronologia recenti (deduplicazione entro 50 m / stesso nome, limite 50 recenti).
- **[NEW] `services/trip-service/nav/guidance.ts`** *(modulo puro, 100% unit-testabile)*:
  - Distanza Haversine, bearing iniziale, proiezione punto-su-polilinea (trova segmento più vicino, distanza laterale, progresso lungo la rotta).
  - Avanzamento step turn-by-turn, calcolo `distanceToNextManeuverM`, `remainingDistanceM`, `remainingDurationS`, `etaTimestamp`.
  - **Off-route:** scostamento `> 60 m` per `≥ 2` fix validi consecutivi → trigger ricalcolo (cooldown `10 s`).
  - **Arrivo:** entro `35 m` dalla destinazione → stato `arrived`.
  - **Soglie annunci:** emette eventi discreti a `500 m`, `200 m`, `50 m` (deduplicati per `(routeId, stepIndex, milestone)`), più `rerouting` e `arrived`.
  - **Fallback `offline-bearing`:** costruisce una `NavRoute` diretta quando il routing online fallisce.
- **[NEW] `services/trip-service/nav/providers.ts`**:
  - `RoutingProvider` + `OsrmRoutingProvider` (`/route/v1/driving/...?steps=true&geometries=geojson&overview=full`, timeout breve `5 s`, mapping manovre OSRM → `NavStep` con istruzioni localizzabili).
  - `GeocodingProvider` + `NominatimGeocodingProvider` (ricerca testuale + POI rapidi *Distributori* / *Parcheggi* attorno alla posizione corrente con `viewbox`, rate-limit 1 req/s, `User-Agent` dedicato).
- **[NEW] `services/trip-service/nav/manager.ts`**:
  - Ascolta ogni `LocationSample` dal `LocationSource` di `TripService` (quindi funziona identicamente con `gpsd` reale e con il simulatore!).
  - Al calcolo di una nuova rotta online, accoda la polilinea su `TilePrefetcher` per mettere in cache su disco i tile lungo il percorso (zoom 13–15) prima di perdere rete.
  - Contiene il mini-simulatore dev-only (`simulateRoute`) che fa "guidare" il marker lungo la rotta attiva a velocità reale/accelerata per testare ogni svolta e ricalcolo senza uscire dal garage.
- **[NEW] `services/trip-service/nav/routes.ts`**:
  - `GET /api/nav/state` — snapshot completo (location + guidance + active route)
  - `GET /api/nav/route` — rotta attiva completa (con geometria e step)
  - `POST /api/nav/route` — calcola e avvia rotta verso `destination` (salva automaticamente nei recenti)
  - `DELETE /api/nav/route` — annulla navigazione
  - `GET /api/nav/places` — `{ home, favorites, recents }`
  - `POST /api/nav/places` — `{ action: "favorite" | "unfavorite" | "delete-recent" | "clear-recents", ... }`
  - `GET /api/nav/search?q=...&category=...&lat=...&lon=...` — indirizzi e POI
  - `POST /api/nav/voice` — `{ mode: "voice" | "chime" | "muted" }`
  - `POST /api/nav/dev/simulate` — *(dev-only)* `start` / `stop` / `teleport` / `off-route`

### C. Audio Ducking & Annunci Vocali (`frontend/electron/` + `frontend/src/lib/nav/`)
- **[MODIFY] `frontend/electron/entertainment-audio.ts`, `main.ts`, `preload.ts`**:
  - Aggiungere `setDucking(active: boolean)` su `EntertainmentVolumeController` + IPC `entertainment:set-ducking`.
  - Quando `ducked === true`: applica il `30%` del volume corrente alla sorgente attiva (senza alterare `this.volume` mostrato nell'OSD né toccare il volume di sistema); al rilascio ripristina il volume originale. Se `interrupted === true` (chiamata in corso), il ducking è ignorato.
  - Opzionale IPC `nav:speak` in Electron main che, su Linux/Pi 5, invoca `espeak-ng` (se installato sul sistema, non bloccante e cancellabile) con fallback trasparente a `window.speechSynthesis` e, se nessuna voce è disponibile, al solo chime.
- **[NEW] `frontend/src/lib/nav/voice.ts`**:
  - Chime di svolta sintetizzati via Web Audio API (stesso pattern di `src/lib/phone/chime.ts`: preavviso morbido, svolta imminente doppio tono, arrivo, ricalcolo).
  - Formattazione frase in italiano/inglese per manovra + distanza (`"Tra 200 metri, gira a destra su Via Emilia"`).
  - Coordinatore che attiva `setDucking(true)` → chime + TTS → `setDucking(false)` (soppresso se c'è una telefonata attiva).

### D. UI Navigatore — 1920×480 Touch-First (`frontend/src/components/views/navigation/`)
- **Integrazione Shell & Home:**
  - `frontend/src/types/navigation.ts`: aggiungere `"navigation"` a `NavId`.
  - `frontend/src/data/apps.tsx` + `App.tsx`: sostituire lo slot `equalizer` con `navigation` (icona dedicata stile warm amber).
  - Traduzioni `it` e `en` complete.
- **Layout 1920×480:**
  - **Sfondo full-bleed — `NavMapCanvas.tsx`:**
    - Layer tile OSM scuro memoizzato (da `GET /api/map/tiles/:z/:x/:y` in service mode, fallback diretto in browser mock).
    - **Pan fluido** al trascinamento + **Zoom +/-** (`10..17`) + toggle **Nord-Su / Direzione-Su** (rotazione CSS GPU-only su contenitore overscan quadrato, zero redraw dei tile durante la rotazione!).
    - **Polilinea rotta** (ambra piena in turn-by-turn, tratteggiata in `offline-bearing`), marker freccia veicolo al centro (o leggermente decentrato a destra rispetto al pannello sinistro!), pin destinazione, tap lungo sulla mappa per puntare una meta manuale.
    - Badge discreto in basso a destra: scala metrica + stato GPS (`3D Fix` / `No GPS` / `Offline`).
  - **Pannello sinistro floating (`w-[460px]` glassmorphism scuro) — 3 stati:**
    1. **Crociera (`CruisePanel.tsx`):** pulsante ricerca grande *"Dove andiamo?"*, 4 tasti rapidi 1-tap (**Casa**, **Distributori**, **Parcheggi**, **Preferiti**), lista scorrevole **Recenti & Preferiti** (`useDragToScroll`).
    2. **Ricerca & Anteprima (`SearchOverlay.tsx`):** input + filtro POI + lista risultati con distanza dall'auto e pulsante stella (preferito) + `VirtualKeyboard` (`compact`) già presente nel repo; tap su un risultato → anteprima rotta con distanza, durata, badge Offline/Online e tasto grande **"Avvia"**.
    3. **Guida attiva (`GuidancePanel.tsx`):**
       - **Box manovra principale:** icona vettoriale svolta (`ManeuverIcon.tsx`, ad alto contrasto), distanza grande `tabular-nums`, nome strada, riga compatta *"Poi: …"* per la svolta successiva (o bussola + freccia direzionale in `offline-bearing`).
       - **Footer rotta:** ora di arrivo (ETA), tempo e km rimanenti, pulsante **Termina** ben spaziato e toggle 3-stati **Voce / Chime / Muto**.
  - **Colonna controlli mappa a destra:** `+`, `−`, **Nord/Direzione**, **Ricentra** (evidenziato in ambra quando la mappa è stata spostata a mano), **Cerca**.
- **Mock Mode & Debug:**
  - `frontend/src/data/navigation.mock.ts` + `useNavigation` hook (service-or-mock, stesso pattern di `useTripHistory`), con rotta demo pronta nell'area di Modena (`44.6471, 10.9252`) e modalità simulazione attivabile per testare la guida anche da browser senza Pi 5.

---

## 3. Fasi di implementazione e verifica

| Fase | Contenuto | Verifica |
| --- | --- | --- |
| **1. Contratti & Math** | `nav-types.ts`, estensione `map-tiles.ts` (viewport libero + overscan + inverse projection), migrazione SQLite v3 | Test unitari su proiezione, inverse projection, migrazione schema |
| **2. Backend `trip-service/nav`** | `NavStore`, `guidance.ts`, `OsrmRoutingProvider`, `NominatimGeocodingProvider`, `NavManager`, `/api/nav/*`, auto-prefetch corridoio, simulatore dev | Suite `services/test/navigation.test.ts` (guidance, off-route, fallback offline, HTTP routes, SQLite places) + `services` typecheck & build |
| **3. Audio Ducking & Voce** | `setDucking` in `entertainment-audio.ts` + IPC preload/main (`espeak-ng` opzionale), `lib/nav/voice.ts` (chime + TTS + formattazione frasi) | Test unitari su ducking/interrupted e scheduler annunci |
| **4. Motore Mappa Live** | `NavMapCanvas.tsx` (pan, zoom, Nord/Direzione-Su, polyline, marker veicolo, tap-to-pin, fallback radar) | Test logica pura viewport/heading + verifica fluida in browser |
| **5. UI Navigatore & Home** | `NavigationView` (Crociera, Ricerca + `VirtualKeyboard`, Guida TBT), `useNavigation`, `navigation.mock.ts`, slot 2 Home, i18n `it`/`en`, controlli sim nel `DebugPanel` | `frontend` test, `pnpm lint`, `typecheck`, test interattivo con simulatore di guida |
| **6. Rifinitura & Docs** | Aggiornamento `docs/raspberry-pi.md` (pacchetto opzionale `espeak-ng`, env var OSRM/Nominatim) e `TODO.md` | Full suite `pnpm test`, `pnpm lint`, build di entrambi i workspace |

---

## 4. Note per il Raspberry Pi 5
- **Online:** con hotspot del telefono attivo, OSRM calcola la rotta e `TilePrefetcher` salva subito su disco i tile lungo il tragitto; se il segnale sparisce in galleria o in montagna, la navigazione turn-by-turn continua senza interruzioni sulla geometria già caricata e sui tile in cache.
- **Voce su Debian Trixie (Pi 5):** `espeak-ng` (~5 MB, zero GPU) garantisce annunci affidabili anche se Chromium non espone voci `speechSynthesis`; se assente, il sistema usa automaticamente i chime Web Audio.
- **Upgrade futuro 100% offline:** basterà puntare `TRIP_NAV_OSRM_URL=http://127.0.0.1:5000` verso un container/demone `osrm-routed` con la mappa Italia su NVMe, senza cambiare una riga di codice nel frontend o in `guidance.ts`.
