import { createContext, useContext } from "react";
import type { MaintenanceFeed } from "@/hooks/useMaintenance";

export const MaintenanceContext = createContext<MaintenanceFeed | null>(null);

export function useMaintenanceContext(): MaintenanceFeed {
  const context = useContext(MaintenanceContext);
  if (!context) {
    throw new Error("useMaintenanceContext must be used within a <MaintenanceProvider>");
  }
  return context;
}
