# Piano Implementativo — App Navigatore (RenaultMMI)

> **Stato:** Pianificato (non ancora implementato) — Data: 2026-12-27
> **Obiettivo:** sostituire lo slot 2 della Home (`equalizer`) con un **Navigatore turn-by-turn offline-first** progettato per il display **1920×480 touch** e il **Raspberry Pi 5**, alimentato da **PMTiles + MapLibre GL JS** per la cartografia vettoriale locale, **GNSS live da `vehicle-service` (`:4600`)**, e focus audio prioritizzato con Park Assist e chiamate HFP.

---

## 1. Architettura complessiva

```mermaid
flowchart LR
  subgraph Veh["vehicle-service (:4600)"]
    GPS["gpsd / CAN\n(unico owner hardware GNSS)"]
  end

  subgraph Trip["trip-service (:4500)"]
    NM["NavManager\n(guidance + off-route)"]
    DB["SQLite trips.db\n(nav_places v3 + cache ricerca)"]
    OSRM["RoutingProvider\n(Valhalla/OSRM locale o remoto)"]
    NOM["GeocodingProvider\n(FTS5 locale o Nominatim submit-only)"]
    PM["PMTiles HTTP Range Server\n/api/map/pmtiles (Italia ~1.5–2 GB)"]
  end

  GPS -- "SSE / feed posizione live" --> NM
  NM --> DB
  NM --> OSRM
  NM --> NOM

  subgraph UI["Frontend (1920×480)"]
    NM -- "SSE /api/events + /api/nav/*" --> HOOK["useNavigation()"]
    PM -- "Range HTTP locale (0 rete)" --> MAP["NavMapCanvas\n(MapLibre GL JS + PMTiles)"]
    HOOK --> VIEW["NavigationView\n(Crociera / Ricerca / TBT)"]
    HOOK --> VOICE["Voice & Chime Engine\n(WebAudio + TTS)"]
  end

  subgraph Main["Electron Main"]
    VOICE -- "IPC setDuckingSource('navigation', ...)" --> AUDIO["EntertainmentVolumeController\n(audio-focus ref-counted con Park Assist & HFP)"]
  end
```

### Decisioni chiave
- **Cartografia vettoriale offline — PMTiles + MapLibre GL JS (niente PNG raster ruotati via CSS):**
  - Un singolo archivio **PMTiles** dell'Italia (~1,5–2 GB su NVMe/SD, generato da Protomaps/Planetiler) servito via HTTP Range locale da `trip-service` sostituisce lo scaricamento massivo di PNG da `tile.openstreetmap.org`.
  - **Risolve la leggibilità in Direzione-Su:** ruotare via CSS un contenitore di PNG raster capovolge le etichette stradali e costringe a un'area overscan `1980×1980` molto onerosa per la GPU del Pi 5; MapLibre GL JS ruota la camera nativamente mantenendo sempre diritti nomi di vie, numeri civici e icone.
  - **Rispetto totale della OSM Tile Usage Policy:** zero prefetch massivo di corridoi su `tile.openstreetmap.org` (nessun rischio di ban HTTP 429/403). La cache SQLite `tiles.db` resta dedicata alla panoramica statica Nord-Su di `RouteMap.tsx` nello storico viaggi (o potrà convergere su PMTiles in futuro).
  - **Zero contesti WebGL concorrenti sul Pi 5:** `App.tsx` usa `<AnimatePresence mode="wait">` tra le schermate full-screen, quindi `CarView` (Three.js) e `NavigationView` (MapLibre GL JS) non sono **mai montati contemporaneamente** — un solo contesto WebGL attivo alla volta.
- **Unico owner GNSS in `vehicle-service` (`:4600`):**
  - La posizione live (`lat`, `lon`, `speed`, `heading`, `fixMode`) arriva da `vehicle-service` (`:4600`), che centralizza sia i frame CAN sia la connessione a `gpsd`. `trip-service` e `NavManager` consumano quel feed senza aprire una seconda connessione `gpsd` duplicata (in dev il simulatore rimane iniettabile tramite la stessa interfaccia).
