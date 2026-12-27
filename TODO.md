# TODO & Future Ideas

## Trip History — Mappa OpenStreetMap scura offline-first e sensore GPS

Mostrare il percorso di ogni viaggio registrato in **Trip History** sovrapposto a una mappa OpenStreetMap scura in palette RenaultMMI con cache offline persistente e fallback automatico alla griglia radar.

### 1. Hardware & Sorgente GPS (`trip-service`)
La Grand Modus non espone un segnale GNSS sul bus CAN, quindi serve una sorgente GPS sul Raspberry Pi 5. La pipeline di persistenza e decimazione (`LocationSource` in `services/trip-service/ports.ts`, `trip_coordinates` in SQLite, `GET /api/trips/:id/coordinates`) è collegata a `gpsd`.

- [ ] **Hardware (sul Pi 5):** acquistare e collegare dongle USB GNSS (`u-blox` / `VK-162`, ~15–20 €) con `gpsd` configurato come documentato in `docs/raspberry-pi.md`.
- [x] **Adapter backend:** implementato `GpsdLocationSource` in `services/trip-service/telemetry/gpsd-client.ts` dietro `LocationSource` (connessione TCP `node:net`, parsing `TPV`, configurabile via `TRIP_GPSD_HOST` / `TRIP_GPSD_PORT` / `TRIP_GPSD_SAMPLE_INTERVAL_MS`, stato esposto in `/api/status` e `/api/health`).
- [x] **Geofence casa:** fix GPS reali da `gpsd` collegati e verificati end-to-end con chiusura viaggio / separazione tappe nella geofence configurata nelle impostazioni `trip`.

### 2. Layer cartografico OpenStreetMap scuro in `RouteMap` (`frontend` + `trip-service`)
Mantenute le modalità esistenti (**Percorso**, **Heatmap Velocità**, **Heatmap Consumo**) e lo scrubbing sincronizzato con `TripProfileStrip`, aggiungendo sfondo cartografico OSM scuro con cache locale offline-first e fallback pulito alla vista radar.

- [x] **Proxy + Cache locale su disco *Offline-Forever* (`trip-service`):**
  - Endpoint `GET /api/map/tiles/:z/:x/:y`, `GET /api/map/status`, `POST /api/map/prefetch` con cache persistente su disco (`512 MB`, TTL `90` giorni, politica `stale-while-offline` verso OpenStreetMap `tile.openstreetmap.org` senza API key, configurabile via `TRIP_MAP_TILE_URL`).
  - Worker `TilePrefetcher` in background che sincronizza automaticamente i tile mancanti dei viaggi registrati e della zona casa appena il Pi si connette a una qualsiasi rete, più comando CLI `pnpm --filter @renault-mmi/services map:prefetch`.
- [x] **Rendering Web Mercator in `RouteMap.tsx`:**
  - Matematica Web Mercator condivisa (`services/shared/map-tiles.ts`) con layer tile SVG allineato 1:1 al tracciato, auto-fit automatico sul percorso o sulla tappa selezionata, tinta calda RenaultMMI e fallback automatico alla griglia radar se offline/senza cache.
- [x] **Performance Raspberry Pi 5:** layer tile e layer heatmap memoizzati e separati dal beacon live compositor-only durante lo scrubbing lungo `TripProfileStrip` (zero WebGL aggiuntivo).

## Modalità Notte / "Zen" (Cockpit a bassa distrazione)

Vista scura a bassa distrazione per la guida notturna (non come app sulla griglia Home, ma attivabile in un altro modo dedicato: es. gesto/pulsante rapido globale, comando al volante/CAN, dimmer cruscotto `DASH_DIMMER_LEVEL`, o scorciatoia in barra/impostazioni rapide).

- [ ] **Trigger di attivazione dedicato:** definire il punto di accesso (es. long-press su Navbar / stato auto, widget rapido, o aggancio automatico/manuale al dimmer luci CAN `0x645`).
- [ ] **UI notturna minimalista (1920×480):** orologio grande, temperatura esterna (`OUTSIDE_TEMP`), brano in riproduzione essenziale e controllo rapido luminosità / uscita con un tap.

## Roadmap App della Home (griglia 4×2)

- [x] **Trip Computer** (`fuel`)
- [ ] **Navigatore** (sostituisce `equalizer` — piano salvato in `docs/superpowers/plans/2026-12-27-navigation-app.md`)
- [ ] **Media Manager** (ex `music` / Playlist — import USB, rip CD → Jukebox, gestione libreria e playlist)
- [ ] **Eco-Coach** (sostituisce `speed` / Telemetria)
- [x] **Storico Viaggi** (`nav-history`)
- [ ] **Telecamere / Dashcam** (`camera` — rimandata alla scelta hardware/montaggio)
- [x] **Park Assist** (`parking` — sensori + retrocamera + linee traiettoria dinamiche + cicalino personalizzabile + apertura automatica in retromarcia)
- [x] **Impostazioni** (`settings`)
