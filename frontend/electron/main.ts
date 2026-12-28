import { app, BrowserWindow, ipcMain, session } from 'electron'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  defaultEntertainmentStorePath,
  defaultTileCacheDir,
  defaultTripDbPath,
} from '@shared/paths'
import { parsePowerEvent, type PowerLifecycleState } from '../src/lib/power/lifecycle'
import { setDisplayPower } from './backlight'
import { watchDevArtifacts } from './dev-watch'
import {
  createHttpPlaybackPort,
  EntertainmentVolumeController,
  resolveStartupVolume,
  type EntertainmentVolumeState,
} from './entertainment-audio'
import { DEFAULT_GOODBYE_TIMEOUT_MS, PowerManager } from './power-manager'
import { ServiceSupervisor, type ServiceSpec } from './service-supervisor'
import { applyServiceLifecycle, registerSystemIpc, type ServicePortsMap } from './system-api'

// Automotive head unit: allow Web Audio PDC beeps and chimes without waiting for a first touch.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

const __dirname = path.dirname(fileURLToPath(import.meta.url))

process.env.APP_ROOT = path.join(__dirname, '..')

export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']
export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')

// The services are a separate workspace package. In dev they build into
// `services/dist`; the packaged app copies that tree to `resources/services`.
export const SERVICES_DIST = app.isPackaged
  ? path.join(process.resourcesPath, 'services')
  : path.resolve(__dirname, '../../services/dist')

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL ? path.join(process.env.APP_ROOT, 'public') : RENDERER_DIST

// Prevent two Electron instances from fighting over the same loopback ports.
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
}

let win: BrowserWindow | null = null
let debugWin: BrowserWindow | null = null
let supervisor: ServiceSupervisor | null = null
let stopDevWatch: (() => void) | null = null
let rawTelemetryTimer: NodeJS.Timeout | null = null
let lastRawFrameSeq = -1

const JUKEBOX_PORT = process.env.JUKEBOX_PORT ?? '4100'
const JUKEBOX_MUSIC_ROOT = process.env.JUKEBOX_MUSIC_ROOT
const BLUETOOTH_PORT = process.env.BLUETOOTH_PORT ?? '4200'
const SETTINGS_PORT = process.env.SETTINGS_PORT ?? '4400'
const SETTINGS_STORE_PATH = process.env.SETTINGS_STORE_PATH
const TRIP_PORT = process.env.TRIP_PORT ?? '4500'
const TRIP_DB_PATH = process.env.TRIP_DB_PATH
const VEHICLE_PORT = process.env.VEHICLE_PORT ?? '4600'
const VEHICLE_UDP_PORT = process.env.VEHICLE_UDP_PORT ?? '4000'
const REPO_ROOT = process.env.RENAULT_MMI_REPO_ROOT ?? path.resolve(process.env.APP_ROOT, '..')
const SERVICE_PORTS: ServicePortsMap = {
  jukebox: Number(JUKEBOX_PORT),
  bluetooth: Number(BLUETOOTH_PORT),
  settings: Number(SETTINGS_PORT),
  trip: Number(TRIP_PORT),
  vehicle: Number(VEHICLE_PORT),
}

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged

const PLAYBACK_PORTS: Record<string, string> = { jukebox: JUKEBOX_PORT }
const PLAYBACK_TIMEOUT_MS = 2000

async function playbackFetch(sourceId: string, routePath: string, init?: RequestInit): Promise<Response> {
  const port = PLAYBACK_PORTS[sourceId]
  if (!port) throw new Error(`no playback service for ${sourceId}`)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PLAYBACK_TIMEOUT_MS)
  try {
    return await fetch(`http://127.0.0.1:${port}${routePath}`, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

const entertainment = new EntertainmentVolumeController({
  playback: createHttpPlaybackPort(playbackFetch),
  stepCallVolume: async (delta) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PLAYBACK_TIMEOUT_MS)
    try {
      const response = await fetch(`http://127.0.0.1:${BLUETOOTH_PORT}/api/calls`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'volume', delta }),
        signal: controller.signal,
      })
      if (!response.ok) console.error(`[entertainment] call volume step failed: HTTP ${response.status}`)
    } catch (error) {
      console.error('[entertainment] call volume step failed:', error instanceof Error ? error.message : error)
    } finally {
      clearTimeout(timer)
    }
  },
  jukeboxPort: Number(JUKEBOX_PORT),
  bluetoothPort: Number(BLUETOOTH_PORT),
  defaultSourceId: 'bluetooth',
  setSourceSuspended: async (sourceId, suspended) => {
    const ports: Record<string, string> = {
      jukebox: JUKEBOX_PORT,
      bluetooth: BLUETOOTH_PORT,
    }
    const port = ports[sourceId]
    if (!port) return
    if (!suspended) supervisor?.start(sourceId)
    await setServiceSuspended(port, suspended)
  },
})

