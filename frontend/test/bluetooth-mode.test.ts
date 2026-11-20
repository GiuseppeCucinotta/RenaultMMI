import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bluetoothProbeOutcome } from "../src/lib/bluetooth-mode";

describe("bluetooth probe outcome", () => {
  it("falls back to mock when the first probe fails (no service at start)", () => {
    assert.equal(bluetoothProbeOutcome("loading", false), "fall-back-to-mock");
  });

  it("falls back to mock when a running service goes away", () => {
    assert.equal(bluetoothProbeOutcome("service", false), "fall-back-to-mock");
  });

  it("loads the service as soon as a probe succeeds", () => {
    assert.equal(bluetoothProbeOutcome("loading", true), "load-service");
    assert.equal(bluetoothProbeOutcome("mock", true), "load-service");
  });

  it("keeps a settled mode", () => {
    assert.equal(bluetoothProbeOutcome("service", true), "keep");
    assert.equal(bluetoothProbeOutcome("mock", false), "keep");
  });
});
