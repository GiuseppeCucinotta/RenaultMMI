# TODO & Future Ideas

## Trip History — Mappa satellitare reale e sensore GPS

Mostrare il percorso di ogni viaggio registrato in **Trip History** sovrapposto a una mappa satellitare (o stradale scura in palette RenaultMMI) invece della sola griglia radar offline.

### 1. Hardware & Sorgente GPS (`trip-service`)
La Grand Modus non espone un segnale GNSS sul bus CAN, quindi serve una sorgente GPS sul Raspberry Pi 5. La pipeline di persistenza e decimazione (`LocationSource` in `services/trip-service/ports.ts`, `trip_coordinates` in SQLite, `GET /api/trips/:id/coordinates`) è già pronta.

- [ ] **Hardware:** valutare dongle USB GNSS (`u-blox` / `VK-162`, ~15–20 €) o modulo UART/USB gestito da `gpsd` sul Raspberry Pi 5 (in alternativa bridge GPS dal telefono via Bluetooth/hotspot).
- [ ] **Adapter backend:** implementare `GpsdLocationSource` in `services/trip-service/` (dietro l'interfaccia `LocationSource`, sullo stile di `telemetry/vehicle-client.ts`) per inviare campioni `LocationSample` (`lat`, `lon`, `speedKmh`, `headingDeg`, `fixQuality`) a 1–5 Hz e configurarlo via variabile d'ambiente (es. `TRIP_GPSD_HOST` / `TRIP_GPSD_PORT`).
- [ ] **Geofence casa:** sfruttare i fix GPS reali per attivare automaticamente la chiusura viaggio / separazione tappe con la geofence configurata nelle impostazioni `trip`.

### 2. Layer cartografico / satellitare in `RouteMap` (`frontend`)
Mantenere le modalità esistenti (**Percorso**, **Heatmap Velocità**, **Heatmap Consumo**) e lo scrubbing sincronizzato con `TripProfileStrip`, aggiungendo uno sfondo cartografico con fallback pulito alla vista radar offline quando manca connessione o cache.

- [ ] **Opzione A — Ibrido Satellitare + Cache locale su disco (consigliata per il satellitare):**
  - Esporre un piccolo proxy/cache tile locale (in `trip-service` o Electron) verso tile satellitari (es. Esri World Imagery / MapTiler) con cache persistente su disco sul Raspberry Pi 5, così i tragitti abituali funzionano anche offline o in galleria.
  - Renderizzare i tile dietro la traiettoria/heatmap in `RouteMap.tsx` (via MapLibre GL JS o layer tile Web Mercator allineato all'SVG) con fallback automatico alla vista radar se i tile non sono disponibili.
- [ ] **Opzione B — 100% Offline via `PMTiles`:**
  - *Mappa vettoriale stradale scura/ambra* (OpenFreeMap / Protomaps, ~1.5–2 GB per tutta l'Italia) stilizzata in palette RenaultMMI + toggle opzionale *Satellitare* / *Mappa scura*.
  - *Satellitare offline regionale* (es. Emilia-Romagna zoom 10–16, ~1–3 GB) su SD/NVMe del Pi 5.
- [ ] **Performance Raspberry Pi 5:** evitare re-render del layer mappa durante lo scrubbing lungo `TripProfileStrip` (mantenendo il beacon live separato e compositor-only).
