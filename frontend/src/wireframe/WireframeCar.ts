import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import type { LineMaterial } from "three/addons/lines/LineMaterial.js";

import { summarizeFrames } from "@/lib/wireframe/benchmark";
import { aboveOpening, lerpPose, orbitPose, PRESETS, type CameraPose, type PresetId } from "@/lib/wireframe/camera";
import { easeInOutCubic, openingAngle, stepOpening, type OpeningState } from "@/lib/wireframe/openings";
import {
  bloomScale, DEFAULT_STYLE, gridSetVisible, lineLook, parseLineRole, solidLook,
  type RenderStyle, type WireRole, type WireStyle,
} from "@/lib/wireframe/style";
import {
  CONTRACT_VERSION, OPENING_IDS, SENSOR_BANDS, SUBJECTS,
  type AnchorId, type LightId, type OpeningId, type PartId, type SensorBand, type SensorId, type SubjectId,
} from "@/lib/wireframe/manifest";
import { bloomMsaaSamples, detailLevel, detailLinesAt, gridAt, QUALITY, type QualityTier } from "@/lib/wireframe/quality";
import { clampLevel, clampSteer, isIdle, lineShow, showsThrough, surfaceShow, toScreen, type PartShow, type Tone } from "@/lib/wireframe/state";
import type { Vec3 } from "@/lib/wireframe/types";

import { TransparentBloom } from "./bloom";
import {
  CAMERA_NEAR_M, fillMaterial, floorMaterial, lineMaterial, occluderDepthMaterial, occluderMaterial, setLineGlow, solidMaterial,
} from "./materials";

interface Line {
  obj: LineSegments2;
  role: WireRole;
  gridSet?: "a" | "b";
}

/** One surface of the car: hides what is behind it in the wireframe, is the lit skin in the solid style. */
interface Surface {
  mesh: THREE.Mesh;
  rim: THREE.Mesh;
  depth: THREE.Material;
  solid: THREE.ShaderMaterial;
  /** Made the first time the surface is lit or highlighted in the wireframe. */
  fill: THREE.MeshBasicMaterial | null;
  material: string;
  emissive: number;
}

/** A named node of the model (contract: tools/car-model/README.md) with what it is showing. */
interface Part {
  node: THREE.Object3D;
  kind: string;
  lines: Line[];
  surfaces: Surface[];
  show: PartShow;
}

interface Opening {
  node: THREE.Object3D;
  axis: THREE.Vector3;
  angle: number;
  state: OpeningState;
}

/** Shared GLB binary cache so view transitions (Home <-> CarView) avoid re-fetching the model. */
const glbBufferCache = new Map<string, Promise<ArrayBuffer>>();

function fetchGlbBuffer(url: string): Promise<ArrayBuffer> {
  let pending = glbBufferCache.get(url);
  if (!pending) {
    pending = fetch(url).then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
      return res.arrayBuffer();
    });
    pending.catch(() => {
      if (glbBufferCache.get(url) === pending) glbBufferCache.delete(url);
    });
    glbBufferCache.set(url, pending);
  }
  return pending;
}

