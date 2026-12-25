import * as THREE from "three";

import { frameDue, framingDistance, idleSway, stageBloomRes, stagePixelRatio, type PropId } from "@/lib/wireframe/props";
import type { QualityTier } from "@/lib/wireframe/quality";
import { bloomScale, DEFAULT_STYLE } from "@/lib/wireframe/style";

import { TransparentBloom } from "../bloom";
import { CAMERA_NEAR_M } from "../materials";
import type { Prop } from "./kit";
import { PROPS } from "./models";

const FOV_DEG = 30;
/** The camera looks slightly down on every prop. */
const CAMERA_PITCH = (10 * Math.PI) / 180;

/**
 * One small model on a transparent canvas, idling. Same look as the car (same lines, same glow), but
 * nothing to load: the models are built in code. It draws 30 times a second while it runs and not at
 * all while it is stopped (reduced motion, hidden page), after one picture of the model at rest.
 */
export class PropStage {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV_DEG, 1, CAMERA_NEAR_M, 60);
  private bloom: TransparentBloom;
  private prop: Prop | null = null;
  private size = { w: 1, h: 1 };
  private raf = 0;
  private last = 0;
  private lastDraw = 0;
  private t = 0;
  private running = true;
  private drawn = false;

  constructor(canvas: HTMLCanvasElement, tier: QualityTier = "high") {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(stagePixelRatio(window.devicePixelRatio, tier));
    this.renderer.autoClear = false;
    this.bloom = new TransparentBloom(this.renderer, this.scene, this.camera);
    this.bloom.setScale(bloomScale(stageBloomRes(tier)));
    this.bloom.setStrength(DEFAULT_STYLE.bloomStrength);
  }

  show(id: PropId): void {
    if (this.prop) {
      this.scene.remove(this.prop.root);
      this.prop.dispose();
    }
    this.prop = PROPS[id]();
    this.scene.add(this.prop.root);
    this.resize(this.size.w, this.size.h);
  }

  /** Stopped, the model holds still (and nothing is drawn after the next picture). */
  setRunning(on: boolean): void {
    this.running = on;
    this.wake();
  }

  resize(w: number, h: number): void {
    this.size = { w: Math.max(1, w), h: Math.max(1, h) };
    this.renderer.setSize(this.size.w, this.size.h, false);
    this.camera.aspect = this.size.w / this.size.h;
    this.camera.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio();
    this.bloom.setSize(Math.round(this.size.w * pr), Math.round(this.size.h * pr));
    // line widths are in pixels of the screen, not of the (larger) canvas: oversampling must not thin them
    const screen = Math.max(1, window.devicePixelRatio);
    for (const line of this.prop?.lines ?? []) line.material.resolution.set(this.size.w * screen, this.size.h * screen);
    this.drawn = false;
    this.wake();
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.raf = -1;                                    // never wakes again
    this.prop?.dispose();
    this.bloom.dispose();
    this.renderer.dispose();
  }

  private wake(): void {
    if (this.raf === 0) this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number): void => {
    this.raf = 0;
    const dt = this.last ? Math.min(100, now - this.last) : 0;
    this.last = now;
    if (this.running) this.t += dt / 1000;
    if (this.prop && frameDue(now - this.lastDraw, this.running, this.drawn)) {
      this.draw(this.prop);
      this.lastDraw = now;
      this.drawn = true;
    }
    if (this.running || !this.drawn) this.wake();
    else this.last = 0;                               // asleep: the time away is not animated through on waking
  };

  private draw(prop: Prop): void {
    const sway = idleSway(this.t);
    prop.root.rotation.set(prop.rest.pitch + sway.pitch, prop.rest.yaw + sway.yaw, prop.rest.roll, "YXZ");
    prop.root.position.y = sway.lift;
    prop.animate(this.t);
    const d = framingDistance(prop.radius, FOV_DEG, this.camera.aspect);
    this.camera.position.set(0, d * Math.sin(CAMERA_PITCH), d * Math.cos(CAMERA_PITCH));
    this.camera.lookAt(0, 0, 0);
    this.bloom.render();
  }
}
