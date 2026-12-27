import { EventEmitter } from 'node:events'

export interface EntertainmentVolumeState {
  volume: number
  activeSourceId: string
}

/** Reads and drives an entertainment source's playback (used to pause music during calls). */
export interface PlaybackPort {
  isPlaying(sourceId: string): Promise<boolean>
  send(sourceId: string, action: 'play' | 'pause'): Promise<void>
}

/** Sends one request to a source's local service (`/api/state`, `/api/playback`). */
export type PlaybackRequest = (sourceId: string, path: string, init?: RequestInit) => Promise<Response>

/**
 * {@link PlaybackPort} over the sources' HTTP APIs. `send` rejects on a non-2xx
 * answer, so the controller logs a failed pause and does not later "resume"
 * music it never paused. `isPlaying` treats any failure as "not playing".
 */
export function createHttpPlaybackPort(request: PlaybackRequest): PlaybackPort {
  return {
    isPlaying: async (sourceId) => {
      try {
        const response = await request(sourceId, '/api/state')
        if (!response.ok) return false
        const body = (await response.json()) as { isPlaying?: unknown }
        return body.isPlaying === true
      } catch {
        return false
      }
    },
    send: async (sourceId, action) => {
      const response = await request(sourceId, '/api/playback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      if (!response.ok) throw new Error(`${action} on ${sourceId} failed: HTTP ${response.status}`)
    },
  }
}

interface VolumeBackend {
  apply(percent: number): Promise<void>
}

const VOLUME_MIN = 0
const VOLUME_MAX = 30
const VOLUME_DEFAULT = 25

export interface StartupVolumePolicy {
  mode: 'remember' | 'limit'
  maxVolume: number
}

function clampEntertainmentVolume(volume: number): number {
  return Math.max(VOLUME_MIN, Math.min(VOLUME_MAX, Math.round(volume)))
}

/**
 * Resolves the entertainment volume to apply on startup from the last persisted
 * volume and the user's startup policy. Never touches system/master volume.
 */
export function resolveStartupVolume(
  lastVolume: number | null,
  policy: StartupVolumePolicy,
): number {
  const validLast =
    lastVolume !== null && Number.isFinite(lastVolume) ? clampEntertainmentVolume(lastVolume) : null
  const validMax = Number.isFinite(policy.maxVolume)
    ? clampEntertainmentVolume(policy.maxVolume)
    : VOLUME_DEFAULT

  if (policy.mode === 'limit') {
    const candidate = validLast ?? validMax
    return clampEntertainmentVolume(Math.min(candidate, validMax))
  }

  return validLast ?? VOLUME_DEFAULT
}

function percentFromEntertainment(volume: number): number {
  return Math.round((volume / VOLUME_MAX) * 100)
}

/**
 * The entertainment volume is applied ONLY to the audio path of the currently
 * active entertainment source. It never touches the system output (master/PCM),
 * so unrelated sounds (parking sensors, alerts, navigation, ...) keep their own
 * independent volume. Every real source registers its own stream backend below.
 */
class ServiceVolumeBackend implements VolumeBackend {
  private readonly baseUrl: string

  constructor(
    private readonly label: string,
    port: number,
  ) {
    this.baseUrl = `http://127.0.0.1:${port}`
  }

  async apply(percent: number): Promise<void> {
    try {
      await fetch(`${this.baseUrl}/api/volume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ volume: percent }),
      })
    } catch (error) {
      console.error(`[entertainment] failed to set ${this.label} volume:`, error instanceof Error ? error.message : error)
    }
  }
}

/**
 * Safety net for a source id that is not registered in `sourceBackends`: it
 * changes nothing rather than falling through to some other source's stream.
 */
class NoopVolumeBackend implements VolumeBackend {
  async apply(): Promise<void> {
    // Unknown source: no stream to touch. A real backend is registered in
    // `sourceBackends` when a source starts producing audio.
  }
}

/**
 * Single source of truth for the 0-30 "Entertainment" volume. One global value
 * for every entertainment source: changing it (or switching sources) re-applies
 * the same value to the audio backend of the currently active source. System
 * volume is never modified: each source's backend only touches that source's
 * own stream.
 */
export class EntertainmentVolumeController extends EventEmitter {
  private volume: number
  private activeSourceId: string
  private readonly defaultBackend: VolumeBackend
  private readonly sourceBackends: Record<string, VolumeBackend>

  private operations: Promise<unknown> = Promise.resolve()
  private readonly setSourceSuspended: (sourceId: string, suspended: boolean) => Promise<void>
  private readonly playback?: PlaybackPort
  private readonly stepCallVolume?: (delta: number) => Promise<void>
  private interrupted = false
  private ducked = false
  private duckingAttenuationPct = 70
  private resumeSourceId: string | null = null

  constructor(options: {
    jukeboxPort: number
    bluetoothPort: number
    defaultSourceId: string
    initialVolume?: number
    setSourceSuspended: (sourceId: string, suspended: boolean) => Promise<void>
    playback?: PlaybackPort
    stepCallVolume?: (delta: number) => Promise<void>
  }) {
    super()
    this.playback = options.playback
    this.stepCallVolume = options.stepCallVolume
    this.volume =
      options.initialVolume !== undefined && Number.isFinite(options.initialVolume)
        ? clampEntertainmentVolume(options.initialVolume)
        : VOLUME_DEFAULT
    this.activeSourceId = options.defaultSourceId
    this.setSourceSuspended = options.setSourceSuspended
    this.defaultBackend = new NoopVolumeBackend()
    this.sourceBackends = {
      jukebox: new ServiceVolumeBackend('jukebox', options.jukeboxPort),
      bluetooth: new ServiceVolumeBackend('bluetooth', options.bluetoothPort),
    }
  }

  getState(): EntertainmentVolumeState {
    return { volume: this.volume, activeSourceId: this.activeSourceId }
  }

  /**
   * Applies persisted startup preferences (default source and resolved startup
   * volume) once `settings-service` has booted, without touching system volume.
   */
  configureStartup(options: {
    defaultSourceId?: string
    volume?: number
  }): Promise<EntertainmentVolumeState> {
    return this.enqueue(async () => {
      let changed = false

      if (options.volume !== undefined && Number.isFinite(options.volume)) {
        const clamped = clampEntertainmentVolume(options.volume)
        if (clamped !== this.volume) {
          this.volume = clamped
          changed = true
        }
      }

      if (options.defaultSourceId && options.defaultSourceId !== this.activeSourceId) {
        const previous = this.activeSourceId
        try {
          await this.setSourceSuspended(previous, true)
        } catch (error) {
          console.error(
            `[entertainment] failed to suspend ${previous}:`,
            error instanceof Error ? error.message : error,
          )
        }

        try {
          await this.setSourceSuspended(options.defaultSourceId, false)
        } catch (error) {
          console.error(
            `[entertainment] failed to wake ${options.defaultSourceId}:`,
            error instanceof Error ? error.message : error,
          )
        }

        this.activeSourceId = options.defaultSourceId
        changed = true
      }

      await this.applyVolume()
      if (changed) {
        this.emit('state', this.getState())
      }
      return this.getState()
    })
  }

  setVolume(volume: number): EntertainmentVolumeState {
    this.volume = clampEntertainmentVolume(volume)
    void this.enqueue(() => this.applyVolume())
    this.emit('state', this.getState())
    return this.getState()
  }

  setActiveSource(sourceId: string): Promise<EntertainmentVolumeState> {
    return this.enqueue(async () => {
      const previous = this.activeSourceId
      if (sourceId === previous) return this.getState()

      // Suspending the outgoing source is best effort: a service that is down
      // must never block the source the user is switching TO.
      try {
        await this.setSourceSuspended(previous, true)
      } catch (error) {
        console.error(
          `[entertainment] failed to suspend ${previous}:`,
          error instanceof Error ? error.message : error,
        )
      }

      try {
        await this.setSourceSuspended(sourceId, false)
      } catch (error) {
        // Not fatal: any mutating request wakes a suspended service, so the
        // first command from the UI recovers. Committing the switch keeps
        // main and the renderer in agreement about the active source.
        console.error(
          `[entertainment] failed to wake ${sourceId}:`,
          error instanceof Error ? error.message : error,
        )
      }

      this.activeSourceId = sourceId
      await this.applyVolume()
      this.emit('state', this.getState())
      return this.getState()
    })
  }

  isInterrupted(): boolean {
    return this.interrupted
  }

  isDucked(): boolean {
    return this.ducked
  }

  getDuckingAttenuationPct(): number {
    return this.duckingAttenuationPct
  }

  /**
   * Temporarily attenuates the active entertainment source (e.g. during a
   * parking maneuver) by `attenuationPct` (`0 … 100 %`, default `70 %`)
   * without changing the user-facing volume or touching system/master volume.
   * Idempotent for identical `(active, attenuationPct)` pairs.
   */
  setDucking(active: boolean, attenuationPct?: number): Promise<EntertainmentVolumeState> {
    return this.enqueue(async () => {
      const nextAttenuation =
        attenuationPct !== undefined && Number.isFinite(attenuationPct)
          ? Math.max(0, Math.min(100, Math.round(attenuationPct)))
          : this.duckingAttenuationPct
      if (active === this.ducked && nextAttenuation === this.duckingAttenuationPct) {
        return this.getState()
      }
      this.ducked = active
      this.duckingAttenuationPct = nextAttenuation
      if (!this.interrupted) {
        await this.applyVolume()
      }
      return this.getState()
    })
  }

  /**
   * A call (or voice assistant session) is taking over the audio path. Pauses
   * the active source if it is playing and resumes it afterwards, but only if
   * the source is still the same one. Bluetooth is never touched: the phone
   * itself switches its media off for a call. Idempotent.
   */
  setInterrupted(active: boolean): Promise<EntertainmentVolumeState> {
    return this.enqueue(async () => {
      if (active === this.interrupted) return this.getState()
      this.interrupted = active
      const playback = this.playback
      if (active) {
        const sourceId = this.activeSourceId
        this.resumeSourceId = null
        if (playback && sourceId !== 'bluetooth') {
          try {
            if (await playback.isPlaying(sourceId)) {
              await playback.send(sourceId, 'pause')
              this.resumeSourceId = sourceId
            }
          } catch (error) {
            console.error(`[entertainment] failed to pause ${sourceId}:`, error instanceof Error ? error.message : error)
          }
        }
      } else {
        const resume = this.resumeSourceId
        this.resumeSourceId = null
        if (playback && resume && resume === this.activeSourceId) {
          try {
            await playback.send(resume, 'play')
          } catch (error) {
            console.error(`[entertainment] failed to resume ${resume}:`, error instanceof Error ? error.message : error)
          }
        }
        if (this.ducked) {
          await this.applyVolume()
        }
      }
      return this.getState()
    })
  }

  /** Volume step: the call volume while interrupted, the entertainment volume otherwise. */
  stepVolume(delta: number): Promise<EntertainmentVolumeState> {
    return this.enqueue(async () => {
      if (this.interrupted) {
        try {
          await this.stepCallVolume?.(delta)
        } catch (error) {
          console.error('[entertainment] failed to step call volume:', error instanceof Error ? error.message : error)
        }
        return this.getState()
      }
      return this.setVolume(this.volume + delta)
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operations.then(operation)
    this.operations = result.catch(() => undefined)
    return result
  }

  private async applyVolume(): Promise<void> {
    const backend = this.sourceBackends[this.activeSourceId] ?? this.defaultBackend
    const basePercent = percentFromEntertainment(this.volume)
    const retainRatio = (100 - this.duckingAttenuationPct) / 100
    const effectivePercent =
      this.ducked && !this.interrupted ? Math.round(basePercent * retainRatio) : basePercent
    try {
      await backend.apply(effectivePercent)
    } catch (error) {
      console.error('[entertainment] failed to apply volume:', error instanceof Error ? error.message : error)
    }
  }
}
