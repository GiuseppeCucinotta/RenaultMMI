/**
 * Dev-only preview of the real-time wireframe (frontend/wireframe-preview.html).
 * Touch rules apply here too: pointer-drag orbit, no wheel handlers.
 */
import type { PresetId } from "@/lib/wireframe/camera";
import {
  ANCHOR_IDS, LIGHT_IDS, SENSOR_BANDS, SENSOR_IDS, SUBJECT_IDS, SUBJECTS, WHEEL_IDS,
  type AnchorId, type LightId, type OpeningId, type SensorBand, type SubjectId, type WheelId,
} from "@/lib/wireframe/manifest";
import { QUALITY_TIERS, type QualityTier } from "@/lib/wireframe/quality";
import { MAX_STEER_RAD } from "@/lib/wireframe/state";
import { RENDER_STYLES, type BloomRes, type GridDensity, type RenderStyle, type WireStyle } from "@/lib/wireframe/style";

import { WireframeCar } from "./WireframeCar";

const MODEL_URL = "/models/grand_modus.glb";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = $<HTMLDivElement>("stage");
const car = new WireframeCar($<HTMLCanvasElement>("view"));

function button(parent: HTMLElement, label: string, onClick: (b: HTMLButtonElement) => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.textContent = label;
  b.addEventListener("click", () => onClick(b));
  parent.appendChild(b);
  return b;
}

// ---------------------------------------------------------------- openings
const OPENINGS: [OpeningId, string][] = [
  ["door_fl", "Ant. sinistra"], ["door_fr", "Ant. destra"], ["door_rl", "Post. sinistra"],
  ["door_rr", "Post. destra"], ["tailgate", "Portellone"],
];
for (const [id, label] of OPENINGS) {
  button($("openings"), label, (b) => {
    const open = !car.isOpen(id);
    car.setOpen(id, open);
    b.classList.toggle("on", open);
    if (open) car.flyAboveOpening(id);
  });
}

// ---------------------------------------------------------------- render style
const STYLE_LABELS: Record<RenderStyle, string> = { wireframe: "Wireframe", solid: "Solido" };
const styleButtons = new Map<RenderStyle, HTMLButtonElement>();
function showRenderStyle(style: RenderStyle): void {
  car.setRenderStyle(style);
  styleButtons.forEach((b, id) => b.classList.toggle("on", id === style));
}
for (const id of RENDER_STYLES) styleButtons.set(id, button($("render"), STYLE_LABELS[id], () => showRenderStyle(id)));
showRenderStyle("wireframe");

// ---------------------------------------------------------------- camera
const PRESET_LABELS: [PresetId, string][] = [["front34", "Fronte ¾"], ["side", "Lato"], ["rear34", "Retro ¾"], ["top", "Dall'alto"]];
for (const [id, label] of PRESET_LABELS) button($("cameras"), label, () => car.flyToPreset(id));
button($("cameras"), "Auto-rotazione", (b) => car.setAutoRotate(b.classList.toggle("on")));
const roof = button($("cameras"), "Tetto", (b) => car.setPartVisible("roof", b.classList.toggle("on")));
roof.classList.add("on");
button($("cameras"), "1920×480", (b) => {
  stage.classList.toggle("panel", b.classList.toggle("on"));
  fit();
});

// ---------------------------------------------------------------- subjects, lights, sensors, tyres, steering
const SUBJECT_LABELS: Record<SubjectId, string> = {
  overview: "Insieme", doors: "Portiere", tailgate: "Portellone", engine: "Motore", lights_front: "Luci ant.",
  lights_rear: "Luci post.", tyres: "Gomme", parking_rear: "Parcheggio", fuel: "Carburante",
};
let focused: SubjectId = "overview";
function focus(id: SubjectId): void {
  car.setHighlight(SUBJECTS[focused].parts, "normal");
  focused = id;
  car.setHighlight(SUBJECTS[id].parts, "accent");
  car.focus(id);
}
for (const id of SUBJECT_IDS) button($("subjects"), SUBJECT_LABELS[id], () => focus(id));

const LIGHT_LABELS: Record<LightId, string> = {
  position: "Posizione", low_beam: "Anabbaglianti", high_beam: "Abbaglianti", fog_front: "Fendinebbia", brake: "Stop",
  reverse: "Retromarcia", fog_rear: "Retronebbia", indicator_l: "Freccia sx", indicator_r: "Freccia dx",
};
const lightButtons = new Map<LightId, HTMLButtonElement>();
function setLight(id: LightId, on: boolean): void {
  car.setLight(id, on ? 1 : 0);
  lightButtons.get(id)?.classList.toggle("on", on);
}
for (const id of LIGHT_IDS) lightButtons.set(id, button($("lights"), LIGHT_LABELS[id], (b) => setLight(id, !b.classList.contains("on"))));

