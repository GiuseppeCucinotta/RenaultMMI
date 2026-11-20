import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

export interface TripLoadingPanelProps {
  className?: string;
  compact?: boolean;
}

export function TripLoadingPanel({ className, compact = false }: TripLoadingPanelProps) {
  const { t } = useI18n();

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={cn(
        "flex items-center justify-center gap-3 rounded-[20px] border border-white/10 bg-white/[0.02]",
        "text-base text-warm-100/40",
        compact ? "min-h-28 w-full" : "min-h-0 w-full flex-1",
        className,
      )}
    >
      <span className="h-2 w-2 rounded-full bg-warm-500 animate-pulse" />
      <span>{t("trip.loading")}</span>
    </div>
  );
}
