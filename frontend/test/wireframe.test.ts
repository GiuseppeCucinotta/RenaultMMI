import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { summarizeFrames } from "@/lib/wireframe/benchmark";
import { lerpPose, orbitPose, PRESETS, type CameraPose } from "@/lib/wireframe/camera";
import { easeInOutCubic, openingAngle, stepOpening, type OpeningState } from "@/lib/wireframe/openings";
import { bloomScale, DEFAULT_STYLE, gridSetVisible, lineLook, parseLineRole, RENDER_STYLES, roleStyle, solidLook, SOLID_LOOKS } from "@/lib/wireframe/style";
import { bloomMsaaSamples, detailLevel, detailLinesAt, gridAt, QUALITY, QUALITY_TIERS, resolveCarQuality, type QualityTier } from "@/lib/wireframe/quality";
import {
  BAND_COLOR, clampLevel, clampSteer, isIdle, lampColor, lineShow, MAX_STEER_RAD, showsThrough, surfaceShow, TONE_COLOR, toScreen, type PartShow,
} from "@/lib/wireframe/state";
import type { Vec3 } from "@/lib/wireframe/types";

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const elevationDeg = (p: CameraPose) => {
  const d: Vec3 = [p.position[0] - p.target[0], p.position[1] - p.target[1], p.position[2] - p.target[2]];
  return (Math.asin(d[1] / Math.hypot(...d)) * 180) / Math.PI;
};

describe("wireframe openings", () => {
  test("easeInOutCubic is 0 → 0, 0.5 → 0.5, 1 → 1 and monotonic", () => {
    assert.equal(easeInOutCubic(0), 0);
    assert.equal(easeInOutCubic(1), 1);
    assert.ok(Math.abs(easeInOutCubic(0.5) - 0.5) < 1e-12);
    const s = Array.from({ length: 11 }, (_, i) => easeInOutCubic(i / 10));
    s.slice(1).forEach((v, i) => assert.ok(v >= s[i]));
  });

  test("stepOpening reaches fully open after 900 ms of 16 ms frames", () => {
    let s: OpeningState = { progress: 0, target: 1 };
    for (let t = 0; t < 900; t += 16) s = stepOpening(s, 16);
    s = stepOpening(s, 16);
    assert.equal(s.progress, 1);
  });

  test("reverses mid-animation without a jump", () => {
    const s = stepOpening({ progress: 0.4, target: 0 }, 16);
    assert.ok(Math.abs(s.progress - 0.4) < 0.02);
    assert.ok(s.progress < 0.4);
  });

  test("openingAngle scales the open angle by the eased progress", () => {
    assert.equal(openingAngle(1.2, 1), 1.2);
    assert.equal(openingAngle(1.2, 0), 0);
  });
});

describe("wireframe camera", () => {
  test("lerpPose hits both ends", () => {
    assert.deepEqual(lerpPose(PRESETS.front34, PRESETS.rear34, 0), PRESETS.front34);
    const end = lerpPose(PRESETS.front34, PRESETS.rear34, 1);
    assert.ok(dist(end.position, PRESETS.rear34.position) < 1e-9);
  });

  test("lerpPose arcs around the car instead of passing through it", () => {
    const r0 = dist(PRESETS.front34.position, PRESETS.front34.target);
    const r1 = dist(PRESETS.rear34.position, PRESETS.rear34.target);
    const mid = lerpPose(PRESETS.front34, PRESETS.rear34, 0.5);
    const r = dist(mid.position, mid.target);
    assert.ok(r > 0.9 * Math.min(r0, r1) && r < 1.1 * Math.max(r0, r1));
  });

  test("orbit clamps pitch", () => {
    let p = PRESETS.side;
    for (let i = 0; i < 50; i++) p = orbitPose(p, 0, 0.2);
    assert.ok(elevationDeg(p) <= 85 + 1e-9);
    for (let i = 0; i < 80; i++) p = orbitPose(p, 0, -0.2);
    assert.ok(elevationDeg(p) >= -10 - 1e-9);
  });
});

