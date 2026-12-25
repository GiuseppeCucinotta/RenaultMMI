import { cn } from "@/lib/utils";
import type { CarRailItem } from "@/lib/car/sections";

export interface CarRailProps {
  /** The name of the app, for a screen reader: the visible header is the car's status instead. */
  label: string;
  /** The one line that says how the car is: "All good", or how many things are not. */
  status: string;
  /** Something wants attention: the status line says so in red. */
  alert: boolean;
  items: CarRailItem[];
  onSelect: (id: string) => void;
}

/**
 * Left column of the Car app: the car's status where an app title would be, then the sections as
 * plain text lines, the same way the Settings rail lists its categories — no icons, no pill, the
 * active one the only amber item.
 */
export function CarRail({ label, status, alert, items, onSelect }: CarRailProps) {
  return (
    <nav aria-label={label} className="flex h-full w-[240px] shrink-0 flex-col justify-between gap-6">
      <h1
        role="status"
        className={cn(
          "text-3xl font-normal tracking-wide whitespace-nowrap transition-colors duration-300",
          alert ? "text-red-400" : "text-warm-50",
        )}
      >
        {status}
      </h1>

      <ul className="flex flex-1 flex-col justify-around">
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              aria-current={item.active ? "true" : undefined}
              onClick={() => onSelect(item.id)}
              className={cn(
                "-mx-2 rounded-md px-2 text-left text-2xl tracking-wide whitespace-nowrap transition-colors duration-200",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80 focus-visible:ring-offset-2 focus-visible:ring-offset-black/60",
                item.active
                  ? "font-medium text-warm-500 drop-shadow-[0_0_10px_rgba(218,140,5,0.45)]"
                  : "text-warm-100/60 hover:text-warm-100",
              )}
            >
              {item.label}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
