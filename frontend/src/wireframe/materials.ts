import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";

import { AMBER, type SolidLook } from "@/lib/wireframe/style";

/** The camera's near plane; the line pull below is worked out from it. */
export const CAMERA_NEAR_M = 0.3;
const LINE_PULL_M = 0.006;
const LINE_HOOK = "#include <logdepthbuf_vertex>";

/** Constant-pixel-width line; drawn after the surfaces, never writing depth. */
export function lineMaterial(color: string, opacity: number, widthPx: number): LineMaterial {
  const m = new LineMaterial({
    color: new THREE.Color(color).getHex(),
    linewidth: widthPx,
    worldUnits: false,
    transparent: true,
    opacity,
    depthWrite: false,
  });
  // Lines lie exactly on the surfaces. Rather than pushing every surface back by an amount that grows
  // without bound where it turns edge-on (which lets lines from the far side show through along the
  // outline of the car), each line is pulled LINE_PULL_M towards the camera.
  m.onBeforeCompile = (shader) => {
    if (!shader.vertexShader.includes(LINE_HOOK)) throw new Error("LineMaterial changed: the depth hook is gone");
    shader.vertexShader = shader.vertexShader.replace(
      LINE_HOOK,
      `gl_Position.z -= ${(2 * CAMERA_NEAR_M * LINE_PULL_M).toFixed(6)} / gl_Position.w;\n${LINE_HOOK}`,
    );
  };
  return m;
}

/**
 * Glowing lines keep the brighter of what is there and what they add (MAX), so where lines cross or
 * lie on top of each other the picture does not get brighter. Dark lines on the solid car blend normally.
 */
export function setLineGlow(m: LineMaterial, glow: boolean): void {
  m.premultipliedAlpha = glow;
  m.blending = glow ? THREE.CustomBlending : THREE.NormalBlending;
  m.blendEquation = glow ? THREE.MaxEquation : THREE.AddEquation;
  m.blendSrc = THREE.OneFactor;
  m.blendDst = THREE.OneFactor;
  m.needsUpdate = true;
}

/**
 * The solid car: one cheap shader for every surface. Light comes from a small studio that exists
 * only as a formula (a bright horizon, a ring of strip lights, a soft box overhead, a warm dark
 * floor): no textures, no shadow maps, no environment map — light enough for the Pi 5. The studio
 * is fixed to the car, so the reflections slide over the body as the camera moves.
 * Pushed back with the same polygon offset as the occluders so the panel-gap lines win the depth test.
 */
export function solidMaterial(look: SolidLook): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(look.color) },
      uGloss: { value: look.gloss },
      uMetal: { value: look.metal },
      uEmissive: { value: look.emissive },
      uTint: { value: new THREE.Color("#000000") },
      uTintAmount: { value: 0 },
      uSharp: { value: look.sharp },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vWorld;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uGloss;
      uniform float uMetal;
      uniform float uEmissive;
      uniform vec3 uTint;
      uniform float uTintAmount;
      uniform float uSharp;
      varying vec3 vNormal;
      varying vec3 vWorld;

      // what a mirror pointing along r would show
      vec3 studio(vec3 r) {
        float up = r.y;
        vec3 floorCol = vec3(0.060, 0.042, 0.022);
        vec3 horizon = vec3(0.46, 0.47, 0.49);
        vec3 zenith = vec3(0.10, 0.11, 0.13);
        vec3 c = up < 0.0
          ? mix(horizon * 0.55, floorCol, smoothstep(0.0, -0.30, up))
          : mix(horizon, zenith, smoothstep(0.0, 0.55, up));
        c += vec3(0.50, 0.49, 0.47) * smoothstep(0.08, 0.32, up) * smoothstep(0.62, 0.36, up);   // ring of strip lights, soft
        c += vec3(0.95, 0.95, 0.93) * smoothstep(0.60, 0.95, up);                                 // soft box overhead
        return c;
      }

      // the same studio out of focus: what a satin surface shows. No edges, so it forgives a coarse mesh
      vec3 studioSoft(vec3 r) {
        float up = r.y;
        float t = up * 0.5 + 0.5;
        vec3 c = mix(vec3(0.075, 0.058, 0.040), vec3(0.34, 0.345, 0.36), t * t * (3.0 - 2.0 * t));
        c += vec3(0.30, 0.30, 0.29) * exp(-(up - 0.30) * (up - 0.30) / 0.10);
        c += vec3(0.42, 0.42, 0.41) * t * t * t * t;
        return c;
      }

      void main() {
        vec3 n = normalize(vNormal);
        vec3 v = normalize(cameraPosition - vWorld);
        float inside = step(dot(n, v), 0.0);               // single-skin panels: the far side is the car's interior
        n = mix(n, -n, inside);
        vec3 key = normalize(vec3(0.35, 0.80, 0.50));
        float sky = n.y * 0.5 + 0.5;
        float diffuse = max(dot(n, key), 0.0);
        vec3 base = uColor * (mix(0.10, 0.36, sky) + 0.42 * diffuse);
        vec3 h = normalize(key + v);
        float nh = max(dot(n, h), 0.0);
        vec3 flakes = uColor * uMetal * (0.55 * pow(nh, 10.0) + 0.35 * pow(1.0 - max(dot(n, v), 0.0), 2.0) * sky);
        float fresnel = 0.05 + 0.95 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
        vec3 r = reflect(-v, n);
        vec3 mirror = mix(studioSoft(r), studio(r), uSharp) * fresnel * uGloss * 1.6;
        vec3 col = base + flakes + mirror + uColor * uEmissive;
        col = mix(col, uColor * 0.10 * (0.4 + 0.6 * sky), inside * 0.92);   // interior: dim and matt
        col = mix(col, uTint, uTintAmount);                                   // highlight, sensor band
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 0.25,
    polygonOffsetUnits: 1,
  });
}

