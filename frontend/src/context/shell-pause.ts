import { createContext, useContext } from "react";

/**
 * True whenever the underlying MMI `<main>` shell is occluded by a full-screen
 * overlay (Park Assist, Welcome/Goodbye/Standby), so background WebGL canvases
 * (`CarStage`, `ModelStage`) pause their render loops on Raspberry Pi 5.
 */
const ShellPauseContext = createContext(false);

export const ShellPauseProvider = ShellPauseContext.Provider;

export function useShellPaused(): boolean {
  return useContext(ShellPauseContext);
}