const BAND_CYCLE: (SensorBand | null)[] = [null, ...[...SENSOR_BANDS].reverse()];      // off, far, mid, near
function setSensors(band: SensorBand | null): void {
  for (const id of SENSOR_IDS) car.setSensorBand(id, band);
}
{
  let step = 0;
  button($("show"), "Sensori parcheggio", (b) => {
    step = (step + 1) % BAND_CYCLE.length;
    setSensors(BAND_CYCLE[step]);
    b.classList.toggle("on", step > 0);
  });
}
const TYRE_LABELS: Record<WheelId, string> = { wheel_fl: "Gomma ant. sx", wheel_fr: "Gomma ant. dx", wheel_rl: "Gomma post. sx", wheel_rr: "Gomma post. dx" };
for (const id of WHEEL_IDS) button($("show"), TYRE_LABELS[id], (b) => car.setHighlight([id], b.classList.toggle("on") ? "warning" : "normal"));

const ANCHOR_LABELS: Record<AnchorId, string> = {
  fuel_filler: "Rifornimento", tank: "Serbatoio", engine: "Motore", battery: "Batteria", antenna: "Antenna",
  speaker_fl: "Cassa", speaker_fr: "Cassa", speaker_rl: "Cassa", speaker_rr: "Cassa",
  vent_l: "Bocchetta", vent_cl: "Bocchetta", vent_cr: "Bocchetta", vent_r: "Bocchetta",
  handbrake: "Freno a mano", microphone: "Microfono", screen: "Schermo",
  tyre_fl: "2,3 bar", tyre_fr: "2,3 bar", tyre_rl: "2,1 bar", tyre_rr: "2,1 bar",
};
const labels = new Map<AnchorId, HTMLSpanElement>();
function setLabels(on: boolean): void {
  $("labels").replaceChildren();
  labels.clear();
  if (!on) return;
  for (const id of ANCHOR_IDS) {
    const el = document.createElement("span");
    el.textContent = ANCHOR_LABELS[id];
    $("labels").appendChild(el);
    labels.set(id, el);
  }
}
const labelsButton = button($("show"), "Etichette", (b) => setLabels(b.classList.toggle("on")));
car.onFrame(() => {
  labels.forEach((el, id) => {
    const at = car.project(id);
    el.style.display = at.visible ? "" : "none";
    el.style.left = `${at.x}px`;
    el.style.top = `${at.y}px`;
  });
});
{
  const row = document.createElement("label");
  row.innerHTML = `<span>Sterzo</span><input type="range" min="${-MAX_STEER_RAD}" max="${MAX_STEER_RAD}" step="0.01" value="0"><output>0°</output>`;
  const input = row.querySelector("input") as HTMLInputElement;
  input.addEventListener("input", () => {
    car.setSteer(Number(input.value));
    (row.querySelector("output") as HTMLOutputElement).textContent = `${Math.round((Number(input.value) * 180) / Math.PI)}°`;
  });
  $("show").appendChild(row);
}

// ---------------------------------------------------------------- style sliders
const SLIDERS: [keyof WireStyle, string, number, number, number][] = [
  ["edgeOpacity", "Contorni", 0, 1, 0.01], ["gridOpacity", "Maglia", 0, 1, 0.01],
  ["openingOpacity", "Vani portiere", 0, 1, 0.01], ["detailOpacity", "Dettagli", 0, 1, 0.01],
  ["edgeWidthPx", "Spessore contorni", 0.5, 4, 0.1], ["gridWidthPx", "Spessore maglia", 0.5, 3, 0.1],
  ["rimStrength", "Bagliore bordi", 0, 1.5, 0.01], ["bloomStrength", "Bloom", 0, 2, 0.01],
];
const style = car.getStyle();
for (const [key, label, min, max, step] of SLIDERS) {
  const row = document.createElement("label");
  row.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}"><output></output>`;
  const input = row.querySelector("input") as HTMLInputElement;
  const out = row.querySelector("output") as HTMLOutputElement;
  input.value = String(style[key]);
  out.textContent = Number(style[key]).toFixed(2);
  input.addEventListener("input", () => {
    car.setStyle({ [key]: Number(input.value) } as Partial<WireStyle>);
    out.textContent = Number(input.value).toFixed(2);
  });
  $("sliders").appendChild(row);
}

// ---------------------------------------------------------------- performance
function select<T extends string>(label: string, options: [T, string][], value: T, onChange: (v: T) => void) {
  const row = document.createElement("label");
  row.innerHTML = `<span>${label}</span><select></select><output></output>`;
  const sel = row.querySelector("select") as HTMLSelectElement;
  for (const [v, text] of options) sel.add(new Option(text, v, false, v === value));
  sel.addEventListener("change", () => onChange(sel.value as T));
  $("perf").appendChild(row);
}
select<BloomRes>("Risoluzione bloom", [["full", "piena"], ["half", "metà"], ["quarter", "un quarto"], ["off", "spento"]],
  style.bloomRes, (v) => car.setStyle({ bloomRes: v }));
