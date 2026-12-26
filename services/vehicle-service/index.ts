import { createLogger } from "../shared/logger.js";
import { resolveConfig } from "./config.js";
import { VehicleService } from "./service.js";

const logger = createLogger("vehicle");

async function main(): Promise<void> {
  const config = resolveConfig();
  const service = new VehicleService(config, { logger });
  await service.start();
  logger.log(
    `listening on http://${config.host}:${service.port} (UDP ${config.host}:${config.udpPort})`,
  );
}

main().catch((error: unknown) => {
  logger.error("failed to start:", error);
  process.exit(1);
});
