import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runBluetoothAction } from "../src/lib/bluetooth-action";
import { pillActionError } from "../src/lib/phone/pill";

const messages = { unreachable: "Bluetooth service is not reachable", fallback: "Action failed" };

describe("runBluetoothAction", () => {
  it("reports an unresolved endpoint as an error instead of returning silently", async () => {
    let called = false;
    const error = await runBluetoothAction({
      baseUrl: null,
      deviceId: null,
      origin: "call",
      messages,
      call: async () => {
        called = true;
      },
    });
    assert.equal(called, false);
    assert.deepEqual(error, { deviceId: null, message: messages.unreachable, origin: "call" });
  });

  it("returns null when the request succeeds", async () => {
    const seen: string[] = [];
    const error = await runBluetoothAction({
      baseUrl: "http://127.0.0.1:4200",
      deviceId: "dev",
      origin: "device",
      messages,
      call: async (baseUrl) => {
        seen.push(baseUrl);
      },
    });
    assert.equal(error, null);
    assert.deepEqual(seen, ["http://127.0.0.1:4200"]);
  });

  it("turns a failure into an error tagged with its origin", async () => {
    const error = await runBluetoothAction({
      baseUrl: "http://x",
      deviceId: null,
      origin: "call",
      messages,
      call: async () => {
        throw new Error("No call to hangup");
      },
    });
    assert.deepEqual(error, { deviceId: null, message: "No call to hangup", origin: "call" });
    const opaque = await runBluetoothAction({
      baseUrl: "http://x",
      deviceId: "d",
      origin: "device",
      messages,
      call: async () => {
        throw "boom";
      },
    });
    assert.deepEqual(opaque, { deviceId: "d", message: messages.fallback, origin: "device" });
  });
});

describe("pillActionError", () => {
  const callError = { deviceId: null, message: "Answer failed", origin: "call" as const };

  it("shows a call-action error while the pill is visible", () => {
    assert.equal(pillActionError(callError, true), "Answer failed");
  });

  it("shows nothing while the pill is hidden", () => {
    assert.equal(pillActionError(callError, false), null);
  });

  it("ignores device-row and non-call errors", () => {
    assert.equal(pillActionError({ ...callError, deviceId: "dev" }, true), null);
    assert.equal(pillActionError({ ...callError, origin: "device" }, true), null);
    assert.equal(pillActionError(null, true), null);
  });
});
