import { EventEmitter } from "node:events";
import path from "node:path";
import { errorMessage, type Logger } from "../shared/logger.js";
import { HttpError } from "../shared/service-http.js";
import { ArtworkService, defaultObexBus } from "./artwork.js";
import { BlueZClient, type BluezPlayer } from "./bluez.js";
import { CallManager, NOOP_CALL_AUDIO } from "./calls.js";
import { FakeTelephony } from "./telephony/fake.js";
import { createSessionTelephonyBus, PipewireTelephony } from "./telephony/pipewire.js";
import { PipewireCallAudio } from "./telephony/pw-audio.js";
import type { CallAudioPort, TelephonyPort } from "./telephony/port.js";
import type { BluetoothConfig } from "./config.js";
import { logger as defaultLogger } from "./logger.js";
import { MediaController } from "./media.js";
import { PairingManager } from "./pairing.js";
import { PairingAgent } from "./agent.js";
import { AutoReconnect } from "./reconnect.js";
import { PhonebookManager } from "./phonebook/manager.js";
import { PbapClient } from "./phonebook/pbap.js";
import type { PhonebookPort } from "./phonebook/port.js";
import { PhonebookStore } from "./phonebook/store.js";
import type { AgentPort, BluezPort } from "./ports.js";
import { capabilitiesOf, classifyDeviceKind, isPhoneCandidate, isPhoneDevice } from "./devices.js";
import {
  DEFAULT_CONNECTIVITY_PREFS,
  type ConnectivityPreferences,
  type ConnectivityPrefsPort,
} from "./settings-client.js";
import {
  IDLE_BLUETOOTH_STATE,
  IDLE_RECONNECT,
  NO_ADAPTER,
  type BluetoothAdapter,
  type CallActionRequest,
  type BluetoothDevice,
  type BluetoothMedia,
  type BluetoothPairing,
  type BluetoothPlaybackAction,
  type BluetoothState,
  type BluetoothTrack,
  type CallRecord,
  type Contact,
} from "./types.js";

/** Actions that only ever target one phone. */
export type PhoneAction = "connect" | "disconnect" | "forget" | "trust" | "untrust";

export interface PhoneManagerOptions {
  config: BluetoothConfig;
  logger?: Logger;
  /** List computers and headsets as well (`BLUETOOTH_SHOW_ALL_DEVICES=1`). */
  showAllDevices?: boolean;
  /**
   * BlueZ collaborators. Tests pass a structural fake so the pairing policy
   * and the state mapping can be exercised without a system bus.
   */
  bluez?: BluezPort;
  agent?: AgentPort;
  artwork?: ArtworkService;
  /** Builds the cover-art downloader; tests pass a busless one. */
  artworkFactory?: (bluez: BluezPort, cacheDir: string) => ArtworkService;
  calls?: CallManager;
  /**
   * Telephony backend. `undefined` = default (the fake in dev mode, PipeWire's
   * `org.pipewire.Telephony` otherwise); `null` = none. Ignored when `calls` is
   * injected, except that it is what `getFakeTelephony()` inspects.
   */
  telephony?: TelephonyPort | null;
  callAudio?: CallAudioPort;
  /**
   * Phonebook source. `undefined` = PBAP over obexd (session bus, opened on the
   * first pull); `null` = none, the phonebook reports `"unsupported"`. Tests
   * pass `null` or a fake so nothing can reach obexd.
   */
  phonebookPort?: PhonebookPort | null;
  /** Reconnect the last phone at start (default true). Tests turn it off. */
  autoReconnect?: boolean;
  /** Live runtime connectivity preferences from `settings-service`. */
  preferences?: ConnectivityPrefsPort;
}

/**
 * The one object the service talks to.
 *
 * It publishes a single device-centric {@link BluetoothState} and exposes a
 * handful of verbs. Everything else — D-Bus objects, the pairing agent, the
 * cover-art cache, playback interpolation, the "one phone at a time" rule —
 * stays internal, so the service layer and the renderer only ever deal with
 * phones and the media of the active phone.
 */