- **Audio-focus prioritizzato e ref-counted (`setDuckingSource`):**
  - Al posto di un flag booleano globale `setDucking(active)` che rischia di sovrascriversi tra moduli concorrenti, `EntertainmentVolumeController` gestisce sorgenti nominate e ref-counted: `setDuckingSource("navigation", true/false)` si coordina con `"park-assist"` e con l'interruzione telefonica HFP secondo gerarchia stretta: **Chiamata HFP (pausa)** > **Park Assist (ducking prioritario)** > **Annunci Navigatore (ducking 30%)** > **Musica**.
- **Vincoli reali OSRM / Nominatim e percorso 100% offline:**
  - I server pubblici `router.project-osrm.org` e `nominatim.openstreetmap.org` sono istanze demo/community con policy restrittive: la ricerca testuale deve essere **solo su invio esplicito** (mai autocomplete tasto-per-tasto!), con rate-limit rigido `≤ 1 req/s`, `User-Agent` dedicato e **cache locale in SQLite** delle ricerche recenti.
  - `RoutingProvider` e `GeocodingProvider` sono porte iniettabili pensate per il passaggio diretto a produzione 100% offline su NVMe: **Valhalla** o **OSRM (`osrm-routed`)** locale per il calcolo rotte + indice **SQLite FTS5** locale di indirizzi e POI estratto offline da Geofabrik `.osm.pbf`. Se manca rete senza motore locale, il navigatore degrada automaticamente a `offline-bearing` (rotta diretta, bussola, distanza e mappa vettoriale PMTiles completa).
- **SSE leggero:**
  - Il frame `TripState` porta solo posizione live, stato guida compatto, step attivo, distanza alla svolta e `routeRevision` / `placesRevision`. La geometria completa della rotta viene caricata su `GET /api/nav/route` solo al cambio di `routeRevision`.

---

## 2. Moduli e file coinvolti

### A. Contratti condivisi & Geometria (`services/shared/`)
- **[NEW] `services/shared/nav-types.ts`** (browser-safe, zero import Node):
  - `LiveLocation`, `NavPlace`, `NavPlaceCategory` (`"home" | "favorite" | "recent" | "search" | "poi" | "pin"`).
  - `ManeuverType`, `ManeuverModifier`, `NavStep`, `NavRoute`.
  - `NavGuidanceState`, `NavAnnouncement` (evento discreto `id`, `kind`, `stepIndex`, `text`, `distanceM`), `NavVoiceMode` (`"voice" | "chime" | "muted"`).
  - `NavStateSummary` (incluso in `TripState` via `services/shared/trip-types.ts`).
- **[NEW] `frontend/src/lib/nav/map-style.ts`**:
  - Stile MapLibre GL JS scuro calibrato sulla palette warm amber/dark di RenaultMMI (strade ad alto contrasto notturno, zero filtri CSS invert), configurato con protocollo `pmtiles://` verso `/api/map/pmtiles` (e fallback stile vuoto / radar se il file `.pmtiles` non è presente).

### B. Backend Navigazione (`services/trip-service/` + feed GNSS da `vehicle-service`)
- **[MODIFY] `services/vehicle-service/`**:
  - Espone i fix GNSS live da `gpsd` (posizione, velocità, heading, qualità fix) nello stream SSE / stato di `vehicle-service` (`:4600`), eliminando connessioni `gpsd` duplicate.
- **[MODIFY] `services/trip-service/store/schema.ts`**:
  - Migrazione SQLite **v3**:
    - `nav_places` (`id`, `label`, `subtitle`, `lat`, `lon`, `category`, `is_favorite`, `created_at`, `last_used_at`, `use_count`, con indici su `is_favorite` e `last_used_at DESC`).
    - `nav_search_cache` (`query_norm`, `lat_bucket`, `lon_bucket`, `response_json`, `cached_at`) per evitare query ripetute a Nominatim e mantenere risultati recenti consultabili offline.
  - La destinazione **Casa** viene letta live da `settings-service` (`homeGeofenceLat` / `homeGeofenceLon`) per mantenere una sola fonte di verità.
- **[NEW] `services/trip-service/nav/store.ts`**:
  - CRUD preferiti, cronologia recenti (deduplicazione entro 50 m / stesso nome, limite 50 recenti) e cache risultati ricerca.
