import * as THREE from "three";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";

import { AMBER, DEFAULT_STYLE, lineLook, type WireRole } from "@/lib/wireframe/style";
import type { Vec3 } from "@/lib/wireframe/types";

import { lineMaterial, occluderDepthMaterial, occluderMaterial, setLineGlow } from "../materials";

/**
 * A small model drawn like the car: amber lines over bodies that hide what is behind them.
 * Built in code, about two units across (the line materials are tuned for things the size of a car).
 */
export interface Prop {
  root: THREE.Group;
  /** The sphere round the origin that holds the model in every pose: the camera frames it. */
  radius: number;
  /** The attitude it rests in (radians); the idle sway is added to it. */
  rest: { yaw: number; pitch: number; roll: number };
  lines: LineSegments2[];
  /** Its own movement, `t` seconds in. */
  animate(t: number): void;
  dispose(): void;
}

export interface LineLook {
  color?: string;
  opacity?: number;
  widthPx?: number;
}

export type Glow = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

/** Brighter and thicker than an edge: a symbol on the model. */
export const ACCENT: LineLook = { color: "#ffd27a", opacity: 1, widthPx: 2.4 };

export class Kit {
  readonly root = new THREE.Group();
  readonly lines: LineSegments2[] = [];
  private depth = occluderDepthMaterial();
  private rim = occluderMaterial(DEFAULT_STYLE.rimStrength);

  /** A closed body: it hides what is behind it, and is drawn by its sharp edges. */
  solid(geometry: THREE.BufferGeometry, parent: THREE.Object3D = this.root, edgeAngle = 25): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, this.depth);
    const rim = new THREE.Mesh(geometry, this.rim);
    rim.renderOrder = 2;
    mesh.add(rim);
    const edges = new THREE.EdgesGeometry(geometry, edgeAngle);
    this.strokes(edges.attributes.position.array, "edges", mesh);
    edges.dispose();
    parent.add(mesh);
    return mesh;
  }

  /** Loose line segments: x y z of both ends, one after the other. */
  strokes(pairs: ArrayLike<number>, role: WireRole, parent: THREE.Object3D = this.root, look: LineLook = {}): LineSegments2 {
    const base = lineLook(role, DEFAULT_STYLE, "wireframe");
    const geometry = new LineSegmentsGeometry().setPositions(Float32Array.from(pairs));
    const material = lineMaterial(look.color ?? base.color, look.opacity ?? base.opacity, look.widthPx ?? base.widthPx);
    setLineGlow(material, true);
    const obj = new LineSegments2(geometry, material);
    obj.renderOrder = 1;
    parent.add(obj);
    this.lines.push(obj);
    return obj;
  }

  /** A line through points, closed back to the first or not. */
  path(points: readonly Vec3[], closed: boolean, role: WireRole, parent: THREE.Object3D = this.root, look: LineLook = {}): LineSegments2 {
    const pairs: number[] = [];
    const last = closed ? points.length : points.length - 1;
    for (let i = 0; i < last; i++) pairs.push(...points[i], ...points[(i + 1) % points.length]);
    return this.strokes(pairs, role, parent, look);
  }

  /** A patch of light lying on a body (a lit screen, a lamp): its opacity is what an animation changes. */
  glow(geometry: THREE.BufferGeometry, parent: THREE.Object3D = this.root, opacity = 0.3): Glow {
    const material = new THREE.MeshBasicMaterial({
      color: AMBER[500], transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.renderOrder = 1;
    parent.add(mesh);
    return mesh;
  }

  finish(radius: number, rest: Prop["rest"], animate: (t: number) => void): Prop {
    const { root, lines } = this;
    const dispose = () => {
      const seen = new Set<{ dispose(): void }>();
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) seen.add(m.geometry);
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => seen.add(x));
      });
      seen.forEach((x) => x.dispose());
    };
    return { root, radius, rest, lines, animate, dispose };
  }
}

/** How see-through a line is: what a fading ring changes. */
export function setLineOpacity(line: LineSegments2, opacity: number): void {
  line.material.opacity = opacity;
  line.visible = opacity > 0.01;
}

// ---------------------------------------------------------------- shapes

export function roundedRect(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - r);
  s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h);
  s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r);
  s.absarc(x + r, y + r, r, Math.PI, 1.5 * Math.PI, false);
  return s;
}

/** A rounded rectangle with thickness, centred on the origin, facing +z. */
export function slab(w: number, h: number, depth: number, r: number): THREE.BufferGeometry {
  return new THREE.ExtrudeGeometry(roundedRect(w, h, r), { depth, bevelEnabled: false, curveSegments: 16 }).translate(0, 0, -depth / 2);
}

/** The outline of a rounded rectangle centred on (x, y), in the plane at z. */
export function rectOutline(w: number, h: number, r: number, at: Vec3 = [0, 0, 0]): Vec3[] {
  return roundedRect(w, h, r).getPoints(12).map((p) => [p.x + at[0], p.y + at[1], at[2]]);
}

export function circleOutline(r: number, at: Vec3 = [0, 0, 0], n = 96): Vec3[] {
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return [at[0] + r * Math.cos(a), at[1] + r * Math.sin(a), at[2]];
  });
}

/** A shape turned on a lathe about the z axis, from its profile: (radius, z) pairs. */
export function lathe(profile: readonly (readonly [number, number])[], segments = 96): THREE.BufferGeometry {
  return new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r, z)), segments).rotateX(Math.PI / 2);
}
