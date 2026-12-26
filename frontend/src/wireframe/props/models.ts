import * as THREE from "three";

import { lettering } from "@/lib/wireframe/lettering";
import { loop, pointAlong, pulse, type PropId } from "@/lib/wireframe/props";
import type { Vec3 } from "@/lib/wireframe/types";

import { ACCENT, circleOutline, Kit, lathe, rectOutline, setLineOpacity, slab, type Glow, type Prop } from "./kit";

/** How far a drawing sits off the face it is on, so the face does not hide it. */
const PROUD = 0.004;
const bump = (x: number) => Math.max(0, 1 - Math.abs(x));

/** A phone, face up to the camera, with the Bluetooth sign glowing on its screen and reaching out. */
function phone(): Prop {
  const k = new Kit();
  const [W, H, D, R] = [1.0, 2.05, 0.11, 0.17];
  const face = D / 2 + PROUD;
  k.solid(slab(W, H, D, R));
  k.path(rectOutline(W - 0.09, H - 0.09, R - 0.045, [0, 0, face]), true, "detail");
  k.path(rectOutline(0.34, 0.07, 0.034, [0, H / 2 - 0.105, face]), true, "detail");                 // the notch
  for (const [x, y, h] of [[-1, 0.52, 0.12], [-1, 0.30, 0.20], [-1, 0.06, 0.20], [1, 0.34, 0.30]]) {   // side keys
    k.solid(new THREE.BoxGeometry(0.022, h, 0.045)).position.set(x * (W / 2 + 0.008), y, 0);
  }
  const badge = k.glow(new THREE.CircleGeometry(0.27, 80), k.root, 0.3);
  badge.position.z = face;
  k.path(circleOutline(0.27, [0, 0, face]), true, "edges");
  const [h, w] = [0.16, 0.085];                                                                     // the Bluetooth rune
  k.path([[-w, h / 2, face], [w, -h / 2, face], [0, -h, face], [0, h, face], [w, h / 2, face], [-w, -h / 2, face]], false, "edges", k.root, ACCENT);
  const rings = [0, 1].map(() => k.path(circleOutline(1, [0, 0, 0]), true, "detail"));
  rings.forEach((r) => (r.position.z = face));
  return k.finish(1.12, { yaw: -0.45, pitch: -0.22, roll: -0.28 }, (t) => {
    badge.material.opacity = 0.22 + 0.22 * pulse(t, 2.6);
    rings.forEach((ring, i) => {                                                                    // the signal going out
      const u = loop(t + i * 1.3, 2.6);
      ring.scale.setScalar(0.29 + 0.36 * u);
      setLineOpacity(ring, 0.7 * (1 - u));
    });
  });
}

/** A loudspeaker driver: the cone beats, and the sound leaves it in rings. */
function speaker(): Prop {
  const k = new Kit();
  // the frame: front flange, basket, magnet
  k.solid(lathe([[0.88, 0], [1.0, 0], [1.0, -0.06], [0.50, -0.50], [0.50, -0.56], [0.44, -0.56], [0.44, -0.82], [0, -0.82]]));
  for (let i = 0; i < 4; i++) {                                                                     // the screws in the flange
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    k.path(circleOutline(0.032, [0.94 * Math.cos(a), 0.94 * Math.sin(a), PROUD], 24), true, "detail");
  }
  // what moves: surround, cone, dust cap
  const cone = new THREE.Group();
  k.root.add(cone);
  k.solid(lathe([[0.88, 0], [0.83, 0.04], [0.76, 0], [0.20, -0.36], [0.14, -0.30], [0.07, -0.27], [0, -0.26]]), cone);
  for (const u of [0.25, 0.5, 0.75]) {                                                               // rings down the cone
    k.path(circleOutline(0.76 - 0.56 * u, [0, 0, -0.36 * u + PROUD]), true, "grid", cone);
  }
  const waves = [0, 1, 2].map(() => k.path(circleOutline(1), true, "detail"));
  return k.finish(1.42, { yaw: -0.95, pitch: -0.2, roll: 0 }, (t) => {
    cone.position.z = 0.035 * (0.6 * Math.sin(2 * Math.PI * 1.6 * t) + 0.4 * Math.sin(2 * Math.PI * 3.2 * t + 1));
    waves.forEach((wave, i) => {
      const u = loop(t + i * 0.8, 2.4);
      wave.scale.setScalar(0.34 + 0.54 * u);
      wave.position.z = 0.12 + 0.9 * u;
      setLineOpacity(wave, 0.75 * (1 - u) * Math.min(1, u * 6));
    });
  });
}