- **[NEW] `services/trip-service/nav/guidance.ts`** *(modulo puro, 100% unit-testabile)*:
  - Distanza Haversine, bearing iniziale, proiezione punto-su-polilinea (segmento più vicino, distanza laterale, progresso lungo la rotta).
  - Avanzamento step turn-by-turn, calcolo `distanceToNextManeuverM`, `remainingDistanceM`, `remainingDurationS`, `etaTimestamp`.
  - **Off-route:** scostamento `> 60 m` per `≥ 2` fix validi consecutivi → trigger ricalcolo (cooldown `10 s`).
  - **Arrivo:** entro `35 m` dalla destinazione → stato `arrived`.
  - **Soglie annunci:** eventi discreti a `500 m`, `200 m`, `50 m` (deduplicati per `(routeId, stepIndex, milestone)`), più `rerouting` e `arrived`.
  - **Fallback `offline-bearing`:** costruisce una `NavRoute` diretta quando il routing non è raggiungibile.
- **[NEW] `services/trip-service/nav/providers.ts`**:
  - `RoutingProvider`: `OsrmRoutingProvider` (compatibile con `osrm-routed` locale o istanza remota configurata via `TRIP_NAV_OSRM_URL`, timeout `5 s`) + adattatore opzionale `ValhallaRoutingProvider` (`TRIP_NAV_VALHALLA_URL`).
  - `GeocodingProvider`: `LocalFtsGeocodingProvider` (interrogazione istantanea su SQLite FTS5 locale se presente `~/.config/renault-mmi/maps/pois.db`) + `NominatimGeocodingProvider` (solo invio esplicito, mai autocomplete live, rate-limit `1 req/s`, `User-Agent` dedicato, cache locale in `nav_search_cache`).
- **[NEW] `services/trip-service/nav/pmtiles.ts`**:
  - Serve `~/.config/renault-mmi/maps/italy.pmtiles` (configurabile via `TRIP_PMTILES_PATH`) su `GET /api/map/pmtiles` con pieno supporto `Accept-Ranges: bytes` e `HTTP 206 Partial Content`, permettendo a MapLibre GL JS di leggere solo i byte vettoriali del viewport corrente con latenza `< 2 ms` e zero rete.
- **[NEW] `services/trip-service/nav/manager.ts`**:
  - Consuma i `LocationSample` provenienti dal client `vehicle-service` (`:4600`) o dal simulatore dev.
  - Include il mini-simulatore dev-only (`simulateRoute`) che guida il marker lungo la rotta attiva a velocità reale/accelerata per testare ogni svolta e ricalcolo senza uscire dal garage.
- **[NEW] `services/trip-service/nav/routes.ts`**:
  - `GET /api/map/pmtiles` — archivio vettoriale locale (HTTP Range `206`)
  - `GET /api/nav/state` — snapshot completo (location + guidance + active route)
  - `GET /api/nav/route` — rotta attiva completa (geometria GeoJSON e step)
  - `POST /api/nav/route` — calcola e avvia rotta verso `destination` (salva nei recenti)
  - `DELETE /api/nav/route` — annulla navigazione
  - `GET /api/nav/places` — `{ home, favorites, recents }`
  - `POST /api/nav/places` — `{ action: "favorite" | "unfavorite" | "delete-recent" | "clear-recents", ... }`
  - `GET /api/nav/search?q=...&category=...&lat=...&lon=...` — indirizzi e POI (solo submit esplicito / categoria rapida, con cache locale)
  - `POST /api/nav/voice` — `{ mode: "voice" | "chime" | "muted" }`
  - `POST /api/nav/dev/simulate` — *(dev-only)* `start` / `stop` / `teleport` / `off-route`

