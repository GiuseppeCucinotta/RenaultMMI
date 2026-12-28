import { useEffect, useState } from "react";
import { CarFront } from "lucide-react";

import { useMaintenanceContext } from "@/context/maintenance";
import { getVehicle, setVehicle, useVehicle } from "@/hooks/useVehicle";
import { sendDebugVehicle } from "@/lib/car/debug-link";
import { driveAt, VEHICLE_PRESETS, type VehiclePresetId } from "@/lib/car/simulate";
import {
  VEHICLE_CLIMATE_IDS, VEHICLE_LIGHT_IDS, vehicleIssues,
  type VehicleClimateId, type VehicleLightId, type VehicleState,
} from "@/lib/car/vehicle";
import { OPENING_IDS, type OpeningId } from "@/lib/wireframe/manifest";
import { cn } from "@/lib/utils";

const PRESET_LABEL: Record<VehiclePresetId, string> = { parked: "Parked", driving: "Driving", allOpen: "Everything open" };
const OPENING_LABEL: Record<OpeningId, string> = {
  bonnet: "Bonnet", door_fl: "Front left", door_fr: "Front right", door_rl: "Rear left", door_rr: "Rear right", tailgate: "Tailgate",
};
const LIGHT_LABEL: Record<VehicleLightId, string> = {
  position: "Side lights", low_beam: "Dipped beam", high_beam: "Main beam", fog_front: "Front fog",
  fog_rear: "Rear fog", indicator_l: "Indicator L", indicator_r: "Indicator R",
};
const CLIMATE_LABEL: Record<VehicleClimateId, string> = {
  airConditioning: "A/C", rearDefroster: "Rear defroster", fanActive: "Cabin fan",
};

type FlagId = "engineRunning" | "parkingBrake" | "reverseGear" | "seatbelt";
const FLAG_LABEL: Record<FlagId, string> = {
  engineRunning: "Engine running",
  parkingBrake: "Handbrake",
  reverseGear: "Reverse gear",
  seatbelt: "Driver's belt",
};

type ReadingId =
  | "speedKmh"
  | "rpm"
  | "steeringAngleDeg"
  | "fuelRateLph"
  | "fuelLevelRaw"
  | "dashDimmer"
  | "engineLoadPct"
  | "coolantTempC"
  | "outsideTempC"
  | "intakeTempC"
  | "batteryVolts";
const READINGS: { id: ReadingId; label: string; unit: string; min: number; max: number; step: number }[] = [
  { id: "speedKmh", label: "Speed", unit: "km/h", min: 0, max: 200, step: 1 },
  { id: "rpm", label: "Engine speed", unit: "rpm", min: 0, max: 6500, step: 50 },
  { id: "steeringAngleDeg", label: "Steering", unit: "°", min: -540, max: 540, step: 5 },
  { id: "fuelRateLph", label: "Fuel flow", unit: "L/h", min: 0, max: 20, step: 0.1 },
  { id: "fuelLevelRaw", label: "Fuel level (raw)", unit: "/ 56", min: 0, max: 56, step: 1 },
  { id: "dashDimmer", label: "Dash dimmer", unit: "/ 255", min: 0, max: 255, step: 1 },
  { id: "engineLoadPct", label: "Engine load", unit: "%", min: 0, max: 100, step: 1 },
  { id: "coolantTempC", label: "Coolant", unit: "°C", min: -20, max: 130, step: 1 },
  { id: "outsideTempC", label: "Outside temp", unit: "°C", min: -20, max: 50, step: 1 },
  { id: "intakeTempC", label: "Intake air", unit: "°C", min: -20, max: 80, step: 1 },
  { id: "batteryVolts", label: "Battery", unit: "V", min: 9, max: 15.5, step: 0.1 },
];

/** The car in this window and, through the debug link, the one the main window shows. */
function apply(next: VehicleState): void {
  setVehicle(next);
  sendDebugVehicle(next);
}

function Chip({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "px-3 py-2 rounded-lg border text-sm transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
        on ? "border-warm-500/60 bg-warm-500/15 text-warm-200" : "border-white/10 bg-white/5 text-white/60 hover:bg-white/10",
      )}
    >
      {label}
    </button>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <h3 className="text-[10px] uppercase tracking-wider text-white/40">{title}</h3>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

