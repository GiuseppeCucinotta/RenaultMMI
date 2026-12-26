import { useEffect } from "react";
import { ChevronLeft } from "lucide-react";

import { getSettingsSubpage } from "./registry";

export interface SubpageHostProps {
  subpageId: string;
  title: string;
  onBack: () => void;
  /** Accessible label for the back button (defaults to `"Back"`). */
  backAriaLabel?: string;
}

/**
 * BMW NBT Evo-style drill-down container for settings subpages.
 *
 * Renders the back button + title header and delegates the body to whatever
 * subpage component registered itself for `subpageId` (or a clean centered
 * fallback card when no component is registered yet). Pressing `Escape` pops
 * back cleanly to the parent category list.
 */
export function SubpageHost({
  subpageId,
  title,
  onBack,
  backAriaLabel = "Back",
}: SubpageHostProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onBack();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onBack]);

  const entry = getSettingsSubpage(subpageId);

  if (entry?.customHeader) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <entry.Component onBack={onBack} title={title} />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="mb-4 flex shrink-0 items-center gap-3 border-b border-white/10 pb-3 pl-8 pr-2">
        <button
          type="button"
          data-settings-focusable
          aria-label={backAriaLabel}
          onClick={onBack}
          className="flex size-9 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/5 text-warm-100/80 transition-colors hover:border-warm-500/50 hover:bg-warm-500/10 hover:text-warm-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
        >
          <ChevronLeft className="size-5" />
        </button>
        <h2 className="min-w-0 truncate text-xl font-medium tracking-wide text-warm-50">
          {title}
        </h2>
      </header>

      {entry ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <entry.Component onBack={onBack} title={title} />
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center pl-8 pr-2">
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] px-6 py-5 text-center">
            <p className="text-base font-medium tracking-wide text-warm-50">{title}</p>
            <p className="mt-1 text-xs uppercase tracking-[0.2em] text-warm-100/40">
              {subpageId}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
