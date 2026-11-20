import type { ReactNode } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import type { UsePhonebookResult } from "@/hooks/usePhonebook";

/** AGENTS.md §5.6: native finger panning, pressed-button drag, no visible scrollbar. */
export const TOUCH_SCROLL_CLASS =
  "min-h-0 flex-1 cursor-grab touch-pan-y overflow-y-auto active:cursor-grabbing [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

/** The surface every phone-app column sits on. */
export const COLUMN_SURFACE_CLASS =
  "flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-3xl border border-warm-500/20 bg-linear-to-br from-[#F59E0B]/10 to-[#09090B]/20 backdrop-blur-sm";

interface PhoneColumnProps {
  title?: string;
  /** Right side of the header row. */
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** A column of the phone app: an uppercase header over a bounded body. */
export function PhoneColumn({ title, action, className, children }: PhoneColumnProps) {
  return (
    <section className={cn(COLUMN_SURFACE_CLASS, "px-4 pb-3 pt-4", className)}>
      {title != null || action != null ? (
        <header className="flex min-h-9 shrink-0 items-center justify-between gap-3 px-1 pb-2">
          {title != null ? (
            <h2 className="truncate text-sm font-semibold uppercase tracking-[0.22em] text-warm-200/80">
              {title}
            </h2>
          ) : null}
          {action}
        </header>
      ) : null}
      {children}
    </section>
  );
}

/**
 * What a phonebook list shows instead of rows: the first sync, a sync error with
 * a retry, an unsupported phone, or an empty list. Null when the rows can show.
 */
export function PhonebookNotice({
  phonebook,
  empty,
  emptyText,
  onRetry,
}: {
  phonebook: Pick<UsePhonebookResult, "status" | "error">;
  empty: boolean;
  emptyText: string;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  if (phonebook.status === "error") {
    return (
      <div className="flex flex-col items-start gap-3 px-1 py-2">
        <p className="text-sm leading-snug text-warm-100/75">
          {t("phone.app.syncError", { reason: phonebook.error ?? "—" })}
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="flex h-12 items-center gap-2 rounded-xl border border-warm-500/40 bg-warm-900/60 px-4 text-sm font-semibold uppercase tracking-[0.14em] text-warm-100 active:bg-warm-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
        >
          <RefreshCw className="size-4" />
          {t("phone.app.retry")}
        </button>
      </div>
    );
  }
  if (!empty) return null;
  if (phonebook.status === "syncing" || phonebook.status === "idle") {
    return (
      <p className="flex items-center gap-2 px-1 py-2 text-sm text-warm-100/60">
        {phonebook.status === "syncing" ? <Loader2 className="size-4 animate-spin" /> : null}
        {phonebook.status === "syncing" ? t("phone.app.syncing") : emptyText}
      </p>
    );
  }
  return (
    <p className="px-1 py-2 text-sm text-warm-100/55">
      {phonebook.status === "unsupported" ? t("phone.app.unsupported") : emptyText}
    </p>
  );
}
