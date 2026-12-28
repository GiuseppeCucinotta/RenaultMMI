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

export interface VolumeBackend {
  apply(percent: number): Promise<void>
}

const VOLUME_MIN = 0
const VOLUME_MAX = 30
const VOLUME_DEFAULT = 25
const DEFAULT_DUCKING_ATTENUATION_PCT = 70
const VOLUME_REQUEST_TIMEOUT_MS = 1500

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
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), VOLUME_REQUEST_TIMEOUT_MS)
    timer.unref?.()
    try {
      const response = await fetch(`${this.baseUrl}/api/volume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ volume: percent }),
        signal: controller.signal,
      })
      await response.arrayBuffer().catch(() => undefined)
    } catch (error) {
      console.error(`[entertainment] failed to set ${this.label} volume:`, error instanceof Error ? error.message : error)
    } finally {
      clearTimeout(timer)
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
  private standby = false
  private standbySuspendedSourceId: string | null = null
  private readonly duckingSources = new Map<string, number>()
  private resumeSourceId: string | null = null

  constructor(options: {
    jukeboxPort: number
    bluetoothPort: number
    defaultSourceId: string
    initialVolume?: number
    setSourceSuspended: (sourceId: string, suspended: boolean) => Promise<void>
    playback?: PlaybackPort
    stepCallVolume?: (delta: number) => Promise<void>
    sourceBackends?: Record<string, VolumeBackend>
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
      ...options.sourceBackends,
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

  isStandby(): boolean {
    return this.standby
  }

  isDucked(): boolean {
    return this.duckingSources.size > 0
  }

  /**
   * Effective attenuation percentage across all active ducking sources
   * (`0` when no ducking source is active, otherwise the maximum requested
   * attenuation).
   */
  getDuckingAttenuationPct(): number {
    let max = 0
    for (const pct of this.duckingSources.values()) {
      if (pct > max) max = pct
    }
    return max
  }

  /**
   * Registers or clears a named audio-ducking requester (e.g. `"parking"`,
   * `"navigation"`, `"default"`). Multiple concurrent requesters stack via
   * maximum attenuation so releasing one never un-ducks another. Never
   * changes the user-facing volume or system/master volume.
   */
  setDuckingSource(
    source: string,
    active: boolean,
    attenuationPct?: number,
  ): Promise<EntertainmentVolumeState> {
    const key = source.trim() || 'default'
    return this.enqueue(async () => {
      const prevEffective = this.getDuckingAttenuationPct()
      if (active) {
        const existing = this.duckingSources.get(key)
        const nextPct =
          attenuationPct !== undefined && Number.isFinite(attenuationPct)
            ? Math.max(0, Math.min(100, Math.round(attenuationPct)))
            : (existing ?? DEFAULT_DUCKING_ATTENUATION_PCT)
        if (existing === nextPct) {
          return this.getState()
        }
        this.duckingSources.set(key, nextPct)
      } else {
        if (!this.duckingSources.has(key)) {
          return this.getState()
        }
        this.duckingSources.delete(key)
      }

      const nextEffective = this.getDuckingAttenuationPct()
      if (nextEffective !== prevEffective && !this.interrupted && !this.standby) {
        await this.applyVolume()
      }
      return this.getState()
    })
  }

  /**
   * Backwards-compatible wrapper over {@link setDuckingSource} using the
   * `"default"` source key.
   */
  setDucking(active: boolean, attenuationPct?: number): Promise<EntertainmentVolumeState> {
    return this.setDuckingSource('default', active, attenuationPct)
  }

  /**
   * Suspends entertainment audio when the head unit enters power standby and
   * re-wakes the active source (without auto-starting playback) when exiting
   * standby. Never disturbs an active HFP call or voice assistant session
   * (`this.interrupted === true`). Idempotent.
   */
  setStandby(active: boolean): Promise<EntertainmentVolumeState> {
    return this.enqueue(async () => {
      if (active === this.standby) return this.getState()
      this.standby = active

      if (active) {
        if (this.interrupted) {
          return this.getState()
        }
        const sourceId = this.activeSourceId
        const playback = this.playback
        if (playback && sourceId !== 'bluetooth') {
          try {
            if (await playback.isPlaying(sourceId)) {
              await playback.send(sourceId, 'pause')
            }
          } catch (error) {
            console.error(
              `[entertainment] failed to pause ${sourceId} for standby:`,
              error instanceof Error ? error.message : error,
            )
          }
        }
        try {
          await this.setSourceSuspended(sourceId, true)
          this.standbySuspendedSourceId = sourceId
        } catch (error) {
          console.error(
            `[entertainment] failed to suspend ${sourceId} for standby:`,
            error instanceof Error ? error.message : error,
          )
        }
      } else {
        const suspendedSource = this.standbySuspendedSourceId
        this.standbySuspendedSourceId = null
        if (!this.interrupted) {
          if (suspendedSource !== null) {
            try {
              await this.setSourceSuspended(this.activeSourceId, false)
            } catch (error) {
              console.error(
                `[entertainment] failed to wake ${this.activeSourceId} from standby:`,
                error instanceof Error ? error.message : error,
              )
            }
          }
          await this.applyVolume()
        }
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
        // Always reconcile volume BEFORE resuming playback:
        // - If ducking cleared during the call, full volume is restored first.
        // - If ducking is still active, attenuated volume is applied before
        //   audio begins (preventing a loud spike).
        await this.applyVolume()
        if (this.standby) {
          try {
            await this.setSourceSuspended(this.activeSourceId, true)
            this.standbySuspendedSourceId = this.activeSourceId
          } catch (error) {
            console.error(
              `[entertainment] failed to suspend ${this.activeSourceId} after call in standby:`,
              error instanceof Error ? error.message : error,
            )
          }
        } else if (playback && resume && resume === this.activeSourceId) {
          try {
            await playback.send(resume, 'play')
          } catch (error) {
            console.error(`[entertainment] failed to resume ${resume}:`, error instanceof Error ? error.message : error)
          }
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
      this.volume = clampEntertainmentVolume(this.volume + delta)
      this.emit('state', this.getState())
      await this.applyVolume()
      return this.getState()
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
    const effectiveAttenuation = this.getDuckingAttenuationPct()
    const retainRatio = (100 - effectiveAttenuation) / 100
    const effectivePercent =
      effectiveAttenuation > 0 && !this.interrupted
        ? Math.round(basePercent * retainRatio)
        : basePercent
    try {
      await backend.apply(effectivePercent)
    } catch (error) {
      console.error('[entertainment] failed to apply volume:', error instanceof Error ? error.message : error)
    }
  }
}
