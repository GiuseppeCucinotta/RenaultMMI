import { motion } from "framer-motion";
import { Volume2, VolumeX } from "lucide-react";

interface OsdVolumeBarProps {
  label: string;
  value: number;
  max: number;
}

/** Icon, label, bar and number: the body of the volume overlay and the call pill's volume mode. */
export function OsdVolumeBar({ label, value, max }: OsdVolumeBarProps) {
  const muted = value <= 0;
  const percent = Math.round((Math.min(max, Math.max(0, value)) / max) * 100);

  return (
    <span className="flex items-center gap-5">
      <span className="flex items-center gap-3">
        {muted ? (
          <VolumeX className="size-7 text-warm-300" strokeWidth={2} />
        ) : (
          <Volume2 className="size-7 text-warm-500" strokeWidth={2} />
        )}
        <span className="text-[11px] font-semibold uppercase tracking-[0.22em] text-warm-200">
          {label}
        </span>
      </span>

      <span className="flex items-center gap-3">
        <span className="h-1.5 w-44 overflow-hidden rounded-full bg-warm-900">
          <motion.span
            className="block h-full rounded-full bg-warm-500"
            animate={{ width: `${percent}%` }}
            transition={{ type: "spring", stiffness: 260, damping: 24 }}
          />
        </span>
        <span className="w-10 text-right font-mono text-xl font-semibold text-warm-50">
          {value}
        </span>
      </span>
    </span>
  );
}
