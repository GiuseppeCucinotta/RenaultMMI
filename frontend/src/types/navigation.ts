/**
 * Every view the shell can render.
 *
 * `settings`, `trip-computer`, `trip-history` and `eco` are full-screen apps opened from
 * a Home tile, and `car` from the Home car card, so they exist here but
 * deliberately not in `NAV_ORDER` — the bottom rail stays three items.
 */
export type NavId =
  | "home"
  | "phone"
  | "media"
  | "settings"
  | "trip-computer"
  | "trip-history"
  | "eco"
  | "car";