/**
 * The odometer is not part of the car's state above: the trip service keeps it (maintenance deadlines
 * in kilometres are worked out there), so this slider writes to the service — or to the browser mock.
 */
function Odometer() {
  const { list, mode, setOdometerKm } = useMaintenanceContext();
  const [dragged, setDragged] = useState<number | null>(null);
  const km = dragged ?? list?.odometerKm ?? null;

  useEffect(() => {
    if (dragged === null) return;
    const timer = window.setTimeout(() => void setOdometerKm(dragged).then(() => setDragged(null)), 250);
    return () => window.clearTimeout(timer);
  }, [dragged, setOdometerKm]);

  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex items-baseline justify-between text-[10px] uppercase tracking-wider text-white/40">
        Odometer · {mode === "service" ? "trip service" : mode === "mock" ? "browser mock" : "…"}
        <span className="font-mono text-xs normal-case text-warm-100">
          {km === null ? "--" : Math.round(km).toLocaleString("en")} km
          {list && ` · ${list.summary.overdue} overdue, ${list.summary.soon} soon`}
        </span>
      </span>
      <input
        type="range"
        min={0}
        max={300000}
        step={100}
        value={km ?? 0}
        onChange={(event) => setDragged(Number(event.target.value))}
        className="w-full accent-warm-500"
      />
    </label>
  );
}

/**
 * A made-up car for the Car app: nothing in the main window reads the real one yet, so this panel
 * is the only thing that moves the model. Every change is the whole state, sent to the main window.
 */
const REAR_SENSOR_LABELS = ["Rear L2 (outer)", "Rear L1 (inner)", "Rear R1 (inner)", "Rear R2 (outer)"] as const;
const SENSOR_SLIDER_MAX = 160; // 160 = clear (> 150 cm)

type PdcPresetId = "clear" | "approaching" | "cornerLeft" | "critical";
const PDC_PRESETS: Record<PdcPresetId, { label: string; rear: [number | null, number | null, number | null, number | null] }> = {
  clear: { label: "Clear", rear: [null, null, null, null] },
  approaching: { label: "Approaching", rear: [135, 110, 115, 140] },
  cornerLeft: { label: "Obstacle left", rear: [42, 68, 125, null] },
  critical: { label: "Critical stop", rear: [58, 28, 24, 62] },
};

