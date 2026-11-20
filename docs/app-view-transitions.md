# App view transitions

`frontend/src/App.tsx` owns every top-level route transition. The renderer keeps a single transition state containing the active `NavId` and the direction for the next change. The active view is rendered through one keyed `motion.div` inside `AnimatePresence mode="wait"`.

## Ownership

- Use the `navigate` function in `App.tsx` for Home tiles and the Navbar. Do not call a route setter directly.
- Keep `Background`, `Navbar`, and `VolumeIndicator` outside the transition boundary. Only the content page moves.
- The debug branch returns `DebugPanel` before the normal shell and must remain outside the normal route lifecycle.
- Views and providers remain unchanged in responsibility: `App` owns route motion; `HomeView` owns only its layout, and the existing child animations in `AppsGrid`, `MediaPlayer`, and `CarStatus` remain intact.

## Direction matrix

| From | To | Direction | Outgoing | Incoming |
| --- | --- | --- | --- | --- |
| Home | any non-Home view | `home-to-app` | moves left and fades | enters from the right with a subtle scale |
| any non-Home view | Home | `app-to-home` | moves right and fades | enters from the left with a subtle scale |
| non-Home view | another non-Home view | `neutral` | fades and scales out | fades and scales in |
| same view | same view | none | no route change | no route change |

The pure direction rule covers `phone`, `media`, `settings`, `trip-computer`, and `trip-history` as Home destinations. The bottom Navbar order remains `home`, `phone`, `media`; Home-opened full-screen apps do not belong in `NAV_ORDER`.

## Motion tokens and implementation

The reusable rules and tokens live in `frontend/src/lib/view-transitions.ts`:

- duration: `0.24s` for the normal transition
- reduced duration: `0.12s` crossfade
- horizontal offset: `72px`
- incoming/neutral scale: `0.98`; neutral outgoing scale: `1.02`
- easing: `cubic-bezier(0.22, 1, 0.36, 1)`

Use `AnimatePresence mode="wait"` so the outgoing page completes before the incoming page enters. The `motion.div` key is the active `NavId`; `custom` carries the current `ViewTransitionDirection`. `initial={false}` prevents the first Home render from looking like a route change.

The transition container and page are absolutely positioned, full-size, and `overflow-hidden`. The containing shell remains the fixed 1920×480 layout, so translation cannot create horizontal overflow or move fixed controls.

## Reduced motion

`useReducedMotion()` is read in `App`. Reduced motion removes `x` and scale from every route variant and keeps a short opacity-only crossfade. The page boundary still coordinates the same keyed route state, so reduced motion never changes navigation semantics.

## Adding a new Home app

1. Add the `NavId` to `frontend/src/types/navigation.ts`.
2. Add the view component and add the Home tile target in `App.tsx`.
3. Keep the app out of `NAV_ORDER` unless it is a bottom-rail destination.
4. Add the new route to `frontend/test/view-transitions.test.ts`; every Home destination and return must be covered.
5. Do not add a route-level `motion.div` or `AnimatePresence` to the new view.
6. Verify the app fills the route page and its internal scrolling stays clipped by the page boundary.

## Tests and pitfalls

`frontend/test/view-transitions.test.ts` covers all Home destinations, returns, same-route no-ops, non-Home neutral transitions, motion directions, and reduced-motion rules. Run the frontend test, typecheck, and lint commands from the repository root after changing the route shell.

Do not duplicate route animation in app views. Do not expand `NAV_ORDER` to include Home-opened full-screen apps. Do not animate layout properties such as `left`, `top`, `width`, or `height`; use transform and opacity only. Do not move `VolumeIndicator` into the keyed page, and do not remove the clipping overflow from the transition boundary.
