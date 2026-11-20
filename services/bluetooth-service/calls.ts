import { HttpError } from "../shared/service-http.js";
import { logger } from "./logger.js";
import { IDLE_CALLS, type BluetoothCall, type BluetoothCalls, type CallActionRequest } from "./types.js";

/**
 * The seam where hands-free calling will land.
 *
 * Nothing here talks to hardware yet. When an HFP backend is added it only has
 * to implement {@link CallBackend} and be handed to {@link CallManager}: the
 * service state, the HTTP routes and the renderer contract already exist, so
 * the change stays additive.
 */
export interface CallBackend {
  readonly name: string;
  isAvailable(): boolean;
  getCalls(): BluetoothCall[];
  /** `null` when unknown. */
  getActiveCallId(): string | null;
  run(request: CallActionRequest): Promise<void>;
}

export class CallManager {
  private readonly backend: CallBackend | null;

  constructor(backend: CallBackend | null = null) {
    this.backend = backend;
  }

  isSupported(): boolean {
    return this.backend?.isAvailable() ?? false;
  }

  getState(): BluetoothCalls {
    if (!this.isSupported()) return { ...IDLE_CALLS, calls: [] };
    const backend = this.backend as CallBackend;
    return {
      ...IDLE_CALLS,
      supported: true,
      activeCallId: backend.getActiveCallId(),
      calls: backend.getCalls(),
    };
  }

  /**
   * Rejects every call action while no backend is installed, so the renderer
   * gets an explicit "not supported" instead of a silent success.
   */
  async run(request: CallActionRequest): Promise<void> {
    if (!this.isSupported()) {
      logger.warn(`call action "${request.action}" ignored: no HFP backend installed`);
      throw new HttpError(501, "Phone calling is not available on this system yet");
    }
    await (this.backend as CallBackend).run(request);
  }
}
