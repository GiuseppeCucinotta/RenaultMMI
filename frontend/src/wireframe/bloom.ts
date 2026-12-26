import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";

import { compositeMaterial } from "./materials";

/**
 * Bloom that keeps the canvas transparent: the scene is rendered once at full size into a base target
 * and once at `scale` into a bloom composer; a final quad adds them and keeps alpha (UnrealBloomPass's
 * own output would make the background opaque). scale 0 = plain render, no bloom.
 */
export class TransparentBloom {
  private base: THREE.WebGLRenderTarget;
  private composer: EffectComposer;
  private pass: UnrealBloomPass;
  private quad: THREE.Mesh;
  private quadScene = new THREE.Scene();
  private quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private scale = 0.5;
  private samples = 4;
  private w = 1;
  private h = 1;

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: THREE.Camera) {
    this.base = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: this.samples });
    this.composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
    this.composer.renderToScreen = false;
    const rp = new RenderPass(scene, camera);
    rp.clearAlpha = 0;
    this.composer.addPass(rp);
    this.pass = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.55, 0.45, 0.0);
    this.composer.addPass(this.pass);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), compositeMaterial(this.base.texture, this.composer.readBuffer.texture));
    this.quadScene.add(this.quad);
  }

  setSize(w: number, h: number): void {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.base.setSize(this.w, this.h);
    this.applyScale();
  }

  setSamples(samples: number): void {
    const next = Math.max(0, Math.round(samples));
    if (next === this.samples) return;
    this.samples = next;
    this.base.dispose();
    this.base = new THREE.WebGLRenderTarget(Math.max(1, this.w), Math.max(1, this.h), {
      type: THREE.HalfFloatType,
      samples: this.samples,
    });
    (this.quad.material as THREE.ShaderMaterial).uniforms.tBase.value = this.base.texture;
  }

  setScale(scale: number): void {
    this.scale = scale;
    this.applyScale();
  }

  setStrength(strength: number): void {
    this.pass.strength = strength;
  }

  private applyScale(): void {
    if (this.scale <= 0) return;
    const bw = Math.max(1, Math.round(this.w * this.scale));
    const bh = Math.max(1, Math.round(this.h * this.scale));
    this.composer.setSize(bw, bh);
    this.pass.setSize(bw, bh);
  }

  render(): void {
    const r = this.renderer;
    if (this.scale <= 0) {
      r.setRenderTarget(null);
      r.setClearColor(0x000000, 0);
      r.clear();
      r.render(this.scene, this.camera);
      return;
    }
    r.setClearColor(0x000000, 0);
    r.setRenderTarget(this.base);
    r.clear();
    r.render(this.scene, this.camera);
    this.composer.render();
    (this.quad.material as THREE.ShaderMaterial).uniforms.tBloom.value = this.composer.readBuffer.texture;
    r.setRenderTarget(null);
    r.clear();
    r.render(this.quadScene, this.quadCamera);
  }

  dispose(): void {
    this.base.dispose();
    this.composer.dispose();
    this.pass.dispose();
    (this.quad.material as THREE.Material).dispose();
    this.quad.geometry.dispose();
  }
}
