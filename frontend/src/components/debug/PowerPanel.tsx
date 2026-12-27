import { useState } from "react";
import { Power } from "lucide-react";

import { sendDebugPower } from "@/lib/power/debug-link";
import {
  IGNITION_STATES,
  type IgnitionState,
  type PowerEvent,
} from "@/lib/power/lifecycle";
import { cn } from "@/lib/utils";

const IGNITION_LABEL: Record<IgnitionState, string> = {
  off: "Off (Standby)",
  accessory: "Accessory",
  ignition: "Ignition",
};

function Chip({
  label,
  active = false,
  onClick,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "rounded-lg border px-3 py-2 text-sm transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
        active
          ? "border-warm-500/60 bg-warm-500/15 text-warm-200"
          : "border-white/10 bg-white/5 text-white/65 hover:bg-white/10",
      )}
    >
      {label}
    </button>
  );
}

/**
 * Debug controls for the vehicle power & start/stop sequences (`Welcome`, `Goodbye`, `Standby`).
 * Sends typed {@link PowerEvent} payloads to the main window via IPC or BroadcastChannel.
 */
export function PowerPanel() {
  const [simulatedIgnition, setSimulatedIgnition] = useState<IgnitionState>("ignition");

  const emit = (event: PowerEvent) => {
    if (event.type === "ignition") {
      setSimulatedIgnition(event.value);
    } else if (event.type === "standby" || event.type === "driver_door_open") {
      setSimulatedIgnition("off");
    } else if (event.type === "goodbye" || event.type === "wake") {
      setSimulatedIgnition("accessory");
    } else if (event.type === "force_running" || event.type === "engine_start") {
      setSimulatedIgnition("ignition");
    }
    sendDebugPower(event);
  };

  return (
    <section className="space-y-5 rounded-[20px] border border-white/10 bg-black/20 p-6 backdrop-blur-md">
      <div className="flex items-center gap-3">
        <Power className="h-5 w-5 text-warm-300" strokeWidth={2} />
        <h2 className="text-xs font-semibold uppercase tracking-widest text-warm-100">
          Power &amp; Lifecycle
        </h2>
        <span className="ml-auto font-mono text-[10px] uppercase tracking-wider text-white/40">
          Ignition · {simulatedIgnition}
        </span>
      </div>

      <div className="space-y-2">
        <h3 className="text-[10px] uppercase tracking-wider text-white/40">Ignition state</h3>
        <div className="flex flex-wrap gap-2">
          {IGNITION_STATES.map((state) => (
            <Chip
              key={state}
              label={IGNITION_LABEL[state]}
              active={simulatedIgnition === state}
              onClick={() => emit({ type: "ignition", value: state })}
            />
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-[10px] uppercase tracking-wider text-white/40">Quick sequences</h3>
        <div className="flex flex-wrap gap-2">
          <Chip label="Play Welcome (Wake)" onClick={() => emit({ type: "wake" })} />
          <Chip label="Start Engine" onClick={() => emit({ type: "engine_start" })} />
          <Chip label="Play Goodbye (See you later)" onClick={() => emit({ type: "goodbye" })} />
          <Chip label="Open Driver Door" onClick={() => emit({ type: "driver_door_open" })} />
          <Chip label="Enter Standby" onClick={() => emit({ type: "standby" })} />
          <Chip label="Return to MMI" onClick={() => emit({ type: "force_running" })} />
        </div>
      </div>
    </section>
  );
}