select<GridDensity>("Densità maglia", [["full", "piena"], ["half", "metà"], ["off", "spenta"]],
  style.gridDensity, (v) => car.setStyle({ gridDensity: v }));
select<QualityTier>("Qualità", [["high", "alta"], ["medium", "media"], ["low", "bassa"]], "high", (v) => car.setQuality(v));
const benchOut = document.createElement("span");
benchOut.id = "bench";
button($("perf"), "Benchmark 10 s", async (b) => {
  b.disabled = true;
  benchOut.textContent = "in corso…";
  const r = await car.benchmark(10);
  benchOut.textContent = `media ${r.avgFps.toFixed(1)} fps · 1% low ${r.low1Fps.toFixed(1)} fps`;
  b.disabled = false;
});
$("perf").appendChild(benchOut);

let acc = 0;
let n = 0;
car.onFrame((dt) => {
  acc += dt;
  n += 1;
  if (acc >= 1000) {
    $("fps").textContent = `${((n * 1000) / acc).toFixed(0)} fps`;
    acc = 0;
    n = 0;
  }
});

// ---------------------------------------------------------------- drag to orbit (no wheel)
let drag: { x: number; y: number } | null = null;
stage.addEventListener("pointerdown", (e) => {
  drag = { x: e.clientX, y: e.clientY };
  stage.setPointerCapture(e.pointerId);
});
stage.addEventListener("pointermove", (e) => {
  if (!drag) return;
  car.orbit(e.clientX - drag.x, e.clientY - drag.y);
  drag = { x: e.clientX, y: e.clientY };
});
const end = (e: PointerEvent) => {
  drag = null;
  if (stage.hasPointerCapture(e.pointerId)) stage.releasePointerCapture(e.pointerId);
};
stage.addEventListener("pointerup", end);
stage.addEventListener("pointercancel", end);

// ---------------------------------------------------------------- size + load
function fit(): void {
  car.resize(stage.clientWidth, stage.clientHeight);
}
new ResizeObserver(fit).observe(stage);
fit();

// URL state, e.g. ?style=solid&open=door_fl,tailgate&view=rear34 — bookmarkable views, also for testing on the Pi
const openButtons = new Map<OpeningId, HTMLButtonElement>();
$("openings").querySelectorAll("button").forEach((b, i) => openButtons.set(OPENINGS[i][0], b as HTMLButtonElement));
function applyUrlState(): void {
  const q = new URLSearchParams(location.search);
  for (const id of (q.get("open") ?? "").split(",").filter(Boolean) as OpeningId[]) {
    car.setOpen(id, true);
    openButtons.get(id)?.classList.add("on");
  }
  const render = q.get("style") as RenderStyle | null;
  if (render && RENDER_STYLES.includes(render)) showRenderStyle(render);
  const view = q.get("view") as PresetId | null;
  if (view && PRESET_LABELS.some(([id]) => id === view)) car.flyToPreset(view);
  // lights=low_beam,brake · sensors=near · warn=wheel_fl · steer=0.4 · labels=1 · focus=tyres · quality=medium
  for (const id of (q.get("lights") ?? "").split(",")) if ((LIGHT_IDS as readonly string[]).includes(id)) setLight(id as LightId, true);
  const band = SENSOR_BANDS.find((b) => b === q.get("sensors"));
  if (band) setSensors(band);
  if (q.has("steer")) car.setSteer(Number(q.get("steer")));
  if (q.get("labels") === "1") {
    setLabels(true);
    labelsButton.classList.add("on");
  }
  const subject = SUBJECT_IDS.find((s) => s === q.get("focus"));
  if (subject) focus(subject);
  for (const id of WHEEL_IDS) if ((q.get("warn") ?? "").split(",").includes(id)) car.setHighlight([id], "warning");
  const tier = QUALITY_TIERS.find((t) => t === q.get("quality"));
  if (tier) car.setQuality(tier);
  // pose=px,py,pz,tx,ty,tz — an exact camera (position, target) for close-ups
  const pose = (q.get("pose") ?? "").split(",").map(Number);
  if (pose.length === 6 && pose.every(Number.isFinite)) {
    car.flyTo({ position: [pose[0], pose[1], pose[2]], target: [pose[3], pose[4], pose[5]] }, 1);
  }
}

car.load(MODEL_URL).then(applyUrlState).catch((err: unknown) => {
  const box = $("error");
  box.style.display = "flex";
  box.textContent = `Impossibile caricare ${MODEL_URL}: ${err instanceof Error ? err.message : String(err)}`;
});
