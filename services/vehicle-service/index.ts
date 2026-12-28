import { DEFAULT_GPSD_PORT, GpsdLocationSource } from "../shared/gpsd.js";
import { createLogger } from "../shared/logger.js";
import { resolveConfig } from "./config.js";
import { VehicleService } from "./service.js";

const logger = createLogger("vehicle");

async function main(): Promise<void> {
  const config = resolveConfig();
  const gps = config.gpsdHost
    ? new GpsdLocationSource({
        host: config.gpsdHost,
        port: config.gpsdPort,
        sampleIntervalMs: config.gpsdSampleIntervalMs,
        logger,
      })
    : undefined;
  const service = new VehicleService(config, {
    logger,
    ...(gps ? { gps } : {}),
  });
  await service.start();
  logger.log(
    `listening on http://${config.host}:${service.port} (UDP ${config.host}:${config.udpPort})`,
  );
  if (gps && config.gpsdHost) {
    logger.log(`gpsd attached: ${config.gpsdHost}:${config.gpsdPort ?? DEFAULT_GPSD_PORT}`);
  }
}

main().catch((error: unknown) => {
  logger.error("failed to start:", error);
  process.exit(1);
});