export class PhoneManager extends EventEmitter {
  private readonly bluez: BluezPort;
  private readonly agent: AgentPort;
  private readonly pairing: PairingManager;
  private readonly media: MediaController;
  private readonly artwork: ArtworkService;
  private readonly calls: CallManager;
  private readonly telephony: TelephonyPort | null;
  private readonly phonebookStore: PhonebookStore;
  private readonly phonebook: PhonebookManager;
  private readonly reconnect: AutoReconnect | null;
  /** The PBAP client this manager created (and so must close), if any. */
  private readonly pbap: PbapClient | null;
  private readonly logger: Logger;
  /** Env/option override (`BLUETOOTH_SHOW_ALL_DEVICES=1`): stays true regardless of settings. */
  private readonly forceShowAllDevices: boolean;
  private showAllDevices: boolean;
  private autoReconnectEnabled: boolean;
  private unsubscribePrefs: (() => void) | null = null;

  private available = false;
  private state: BluetoothState = { ...IDLE_BLUETOOTH_STATE };
  /** Monotonic counter: the highest id is the phone that connected last. */
  private connectionClock = 0;
  private connectedSequence = new Map<string, number>();
  private lastPrimary: string | null = null;
  /** The primary-phone address telephony and the phonebook last tracked. */
  private primaryAddress: string | null = null;
  private startedTick = false;
  /** Set once start() finished: from then on BlueZ events may start the reconnect round. */
  private running = false;
  /** One auto-reconnect round per service start, begun on the first BlueZ availability. */
  private reconnectStarted = false;

  constructor(options: PhoneManagerOptions) {
    super();
    this.logger = options.logger ?? defaultLogger;
    const initialPrefs = options.preferences?.get() ?? DEFAULT_CONNECTIVITY_PREFS;
    this.forceShowAllDevices = Boolean(options.showAllDevices ?? options.config.showAllDevices);
    this.showAllDevices = this.forceShowAllDevices || initialPrefs.showAllDevices;
    this.autoReconnectEnabled = (options.autoReconnect ?? true) && initialPrefs.autoReconnect;
    // The concrete client satisfies the port structurally; the cast keeps the
    // constructor accepting both without leaking BlueZClient's wider surface.
    this.bluez = options.bluez ?? (new BlueZClient({ showAllDevices: this.showAllDevices }) as BluezPort);
    if (options.bluez && this.showAllDevices) {
      this.bluez.setShowAllDevices(true);
    }
    this.agent = options.agent ?? (new PairingAgent() as AgentPort);
    const makeArtwork =
      options.artworkFactory ??
      ((client: BluezPort, dir: string) => new ArtworkService(client as BlueZClient, dir));
    this.artwork =
      options.artwork ?? makeArtwork(this.bluez, options.config.artworkDir);
    this.media = new MediaController(this.bluez, this.artwork);
    this.pairing = new PairingManager({ bluez: this.bluez, agent: this.agent });
    // Calls and the microphone always belong to the primary phone.
    const address = (): string | null => this.bluez.getActiveDevice()?.address ?? null;
    this.telephony =
      options.telephony !== undefined
        ? options.telephony
        : options.calls
          ? null
          : options.config.devTelephony
            ? new FakeTelephony()
            : new PipewireTelephony({
                busFactory: () => createSessionTelephonyBus(this.logger),
                address,
                logger: this.logger,
              });
    const defaultAudio =
      this.telephony instanceof PipewireTelephony
        ? new PipewireCallAudio({ address, logger: this.logger })
        : NOOP_CALL_AUDIO;
    this.calls =
      options.calls ??
      new CallManager({
        telephony: this.telephony,
        audio: options.callAudio ?? defaultAudio,
        settingsPath: path.join(options.config.phonebookDir, "call-settings.json"),
        logger: this.logger,
      });
    this.calls.on("state", () => this.publish());

    this.pbap = options.phonebookPort === undefined ? new PbapClient(defaultObexBus, { logger: this.logger }) : null;
    this.phonebookStore = new PhonebookStore(options.config.phonebookDir);
    this.phonebook = new PhonebookManager({
      store: this.phonebookStore,
      port: options.phonebookPort === undefined ? this.pbap : options.phonebookPort,
      autoSync: initialPrefs.autoSyncPhonebook,
      logger: this.logger,
    });
    this.phonebook.on("state", () => this.publish());
    this.calls.setNameResolver((number) => this.phonebook.resolveName(number));
    this.calls.on("call-ended", () => {
      this.phonebook
        .refreshRecents()
        .catch((error: unknown) => this.logger.warn(`call history refresh failed: ${errorMessage(error)}`));
    });

    this.reconnect =
      options.autoReconnect === false
        ? null
        : new AutoReconnect({
            bluez: this.bluez,
            lastConnected: () => this.phonebookStore.lastConnected(),
            enabled: this.autoReconnectEnabled,
            logger: this.logger,
          });
    this.reconnect?.on("state", () => this.publish());
    if (options.preferences) {
      this.unsubscribePrefs = options.preferences.subscribe((prefs) =>
        this.applyPreferences(prefs),
      );
    }

    this.bluez.on("changed", () => this.onBluezChanged());
    this.bluez.on("device-connected", () => void this.onPrimaryConnected());
    this.bluez.on("discovery-stopped", () => this.publish());
    this.bluez.on("bluez-unavailable", () => this.onBluezUnavailable());
    this.pairing.on("state", () => this.publish());
    this.pairing.on("paired", (devicePath: string) => void this.onPaired(devicePath));
    this.media.on("state", () => this.publish());
    this.media.onArtworkDownloaded(() => this.refreshMedia());
  }

