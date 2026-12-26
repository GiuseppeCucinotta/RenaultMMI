import type { ReactNode } from "react";
import { MaintenanceContext } from "./maintenance";
import { useMaintenance } from "@/hooks/useMaintenance";

export function MaintenanceProvider({ children }: { children: ReactNode }) {
  const maintenance = useMaintenance();
  return <MaintenanceContext.Provider value={maintenance}>{children}</MaintenanceContext.Provider>;
}
