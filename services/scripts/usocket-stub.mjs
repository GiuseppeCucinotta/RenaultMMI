/**
 * Stand-in for dbus-next's optional native `usocket` dependency.
 *
 * `usocket` is explicitly excluded from native builds (`allowBuilds.usocket: false`
 * in `pnpm-workspace.yaml`). In CJS, `dbus-next` wraps `require('usocket')` in a
 * try/catch and falls back to `net.createConnection(params.path)`. When bundled
 * into ESM, however, `usocket`'s `bindings` helper installs an
 * `Error.prepareStackTrace` callback that references `__filename` (undefined in
 * ESM), causing V8 to abort with exit code 7 before the catch block can run.
 *
 * Exporting `{}` without `USocket` causes `new usocket.USocket(...)` to throw a
 * normal `TypeError` inside `dbus-next`'s try/catch so it cleanly falls back to
 * `net.createConnection`.
 */
export default {};