/**
 * The floor under the solid car: a faint pool of warm light and the car's soft shadow in it.
 * Premultiplied, so it sits on whatever the page shows behind the transparent canvas.
 */
export function floorMaterial(halfWidth: number, halfLength: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uHalf: { value: new THREE.Vector2(halfWidth, halfLength) } },
    vertexShader: /* glsl */ `
      varying vec2 vAt;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vAt = world.xz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec2 uHalf;
      varying vec2 vAt;
      void main() {
        float pool = 0.045 * exp(-dot(vAt, vAt) / 3.2);
        vec2 q = abs(vAt) - (uHalf - 0.35);
        float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.35;     // rounded footprint of the car
        float shadow = 0.85 * (1.0 - smoothstep(-0.30, 0.40, sd));
        vec3 warm = vec3(1.0, 0.72, 0.38);
        float light = pool * (1.0 - shadow);
        gl_FragColor = vec4(warm * light, light + shadow * (1.0 - light));
        #include <colorspace_fragment>
      }`,
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
  });
}

/** Wireframe style: a part that is lit or pointed at is filled with its colour instead of being see-through. */
export function fillMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.3,
    depthWrite: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 0.25,
    polygonOffsetUnits: 1,
  });
}

/**
 * The body, pass 1: depth only (opaque pass, no colour), pushed back with a polygon offset so the
 * lines lying on the skin win the depth test. This is what hides the lines behind the car.
 */
export function occluderDepthMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 0.25,
    polygonOffsetUnits: 1,
  });
}

/**
 * The body, pass 2: a soft amber rim where the front-most surface turns away from the camera
 * (depth test LessEqual against pass 1, so hidden layers add nothing). Elsewhere it adds nothing:
 * the car stays see-through.
 */
export function occluderMaterial(rimStrength: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(AMBER[500]) },
      uStrength: { value: rimStrength },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uStrength;
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        float facing = abs(dot(normalize(vNormal), normalize(vView)));
        float rim = pow(1.0 - facing, 3.0) * uStrength;
        gl_FragColor = vec4(uColor * rim, rim);
      }`,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    depthFunc: THREE.LessEqualDepth,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 0.25,
    polygonOffsetUnits: 1,
  });
}

/** Final full-screen pass: base + bloom, alpha kept so the canvas stays transparent outside the glow. */
export function compositeMaterial(base: THREE.Texture, bloom: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { tBase: { value: base }, tBloom: { value: bloom }, uBloom: { value: 1 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tBase;
      uniform sampler2D tBloom;
      uniform float uBloom;
      varying vec2 vUv;
      void main() {
        vec4 base = texture2D(tBase, vUv);
        vec3 glow = texture2D(tBloom, vUv).rgb * uBloom;
        float a = clamp(max(base.a, max(glow.r, max(glow.g, glow.b))), 0.0, 1.0);
        gl_FragColor = vec4(base.rgb + glow, a);
        #include <colorspace_fragment>
      }`,
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });
}
