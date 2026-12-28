/**
 * Single source of truth for global overlay stacking order across the MMI shell.
 *
 * Hierarchy (bottom → top):
 *  - `Z_MODAL`   (`z-30`): in-app modals (Settings text editor, BT pairing modal).
 *                          Intentionally BELOW Park Assist so shifting into reverse
 *                          is never obscured by a virtual keyboard.
 *  - `Z_PARKING` (`z-40`): full-screen Park Assist overlay.
 *  - `Z_OSD`     (`z-50`): transient/floating HUD (`CallPill`, `VolumeIndicator`).
 *                          Suppressed programmatically during Standby/Welcome/Goodbye.
 *  - `Z_POWER`   (`z-[60]`): Welcome / Goodbye / Standby curtain (`PowerLifecycleOverlay`).
 *  - `Z_DIMMER`  (`z-[70]`): non-interactive software brightness dimmer (`SettingsSync`).
 */
export const Z_MODAL = "z-30";
export const Z_PARKING = "z-40";
export const Z_OSD = "z-50";
export const Z_POWER = "z-[60]";
export const Z_DIMMER = "z-[70]";