/** The car's wide display with its home screen on it, and the brightness sign above it. */
function screen(): Prop {
  const k = new Kit();
  const [W, H, D] = [2.4, 0.6, 0.07];
  const panel = new THREE.Group();
  panel.position.y = -0.42;
  panel.rotation.x = -0.14;
  k.root.add(panel);
  const face = D / 2 + PROUD;
  k.solid(slab(W, H, D, 0.06), panel);
  k.path(rectOutline(W - 0.08, H - 0.08, 0.035, [0, 0, face]), true, "detail", panel);
  // what is on it: the car card, the app tiles, the player
  k.path(rectOutline(0.62, 0.40, 0.03, [-0.80, 0, face]), true, "detail", panel);
  k.path(rectOutline(0.62, 0.40, 0.03, [0.80, 0, face]), true, "detail", panel);
  k.strokes([0.58, 0.08, face, 1.02, 0.08, face, 0.58, 0, face, 0.90, 0, face, 0.58, -0.08, face, 0.96, -0.08, face], "detail", panel);
  const tiles = [0, 1, 2, 3, 4, 5].map((i) => {
    const at: Vec3 = [-0.27 + 0.27 * (i % 3), 0.105 - 0.21 * Math.floor(i / 3), face];
    k.path(rectOutline(0.22, 0.17, 0.025, at), true, "detail", panel);
    const tile = k.glow(new THREE.PlaneGeometry(0.22, 0.17), panel, 0.05);
    tile.position.set(...at);
    return tile;
  });
  const sweep = k.glow(new THREE.PlaneGeometry(0.22, H - 0.10), panel, 0);
  // brightness: a sun whose rays turn
  const sun = new THREE.Group();
  sun.position.set(0, 0.62, 0);
  k.root.add(sun);
  const disc = k.glow(new THREE.CircleGeometry(0.19, 72), sun, 0.25);
  k.path(circleOutline(0.19), true, "edges", sun, ACCENT);
  const rays = new THREE.Group();
  sun.add(rays);
  const spokes: number[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (Math.PI * i) / 4;
    spokes.push(0.27 * Math.cos(a), 0.27 * Math.sin(a), 0, 0.39 * Math.cos(a), 0.39 * Math.sin(a), 0);
  }
  k.strokes(spokes, "edges", rays, ACCENT);
  return k.finish(1.34, { yaw: -0.42, pitch: -0.06, roll: 0 }, (t) => {
    const u = loop(t, 4.8);
    sweep.position.set(-W / 2 + 0.15 + (W - 0.30) * u, 0, face);
    sweep.material.opacity = 0.2 * Math.sin(Math.PI * u);
    tiles.forEach((tile, i) => (tile.material.opacity = 0.05 + 0.28 * bump(loop(t, 5.4) * 7 - i - 0.5)));
    const glow = pulse(t, 3.6);
    disc.material.opacity = 0.14 + 0.3 * glow;
    rays.rotation.z = 0.22 * t;
    rays.scale.setScalar(0.9 + 0.2 * glow);
  });
}