/** The owner's Grand Modus in real time, as an amber wireframe or as a solid silver car (see the design doc). */
export class WireframeCar {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, CAMERA_NEAR_M, 60);
  private bloom: TransparentBloom;
  private depthMaterial = occluderDepthMaterial();
  private parts = new Map<string, Part>();
  /** Light id -> the lamp parts that light with it (lamps on a moving part are nodes of their own). */
  private lamps = new Map<string, string[]>();
  private pixelRatioCap = 1.5;
  /** Canvas pixels drawn per screen pixel, on top of the pixel ratio (a small picture of the car: see `setSupersample`). */
  private supersample = 1;
  private qualityTier: QualityTier = "high";
  /** Something changed since the last drawn frame. */
  private dirty = true;
  private paused = false;
  private disposed = false;
  private ticking = false;
  private steerRad = 0;
  private sensorBands = new Map<SensorId, SensorBand | null>();
  private renderStyle: RenderStyle = "wireframe";
  private floor: THREE.Mesh;
  private openings = new Map<OpeningId, Opening>();
  private style: WireStyle = { ...DEFAULT_STYLE };
  private pose: CameraPose = PRESETS.front34;
  private flight: { from: CameraPose; to: CameraPose; t0: number; ms: number } | null = null;
  private autoRotate = false;
  private frameCbs = new Set<(dtMs: number) => void>();
  private raf = 0;
  private last = 0;
  private size = { w: 1, h: 1 };
  private bench: { frames: number[]; t0: number; ms: number; done: (r: { avgFps: number; low1Fps: number }) => void; next: number } | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.pixelRatioCap));
    this.renderer.autoClear = false;
    this.bloom = new TransparentBloom(this.renderer, this.scene, this.camera);
    // half the car's width and length (1709 x 4034 mm), for the shadow it casts on the floor
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 14).rotateX(-Math.PI / 2), floorMaterial(0.855, 2.017));
    this.floor.renderOrder = -1;
    this.scene.add(this.floor);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
    }
    this.applyStyle();
  }

  async load(url: string): Promise<void> {
    const loader = new GLTFLoader();
    let gltf: Awaited<ReturnType<GLTFLoader["loadAsync"]>>;
    if (typeof fetch === "function") {
      try {
        const buf = await fetchGlbBuffer(url);
        gltf = await loader.parseAsync(buf.slice(0), "");
      } catch {
        gltf = await loader.loadAsync(url);
      }
    } else {
      gltf = await loader.loadAsync(url);
    }
    if (this.disposed) return;
    const root = gltf.scene;
    const car = root.getObjectByName("GrandModus");
    const version: unknown = car?.userData.contract_version;
    if (version !== CONTRACT_VERSION) {
      throw new Error(`the model is contract version ${String(version)}, this renderer reads version ${CONTRACT_VERSION}`);
    }
    const toReplace: THREE.LineSegments[] = [];
    root.traverse((o) => {                          // parents come first: a part exists before its lines and surfaces
      const role: unknown = o.userData.wire_role;
      const owner = this.parts.get(o.parent?.name ?? "");
      if ((o as THREE.LineSegments).isLineSegments && parseLineRole(role)) toReplace.push(o as THREE.LineSegments);
      else if ((o as THREE.Mesh).isMesh && role === "surface" && owner) this.addSurface(o as THREE.Mesh, owner);
      if (typeof o.userData.kind === "string") {    // a part: a child of the car, or of the part it is fixed to
        const band = SENSOR_BANDS.find((b) => b === o.userData.band);
        this.parts.set(o.name, { node: o, kind: o.userData.kind, lines: [], surfaces: [], show: { level: 0, tone: "normal", band } });
        if (band) o.visible = false;              // a sensor band shows only while its sensor reports that distance
        const light: unknown = o.userData.light;  // a lamp on a moving part: it shows what its light shows
        if (typeof light === "string") this.lamps.set(light, [...(this.lamps.get(light) ?? []), o.name]);
      }
      const hinge = o.userData.hinge as { axis: Vec3; open_deg: number } | undefined;
      if (OPENING_IDS.includes(o.name as OpeningId) && hinge) {
        this.openings.set(o.name as OpeningId, {
          node: o,
          axis: new THREE.Vector3(...hinge.axis).normalize(),
          angle: (hinge.open_deg * Math.PI) / 180,
          state: { progress: 0, target: 0 },
        });
      }
    });
    for (const src of toReplace) {
      const { role, gridSet } = parseLineRole(src.userData.wire_role)!;
      // glTF lines may be indexed; LineSegmentsGeometry wants consecutive vertex pairs
      const flat = src.geometry.index ? src.geometry.toNonIndexed() : src.geometry;
      const geo = new LineSegmentsGeometry().setPositions(flat.attributes.position.array as Float32Array);
      if (flat !== src.geometry) flat.dispose();
      const obj = new LineSegments2(geo, lineMaterial("#ffffff", 1, 1));
      obj.name = src.name;
      obj.renderOrder = 1;
      obj.position.copy(src.position);
      obj.quaternion.copy(src.quaternion);
      obj.scale.copy(src.scale);
      this.parts.get(src.parent?.name ?? "")?.lines.push({ obj, role, gridSet });
      src.parent?.add(obj);
      src.removeFromParent();
      src.geometry.dispose();
      (src.material as THREE.Material).dispose();
    }
    this.scene.add(root);
    this.applyStyle();
    this.resize(this.size.w, this.size.h);
  }

  private addSurface(mesh: THREE.Mesh, owner: Part): void {
    const material = String(mesh.userData.material ?? "");
    const look = solidLook(material);
    (mesh.material as THREE.Material).dispose();
    mesh.renderOrder = 0;
    // second pass on the same geometry (wireframe only): rim on the front-most surface
    const rim = new THREE.Mesh(mesh.geometry, occluderMaterial(this.style.rimStrength));
    rim.renderOrder = 2;
    mesh.add(rim);
    // one material per surface (they share one compiled program): each can be lit or tinted by itself
    owner.surfaces.push({ mesh, rim, depth: this.depthMaterial, solid: solidMaterial(look), fill: null, material, emissive: look.emissive });
  }

  /** Turn a lamp on or off, or dim it: 0 … 1. One id drives every lamp of that function, on both sides. */
  setLight(id: LightId, level: number): void {
    const clamped = clampLevel(level);
    const targets = this.targetParts(id);
    if (targets.every((part) => part.show.level === clamped)) return;
    for (const part of targets) {
      if (part.show.level === clamped) continue;
      part.show = { ...part.show, level: clamped };
      this.applyPart(part);
    }
  }

  /** Make parts stand out ("accent": being talked about, "warning": a problem) or go back to "normal". */
  setHighlight(ids: readonly PartId[], tone: Tone): void {
    for (const id of ids) {
      for (const part of this.targetParts(id)) {
        if (part.show.tone === tone) continue;
        part.show = { ...part.show, tone };
        this.applyPart(part);
      }
    }
  }

  /** Show the band a parking sensor reports an obstacle in, or none. */
  setSensorBand(id: SensorId, band: SensorBand | null): void {
    if ((this.sensorBands.get(id) ?? null) === band) return;
    this.sensorBands.set(id, band);
    for (const b of SENSOR_BANDS) {
      const zone = this.parts.get(`${id.replace("sensor_", "zone_")}_${b}`);
      if (zone) zone.node.visible = b === band;
    }
    this.markDirty();
  }

  /** Steer the front wheels: radians, positive to the left, clamped to full lock. */
  setSteer(radians: number): void {
    const clamped = clampSteer(radians);
    if (Math.abs(clamped - this.steerRad) < 1e-4) return;
    this.steerRad = clamped;
    for (const id of ["wheel_fl", "wheel_fr"]) {
      const wheel = this.parts.get(id);
      if (wheel) wheel.node.rotation.y = clamped;
    }
    this.markDirty();
  }

  /** Fly to the view that shows a subject best (the manifest's list). */
  focus(subject: SubjectId): void {
    this.flyTo(SUBJECTS[subject].view);
  }

  /** Where an anchor is on the canvas, in CSS pixels, for an HTML label drawn over it. */
  project(id: AnchorId): { x: number; y: number; visible: boolean } {
    const anchor = this.parts.get(id);
    if (!anchor) return { x: 0, y: 0, visible: false };
    this.camera.updateMatrixWorld();
    const v = anchor.node.getWorldPosition(new THREE.Vector3()).project(this.camera);
    return toScreen([v.x, v.y, v.z], this.size.w, this.size.h);
  }

  /** Trade looks for speed in one step (see QUALITY); the Pi starts from "medium". */
  setQuality(tier: QualityTier): void {
    this.qualityTier = tier;
    const q = QUALITY[tier];
    this.pixelRatioCap = q.pixelRatioCap;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, q.pixelRatioCap) * this.supersample);
    this.style = { ...this.style, bloomRes: q.bloomRes, gridDensity: q.gridDensity };
    this.bloom.setSamples(bloomMsaaSamples(this.qualityTier, this.supersample));
    this.resize(this.size.w, this.size.h);
  }

  private targetParts(id: string): Part[] {
    const out: Part[] = [];
    for (const name of [id, ...(this.lamps.get(id) ?? [])]) {
      const part = this.parts.get(name);
      if (part) out.push(part);
    }
    return out;
  }

  /**
   * Draw the picture `factor` times larger than the screen shows it and let the browser scale it down:
   * smoother lines for a small picture of the car, at `factor`² the pixels. Lines keep their width.
   */
  setSupersample(factor: number): void {
    this.supersample = Math.max(1, factor);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.pixelRatioCap) * this.supersample);
    this.bloom.setSamples(bloomMsaaSamples(this.qualityTier, this.supersample));
    this.resize(this.size.w, this.size.h);
  }

  /** Amber wireframe or solid silver car: same model, same parts, same camera. */
  setRenderStyle(style: RenderStyle): void {
    this.renderStyle = style;
    this.applyStyle();
  }

  getRenderStyle(): RenderStyle {
    return this.renderStyle;
  }

  setOpen(id: OpeningId, open: boolean): void {
    const o = this.openings.get(id);
    const target = open ? 1 : 0;
    if (!o || o.state.target === target) return;
    o.state = { ...o.state, target };
    this.scheduleFrame();
  }

  isOpen(id: OpeningId): boolean {
    return this.openings.get(id)?.state.target === 1;
  }

  setStyle(p: Partial<WireStyle>): void {
    this.style = { ...this.style, ...p };
    this.applyStyle();
  }

  getStyle(): WireStyle {
    return { ...this.style };
  }

  /** Put the camera somewhere at once (no flight). */
  setPose(pose: CameraPose): void {
    this.flight = null;
    this.pose = pose;
    this.markDirty();
  }

  flyTo(pose: CameraPose, ms = 1200): void {
    this.flight = { from: this.pose, to: pose, t0: performance.now(), ms };
    this.scheduleFrame();
  }

  flyToPreset(id: PresetId): void {
    this.flyTo(PRESETS[id]);
  }

  /** Above and outboard of an opening, looking at it. */
  flyAboveOpening(id: OpeningId): void {
    const o = this.openings.get(id);
    if (!o) return;
    const box = new THREE.Box3().setFromObject(o.node);
    const c = box.getCenter(new THREE.Vector3());
    const outward: Vec3 = id === "tailgate" ? [0, 0, -1] : [Math.sign(c.x) || 1, 0, 0];
    this.flyTo(aboveOpening([c.x, c.y, c.z], outward));
  }

  orbit(dxPx: number, dyPx: number): void {
    this.flight = null;
    this.pose = orbitPose(this.pose, -dxPx * 0.006, dyPx * 0.004);
    this.markDirty();
  }

  setAutoRotate(on: boolean): void {
    this.autoRotate = on;
    if (on) this.scheduleFrame();
  }

  /** Pause or resume the on-demand render loop (e.g. while the canvas is hidden). */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.cancelFrame();
    } else if (this.hasWork()) {
      this.scheduleFrame();
    }
  }

  /** Show or hide a whole part (for example the roof, to look into the car from above). */
  setPartVisible(id: string, on: boolean): void {
    const part = this.parts.get(id);
    if (!part || part.node.visible === on) return;
    part.node.visible = on;
    this.markDirty();
  }

  resize(w: number, h: number): void {
    this.size = { w: Math.max(1, w), h: Math.max(1, h) };
    this.renderer.setSize(this.size.w, this.size.h, false);
    this.camera.aspect = this.size.w / this.size.h;
    this.camera.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio();
    this.bloom.setSize(Math.round(this.size.w * pr), Math.round(this.size.h * pr));
    for (const p of this.parts.values()) {
      // widths are in screen pixels: a supersampled canvas must not thin the lines
      for (const l of p.lines) (l.obj.material as LineMaterial).resolution.set((this.size.w * pr) / this.supersample, (this.size.h * pr) / this.supersample);
    }
    this.applyStyle();                              // the level of detail follows the size on screen
  }

  onFrame(cb: (dtMs: number) => void): () => void {
    this.frameCbs.add(cb);
    this.scheduleFrame();
    return () => this.frameCbs.delete(cb);
  }

  /** Fixed orbit while cycling the openings; resolves with average and 1 % low FPS. */
  benchmark(seconds = 10): Promise<{ avgFps: number; low1Fps: number }> {
    return new Promise((done) => {
      this.flight = null;
      this.bench = { frames: [], t0: performance.now(), ms: seconds * 1000, done, next: 0 };
      this.scheduleFrame();
    });
  }

  dispose(): void {
    this.disposed = true;
    this.cancelFrame();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
    }
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => x.dispose());
    });
    this.depthMaterial.dispose();
    for (const p of this.parts.values()) {
      for (const s of p.surfaces) {
        s.solid.dispose();
        s.fill?.dispose();
      }
    }
    this.bloom.dispose();
    this.renderer.dispose();
  }

  private isSuspended(): boolean {
    return this.paused || this.disposed || (typeof document !== "undefined" && document.hidden);
  }

  private cancelFrame(): void {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    this.last = 0;
  }

  private scheduleFrame(): void {
    if (this.raf || this.ticking || this.isSuspended()) return;
    this.raf = requestAnimationFrame(this.tick);
  }

  private markDirty(): void {
    this.dirty = true;
    this.scheduleFrame();
  }

  private hasOpeningsMoving(): boolean {
    for (const o of this.openings.values()) {
      if (o.state.progress !== o.state.target) return true;
    }
    return false;
  }

  private hasWork(): boolean {
    return (
      !isIdle({
        dirty: this.dirty,
        flying: this.flight !== null,
        autoRotate: this.autoRotate,
        openingsMoving: this.hasOpeningsMoving(),
        benchmarking: this.bench !== null,
      }) || this.frameCbs.size > 0
    );
  }

  private onVisibilityChange = (): void => {
    if (typeof document !== "undefined" && document.hidden) {
      this.cancelFrame();
    } else if (this.hasWork()) {
      this.scheduleFrame();
    }
  };

  private applyStyle(): void {
    const wire = this.renderStyle === "wireframe";
    for (const p of this.parts.values()) this.applyPart(p);
    this.floor.visible = !wire;
    // the glow belongs to the amber lines; a lit silver car would only turn milky under it
    this.bloom.setScale(wire ? bloomScale(this.style.bloomRes) : 0);
    this.bloom.setStrength(this.style.bloomStrength);
    this.markDirty();
  }

  /** One part's lines and surfaces, from the style, the render style and what the part is showing. */
  private applyPart(p: Part): void {
    const wire = this.renderStyle === "wireframe";
    const level = detailLevel(this.size.h);
    const grid = gridAt(level, this.style.gridDensity);
    const tone = lineShow(p.show, p.surfaces[0]?.material ?? "");
    const xray = showsThrough(p.show, this.renderStyle);
    for (const l of p.lines) {
      const look = lineLook(l.role, this.style, this.renderStyle);
      const m = l.obj.material as LineMaterial;
      m.color.set(tone.color ?? look.color);
      m.opacity = Math.min(1, look.opacity * tone.boost);
      m.linewidth = look.widthPx * Math.min(tone.boost, 1.25);
      m.depthTest = !xray;
      if ((m.blending === THREE.CustomBlending) !== look.glow) setLineGlow(m, look.glow);
      const fits = l.role === "grid" ? gridSetVisible(l.gridSet ?? "a", grid) : l.role !== "detail" || detailLinesAt(level) || tone.color !== null;
      l.obj.visible = look.visible && fits;
    }
    for (const s of p.surfaces) {
      const show = surfaceShow(p.show, s.material, this.renderStyle);
      s.solid.uniforms.uEmissive.value = s.emissive + show.emissiveBoost;
      (s.solid.uniforms.uTint.value as THREE.Color).set(show.tint ?? "#000000");
      s.solid.uniforms.uTintAmount.value = show.tintAmount;
      if (wire && show.fill) {
        s.fill ??= fillMaterial();
        s.fill.color.set(show.fill.color);
        s.fill.opacity = show.fill.opacity;
        s.fill.depthTest = !xray;
      }
      s.mesh.renderOrder = xray ? 3 : 0;
      s.mesh.material = !wire ? s.solid : show.fill && s.fill ? s.fill : s.depth;
      s.rim.visible = wire;
      (s.rim.material as THREE.ShaderMaterial).uniforms.uStrength.value = this.style.rimStrength;
    }
    this.markDirty();
  }

  private tick = (now: number): void => {
    this.raf = 0;
    if (this.isSuspended()) {
      this.last = 0;
      return;
    }
    this.ticking = true;
    try {
      const dt = this.last ? Math.min(100, now - this.last) : 16;
      this.last = now;
      if (this.bench) this.benchStep(now, dt);
      else if (this.flight) {
        const t = (now - this.flight.t0) / this.flight.ms;
        this.pose = lerpPose(this.flight.from, this.flight.to, easeInOutCubic(t));
        if (t >= 1) {
          this.flight = null;
          this.dirty = true;                          // the last step of the flight is still to be drawn
        }
      } else if (this.autoRotate) this.pose = orbitPose(this.pose, ((6 * Math.PI) / 180) * (dt / 1000), 0);
      let openingsMoving = false;
      for (const o of this.openings.values()) {
        openingsMoving ||= o.state.progress !== o.state.target;
        o.state = stepOpening(o.state, dt);
        o.node.quaternion.setFromAxisAngle(o.axis, openingAngle(o.angle, o.state.progress));
      }
      // a car that is standing still is not drawn again: on the Pi an idle screen costs nothing
      const flying = this.flight !== null;
      if (!isIdle({ dirty: this.dirty, flying, autoRotate: this.autoRotate, openingsMoving, benchmarking: this.bench !== null })) {
        this.camera.position.set(...this.pose.position);
        this.camera.lookAt(...this.pose.target);
        this.bloom.render();
        this.dirty = false;
      }
      this.frameCbs.forEach((cb) => cb(dt));
    } finally {
      this.ticking = false;
    }
    if (this.hasWork() && !this.isSuspended()) {
      this.raf = requestAnimationFrame(this.tick);
    } else {
      this.raf = 0;
      this.last = 0;
    }
  };

  private benchStep(now: number, dt: number): void {
    const b = this.bench!;
    const elapsed = now - b.t0;
    if (elapsed > 0) b.frames.push(dt);
    const yaw = (elapsed / b.ms) * Math.PI * 2;
    const r = 6.2;
    const pitch = (30 * Math.PI) / 180;
    this.pose = {
      position: [r * Math.cos(pitch) * Math.sin(yaw), 0.65 + r * Math.sin(pitch), r * Math.cos(pitch) * Math.cos(yaw)],
      target: [0, 0.65, 0],
    };
    if (elapsed >= b.next) {
      const id = OPENING_IDS[Math.floor(b.next / 2000) % OPENING_IDS.length];
      this.setOpen(id, !this.isOpen(id));
      b.next += 2000;
    }
    if (elapsed >= b.ms) {
      this.bench = null;
      this.dirty = true;
      OPENING_IDS.forEach((id) => this.setOpen(id, false));
      b.done(summarizeFrames(b.frames));
    }
  }
}