  /* ------------------------------- lifecycle ------------------------------- */

  async start(): Promise<void> {
    await this.bluez.connect();
    await this.artwork.start();
    // Not awaited: a telephony failure — or a dead session bus that never
    // answers — must never stop or delay Bluetooth (pairing, media) booting.
    this.calls.start().catch((error: unknown) => this.logger.warn(`telephony failed to start: ${String(error)}`));
    await this.registerAgent();
    await this.bluez.setPairable(true);
    // A phone already connected at (re)start gets its phonebook too.
    this.syncPrimaryPhone();
    // A connectable, pairable controller is the whole point of the car: the
    // phone has to be able to find and pair with us too.
    this.available = this.bluez.isAvailable();
    // A phone may already be connected when the service (re)starts, and no
    // property change will announce it: read the media slice once here.
    this.refreshMedia();
    this.publish();
    this.running = true;
    this.maybeStartReconnect();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.reconnectStarted = false;
    this.unsubscribePrefs?.();
    this.unsubscribePrefs = null;
    this.reconnect?.stop();
    this.media.stopTick();
    await this.agent.unregister();
    await this.bluez.stopDiscovery();
    await this.bluez.disconnect();
    await this.calls.stop();
    await this.artwork.stop();
    this.pbap?.close();
  }

  /**
   * Suspension here means "stop the radio work", not "drop BlueZ": the device
   * list and the pairing agent stay live so a phone that connects while the
   * source is idle is still noticed.
   */
  async suspend(): Promise<void> {
    await this.bluez.stopDiscovery();
    await this.media.suspend();
    this.publish();
  }

  async resume(options: { replayPlayback?: boolean } = {}): Promise<void> {
    await this.media.resume(options);
    this.publish();
  }

  isBusy(): boolean {
    return this.media.isPlaying() || this.calls.isBusy();
  }

  getState(): BluetoothState {
    return this.state;
  }

  /** True when BlueZ will actually ask us to confirm a pairing. */
  canPrompt(): boolean {
    return this.agent.canPrompt();
  }

  healthDetails(): Record<string, unknown> {
    const state = this.state;
    return {
      bluezAvailable: state.available,
      connected: state.devices.some((device) => device.connected),
      playerAvailable: state.media.track != null,
      adapterPowered: state.adapter.powered,
      discovering: state.discovering,
      pairable: state.adapter.pairable,
      pairedDevices: state.devices.filter((device) => device.paired).length,
      visibleDevices: state.devices.length,
      pairingStage: state.pairing.stage,
      callsSupported: state.calls.supported,
      pairingPrompt: this.canPrompt(),
    };
  }

  /* --------------------------- the small interface ------------------------- */

  /** `POST /api/scan` — `start` / `stop` / `refresh`. */
  async scanAction(action: string): Promise<BluetoothState> {
    switch (action) {
      case "start":
        if (!this.state.adapter.powered) {
          throw new HttpError(409, "Bluetooth adapter is powered off");
        }
        await this.bluez.setDiscoverable(true);
        await this.bluez.startDiscovery();
        break;
      case "stop":
        await this.bluez.stopDiscovery();
        await this.bluez.setDiscoverable(false);
        break;
      case "refresh":
        await this.bluez.resyncNow();
        break;
      default:
        throw new HttpError(400, `Unknown scan action "${action}"`);
    }
    this.publish();
    return this.state;
  }