/** A fuel pump: the counter runs, the drop on its front glows. */
function fuelPump(): Prop {
  const k = new Kit();
  const ground = -1.08;
  const [W, H, D] = [0.9, 1.72, 0.5];
  const mid = ground + 0.12 + H / 2;
  const face = D / 2 + PROUD;
  k.solid(new THREE.BoxGeometry(1.3, 0.12, 0.78)).position.y = ground + 0.06;                       // the island it stands on
  k.solid(slab(W, H, D, 0.09)).position.y = mid;
  k.solid(slab(1.02, 0.2, 0.58, 0.05)).position.y = mid + H / 2 + 0.12;                             // the sign on top
  // the counter
  const counterY = mid + 0.46;
  k.path(rectOutline(0.64, 0.40, 0.035, [0, counterY, face]), true, "edges");
  k.strokes([-0.26, counterY - 0.02, face, 0.26, counterY - 0.02, face], "detail");
  const digits = [0, 1, 2, 3].map((i) => {
    const at: Vec3 = [-0.195 + 0.13 * i, counterY + 0.085, face];
    k.path(rectOutline(0.10, 0.14, 0.015, at), true, "detail");
    const digit = k.glow(new THREE.PlaneGeometry(0.10, 0.14), k.root, 0.1);
    digit.position.set(...at);
    return digit;
  });
  k.strokes([-0.24, counterY - 0.09, face, 0.05, counterY - 0.09, face, -0.24, counterY - 0.14, face, -0.06, counterY - 0.14, face], "detail");
  // the front panel with the drop
  const dropY = mid - 0.38;
  k.path(rectOutline(0.64, 0.62, 0.035, [0, dropY, face]), true, "detail");
  const drop: Vec3[] = [[0, dropY + 0.17, face]];                                                  // its tip
  for (let i = 0; i <= 28; i++) {
    const a = Math.PI - 0.52 + ((Math.PI + 2 * 0.52) * i) / 28;       // round the bottom, from one tangent to the other
    drop.push([0.105 * Math.cos(a), dropY - 0.04 + 0.105 * Math.sin(a), face]);
  }
  k.path(drop, true, "edges", k.root, ACCENT);
  const dropGlow = k.glow(new THREE.CircleGeometry(0.105, 56), k.root, 0.2);
  dropGlow.position.set(0, dropY - 0.04, face);
  // holster, nozzle and hose on its side
  const side = W / 2;
  k.solid(new THREE.BoxGeometry(0.13, 0.36, 0.26)).position.set(side + 0.065, mid + 0.10, 0);
  const nozzle = new THREE.Group();
  nozzle.position.set(side + 0.19, mid + 0.30, 0);
  nozzle.rotation.z = 0.35;
  k.root.add(nozzle);
  k.solid(new THREE.BoxGeometry(0.10, 0.30, 0.10), nozzle);
  k.solid(new THREE.CylinderGeometry(0.028, 0.028, 0.26, 16), nozzle).position.set(-0.07, -0.20, 0);
  const hose = new THREE.CatmullRomCurve3([
    new THREE.Vector3(side + 0.25, mid + 0.44, 0), new THREE.Vector3(side + 0.42, mid + 0.30, 0.04), new THREE.Vector3(side + 0.47, mid - 0.25, 0.08),
    new THREE.Vector3(side + 0.30, mid - 0.62, 0.06), new THREE.Vector3(side + 0.10, mid - 0.40, 0.02), new THREE.Vector3(side, mid - 0.10, 0),
  ]);
  k.path(hose.getPoints(80).map((p): Vec3 => [p.x, p.y, p.z]), false, "edges", k.root, { widthPx: 2.6 });
  return k.finish(1.5, { yaw: -0.5, pitch: -0.05, roll: 0 }, (t) => {
    digits.forEach((digit, i) => (digit.material.opacity = Math.floor(t * 0.45 * 2 ** i) % 2 ? 0.34 : 0.08));
    dropGlow.material.opacity = 0.12 + 0.26 * pulse(t, 3);
  });
}

