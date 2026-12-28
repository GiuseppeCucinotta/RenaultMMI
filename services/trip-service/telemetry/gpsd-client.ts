/**
 * `gpsd` TCP JSON client adapter for `trip-service`.
 *
 * Re-exports the shared implementation from `services/shared/gpsd.ts` so all
 * existing `trip-service` imports and tests remain unchanged.
 */

export {
  DEFAULT_GPSD_HOST,
  DEFAULT_GPSD_PORT,
  DEFAULT_GPSD_READ_TIMEOUT_MS,
  DEFAULT_GPSD_RECONNECT_BASE_MS,
  DEFAULT_GPSD_RECONNECT_MAX_MS,
  DEFAULT_GPSD_SAMPLE_INTERVAL_MS,
  GpsdLocationSource,
  MAX_GPSD_HORIZONTAL_ERROR_M,
  MAX_GPSD_LINE_BYTES,
  parseGpsdLine,
  tpvToLocationSample,
  type GpsdFixMode,
  type GpsdLocationOptions,
  type GpsdLocationSample,
  type GpsdSampleListener,
  type GpsdStatus,
  type GpsdStatusListener,
} from "../../shared/gpsd.js";