let startupHydrated = false
let userModifiedVolume = false
let userModifiedSource = false
let pendingSavedVolume: number | null = null
let saveVolumeTimer: NodeJS.Timeout | null = null
let quitting = false
let shutdownComplete = false

function entertainmentStorePath(): string {
  return defaultEntertainmentStorePath()
}

function readPersistedVolume(): number | null {
  try {
    const raw = readFileSync(entertainmentStorePath(), 'utf8')
    const parsed = JSON.parse(raw) as { volume?: unknown }
    return typeof parsed?.volume === 'number' && Number.isFinite(parsed.volume)
      ? parsed.volume
      : null
  } catch {
    return null
  }
}

async function writePersistedVolume(volume: number): Promise<void> {
  const target = entertainmentStorePath()
  const tmp = `${target}.tmp`
  try {
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(tmp, JSON.stringify({ volume }) + '\n', 'utf8')
    await rename(tmp, target)
  } catch (error) {
    console.error('[entertainment] failed to persist volume:', error instanceof Error ? error.message : error)
  }
}

function scheduleSaveEntertainmentVolume(volume: number): void {
  pendingSavedVolume = volume
  if (saveVolumeTimer) clearTimeout(saveVolumeTimer)
  saveVolumeTimer = setTimeout(() => {
    saveVolumeTimer = null
    const next = pendingSavedVolume
    pendingSavedVolume = null
    if (next !== null) void writePersistedVolume(next)
  }, 400)
  saveVolumeTimer.unref()
}

function flushEntertainmentVolume(): void {
  if (saveVolumeTimer) {
    clearTimeout(saveVolumeTimer)
    saveVolumeTimer = null
  }
  if (pendingSavedVolume === null) return
  const volume = pendingSavedVolume
  pendingSavedVolume = null
  try {
    const target = entertainmentStorePath()
    const tmp = `${target}.tmp`
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(tmp, JSON.stringify({ volume }) + '\n', 'utf8')
    renameSync(tmp, target)
  } catch {
    // Best effort on shutdown
  }
}