### C. Audio-Focus Prioritizzato & Annunci Vocali (`frontend/electron/` + `frontend/src/lib/nav/`)
- **[MODIFY] `frontend/electron/entertainment-audio.ts`, `main.ts`, `preload.ts`**:
  - Introdurre `setDuckingSource(source: "navigation" | "park-assist", active: boolean)` su `EntertainmentVolumeController` + IPC `entertainment:set-ducking-source` (gestito con un `Set<DuckingSource>` ref-counted invece di un singolo booleano).
  - **Priorità esplicita:**
    1. `interrupted === true` (chiamata HFP attiva): musica in pausa; gli annunci navigatore sono soppressi e non modificano lo stato di pausa.
    2. `"park-assist"` attivo: attenuazione forte (es. `15%`), priorità superiore al navigatore; la chiusura di un annuncio vocale non rilascia mai il ducking del Park Assist finché `"park-assist"` resta nel set.
    3. `"navigation"` attivo: applica il `30%` del volume corrente alla sorgente attiva (senza alterare `this.volume` mostrato nell'OSD né toccare il volume di sistema); al rilascio dell'ultima sorgente attiva ripristina il volume originale.
  - Opzionale IPC `nav:speak` in Electron main che, su Linux/Pi 5, invoca `espeak-ng` (non bloccante e cancellabile) con fallback trasparente a `window.speechSynthesis` e, se nessuna voce è disponibile, al solo chime.
- **[NEW] `frontend/src/lib/nav/voice.ts`**:
  - Chime di svolta sintetizzati via Web Audio API (`preavviso`, `svolta imminente`, `arrivo`, `ricalcolo`).
  - Formattazione frase in italiano/inglese per manovra + distanza (`"Tra 200 metri, gira a destra su Via Emilia"`).
  - Coordinatore che richiama `setDuckingSource("navigation", true)` → chime + TTS → `setDuckingSource("navigation", false)` in un blocco `finally` (soppresso se c'è una chiamata HFP attiva).

### D. UI Navigatore — 1920×480 Touch-First (`frontend/src/components/views/navigation/`)
- **Integrazione Shell & Home:**
  - `frontend/src/types/navigation.ts`: aggiungere `"navigation"` a `NavId`.
  - `frontend/src/data/apps.tsx` + `App.tsx`: sostituire lo slot `equalizer` con `navigation` (icona dedicata stile warm amber). Grazie a `<AnimatePresence mode="wait">`, la vista 3D `CarView` viene smontata completamente prima che `NavMapCanvas` inizializzi il suo contesto WebGL.
  - Traduzioni `it` e `en` complete.
- **Layout 1920×480:**
  - **Sfondo full-bleed — `NavMapCanvas.tsx` (MapLibre GL JS + `pmtiles`):**
    - Rendering vettoriale hardware-accelerato a 60 fps dal file `.pmtiles` locale, con stile notturno RenaultMMI e zero dipendenza da rete.
    - **Pan fluido** al trascinamento + **Zoom +/-** (`10..17`) + toggle **Nord-Su / Direzione-Su** con rotazione nativa della camera (etichette stradali sempre orizzontali e leggibili, nessun contenitore overscan `1980×1980`!).
    - **Layer GeoJSON rotta** (ambra piena con casing scuro in turn-by-turn, tratteggiata in `offline-bearing`), freccia veicolo decentrata a destra rispetto al pannello sinistro tramite `padding: { left: 480 }`, pin destinazione e pressione prolungata sulla mappa per puntare una meta manuale.
    - Badge discreto in basso a destra: scala metrica + stato GNSS (`3D Fix` / `No GPS` / `Offline`).
  - **Pannello sinistro floating (`w-[460px]` glassmorphism scuro) — 3 stati:**
    1. **Crociera (`CruisePanel.tsx`):** pulsante ricerca grande *"Dove andiamo?"*, 4 tasti rapidi 1-tap (**Casa**, **Distributori**, **Parcheggi**, **Preferiti**), lista scorrevole **Recenti & Preferiti** (`useDragToScroll`).
    2. **Ricerca & Anteprima (`SearchOverlay.tsx`):** input con **invio esplicito** (pulsante *Cerca* / Invio su `VirtualKeyboard`, **nessuna chiamata automatica durante la digitazione** per rispettare la policy Nominatim) + filtro POI + lista risultati con distanza dall'auto e pulsante stella (preferito); tap su un risultato → anteprima rotta con distanza, durata, badge Locale/Online/Offline e tasto grande **"Avvia"**.
    3. **Guida attiva (`GuidancePanel.tsx`):**
       - **Box manovra principale:** icona vettoriale svolta (`ManeuverIcon.tsx`, alto contrasto), distanza grande `tabular-nums`, nome strada, riga compatta *"Poi: …"* per la svolta successiva (o bussola + freccia direzionale in `offline-bearing`).
       - **Footer rotta:** ora di arrivo (ETA), tempo e km rimanenti, pulsante **Termina** ben spaziato e toggle 3-stati **Voce / Chime / Muto**.
  - **Colonna controlli mappa a destra:** `+`, `−`, **Nord/Direzione**, **Ricentra** (evidenziato in ambra quando la mappa è stata spostata a mano), **Cerca**.
- **Mock Mode & Debug:**
  - `frontend/src/data/navigation.mock.ts` + `useNavigation` hook (service-or-mock, stesso pattern di `useTripHistory`), con rotta demo pronta nell'area di Modena (`44.6471, 10.9252`) e controlli simulazione nel `DebugPanel`.

---

## 3. Fasi di implementazione e verifica

| Fase | Contenuto | Verifica |
| --- | --- | --- |
| **1. Contratti, GNSS & PMTiles** | `nav-types.ts`, feed GNSS in `vehicle-service` (`:4600`), endpoint Range `/api/map/pmtiles`, migrazione SQLite v3 (`nav_places` + `nav_search_cache`) | Test unitari su HTTP Range `206`, migrazione schema, inoltro GNSS |
| **2. Backend `trip-service/nav`** | `NavStore`, `guidance.ts`, `RoutingProvider` (OSRM/Valhalla), `GeocodingProvider` (FTS5 locale + Nominatim submit-only cached), `NavManager`, `/api/nav/*`, simulatore dev | Suite `services/test/navigation.test.ts` (guidance, off-route, fallback offline, rate-limit/cache geocoding, HTTP routes) + `services` typecheck & build |
| **3. Audio-Focus & Voce** | `setDuckingSource` ref-counted/prioritizzato in `entertainment-audio.ts` + IPC preload/main (`espeak-ng` opzionale), `lib/nav/voice.ts` (chime + TTS) | Test unitari su priorità HFP > Park Assist > Navigation e rilascio ref-counted |
| **4. Motore Mappa MapLibre + PMTiles** | `NavMapCanvas.tsx` (MapLibre GL JS + protocollo `pmtiles`, stile scuro RenaultMMI, pan/zoom/Direzione-Su con etichette dritte, GeoJSON rotta, tap-to-pin, dispose pulito del contesto WebGL) | Test logica pura stile/camera + verifica assenza leak WebGL al cambio vista `CarView` ↔ `NavigationView` |
| **5. UI Navigatore & Home** | `NavigationView` (Crociera, Ricerca submit-only + `VirtualKeyboard`, Guida TBT), `useNavigation`, `navigation.mock.ts`, slot 2 Home, i18n `it`/`en`, controlli sim nel `DebugPanel` | `frontend` test, `pnpm lint`, `typecheck`, test interattivo con simulatore di guida |
| **6. Rifinitura & Docs** | Aggiornamento `docs/raspberry-pi.md` (PMTiles Italia, Valhalla/OSRM locale, indice FTS5 POI, `espeak-ng`) e `TODO.md` | Full suite `pnpm test`, `pnpm lint`, build di entrambi i workspace |

---

## 4. Note per il Raspberry Pi 5
- **100% offline pronto per viaggi lunghi:** con un SSD NVMe da 128–256 GB (HAT PCIe) si ospitano insieme l'estratto **PMTiles Italia (~1,5–2 GB)**, il grafo locale **Valhalla o OSRM (~2–3 GB)** e l'indice **SQLite FTS5 di indirizzi/POI (~500 MB)**, eliminando qualsiasi dipendenza da hotspot cellulare o da server pubblici OSM/OSRM/Nominatim.
- **Modalità ibrida iniziale:** finché non è installato il motore routing locale, l'hotspot del telefono fornisce calcolo rotta e ricerca (su invio esplicito con cache locale), mentre la cartografia PMTiles rimane comunque 100% offline e istantanea anche in galleria o in montagna.
- **Voce su Debian Trixie (Pi 5):** `espeak-ng` (~5 MB, zero GPU) garantisce annunci affidabili anche se Chromium non espone voci `speechSynthesis`; se assente, il sistema usa automaticamente i chime Web Audio.