describe("wireframe style", () => {
  test("half grid density hides set b, off hides both", () => {
    assert.equal(gridSetVisible("a", "half"), true);
    assert.equal(gridSetVisible("b", "half"), false);
    assert.equal(gridSetVisible("a", "off"), false);
    assert.equal(gridSetVisible("b", "off"), false);
    assert.equal(gridSetVisible("b", "full"), true);
  });

  test("edges stand out over the grid, and the rim is softer than the spike", () => {
    assert.ok(roleStyle("edges", DEFAULT_STYLE).opacity > roleStyle("grid", DEFAULT_STYLE).opacity);
    assert.ok(DEFAULT_STYLE.rimStrength < 0.9);
  });

  test("the glb's line sets map to roles, and a surface is not a line set", () => {
    assert.deepEqual(parseLineRole("grid_a"), { role: "grid", gridSet: "a" });
    assert.deepEqual(parseLineRole("grid_b"), { role: "grid", gridSet: "b" });
    assert.deepEqual(parseLineRole("edges"), { role: "edges" });
    assert.deepEqual(parseLineRole("detail"), { role: "detail" });
    assert.equal(parseLineRole("surface"), null);
    assert.equal(parseLineRole(undefined), null);
  });

  test("the solid car draws only gaps and details, dark and without glow", () => {
    for (const role of ["edges", "detail"] as const) {
      const look = lineLook(role, DEFAULT_STYLE, "solid");
      assert.equal(look.visible, true);
      assert.equal(look.glow, false);
    }
    assert.equal(lineLook("grid", DEFAULT_STYLE, "solid").visible, false);
    assert.equal(lineLook("opening", DEFAULT_STYLE, "solid").visible, false);
    const wire = lineLook("edges", DEFAULT_STYLE, "wireframe");
    assert.deepEqual({ visible: wire.visible, glow: wire.glow, color: wire.color }, { visible: true, glow: true, color: roleStyle("edges", DEFAULT_STYLE).color });
  });

  test("every material the model uses has a solid look, and an unknown one still renders", () => {
    for (const name of ["paint", "glass", "trim", "dark", "lens", "tyre", "rim", "plate", "reflector", "lamp", "lens_amber", "lens_red", "sensor", "disc", "chrome", "zone", "lens_indicator"]) assert.ok(SOLID_LOOKS[name], name);
    assert.ok(solidLook("something-new").color.startsWith("#"));
  });

  test("bloomScale maps the resolution setting", () => {
    assert.deepEqual(["full", "half", "quarter", "off"].map((r) => bloomScale(r as never)), [1, 0.5, 0.25, 0]);
  });
});

describe("wireframe benchmark", () => {
  test("summarizeFrames reports average and 1% low FPS", () => {
    const frames = [...Array<number>(99).fill(16.7), 50];
    const { avgFps, low1Fps } = summarizeFrames(frames);
    assert.ok(Math.abs(avgFps - 1000 / ((16.7 * 99 + 50) / 100)) < 0.5);
    assert.ok(Math.abs(low1Fps - 20) < 0.5);
  });
});

describe("what the car is showing", () => {
  const off: PartShow = { level: 0, tone: "normal" };

  test("a part that shows nothing keeps its own look in both styles", () => {
    for (const render of RENDER_STYLES) {
      assert.deepEqual(surfaceShow(off, "paint", render), { emissiveBoost: 0, tint: null, tintAmount: 0, fill: null });
    }
    assert.deepEqual(lineShow(off, "paint"), { color: null, boost: 1 });
  });

  test("a lit lamp glows in the solid car and is filled with its colour in the wireframe", () => {
    const on: PartShow = { level: 1, tone: "normal" };
    assert.ok(surfaceShow(on, "lens_red", "solid").emissiveBoost > 1);
    assert.equal(surfaceShow(on, "lens_red", "solid").fill, null);
    assert.equal(surfaceShow(on, "lens_red", "wireframe").fill?.color, lampColor("lens_red"));
    assert.notEqual(lampColor("lens_red"), lampColor("lens_amber"));
    assert.notEqual(lampColor("lens"), lampColor("lens_amber"));
    // the front indicators: clear plastic that looks like the headlight when off, amber when lit, in both styles
    assert.deepEqual(solidLook("lens_indicator"), solidLook("lens"));
    assert.equal(lampColor("lens_indicator"), lampColor("lens_amber"));
    assert.equal(surfaceShow(on, "lens_indicator", "solid").tint, lampColor("lens_amber"));
    assert.equal(surfaceShow(on, "lens", "solid").tint, null);
    assert.equal(surfaceShow(on, "lens_indicator", "wireframe").fill?.color, lampColor("lens_amber"));
    const dim = surfaceShow({ level: 0.3, tone: "normal" }, "lens", "wireframe").fill!;
    assert.ok(dim.opacity < surfaceShow(on, "lens", "wireframe").fill!.opacity);
  });

  test("a warning is stronger than an accent and covers a lit lamp; an accent leaves the lamp lit", () => {
    for (const render of RENDER_STYLES) {
      const accent = surfaceShow({ level: 0, tone: "accent" }, "paint", render);
      const warning = surfaceShow({ level: 1, tone: "warning" }, "lens_amber", render);
      const strength = (x: typeof accent) => (render === "solid" ? x.tintAmount : x.fill!.opacity);
      assert.ok(strength(warning) > strength(accent));
      assert.equal(warning.emissiveBoost, 0);
      const lit: PartShow = { level: 1, tone: "normal" };
      assert.deepEqual(surfaceShow({ ...lit, tone: "accent" }, "lens_amber", render), surfaceShow(lit, "lens_amber", render));
    }
    assert.equal(lineShow({ level: 1, tone: "warning" }, "lens").color, TONE_COLOR.warning);
    assert.equal(lineShow({ level: 1, tone: "accent" }, "lens_red").color, lampColor("lens_red"));
  });

  test("only in the wireframe does a highlighted part show through the body", () => {
    assert.equal(showsThrough({ level: 0, tone: "warning" }, "wireframe"), true);
    assert.equal(showsThrough({ level: 0, tone: "warning" }, "solid"), false);
    assert.equal(showsThrough({ level: 1, tone: "normal" }, "wireframe"), false);
    assert.equal(showsThrough({ level: 0, tone: "accent", band: "near" }, "wireframe"), false);
  });

  test("sensor bands get hotter as the obstacle gets closer", () => {
    assert.equal(new Set(Object.values(BAND_COLOR)).size, 3);
    assert.equal(surfaceShow({ level: 0, tone: "normal", band: "near" }, "zone", "wireframe").fill?.color, BAND_COLOR.near);
    assert.equal(surfaceShow({ level: 0, tone: "normal", band: "far" }, "zone", "solid").tint, BAND_COLOR.far);
    assert.equal(lineShow({ level: 0, tone: "normal", band: "mid" }, "zone").color, BAND_COLOR.mid);
  });

  test("levels and steering are clamped, and rubbish counts as zero", () => {
    assert.equal(clampLevel(2), 1);
    assert.equal(clampLevel(-1), 0);
    assert.equal(clampLevel(Number.NaN), 0);
    assert.equal(clampSteer(3), MAX_STEER_RAD);
    assert.equal(clampSteer(-3), -MAX_STEER_RAD);
    assert.equal(clampSteer(Number.POSITIVE_INFINITY), 0);
  });

  test("the render loop goes idle only when nothing at all is changing", () => {
    const still = { dirty: false, flying: false, autoRotate: false, openingsMoving: false, benchmarking: false };
    assert.equal(isIdle(still), true);
    for (const key of Object.keys(still) as (keyof typeof still)[]) assert.equal(isIdle({ ...still, [key]: true }), false);
  });

  test("an anchor lands on the canvas in CSS pixels, and is not visible off screen or behind the camera", () => {
    assert.deepEqual(toScreen([0, 0, 0.5], 1920, 480), { x: 960, y: 240, visible: true });
    assert.deepEqual(toScreen([-1, 1, 0.5], 1920, 480), { x: 0, y: 0, visible: true });
    assert.equal(toScreen([1.2, 0, 0.5], 1920, 480).visible, false);
    assert.equal(toScreen([0, 0, 1.01], 1920, 480).visible, false);
    assert.equal(toScreen([Number.NaN, 0, 0.5], 1920, 480).visible, false);
  });
});