async function fetchSettingsCategoryValues(
  categoryId: string,
): Promise<Record<string, unknown> | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 1500)
  try {
    const response = await fetch(
      `http://127.0.0.1:${SETTINGS_PORT}/api/values/${encodeURIComponent(categoryId)}`,
      { signal: controller.signal },
    )
    if (!response.ok) return null
    const body = (await response.json()) as { values?: unknown }
    if (body && typeof body.values === 'object' && body.values !== null && !Array.isArray(body.values)) {
      return body.values as Record<string, unknown>
    }
    return null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function hydrateFromSettingsService(): Promise<void> {
  const lastVolume = readPersistedVolume()
  let audioValues: Record<string, unknown> | null = null
  let systemValues: Record<string, unknown> | null = null

  const maxAttempts = 10
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (quitting) return
    const [audio, system] = await Promise.all([
      fetchSettingsCategoryValues('audio'),
      fetchSettingsCategoryValues('system'),
    ])
    if (audio || system) {
      audioValues = audio
      systemValues = system
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }

  if (quitting) return

  const mode = audioValues?.startupVolumeMode === 'limit' ? 'limit' : 'remember'
  const rawMax = Number(audioValues?.startupMaxVolume)
  const maxVolume = Number.isFinite(rawMax) ? rawMax : 25
  const defaultSource =
    typeof audioValues?.defaultSource === 'string' && audioValues.defaultSource.trim().length > 0
      ? audioValues.defaultSource.trim()
      : undefined
  const targetVolume = resolveStartupVolume(lastVolume, { mode, maxVolume })

  try {
    await entertainment.configureStartup({
      defaultSourceId: userModifiedSource ? undefined : defaultSource,
      volume: userModifiedVolume ? undefined : targetVolume,
    })
  } catch (error) {
    console.error('[entertainment] startup policy failed:', error instanceof Error ? error.message : error)
  }

  if (systemValues && ('autoSuspend' in systemValues || 'idleTimeoutMs' in systemValues)) {
    const autoSuspend =
      typeof systemValues.autoSuspend === 'boolean' ? systemValues.autoSuspend : true
    const rawIdle = Number(systemValues.idleTimeoutMs)
    const idleTimeoutMs = Number.isFinite(rawIdle) ? Math.max(0, Math.round(rawIdle)) : 60_000
    await applyServiceLifecycle(SERVICE_PORTS, { autoSuspend, idleTimeoutMs })
  }

  startupHydrated = true
}

function sendToWindow(target: BrowserWindow | null, channel: string, payload: unknown): void {
  if (target && !target.isDestroyed()) {
    target.webContents.send(channel, payload)
  }
}

function broadcastEntertainmentState(state: EntertainmentVolumeState) {
  sendToWindow(win, 'entertainment:state-changed', state)
  sendToWindow(debugWin, 'entertainment:state-changed', state)
}
entertainment.on('state', (state) => {
  broadcastEntertainmentState(state)
  if (startupHydrated || userModifiedVolume) {
    scheduleSaveEntertainmentVolume(state.volume)
  }
})

const power = new PowerManager({
  bootMode: !isDev || process.env.VITE_BOOT_WELCOME === '1' ? 'welcome' : 'running',
  goodbyeTimeoutMs: !isDev ? DEFAULT_GOODBYE_TIMEOUT_MS : 0,
  onEnterStandby: async () => {
    await setDisplayPower(false)
    await entertainment.setStandby(true)
  },
  onExitStandby: async () => {
    await setDisplayPower(true)
    await entertainment.setStandby(false)
  },
})

function broadcastPowerState(state: PowerLifecycleState): void {
  sendToWindow(win, 'power:state-changed', state)
  sendToWindow(debugWin, 'power:state-changed', state)
}
power.onStateChanged(broadcastPowerState)

ipcMain.handle('entertainment:get-state', () => entertainment.getState())

ipcMain.handle('entertainment:set-volume', (_event, payload: { volume?: unknown }) => {
  const volume = Number(payload?.volume)
  if (!Number.isFinite(volume)) return entertainment.getState()
  userModifiedVolume = true
  return entertainment.setVolume(volume)
})

async function postSuspended(port: string, suspended: boolean): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10000)
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suspended }),
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`Service on port ${port} returned ${response.status}`)
    await response.arrayBuffer()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Waking a source has to survive a service that is still binding its port
 * (first start) or briefly unavailable — otherwise the switch aborts and the
 * source the user selected stays suspended (a blank media screen). Putting a
 * source to sleep, on the other hand, is attempted once: a service that is
 * down must not delay the switch we are actually making.
 */
async function setServiceSuspended(port: string, suspended: boolean): Promise<void> {
  const attempts = suspended ? 1 : 4
  let lastError: unknown = new Error(`Service on port ${port} did not answer`)

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await postSuspended(port, suspended)
      return
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  throw lastError
}

ipcMain.handle('entertainment:set-interrupted', (_event, payload: { active?: unknown }) =>
  entertainment.setInterrupted(payload?.active === true),
)

ipcMain.handle(
  'entertainment:set-ducking',
  (_event, payload: { active?: unknown; attenuationPct?: unknown }) => {
    const pct =
      typeof payload?.attenuationPct === 'number' && Number.isFinite(payload.attenuationPct)
        ? payload.attenuationPct
        : undefined
    return entertainment.setDucking(payload?.active === true, pct)
  },
)

ipcMain.handle(
  'entertainment:set-ducking-source',
  (_event, payload: { source?: unknown; active?: unknown; attenuationPct?: unknown }) => {
    const source = typeof payload?.source === 'string' && payload.source.trim().length > 0
      ? payload.source.trim()
      : 'default'
    const pct =
      typeof payload?.attenuationPct === 'number' && Number.isFinite(payload.attenuationPct)
        ? payload.attenuationPct
        : undefined
    return entertainment.setDuckingSource(source, payload?.active === true, pct)
  },
)

ipcMain.handle('power:get-state', () => power.getState())