/** The computer behind the screen: a board, its processor, its ports, and signals running along the tracks. */
function circuit(): Prop {
  const k = new Kit();
  const [W, H, D] = [2.1, 1.4, 0.05];
  const top = D / 2;
  const face = top + PROUD;
  k.solid(slab(W, H, D, 0.09));
  const box = (w: number, h: number, d: number, x: number, y: number) => {
    const m = k.solid(new THREE.BoxGeometry(w, h, d));
    m.position.set(x, y, top + d / 2);
    return m;
  };
  box(0.46, 0.46, 0.07, -0.15, -0.05);                                                              // the processor
  const core = k.glow(new THREE.PlaneGeometry(0.34, 0.34), k.root, 0.2);
  core.position.set(-0.15, -0.05, top + 0.07 + PROUD);
  k.path(rectOutline(0.34, 0.34, 0.02, [-0.15, -0.05, top + 0.07 + PROUD]), true, "detail");
  box(0.26, 0.26, 0.05, -0.72, -0.34);                                                              // memory
  box(1.2, 0.13, 0.11, -0.15, 0.55);                                                                // the pin header
  const pins: number[] = [];
  for (let i = 0; i < 20; i++) {
    const x = -0.15 - 0.57 + 0.06 * i;
    pins.push(x, 0.52, top + 0.11 + PROUD, x, 0.58, top + 0.11 + PROUD);
  }
  k.strokes(pins, "detail");
  for (const [y, h, d] of [[0.42, 0.30, 0.34], [0.05, 0.30, 0.34], [-0.38, 0.36, 0.30]]) box(0.42, h, d, 0.88, y);   // two USB, the network
  for (const [x, y] of [[-0.93, 0.58], [-0.93, -0.58], [0.56, 0.58], [0.56, -0.58]]) k.path(circleOutline(0.05, [x, y, face], 32), true, "detail");
  // tracks from the processor to everything else
  const tracks: Vec3[][] = [
    [[-0.05, 0.18, face], [-0.05, 0.34, face], [-0.15, 0.44, face], [-0.15, 0.485, face]],
    [[-0.25, 0.18, face], [-0.25, 0.30, face], [-0.52, 0.44, face], [-0.52, 0.485, face]],
    [[0.08, 0.05, face], [0.36, 0.05, face], [0.50, 0.19, face], [0.50, 0.42, face], [0.67, 0.42, face]],
    [[0.08, -0.05, face], [0.67, -0.05, face]],
    [[0.08, -0.15, face], [0.34, -0.15, face], [0.50, -0.31, face], [0.50, -0.38, face], [0.67, -0.38, face]],
    [[-0.38, -0.12, face], [-0.52, -0.12, face], [-0.66, -0.21, face]],
    [[-0.38, 0.02, face], [-0.70, 0.02, face], [-0.86, 0.18, face], [-0.86, 0.40, face]],
    [[-0.15, -0.28, face], [-0.15, -0.46, face], [0.20, -0.58, face], [0.40, -0.58, face]],
  ];
  const signals = tracks.map((track) => {
    k.path(track, false, "detail");
    return k.glow(new THREE.CircleGeometry(0.032, 32), k.root, 0.9);
  });
  return k.finish(1.36, { yaw: -0.35, pitch: -0.95, roll: 0 }, (t) => {
    core.material.opacity = 0.12 + 0.24 * pulse(t, 2.2);
    signals.forEach((signal, i) => {
      const u = loop(t + i * 0.47, 2.8);
      signal.position.set(...pointAlong(tracks[i], Math.min(1, u * 1.6)));
      signal.material.opacity = u * 1.6 > 1 ? 0 : 0.9;
    });
  });
}

/** A flat outline given thickness: its back at `back`, its front `depth` further towards +z. */
function plate(shape: THREE.Shape, depth: number, back: number): THREE.BufferGeometry {
  return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 16 }).translate(0, 0, back);
}

/** Both ends of every stroke of a line through `points`, added to `into`: many small drawings, one line set. */
function trace(into: number[], points: readonly Vec3[], closed: boolean): void {
  const last = closed ? points.length : points.length - 1;
  for (let i = 0; i < last; i++) into.push(...points[i], ...points[(i + 1) % points.length]);
}

