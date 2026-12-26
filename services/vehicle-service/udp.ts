/**
 * Loopback UDPv4 receiver for binary `VehiclePayloadV2` packets produced by
 * `can-decoder`.
 *
 * Strictly binary: non-conforming datagrams (wrong length, wrong magic `"RM"`,
 * wrong version) are silently dropped without throwing.
 */

import dgram from "node:dgram";

import { createLogger, errorMessage, type Logger } from "../shared/logger.js";
import {
  DEFAULT_CAN_UDP_PORT,
  decodeVehiclePayloadV2,
  type VehiclePayloadV2,
} from "../shared/vehicle-types.js";

export type VehiclePacketListener = (payload: VehiclePayloadV2, raw: Buffer) => void;

export interface VehicleUdpReceiverOptions {
  /** Local UDP port (`0` selects an ephemeral port). Default: `4000`. */
  port?: number;
  /** Local bind interface. Default: `"127.0.0.1"`. */
  host?: string;
  logger?: Logger;
  onPacket: VehiclePacketListener;
}

export class VehicleUdpReceiver {
  private readonly port: number;
  private readonly host: string;
  private readonly logger: Logger;
  private readonly onPacket: VehiclePacketListener;

  private socket: dgram.Socket | null = null;
  private boundPort: number | null = null;

  constructor(options: VehicleUdpReceiverOptions) {
    this.port = options.port ?? DEFAULT_CAN_UDP_PORT;
    this.host = options.host ?? "127.0.0.1";
    this.logger = options.logger ?? createLogger("vehicle-udp");
    this.onPacket = options.onPacket;
  }

  /** Returns the currently bound UDP port, or `null` when stopped. */
  getPort(): number | null {
    if (!this.socket) return null;
    if (this.boundPort !== null) return this.boundPort;
    try {
      const addr = this.socket.address();
      return typeof addr.port === "number" ? addr.port : null;
    } catch {
      return null;
    }
  }

  /** Resolves with the bound port once the UDP socket is listening. */
  whenReady(): Promise<number> {
    if (this.boundPort !== null) return Promise.resolve(this.boundPort);
    const sock = this.socket;
    if (!sock) {
      return Promise.reject(new Error("VehicleUdpReceiver has not been started"));
    }
    return new Promise<number>((resolve, reject) => {
      const cleanup = (): void => {
        sock.off("listening", onListening);
        sock.off("error", onError);
        sock.off("close", onClose);
      };
      const onListening = (): void => {
        cleanup();
        resolve(this.boundPort ?? sock.address().port);
      };
      const onError = (err: Error): void => {
        cleanup();
        reject(err);
      };
      const onClose = (): void => {
        cleanup();
        reject(new Error("VehicleUdpReceiver stopped before listening"));
      };
      sock.once("listening", onListening);
      sock.once("error", onError);
      sock.once("close", onClose);
    });
  }

  start(): void {
    if (this.socket) return;

    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    this.socket = sock;
    this.boundPort = null;

    sock.on("listening", () => {
      if (this.socket !== sock) return;
      this.boundPort = sock.address().port;
    });

    sock.on("message", (msg: Buffer) => {
      if (this.socket !== sock) return;
      const decoded = decodeVehiclePayloadV2(msg);
      if (!decoded) return;
      this.onPacket(decoded, msg);
    });

    sock.on("error", (err: Error) => {
      this.logger.warn("UDP socket error:", errorMessage(err));
    });

    sock.bind(this.port, this.host);
    sock.unref();
  }

  stop(): void {
    const sock = this.socket;
    this.socket = null;
    this.boundPort = null;
    if (!sock) return;
    sock.removeAllListeners("message");
    sock.removeAllListeners("listening");
    try {
      sock.close();
    } catch {
      // Already closed — `stop()` is idempotent.
    }
  }
}
