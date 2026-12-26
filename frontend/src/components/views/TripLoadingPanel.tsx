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
        "flex flex-col justify-center gap-4 rounded-xl border border-warm-200/10 bg-warm-100/[0.02] px-6 py-5",
        compact ? "min-h-28 w-full" : "min-h-0 w-full flex-1",
        className,
      )}
    >
      <div className="flex items-center gap-3 text-sm tracking-wide text-warm-100/50">
        <span className="h-2 w-2 rounded-full bg-warm-500 animate-pulse" />
        <span>{t("trip.loading")}</span>
      </div>
      {!compact ? (
        <div className="grid grid-cols-3 gap-4 opacity-50">
          <div className="h-24 rounded-lg bg-warm-100/[0.04]" />
          <div className="col-span-2 h-24 rounded-lg bg-warm-100/[0.04]" />
        </div>
      ) : null}
    </div>
  );
}