  /** `POST /api/phone` — per-device verbs. */
  async phoneAction(action: string, deviceId: string): Promise<BluetoothState> {
    const device = this.bluez.getDevice(deviceId);
    if (!device) throw new HttpError(404, "Unknown device");

    switch (action) {
      case "connect":
        // One connection path for both cases: the pairing manager connects a
        // paired phone and pairs an unknown one, then connects it. Trusting
        // first lets BlueZ reconnect it on the next car start.
        if (device.paired) await this.bluez.setDeviceTrusted(deviceId, true);
        await this.pairing.run("pair", deviceId);
        break;
      case "disconnect":
        await this.bluez.disconnectDevice(deviceId);
        this.connectedSequence.delete(deviceId);
        break;
      case "forget":
        await this.bluez.forgetDevice(deviceId);
        this.connectedSequence.delete(deviceId);
        break;
      case "trust":
        await this.bluez.setDeviceTrusted(deviceId, true);
        break;
      case "untrust":
        await this.bluez.setDeviceTrusted(deviceId, false);
        break;
      default:
        throw new HttpError(400, `Unknown phone action "${action}"`);
    }

    this.publish();
    return this.state;
  }

  /** `POST /api/pairing` — the prompt flow. */
  async pairingAction(action: string, deviceId?: string, value?: string): Promise<BluetoothPairing> {
    try {
      return await this.pairing.run(action, deviceId, value);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
  }

  async playback(action: BluetoothPlaybackAction): Promise<BluetoothMedia> {
    const media = await this.media.runAction(action);
    this.publish();
    return media;
  }

  async setVolume(percent: number): Promise<BluetoothState> {
    await this.media.setVolume(percent);
    return this.state;
  }

  /** The installed telephony when it is the in-memory fake (dev route only). */
  getFakeTelephony(): FakeTelephony | null {
    return this.telephony instanceof FakeTelephony ? this.telephony : null;
  }

  /** `POST /api/voice-assistant` — `activate` / `cancel` on the connected phone. */
  async voiceAssistant(action: "activate" | "cancel"): Promise<void> {
    if (!this.bluez.getActiveDevice()) throw new HttpError(409, "No phone is connected");
    if (!this.calls.getState().capabilities.voiceAssistant) {
      throw new HttpError(501, "The phone has no voice assistant");
    }
    await this.calls.setVoiceAssistant(action === "activate");
    this.publish();
  }

  /** `POST /api/calls`. */
  async callAction(request: CallActionRequest): Promise<void> {
    await this.calls.run(request);
    this.publish();
  }

  /** `GET /api/contacts` — the active phone's contacts (`[]` without one). */
  getContacts(): { revision: number; contacts: Contact[] } {
    return { revision: this.phonebook.getSummary().revision, contacts: this.phonebook.getContacts() };
  }

  /** `GET /api/recents` — the active phone's call history, newest first. */
  getRecents(): { revision: number; recents: CallRecord[] } {
    return { revision: this.phonebook.getSummary().revision, recents: this.phonebook.getRecents() };
  }

  /** `POST /api/favorites` — unknown contact (or no phone) → 404. */
  async setFavorite(contactKey: string, on: boolean): Promise<void> {
    await this.phonebook.setFavorite(contactKey, on);
  }

  /** `POST /api/contacts/sync` — a full pull, ignoring matching folder versions. */
  async syncContacts(): Promise<void> {
    try {
      await this.phonebook.forceSync();
    } catch (error) {
      // The state already carries `status: "error"`; the caller gets the reason too.
      throw new HttpError(502, `Phonebook sync failed: ${errorMessage(error)}`);
    }
  }

  /** Applies live connectivity preferences from `settings-service`. */
  applyPreferences(prefs: ConnectivityPreferences): void {
    this.autoReconnectEnabled = prefs.autoReconnect;
    this.reconnect?.setEnabled(prefs.autoReconnect);
    if (prefs.autoReconnect) {
      this.maybeStartReconnect();
    }

    this.phonebook.setAutoSync(prefs.autoSyncPhonebook);

    const nextShowAll = this.forceShowAllDevices || prefs.showAllDevices;
    if (nextShowAll !== this.showAllDevices) {
      this.showAllDevices = nextShowAll;
      this.bluez.setShowAllDevices(nextShowAll);
      this.publish();
    }
  }

  /* -------------------------------- internals ------------------------------ */

  /**
   * The auto-reconnect round needs BlueZ's paired-device list, which is empty
   * until bluetoothd is up: it starts on the first availability (at start, or
   * the first "changed" after it), once per service start.
   */
  private maybeStartReconnect(): void {
    if (
      !this.reconnect ||
      !this.autoReconnectEnabled ||
      !this.running ||
      this.reconnectStarted ||
      !this.bluez.isAvailable()
    ) {
      return;
    }
    this.reconnectStarted = true;
    this.reconnect.start().catch((error: unknown) => this.logger.warn(`auto-reconnect failed: ${errorMessage(error)}`));
  }

  private onBluezChanged(): void {
    this.available = this.bluez.isAvailable();
    this.maybeStartReconnect();
    this.syncPrimaryPhone();
    this.pairing.syncDeviceNames();
    if (!this.startedTick && this.bluez.isAvailable()) {
      this.startedTick = true;
      this.media.startTick();
    }
    this.refreshMedia();
    this.publish();
  }

  private onBluezUnavailable(): void {
    this.available = false;
    this.connectedSequence.clear();
    this.lastPrimary = null;
    this.syncPrimaryPhone();
    this.media.setActivePhone(null, null, null);
    this.publish();
  }

  /**
   * Telephony and the phonebook follow the primary phone only. The PipeWire
   * adapter re-resolves its gateway, and the phonebook switches to that phone's
   * cache (then syncs) — or clears when no phone is left. Runs from BlueZ event
   * handlers, so failures are logged, never thrown.
   */
  private syncPrimaryPhone(): void {
    const address = this.bluez.getActiveDevice()?.address ?? null;
    if (address === this.primaryAddress) return;
    this.primaryAddress = address;
    if (this.telephony instanceof PipewireTelephony) this.telephony.refresh();
    this.phonebook
      .setActivePhone(address)
      .catch((error: unknown) => this.logger.warn(`phonebook switch failed: ${errorMessage(error)}`));
    if (address !== null) {
      this.phonebookStore
        .recordConnected(address, Date.now())
        .catch((error: unknown) => this.logger.warn(`could not record the connection: ${errorMessage(error)}`));
    }
  }

  /**
   * "Last connected phone wins" (the multi-phone policy): the newcomer becomes
   * primary and any *other connected phones* are disconnected, so media and
   * calls always have one unambiguous owner. Non-phone devices (headsets,
   * speakers, mice, keyboards) are never touched.
   */
  private async onPrimaryConnected(): Promise<void> {
    const primary = this.bluez.getActiveDevice();
    if (!primary || !isPhoneDevice(primary)) return;

    this.connectionClock += 1;
    this.connectedSequence.set(primary.path, this.connectionClock);

    for (const device of this.bluez.getDevices()) {
      if (!device.connected || device.path === primary.path) continue;
      if (!isPhoneDevice(device)) continue;
      this.connectedSequence.delete(device.path);
      this.logger.log(`disconnecting ${device.alias} (${primary.alias} is now the active phone)`);
      try {
        await this.bluez.disconnectDevice(device.path);
      } catch (error) {
        this.logger.warn(
          `could not disconnect ${device.alias}:`,
          error instanceof Error ? error.message : error,
        );
      }
    }

    this.syncPrimaryPhone();
    if (this.lastPrimary !== primary.path) {
      this.lastPrimary = primary.path;
      await this.media.restoreVolume();
    }
    this.refreshMedia();
    this.publish();
  }

  private async onPaired(devicePath: string): Promise<void> {
    // A successful pairing almost always lands in "connected"; ask BlueZ for
    // the profiles too, because pairing alone does not always start A2DP.
    try {
      await this.bluez.connectDevice(devicePath);
    } catch (error) {
      this.logger.warn(
        `paired with ${devicePath} but could not connect profiles:`,
        error instanceof Error ? error.message : error,
      );
    }
    this.publish();
  }

  /**
   * Rebuilds the media slice from the primary phone. `media` never points at a
   * phone that is not connected, so a stale player can never leak into the UI.
   */
  private refreshMedia(): void {
    const device = this.bluez.getActiveDevice();
    if (!device || !isPhoneDevice(device)) {
      this.media.setActivePhone(null, null, null);
      return;
    }
    const player = this.bluez.getPlayersForDevice(device.path)[0] ?? null;
    this.media.setActivePhone(
      device.path,
      player,
      trackFrom(player, (handle) => this.media.artworkStateFor(handle)),
      device.address,
    );
  }

  private publish(): void {
    if (!this.available) {
      // BlueZ is gone: publish an honest empty state rather than whatever the
      // last successful read left behind.
      this.state = {
        ...this.state,
        available: false,
        adapter: { ...NO_ADAPTER },
        discovering: false,
        devices: [],
        pairing: this.pairing.getState(),
        media: this.media.getState(),
        calls: this.calls.getState(),
        phonebook: this.phonebook.getSummary(),
        reconnect: this.reconnect?.getState() ?? IDLE_RECONNECT,
      };
      this.emit("state", this.state);
      return;
    }

    const adapter = this.bluez.getAdapter();
    const adapterState: BluetoothAdapter = adapter
      ? {
          path: adapter.path,
          name: adapter.name,
          address: adapter.address,
          powered: adapter.powered,
          discoverable: adapter.discoverable,
          pairable: adapter.pairable,
          discovering: adapter.discovering,
        }
      : { ...NO_ADAPTER };

    const primary = this.bluez.getActiveDevice();
    const devices = this.visibleDevices(primary?.path ?? null);

    const next: BluetoothState = {
      available: this.available,
      adapter: adapterState,
      discovering: adapterState.discovering,
      devices,
      pairing: this.pairing.getState(),
      media: this.media.getState(),
      calls: this.calls.getState(),
      phonebook: this.phonebook.getSummary(),
      reconnect: this.reconnect?.getState() ?? IDLE_RECONNECT,
    };

    this.state = next;
    this.emit("state", next);
  }

  /** Maps BlueZ devices to the public shape, paired phones first. */
  private visibleDevices(primaryPath: string | null): BluetoothDevice[] {
    const primaryMediaPath = this.media.getActiveDevicePath() ?? primaryPath;
    return this.bluez
      .getDevices()
      .filter((device) => isPhoneCandidate(device, { showAll: this.showAllDevices }))
      .map((device) => {
        const players = this.bluez.getPlayersForDevice(device.path);
        const capabilities = capabilitiesOf({
          uuids: device.uuids,
          classOfDevice: device.classOfDevice,
          batteryPercent: device.batteryPercent,
          hasMediaPlayer: players.length > 0,
        });
        return {
          id: device.path,
          address: device.address,
          name: device.alias || device.name || device.address,
          kind: classifyDeviceKind(device.classOfDevice),
          paired: device.paired,
          connected: device.connected,
          trusted: device.trusted,
          primary: device.path === primaryMediaPath,
          rssi: device.rssi,
          batteryPercent: device.batteryPercent,
          capabilities,
        } satisfies BluetoothDevice;
      })
      .sort((a, b) => {
        if (a.paired !== b.paired) return Number(b.paired) - Number(a.paired);
        if (a.connected !== b.connected) return Number(b.connected) - Number(a.connected);
        return a.name.localeCompare(b.name);
      });
  }

  /**
   * Registers the pairing agent on the system bus. An injector that provides
   * its own agent (tests) also owns its registration.
   */
  private async registerAgent(): Promise<void> {
    const bus = this.bluez.getBus?.();
    if (!bus) {
      // No system bus (tests, or a headless run): pairing cannot prompt, but
      // the rest of the service must still work.
      this.logger.warn("no system bus: pairing prompts will not be shown");
      return;
    }
    await this.agent.register(bus as Parameters<PairingAgent["register"]>[0]);
  }
}

function trackFrom(
  player: BluezPlayer | null,
  artworkState: (handle: string | null) => BluetoothTrack["artworkState"],
): BluetoothTrack | null {
  if (!player) return null;
  const track = player.track;
  const state = artworkState(track.imgHandle);
  const hasTrack =
    track.title != null ||
    track.artist != null ||
    track.album != null ||
    track.durationMs != null ||
    state !== "none";
  if (!hasTrack) return null;
  return {
    title: track.title,
    artist: track.artist,
    album: track.album,
    durationMs: track.durationMs,
    artworkUrl: state === "ready" ? `/api/artwork/${track.imgHandle}.jpg` : null,
    artworkState: state,
  };
}

