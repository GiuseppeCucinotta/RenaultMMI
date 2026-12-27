/**
 * Standby content layer inside the persistent pitch-black power backdrop.
 * Hides the cursor and blocks pointer events while the display is off.
 */
export function StandbyScreen() {
  return <div aria-label="Standby" className="h-full w-full cursor-none select-none" />;
}
