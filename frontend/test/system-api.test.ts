import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  clampBrightnessPercent,
  scaleBrightnessValue,
  setBacklightBrightness,
} from "../electron/backlight.js";
import {
  EntertainmentVolumeController,
  resolveStartupVolume,
} from "../electron/entertainment-audio.js";
import { parseGitLogCommits, parseGitStatusDirty } from "../electron/git-updates.js";
import { parseNmcliActiveWifi, parseNmcliWifiList } from "../electron/wifi-nmcli.js";

/* -------------------------------------------------------------------------- */
/* Wi-Fi (nmcli) parsers                                                      */
/* -------------------------------------------------------------------------- */

test("parseNmcliWifiList handles escaped colons, deduplication, sorting, empty SSIDs, and security", () => {
  const stdout = [
    // Hidden / empty SSIDs should be skipped
    " ::88:WPA2:5180 MHz",
    " :   :72:WPA2:2437 MHz",
    // Open network with "--"
    " :CafeOpen:55:--:2412 MHz",
    // Open network with empty security
    " :AirportFree:42::2462 MHz",
    // Duplicate SSID across two APs: weaker one is active, stronger one is not
    "*:Home\\:5G:61:WPA2:5220 MHz",
    " :Home\\:5G:84:WPA2 WPA3:5180 MHz",
    // Backslash-escaped SSID with high signal
    " :Corp\\\\Net:92:WPA2 802.1X:5500 MHz",
    // Duplicate non-active SSID
    " :Garage:35:WEP:2437 MHz",
    " :Garage:70:WEP:2437 MHz",
  ].join("\n");

  const result = parseNmcliWifiList(stdout);

  assert.equal(result.length, 5);

  // Active network sorts first even though Corp\Net has higher signal
  assert.deepEqual(result[0], {
    ssid: "Home:5G",
    signal: 84,
    security: "WPA2 WPA3",
    secured: true,
    active: true,
    frequencyMHz: 5180,
  });

  // Remaining networks sort by descending signal
  assert.deepEqual(result[1], {
    ssid: "Corp\\Net",
    signal: 92,
    security: "WPA2 802.1X",
    secured: true,
    active: false,
    frequencyMHz: 5500,
  });

  assert.deepEqual(result[2], {
    ssid: "Garage",
    signal: 70,
    security: "WEP",
    secured: true,
    active: false,
    frequencyMHz: 2437,
  });

  assert.deepEqual(result[3], {
    ssid: "CafeOpen",
    signal: 55,
    security: "",
    secured: false,
    active: false,
    frequencyMHz: 2412,
  });

  assert.deepEqual(result[4], {
    ssid: "AirportFree",
    signal: 42,
    security: "",
    secured: false,
    active: false,
    frequencyMHz: 2462,
  });
});

test("parseNmcliActiveWifi extracts connected Wi-Fi SSID and IPv4 address", () => {
  const stdout = [
    "GENERAL.TYPE:ethernet",
    "GENERAL.STATE:20 (unavailable)",
    "GENERAL.CONNECTION:--",
    "",
    "GENERAL.TYPE:wifi",
    "GENERAL.STATE:100 (connected)",
    "GENERAL.CONNECTION:Modus\\:Hotspot",
    "IP4.ADDRESS[1]:192.168.43.12/24",
    "IP4.ADDRESS[2]:10.0.0.5/24",
  ].join("\n");

  assert.deepEqual(parseNmcliActiveWifi(stdout), {
    connected: true,
    ssid: "Modus:Hotspot",
    ipAddress: "192.168.43.12",
  });
});

test("parseNmcliActiveWifi returns disconnected when no Wi-Fi interface is connected", () => {
  const stdout = [
    "GENERAL.TYPE:wifi",
    "GENERAL.STATE:30 (disconnected)",
    "GENERAL.CONNECTION:--",
  ].join("\n");

  assert.deepEqual(parseNmcliActiveWifi(stdout), {
    connected: false,
    ssid: null,
    ipAddress: null,
  });
});

/* -------------------------------------------------------------------------- */
/* Git parsers                                                                */
/* -------------------------------------------------------------------------- */

test("parseGitLogCommits parses unit-separator formatted commit lines", () => {
  const stdout = [
    "a1b2c3d\x1ffeat(settings): add wifi | updates\x1f2026-12-26T10:00:00Z",
    "e4f5678\x1ffix(audio): clamp startup volume\x1f2026-12-25T18:30:00+01:00",
    "",
  ].join("\n");

  assert.deepEqual(parseGitLogCommits(stdout), [
    {
      hash: "a1b2c3d",
      subject: "feat(settings): add wifi | updates",
      date: "2026-12-26T10:00:00Z",
    },
    {
      hash: "e4f5678",
      subject: "fix(audio): clamp startup volume",
      date: "2026-12-25T18:30:00+01:00",
    },
  ]);
});