ipcMain.handle('power:dispatch', (_event, payload: unknown) => {
  const parsed = parsePowerEvent(payload)
  if (!parsed) return power.getState()
  return power.dispatch(parsed)
})

ipcMain.handle('parking:get-camera-url', () => {
  const runtimeUrl = process.env.REAR_CAMERA_URL?.trim() || process.env.VITE_REAR_CAMERA_URL?.trim()
  return runtimeUrl && runtimeUrl.length > 0 ? runtimeUrl : null
})

ipcMain.handle('entertainment:step-volume', (_event, payload: { delta?: unknown }) => {
  const delta = Number(payload?.delta)
  if (!Number.isFinite(delta)) return entertainment.getState()
  userModifiedVolume = true
  return entertainment.stepVolume(delta)
})

ipcMain.handle('entertainment:set-source', (_event, payload: { sourceId?: unknown }) => {
  const sourceId = typeof payload?.sourceId === 'string' ? payload.sourceId : ''
  if (!sourceId) return entertainment.getState()
  userModifiedSource = true
  return entertainment.setActiveSource(sourceId)
})

registerSystemIpc(ipcMain, {
  repoRoot: REPO_ROOT,
  servicePorts: SERVICE_PORTS,
  getAppVersion: () => app.getVersion(),
})

ipcMain.handle('get-app-info', () => ({
  name: app.getName(),
  version: app.getVersion(),
}))

ipcMain.handle('jukebox:get-endpoint', () => ({
  baseUrl: `http://127.0.0.1:${JUKEBOX_PORT}`,
}))

ipcMain.handle('bluetooth:get-endpoint', () => ({
  baseUrl: `http://127.0.0.1:${BLUETOOTH_PORT}`,
}))

ipcMain.handle('settings:get-endpoint', () => ({
  baseUrl: `http://127.0.0.1:${SETTINGS_PORT}`,
}))

ipcMain.handle('trip:get-endpoint', () => ({
  baseUrl: `http://127.0.0.1:${TRIP_PORT}`,
}))

ipcMain.handle('vehicle:get-endpoint', () => ({
  baseUrl: `http://127.0.0.1:${VEHICLE_PORT}`,
}))

ipcMain.on('debug-media-feed', (_event, feed: unknown) => {
  sendToWindow(win, 'debug-media-feed', feed)
})

ipcMain.on('debug-media-source', (_event, sourceId: unknown) => {
  sendToWindow(win, 'debug-media-source', sourceId)
})

// The debug panel's simulated car, shown by the Car app in the main window.
ipcMain.on('debug-vehicle', (_event, vehicle: unknown) => {
  sendToWindow(win, 'debug-vehicle', vehicle)
})

// The debug panel's simulated power / ignition lifecycle events.
ipcMain.on('debug-power', (_event, payload: unknown) => {
  const parsed = parsePowerEvent(payload)
  if (parsed) {
    void power.dispatch(parsed)
  }
})