const ease = (x: number) => {
  const u = Math.min(1, Math.max(0, x));
  return u * u * (3 - 2 * u);
};

/**
 * The car's own head unit (the Renault "Update List" CD radio): its fascia with every key and what is
 * printed on the keys, but none of the words printed on the fascia round them. The six presets light in
 * turn, and a disc comes out of the slot and goes back in.
 */
function radio(): Prop {
  const k = new Kit();
  const F = 0.35;                                                                                   // the front of the fascia
  const on = F + PROUD;
  const details: number[] = [];
  const marks: number[] = [];
  const ink: number[] = [];                                                                         // the small print on the pads: a finer line

  // the case behind, and the fascia: wider than the case, narrower at the bottom, its top edge arched
  k.solid(new THREE.BoxGeometry(2.06, 0.58, 0.82)).position.z = -0.14;
  const outline = new THREE.Shape();
  outline.moveTo(-1.15, -0.35);
  outline.lineTo(1.15, -0.35);
  outline.lineTo(1.2, 0.325);
  outline.quadraticCurveTo(0, 0.395, -1.2, 0.325);
  k.solid(plate(outline, 0.08, F - 0.08));
  for (const [x, y] of [[-1.08, 0.2], [1.08, 0.2], [-1.05, -0.2], [1.05, -0.2]]) trace(details, circleOutline(0.014, [x, y, on], 16), true);

  // the disc slot, and the step in the fascia under it
  const slot: Vec3 = [0.06, 0.176, on];
  k.path(rectOutline(1.6, 0.05, 0.012, slot), true, "edges");
  const mouth = k.glow(new THREE.PlaneGeometry(1.58, 0.036), k.root, 0.08);
  mouth.position.set(...slot);
  trace(details, [[-0.74, 0.118, on], [0.86, 0.118, on]], false);

  // a round key standing on the fascia: a bezel, and the key itself inside it when it has one
  const round = (x: number, y: number, profile: readonly (readonly [number, number])[]) => {
    k.solid(lathe([...profile, [profile[profile.length - 1][0], -0.01]], 64)).position.set(x, y, F);
  };

  // power: the one key that is lit
  const power: Vec3 = [-0.99, 0.19, on + 0.03];
  round(power[0], power[1], [[0, 0.03], [0.042, 0.03]]);
  const lamp = k.glow(new THREE.CircleGeometry(0.042, 40), k.root, 0.3);
  lamp.position.set(...power);
  const arc: Vec3[] = [];
  for (let i = 0; i <= 20; i++) {
    const a = Math.PI / 2 + 0.6 + ((2 * Math.PI - 1.2) * i) / 20;
    arc.push([power[0] + 0.021 * Math.cos(a), power[1] + 0.021 * Math.sin(a), power[2]]);
  }
  trace(marks, arc, false);
  trace(marks, [[power[0], power[1] + 0.004, power[2]], [power[0], power[1] + 0.028, power[2]]], false);

  // the two four-way pads: a wide ring round a dark disc, dots round the disc's edge, a cross in its middle
  const pad = (x: number, stub: number): Vec3 => {
    const y = -0.09;
    const z = on + 0.022;
    round(x, y, [[0, 0.022], [0.16, 0.022], [0.16, 0.04], [0.19, 0.04]]);
    k.path(circleOutline(0.148, [x, y, z], 72), true, "detail");
    for (let i = 0; i < 28; i++) {
      const a = (2 * Math.PI * (i + 0.5)) / 28;
      trace(details, circleOutline(0.0042, [x + 0.131 * Math.cos(a), y + 0.131 * Math.sin(a), z], 4), true);
    }
    trace(details, [[x - 0.052, y, z], [x + 0.052, y, z]], false);
    trace(details, [[x, y + stub, z], [x, y - 0.044, z]], false);
    return [x, y, z];
  };
  // the left one: louder, quieter, the track before, the track after
  const [lx, ly, lz] = pad(-0.82, 0);
  trace(ink, [[lx - 0.026, ly + 0.086, lz], [lx + 0.026, ly + 0.086, lz]], false);
  trace(ink, [[lx, ly + 0.06, lz], [lx, ly + 0.112, lz]], false);
  trace(ink, [[lx - 0.026, ly - 0.086, lz], [lx + 0.026, ly - 0.086, lz]], false);
  for (const side of [-1, 1]) {
    const bar = lx + side * 0.112;                                                                  // a bar, and two arrows running into it
    trace(ink, [[bar, ly + 0.02, lz], [bar, ly - 0.02, lz]], false);
    for (const tip of [bar - side * 0.004, bar - side * 0.026]) {
      trace(ink, [[tip, ly, lz], [tip - side * 0.022, ly + 0.02, lz], [tip - side * 0.022, ly - 0.02, lz]], true);
    }
  }
  // the right one: source and mode, music, information
  const [rx, ry, rz] = pad(0.82, 0.04);
  ink.push(...lettering("SRC", 0.036, [rx, ry + 0.082, rz]), ...lettering("MODE", 0.036, [rx, ry - 0.084, rz]));
  const [nx, ix] = [rx - 0.09, rx + 0.094];
  for (const [hx, hy] of [[-0.014, -0.02], [0.016, -0.014]]) {                                        // two notes under one beam
    trace(ink, circleOutline(0.0075, [nx + hx, ry + hy, rz], 8), true);
    trace(ink, [[nx + hx + 0.0075, ry + hy, rz], [nx + hx + 0.0075, ry + hy + 0.042, rz]], false);
  }
  for (const drop of [0, 0.009]) trace(ink, [[nx - 0.0065, ry + 0.022 - drop, rz], [nx + 0.0235, ry + 0.028 - drop, rz]], false);
  trace(ink, [[ix - 0.009, ry + 0.008, rz], [ix + 0.002, ry + 0.01, rz], [ix - 0.004, ry - 0.024, rz], [ix + 0.007, ry - 0.022, rz]], false);
  trace(ink, circleOutline(0.0042, [ix + 0.004, ry + 0.024, rz], 4), true);

  // eject
  const eject: Vec3 = [-0.46, -0.04, on + 0.036];
  round(eject[0], eject[1], [[0, 0.036], [0.058, 0.036], [0.058, 0.02], [0.08, 0.02]]);
  trace(marks, [[eject[0] - 0.026, eject[1] - 0.006, eject[2]], [eject[0] + 0.026, eject[1] - 0.006, eject[2]], [eject[0], eject[1] + 0.028, eject[2]]], true);
  trace(marks, [[eject[0] - 0.026, eject[1] - 0.022, eject[2]], [eject[0] + 0.026, eject[1] - 0.022, eject[2]]], false);

  // the six presets: three slanted capsules, two keys in each (1 2 3 above, 4 5 6 below)
  const [half, bezelR, keyR, gap, SLANT] = [0.1, 0.082, 0.062, 0.012, 0.855];
  const capsule = new THREE.Shape();
  capsule.moveTo(-half, -bezelR);
  capsule.lineTo(half, -bezelR);
  capsule.absarc(half, 0, bezelR, -Math.PI / 2, Math.PI / 2, false);
  capsule.lineTo(-half, bezelR);
  capsule.absarc(-half, 0, bezelR, Math.PI / 2, 1.5 * Math.PI, false);
  const key = new THREE.Shape();
  key.moveTo(gap, -keyR);
  key.lineTo(half, -keyR);
  key.absarc(half, 0, keyR, -Math.PI / 2, Math.PI / 2, false);
  key.lineTo(gap, keyR);
  key.lineTo(gap, -keyR);
  const [bezel, keyBody, keyFace] = [plate(capsule, 0.03, -0.01), plate(key, 0.046, -0.01), new THREE.ShapeGeometry(key, 16)];
  const presets: Glow[] = [];
  for (let i = 0; i < 3; i++) {
    const group = new THREE.Group();
    group.position.set(0.265 * (i - 1), -0.125, F);
    group.rotation.z = SLANT;
    k.root.add(group);
    k.solid(bezel, group);
    for (const lower of [0, 1]) {
      k.solid(keyBody, group).rotation.z = lower * Math.PI;
      const light = k.glow(keyFace, group, 0.05);
      light.position.z = 0.036 + PROUD;
      light.rotation.z = lower * Math.PI;
      presets[i + 3 * lower] = light;
      const along = (lower ? -1 : 1) * 0.094;                                                       // upright, whatever the slant of the key
      const at: Vec3 = [group.position.x + along * Math.cos(SLANT), group.position.y + along * Math.sin(SLANT), on + 0.036];
      marks.push(...lettering(String(i + 1 + 3 * lower), 0.068, at));
    }
  }
  k.strokes(details, "detail");
  k.strokes(marks, "edges");
  k.strokes(ink, "edges", k.root, { opacity: 1, widthPx: 1.15 });

  // the disc: only the part of it that can ever show, lying flat in the slot
  const [discR, reach, front] = [0.78, 0.5, 1.5 * Math.PI];
  const disc = new THREE.Group();
  disc.rotation.x = -Math.PI / 2;                                                                   // its −y is the way out
  k.root.add(disc);
  k.solid(new THREE.RingGeometry(0.2, discR, 96, 1, front - 1.66, 3.32), disc);
  for (const r of [0.72, 0.56]) {
    const track: Vec3[] = [];
    for (let i = 0; i <= 48; i++) {
      const a = front - 1.3 + (2.6 * i) / 48;
      track.push([r * Math.cos(a), r * Math.sin(a), PROUD]);
    }
    k.path(track, false, "detail", disc);
  }
  const sheen = k.glow(new THREE.RingGeometry(0.3, discR - 0.02, 16, 1, front - 0.16, 0.32), disc, 0.22);
  sheen.position.z = PROUD;

  return k.finish(1.32, { yaw: -0.5, pitch: 0.1, roll: 0 }, (t) => {
    lamp.material.opacity = 0.2 + 0.3 * pulse(t, 3);
    presets.forEach((light, i) => (light.material.opacity = 0.05 + 0.3 * bump(loop(t, 6.4) * 8 - i - 0.5)));
    const u = loop(t, 10);
    const out = ease((u - 0.2) / 0.15) - ease((u - 0.7) / 0.15);
    disc.visible = out > 0.01;
    disc.position.set(slot[0], slot[1], F + reach * out - discR);
    sheen.rotation.z = 0.4 * Math.sin(0.8 * t);
    mouth.material.opacity = 0.08 + 0.22 * out;
  });
}