test("parseGitLogCommits returns empty array for empty or malformed output", () => {
  assert.deepEqual(parseGitLogCommits(""), []);
  assert.deepEqual(parseGitLogCommits("\n  \n"), []);
  assert.deepEqual(parseGitLogCommits("onlyonecolumn"), []);
});

test("parseGitStatusDirty detects clean and dirty porcelain output", () => {
  assert.equal(parseGitStatusDirty(""), false);
  assert.equal(parseGitStatusDirty("   \n\n"), false);
  assert.equal(parseGitStatusDirty(" M frontend/electron/main.ts\n"), true);
  assert.equal(parseGitStatusDirty("?? untracked.txt\n"), true);
});

/* -------------------------------------------------------------------------- */
/* Audio startup volume policy                                                */
/* -------------------------------------------------------------------------- */

test("resolveStartupVolume handles remember, limit, null fallback, and clamping", () => {
  // remember mode
  assert.equal(resolveStartupVolume(null, { mode: "remember", maxVolume: 18 }), 25);
  assert.equal(resolveStartupVolume(19, { mode: "remember", maxVolume: 12 }), 19);
  assert.equal(resolveStartupVolume(45, { mode: "remember", maxVolume: 12 }), 30);
  assert.equal(resolveStartupVolume(-8, { mode: "remember", maxVolume: 12 }), 0);

  // limit mode
  assert.equal(resolveStartupVolume(26, { mode: "limit", maxVolume: 18 }), 18);
  assert.equal(resolveStartupVolume(11, { mode: "limit", maxVolume: 18 }), 11);
  assert.equal(resolveStartupVolume(null, { mode: "limit", maxVolume: 18 }), 18);
  assert.equal(resolveStartupVolume(null, { mode: "limit", maxVolume: 50 }), 30);
  assert.equal(resolveStartupVolume(20, { mode: "limit", maxVolume: -4 }), 0);
});

test("EntertainmentVolumeController supports initialVolume and configureStartup", async () => {
  const suspendedCalls: Array<{ sourceId: string; suspended: boolean }> = [];
  const controller = new EntertainmentVolumeController({
    jukeboxPort: 1,
    bluetoothPort: 1,
    cdPort: 1,
    defaultSourceId: "bluetooth",
    initialVolume: 16,
    setSourceSuspended: async (sourceId, suspended) => {
      suspendedCalls.push({ sourceId, suspended });
    },
  });

  assert.deepEqual(controller.getState(), { volume: 16, activeSourceId: "bluetooth" });

  const state = await controller.configureStartup({
    defaultSourceId: "jukebox",
    volume: 12,
  });

  assert.deepEqual(state, { volume: 12, activeSourceId: "jukebox" });
  assert.deepEqual(suspendedCalls, [
    { sourceId: "bluetooth", suspended: true },
    { sourceId: "jukebox", suspended: false },
  ]);
});

/* -------------------------------------------------------------------------- */
/* Backlight helper                                                           */
/* -------------------------------------------------------------------------- */

test("backlight clamping never blacks out display and scales against max_brightness", async () => {
  assert.equal(clampBrightnessPercent(0), 15);
  assert.equal(clampBrightnessPercent(-10), 15);
  assert.equal(clampBrightnessPercent(60), 60);
  assert.equal(clampBrightnessPercent(150), 100);
  assert.equal(scaleBrightnessValue(50, 255), 128);
  assert.equal(scaleBrightnessValue(0, 255), 38); // clamped to 15% of 255

  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "backlight-test-"));
  try {
    const devDir = path.join(tmpRoot, "10-0045");
    await mkdir(devDir, { recursive: true });
    await writeFile(path.join(devDir, "max_brightness"), "255\n", "utf8");
    await writeFile(path.join(devDir, "brightness"), "255\n", "utf8");

    const applied = await setBacklightBrightness(10, tmpRoot);
    assert.deepEqual(applied, { hardware: true, appliedPercent: 15 });
    assert.equal((await readFile(path.join(devDir, "brightness"), "utf8")).trim(), "38");

    const missing = await setBacklightBrightness(80, path.join(tmpRoot, "does-not-exist"));
    assert.deepEqual(missing, { hardware: false, appliedPercent: 80 });
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