function buildServiceSpecs(): ServiceSpec[] {
  const settingsBaseUrl = `http://127.0.0.1:${SETTINGS_PORT}`
  const vehicleBaseUrl = `http://127.0.0.1:${VEHICLE_PORT}`
  const explicitGpsdHost = process.env.VEHICLE_GPSD_HOST?.trim() || process.env.TRIP_GPSD_HOST?.trim()
  const vehicleGpsdHost =
    process.env.VEHICLE_GPSD_HOST !== undefined
      ? process.env.VEHICLE_GPSD_HOST
      : !isDev && process.env.TRIP_GPSD_HOST === undefined
        ? '127.0.0.1'
        : undefined
  const tripEnv: Record<string, string | undefined> = {
    TRIP_PORT,
    SETTINGS_BASE_URL: settingsBaseUrl,
    VEHICLE_BASE_URL: vehicleBaseUrl,
    TRIP_DB_PATH: TRIP_DB_PATH || defaultTripDbPath(),
    TRIP_TILE_CACHE_DIR: process.env.TRIP_TILE_CACHE_DIR || defaultTileCacheDir(),
    ...(process.env.TRIP_MAP_TILE_URL !== undefined
      ? { TRIP_MAP_TILE_URL: process.env.TRIP_MAP_TILE_URL }
      : {}),
    ...(process.env.TRIP_TILE_PREFETCH !== undefined
      ? { TRIP_TILE_PREFETCH: process.env.TRIP_TILE_PREFETCH }
      : {}),
    ...(process.env.TRIP_GPSD_HOST !== undefined
      ? { TRIP_GPSD_HOST: process.env.TRIP_GPSD_HOST }
      : {}),
    ...(process.env.TRIP_GPSD_PORT ? { TRIP_GPSD_PORT: process.env.TRIP_GPSD_PORT } : {}),
  }
  if (isDev && process.env.TRIP_DEV_SIMULATE === undefined && !explicitGpsdHost) {
    tripEnv.TRIP_DEV_SIMULATE = '1'
  }

  return [
    // Stage 0: foundational services that other services depend on.
    {
      name: 'settings',
      entry: path.join(SERVICES_DIST, 'settings', 'index.js'),
      port: Number(SETTINGS_PORT),
      stage: 0,
      waitForReady: true,
      env: {
        SETTINGS_PORT,
        ...(SETTINGS_STORE_PATH ? { SETTINGS_STORE_PATH } : {}),
      },
    },
    {
      name: 'vehicle',
      entry: path.join(SERVICES_DIST, 'vehicle', 'index.js'),
      port: Number(VEHICLE_PORT),
      stage: 0,
      waitForReady: true,
      env: {
        VEHICLE_PORT,
        VEHICLE_UDP_PORT,
        ...(vehicleGpsdHost ? { VEHICLE_GPSD_HOST: vehicleGpsdHost } : {}),
        ...(process.env.VEHICLE_GPSD_PORT
          ? { VEHICLE_GPSD_PORT: process.env.VEHICLE_GPSD_PORT }
          : process.env.TRIP_GPSD_PORT
            ? { VEHICLE_GPSD_PORT: process.env.TRIP_GPSD_PORT }
            : {}),
      },
    },
    // Stage 1: consumer services booted once settings and vehicle are listening.
    {
      name: 'jukebox',
      entry: path.join(SERVICES_DIST, 'jukebox', 'index.js'),
      port: Number(JUKEBOX_PORT),
      stage: 1,
      env: {
        JUKEBOX_PORT,
        SETTINGS_BASE_URL: settingsBaseUrl,
        ...(JUKEBOX_MUSIC_ROOT ? { JUKEBOX_MUSIC_ROOT } : {}),
      },
    },
    {
      name: 'bluetooth',
      entry: path.join(SERVICES_DIST, 'bluetooth', 'index.js'),
      port: Number(BLUETOOTH_PORT),
      stage: 1,
      env: {
        BLUETOOTH_PORT,
        SETTINGS_BASE_URL: settingsBaseUrl,
      },
    },
    {
      name: 'trip',
      entry: path.join(SERVICES_DIST, 'trip', 'index.js'),
      port: Number(TRIP_PORT),
      stage: 1,
      env: tripEnv,
    },
  ]
}

function createServiceSupervisor(): ServiceSupervisor {
  return new ServiceSupervisor(buildServiceSpecs(), {
    forwardStdout: isDev,
    forwardStderr: true,
  })
}

/**
 * Dev-only: restart just the rebuilt service child when `services/scripts/build.mjs --watch`
 * updates a bundle. `main.ts` reloads are handled cleanly by `vite.config.ts` (which
 * stops Electron and awaits our orderly shutdown before spawning the replacement).
 */
function watchDevBundles(): void {
  if (!VITE_DEV_SERVER_URL) return

  const serviceTarget = (name: string) => ({
    name,
    path: path.join(SERVICES_DIST, name),
    match: (file: string) => file === 'index.js',
    onChange: () => {
      console.log(`[dev] ${name} changed — restarting the service`)
      void supervisor?.restart(name)
    },
  })

  stopDevWatch = watchDevArtifacts(
    [
      serviceTarget('settings'),
      serviceTarget('vehicle'),
      serviceTarget('jukebox'),
      serviceTarget('bluetooth'),
      serviceTarget('trip'),
    ],
    {
      onError: (name, error) =>
        console.error(`[dev] cannot watch ${name}:`, error instanceof Error ? error.message : error),
    },
  )
}

/**
 * Feeds the debug UDP panel from `vehicle-service` (`GET /api/raw`) instead of
 * opening a competing UDP socket on `127.0.0.1:4000`.
 */