describe("quality and level of detail", () => {
  test("a small car gets half the grid and no small details, the panel height everything", () => {
    assert.equal(detailLevel(299), "small");
    assert.equal(detailLevel(300), "medium");
    assert.equal(detailLevel(480), "medium");
    assert.equal(detailLevel(600), "large");
    assert.equal(gridAt("small", "full"), "half");
    assert.equal(gridAt("medium", "full"), "full");
    assert.equal(gridAt("large", "full"), "full");
    assert.equal(detailLinesAt("small"), false);
    assert.equal(detailLinesAt("medium"), true);
  });

  test("the level of detail never shows more grid than the style asks for", () => {
    assert.equal(gridAt("large", "half"), "half");
    assert.equal(gridAt("large", "off"), "off");
    assert.equal(gridAt("medium", "off"), "off");
  });

  test("each tier is no heavier than the one above it", () => {
    const cost = (t: QualityTier) => QUALITY[t].pixelRatioCap + bloomScale(QUALITY[t].bloomRes);
    assert.ok(cost("high") > cost("medium"));
    assert.ok(cost("medium") > cost("low"));
    assert.deepEqual([...QUALITY_TIERS], ["high", "medium", "low"]);
  });

  test("the sensor-band line set is a role of its own, drawn in both styles", () => {
    assert.deepEqual(parseLineRole("zone"), { role: "zone" });
    for (const render of RENDER_STYLES) assert.equal(lineLook("zone", DEFAULT_STYLE, render).visible, true);
  });

  test("bloomMsaaSamples disables MSAA when supersampling or below high quality", () => {
    assert.equal(bloomMsaaSamples("high", 1), 4);
    assert.equal(bloomMsaaSamples("high", 2), 0);
    assert.equal(bloomMsaaSamples("high", 1.5), 0);
    assert.equal(bloomMsaaSamples("medium", 1), 0);
    assert.equal(bloomMsaaSamples("medium", 2), 0);
    assert.equal(bloomMsaaSamples("low", 1), 0);
  });

  test("resolveCarQuality keeps valid tiers and defaults to high", () => {
    assert.equal(resolveCarQuality("high"), "high");
    assert.equal(resolveCarQuality("medium"), "medium");
    assert.equal(resolveCarQuality("low"), "low");
    assert.equal(resolveCarQuality(undefined), "high");
    assert.equal(resolveCarQuality(""), "high");
    assert.equal(resolveCarQuality("ultra"), "high");
    assert.equal(resolveCarQuality("MEDIUM"), "high");
  });
});
