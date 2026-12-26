import { createLogger } from "../shared/logger.js";
import { resolveConfig } from "./config.js";
import { TripService } from "./service.js";
import { VehicleServiceTelemetrySource } from "./telemetry/vehicle-client.js";

const logger = createLogger("trip");

/**
 * Entry point for the bundled service.
 *
 * The settings service is discovered through `SETTINGS_BASE_URL`; when it is
 * absent the engine runs on defaults plus its own cached snapshot, so the trip
 * service is useful on its own.
 *
 * Live vehicle telemetry is discovered through `VEHICLE_BASE_URL` unless the
 * development simulator (`TRIP_DEV_SIMULATE=1`) is explicitly enabled.
 */
async function main(): Promise<void> {
  const config = resolveConfig();
  const settingsBaseUrl = process.env.SETTINGS_BASE_URL?.trim() || undefined;
  const telemetry =
    config.vehicleBaseUrl && !config.simulate
      ? new VehicleServiceTelemetrySource({
          baseUrl: config.vehicleBaseUrl,
          logger,
        })
      : undefined;

  const service = new TripService(config, {
    logger,
    ...(settingsBaseUrl ? { settingsBaseUrl } : {}),
    ...(telemetry ? { telemetry } : {}),
  });

  await service.start();
  logger.log(`listening on http://127.0.0.1:${service.port}`);
  if (telemetry && config.vehicleBaseUrl) {
    logger.log(`vehicle telemetry attached: ${config.vehicleBaseUrl}`);
  }
  if (config.devMode) logger.log("dev endpoints enabled: POST /api/dev/simulation");
}

main().catch((error: unknown) => {
  logger.error("failed to start:", error);
  process.exit(1);
});