function startRawTelemetryRelay(): void {
  if (rawTelemetryTimer) return
  lastRawFrameSeq = -1
  let inFlight = false

  const poll = async (): Promise<void> => {
    if (inFlight || !debugWin || debugWin.isDestroyed()) return
    inFlight = true
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 500)
    try {
      const response = await fetch(`http://127.0.0.1:${VEHICLE_PORT}/api/raw`, {
        signal: controller.signal,
      })
      if (!response.ok) return
      const body = (await response.json()) as {
        lastPacketHex?: string | null
        size?: number
        lastPacketAt?: number | null
        frameSeq?: number
      }
      if (
        typeof body.frameSeq === 'number' &&
        body.frameSeq > 0 &&
        body.frameSeq !== lastRawFrameSeq &&
        typeof body.lastPacketHex === 'string' &&
        body.lastPacketHex.length > 0
      ) {
        lastRawFrameSeq = body.frameSeq
        debugWin?.webContents.send('udp-packet', {
          hex: body.lastPacketHex,
          size: typeof body.size === 'number' ? body.size : 0,
          time: typeof body.lastPacketAt === 'number' ? body.lastPacketAt : Date.now(),
        })
      }
    } catch {
      // vehicle-service offline or still starting
    } finally {
      clearTimeout(timer)
      inFlight = false
    }
  }

  rawTelemetryTimer = setInterval(() => void poll(), 120)
  rawTelemetryTimer.unref()
}

function stopRawTelemetryRelay(): void {
  if (rawTelemetryTimer) {
    clearInterval(rawTelemetryTimer)
    rawTelemetryTimer = null
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1920,
    height: 480,
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreen: !isDev,
    icon: path.join(process.env.VITE_PUBLIC, 'electron-vite.svg'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
    },
  })

  win.webContents.on('did-finish-load', () => {
    win?.webContents.send('main-process-message', (new Date).toLocaleString())
  })

  win.webContents.on('before-input-event', (event, input) => {
    if (input.control && input.shift && input.key.toLowerCase() === 'd') {
      event.preventDefault()
      toggleDebugWindow()
    }
  })

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL)
  } else {
    win.loadFile(path.join(RENDERER_DIST, 'index.html'))
  }
}

function createDebugWindow() {
  if (debugWin && !debugWin.isDestroyed()) {
    debugWin.focus()
    return
  }

  debugWin = new BrowserWindow({
    width: 900,
    height: 700,
    frame: true,
    title: 'Debug Panel',
    icon: path.join(process.env.VITE_PUBLIC, 'electron-vite.svg'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
    },
  })

  if (VITE_DEV_SERVER_URL) {
    debugWin.loadURL(`${VITE_DEV_SERVER_URL}#/debug`)
  } else {
    debugWin.loadFile(path.join(RENDERER_DIST, 'index.html'), { hash: '#/debug' })
  }

  startRawTelemetryRelay()

  debugWin.on('closed', () => {
    debugWin = null
    stopRawTelemetryRelay()
  })
}

function toggleDebugWindow() {
  if (debugWin && !debugWin.isDestroyed()) {
    debugWin.close()
  } else {
    createDebugWindow()
  }
}

async function shutdownAndExit(code = 0): Promise<void> {
  if (quitting) return
  quitting = true
  power.dispose()
  stopDevWatch?.()
  stopDevWatch = null
  stopRawTelemetryRelay()
  flushEntertainmentVolume()
  try {
    await supervisor?.stopAll()
  } finally {
    shutdownComplete = true
    app.exit(code)
  }
}

app.on('second-instance', () => {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
    win = null
  }
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})

app.on('before-quit', (event) => {
  if (shutdownComplete) return
  event.preventDefault()
  void shutdownAndExit(0)
})

process.once('SIGTERM', () => {
  void shutdownAndExit(0)
})

process.once('SIGINT', () => {
  void shutdownAndExit(0)
})

if (gotSingleInstanceLock) {
  app.whenReady().then(async () => {
    // Allow local USB/V4L2 rear camera capture without interactive browser permission prompts.
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) =>
      permission === 'media',
    )
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(permission === 'media')
    })

    supervisor = createServiceSupervisor()
    createWindow()
    await supervisor.startAll()
    if (quitting) return
    watchDevBundles()
    void hydrateFromSettingsService()
  })
}

export { createDebugWindow, toggleDebugWindow }