/**
 * Composed Audio hero: the Renault "Update List" head unit angled forward at the bottom-left
 * paired with a beating loudspeaker driver elevated behind its right shoulder, radiating sound
 * waves into the foreground. Both animations run together with clean depth separation.
 */
function audioRig(): Prop {
  const root = new THREE.Group();
  const unit = radio();
  const driver = speaker();

  unit.root.scale.setScalar(0.8);
  unit.root.position.set(-0.14, -0.52, 0.2);
  unit.root.rotation.set(-0.1, 0.08, 0);
  root.add(unit.root);

  driver.root.scale.setScalar(0.54);
  driver.root.position.set(0.38, 0.5, -0.18);
  driver.root.rotation.set(0.12, -0.26, 0);
  root.add(driver.root);

  return {
    root,
    radius: 1.48,
    rest: { yaw: -0.42, pitch: -0.04, roll: 0 },
    lines: [...unit.lines, ...driver.lines],
    animate(t) {
      unit.animate(t);
      driver.animate(t);
    },
    dispose() {
      unit.dispose();
      driver.dispose();
    },
  };
}

export const PROPS: Record<PropId, () => Prop> = {
  screen,
  speaker,
  phone,
  fuel_pump: fuelPump,
  circuit,
  radio,
  audio_rig: audioRig,
};
