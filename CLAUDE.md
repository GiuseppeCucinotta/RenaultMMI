# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

The full, maintained agent guide is `AGENTS.md` — it is the single source of truth for commands,
architecture, invariants and gotchas, and it is imported below so it always loads with this file.
Do not copy its content here; when you change architecture, ports, env vars or an invariant, update
`AGENTS.md` in the same change (its §9 rule).

@AGENTS.md

## Claude-specific notes

- **Run a single test file** (both workspaces use native `node:test` through tsx, not jest/vitest):
  `pnpm --filter @renault-mmi/services exec node --import tsx --test test/trip-engine.test.ts`
  (same shape with `--filter modus-infotainment` for `frontend/test/*`). Add `--test-name-pattern "<regex>"`
  to run one case.
- **Definition of done** is per workspace (AGENTS.md §1): frontend = `test` + `lint` + `typecheck`;
  services = `test` + `typecheck` + `build`. The root `pnpm typecheck` runs both typechecks.
- Use **pnpm** only (`packageManager: pnpm@12`, Node ≥ 22). Dependency build scripts are gated by
  `allowBuilds` in `pnpm-workspace.yaml` — don't approve new ones implicitly.
- The working tree is a touch-first car UI (1920×480 panel): never add `wheel` / `auxclick` handlers or a
  rotary-style focus hook, and every overflowing container must use the shared `useDragToScroll`
  pattern (AGENTS.md §5.6).
- `docs/music.md` is stale about source status — trust the code and AGENTS.md over it.