export function VehiclePanel() {
  const vehicle = useVehicle();
  const [driving, setDriving] = useState(false);
  const [parkingSim, setParkingSim] = useState(false);
  const issues = vehicleIssues(vehicle).length;
  const wheelSlipDelta =
    vehicle.wheelSpeedsKmh === null
      ? null
      : Math.round((vehicle.wheelSpeedsKmh.fl - vehicle.speedKmh) * 10) / 10;

  // "Live drive": the readings sway on their own, as they would on the road.
  useEffect(() => {
    if (!driving) return;
    setParkingSim(false);
    const started = performance.now();
    const tick = () => {
      const next = driveAt(getVehicle(), (performance.now() - started) / 1000);
      apply({
        ...next,
        reverseGear: false,
        parkingSensors: null,
      });
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [driving]);

  // "Reverse maneuver": sweeps steering and approaches an obstacle from 160 cm -> 22 cm.
  useEffect(() => {
    if (!parkingSim) return;
    setDriving(false);
    const started = performance.now();
    const tick = () => {
      const elapsed = (performance.now() - started) / 1000;
      const cycle = (elapsed % 12) / 12; // 12 s loop
      const baseDist = Math.round(160 - cycle * 138);
      const steer = Math.round(Math.sin(elapsed * 0.7) * 380);
      const skew = Math.round((steer / 380) * 18);
      const clampDist = (d: number) => (d > 150 ? null : Math.max(18, d));
      const current = getVehicle();
      apply({
        ...current,
        engineRunning: true,
        parkingBrake: false,
        reverseGear: true,
        speedKmh: 4,
        steeringAngleDeg: steer,
        parkingSensors: {
          rear: [
            clampDist(baseDist + 22 - skew),
            clampDist(baseDist - Math.round(skew * 0.4)),
            clampDist(baseDist + Math.round(skew * 0.4)),
            clampDist(baseDist + 22 + skew),
          ],
        },
      });
    };
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [parkingSim]);

  const preset = (id: VehiclePresetId) => {
    setDriving(false);
    setParkingSim(false);
    apply(VEHICLE_PRESETS[id]);
  };

  const rearSensors = vehicle.parkingSensors?.rear ?? [null, null, null, null];
  const updateRearSensor = (index: number, sliderValue: number) => {
    setParkingSim(false);
    const nextRear: [number | null, number | null, number | null, number | null] = [
      rearSensors[0],
      rearSensors[1],
      rearSensors[2],
      rearSensors[3],
    ];
    nextRear[index] = sliderValue >= SENSOR_SLIDER_MAX ? null : sliderValue;
    const allClear = nextRear.every((v) => v === null);
    apply({
      ...vehicle,
      parkingSensors: allClear ? null : { rear: nextRear },
    });
  };

  return (
    <section className="rounded-[20px] border border-white/10 bg-black/20 backdrop-blur-md p-6 space-y-6">
      <div className="flex items-center gap-3">
        <CarFront className="w-5 h-5 text-warm-300" strokeWidth={2} />
        <h2 className="text-xs uppercase tracking-widest text-warm-100 font-semibold">Vehicle</h2>
        <span className="ml-auto text-[10px] uppercase tracking-wider text-white/40 font-mono">
          Simulated · {issues === 0 ? "all good" : `${issues} problem${issues === 1 ? "" : "s"}`}
        </span>
      </div>

      <Group title="Presets">
        {(Object.keys(VEHICLE_PRESETS) as VehiclePresetId[]).map((id) => (
          <Chip key={id} label={PRESET_LABEL[id]} on={false} onClick={() => preset(id)} />
        ))}
        <Chip label="Live drive" on={driving} onClick={() => setDriving((on) => !on)} />
        <Chip label="Reverse maneuver" on={parkingSim} onClick={() => setParkingSim((on) => !on)} />
      </Group>

      <Group title="Doors">
        {OPENING_IDS.map((id) => (
          <Chip
            key={id}
            label={OPENING_LABEL[id]}
            on={vehicle.open[id]}
            onClick={() => apply({ ...vehicle, open: { ...vehicle.open, [id]: !vehicle.open[id] } })}
          />
        ))}
      </Group>

      <Group title="Lights">
        {VEHICLE_LIGHT_IDS.map((id) => (
          <Chip
            key={id}
            label={LIGHT_LABEL[id]}
            on={vehicle.lights[id]}
            onClick={() => apply({ ...vehicle, lights: { ...vehicle.lights, [id]: !vehicle.lights[id] } })}
          />
        ))}
      </Group>

      <Group title="Climate">
        {VEHICLE_CLIMATE_IDS.map((id) => (
          <Chip
            key={id}
            label={CLIMATE_LABEL[id]}
            on={vehicle.climate[id]}
            onClick={() => apply({ ...vehicle, climate: { ...vehicle.climate, [id]: !vehicle.climate[id] } })}
          />
        ))}
      </Group>

      <Group title="Flags & Pedals">
        {(Object.keys(FLAG_LABEL) as FlagId[]).map((id) => (
          <Chip key={id} label={FLAG_LABEL[id]} on={vehicle[id]} onClick={() => apply({ ...vehicle, [id]: !vehicle[id] })} />
        ))}
        <Chip
          label="Brake pedal"
          on={vehicle.pedals.brake}
          onClick={() => apply({ ...vehicle, pedals: { ...vehicle.pedals, brake: !vehicle.pedals.brake } })}
        />
        <Chip
          label="Clutch pedal"
          on={vehicle.pedals.clutch}
          onClick={() => apply({ ...vehicle, pedals: { ...vehicle.pedals, clutch: !vehicle.pedals.clutch } })}
        />
      </Group>

      <div className="space-y-3">
        <div className="flex items-center">
          <h3 className="text-[10px] uppercase tracking-wider text-white/40">Readings</h3>
          <button
            type="button"
            onClick={() => {
              setDriving(false);
              apply({
                ...vehicle,
                fuelRateLph: null,
                fuelLevelRaw: null,
                outsideTempC: null,
                dashDimmer: null,
                wheelSpeedsKmh: null,
                engineLoadPct: null,
                coolantTempC: null,
                intakeTempC: null,
                batteryVolts: null,
              });
            }}
            className="ml-auto rounded text-[10px] uppercase tracking-wider text-white/40 hover:text-warm-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
          >
            Clear sensor readings
          </button>
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-3">
          <label className="flex flex-col gap-1.5">
            <span className="flex items-baseline justify-between text-[10px] uppercase tracking-wider text-white/40">
              Throttle pedal
              <span className="font-mono text-xs normal-case text-warm-100">{vehicle.pedals.throttlePct} %</span>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={vehicle.pedals.throttlePct}
              disabled={driving}
              onChange={(event) =>
                apply({ ...vehicle, pedals: { ...vehicle.pedals, throttlePct: Number(event.target.value) } })
              }
              className="w-full accent-warm-500 disabled:opacity-40"
            />
          </label>
          {READINGS.map(({ id, label, unit, min, max, step }) => {
            const value = vehicle[id];
            return (
              <label key={id} className="flex flex-col gap-1.5">
                <span className="flex items-baseline justify-between text-[10px] uppercase tracking-wider text-white/40">
                  {label}
                  <span className="font-mono text-xs normal-case text-warm-100">
                    {value === null ? "--" : value} {unit}
                  </span>
                </span>
                <input
                  type="range"
                  min={min}
                  max={max}
                  step={step}
                  value={value ?? min}
                  disabled={driving}
                  onChange={(event) => {
                    const nextVal = Number(event.target.value);
                    if (id === "speedKmh") {
                      apply({
                        ...vehicle,
                        speedKmh: nextVal,
                        wheelSpeedsKmh: { fl: nextVal, fr: nextVal, rl: nextVal, rr: nextVal },
                      });
                    } else {
                      apply({ ...vehicle, [id]: nextVal });
                    }
                  }}
                  className="w-full accent-warm-500 disabled:opacity-40"
                />
              </label>
            );
          })}
          <label className="flex flex-col gap-1.5">
            <span className="flex items-baseline justify-between text-[10px] uppercase tracking-wider text-white/40">
              Wheel slip Δ
              <span className="font-mono text-xs normal-case text-warm-100">
                {wheelSlipDelta === null
                  ? "--"
                  : `${wheelSlipDelta > 0 ? "+" : ""}${wheelSlipDelta.toFixed(1)}`}{" "}
                km/h
              </span>
            </span>
            <input
              type="range"
              min={-10}
              max={10}
              step={0.5}
              value={wheelSlipDelta === null ? 0 : Math.max(-10, Math.min(10, wheelSlipDelta))}
              disabled={driving}
              onChange={(event) => {
                const delta = Number(event.target.value);
                const base = vehicle.speedKmh;
                const fl = Math.max(0, Math.round((base + delta) * 10) / 10);
                apply({
                  ...vehicle,
                  wheelSpeedsKmh: { fl, fr: base, rl: base, rr: base },
                });
              }}
              className="w-full accent-warm-500 disabled:opacity-40"
            />
          </label>
        </div>
        <Odometer />

        {/* Parking Distance Control (PDC) rear sensor simulator */}
        <div className="space-y-3 border-t border-white/10 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[10px] uppercase tracking-wider text-white/40">
              Parking sensors (PDC rear)
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(PDC_PRESETS) as PdcPresetId[]).map((presetId) => (
                <Chip
                  key={presetId}
                  label={PDC_PRESETS[presetId].label}
                  on={false}
                  onClick={() => {
                    setParkingSim(false);
                    const rear = PDC_PRESETS[presetId].rear;
                    apply({
                      ...vehicle,
                      parkingSensors: presetId === "clear" ? null : { rear },
                    });
                  }}
                />
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-x-6 gap-y-3">
            {REAR_SENSOR_LABELS.map((label, idx) => {
              const cm = rearSensors[idx];
              return (
                <label key={label} className="flex flex-col gap-1.5">
                  <span className="flex items-baseline justify-between text-[10px] uppercase tracking-wider text-white/40">
                    {label}
                    <span className="font-mono text-xs normal-case text-warm-100">
                      {cm === null ? "Clear" : `${cm} cm`}
                    </span>
                  </span>
                  <input
                    type="range"
                    min={15}
                    max={SENSOR_SLIDER_MAX}
                    step={5}
                    value={cm ?? SENSOR_SLIDER_MAX}
                    disabled={parkingSim}
                    onChange={(event) => updateRearSensor(idx, Number(event.target.value))}
                    className="w-full accent-warm-500 disabled:opacity-40"
                  />
                </label>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
