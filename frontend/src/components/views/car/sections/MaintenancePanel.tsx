import { useState } from "react";
import { ChevronLeft, Plus } from "lucide-react";

import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useI18n } from "@/i18n";
import type { MaintenanceKind, MaintenanceList } from "@/lib/car/maintenance";
import { cn } from "@/lib/utils";

import { MaintenanceEditor } from "../maintenance/MaintenanceEditor";
import { dueText, KIND_LABEL, kmText, STATUS_TONE } from "../maintenance/wording";
import type { CarPanelProps } from "../types";

// The last line in sight fades out instead of being cut in half: that is also what says "there is more".
const SCROLL =
  "min-h-0 flex-1 overflow-y-auto touch-pan-y cursor-grab active:cursor-grabbing [scrollbar-width:none] [&::-webkit-scrollbar]:hidden " +
  "[mask-image:linear-gradient(to_bottom,#000_calc(100%-2.5rem),transparent)] pb-6";
const ROW =
  "flex h-16 w-full shrink-0 items-center gap-6 rounded-md text-left transition-colors " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-warm-500/80";

/** What the panel shows: the list, one item open, or the kinds that can still be added. */
type Showing = { screen: "list" } | { screen: "item"; id: number } | { screen: "add" };

/**
 * Services and deadlines: what the car needs done, most urgent first, each line saying only how far
 * away it is — red once it is late. A line opens its item; "Add" lists the kinds not on it yet.
 * Where each stands is the trip service's answer, never worked out here.
 */
export function MaintenancePanel({ maintenance }: CarPanelProps) {
  const { t, locale } = useI18n();
  const [showing, setShowing] = useState<Showing>({ screen: "list" });
  const scrollRef = useDragToScroll<HTMLDivElement>();
  const { list, error, change } = maintenance;
  if (!list) return null;

  const open = showing.screen === "item" ? list.items.find((entry) => entry.id === showing.id) : undefined;
  const notice = error && <p role="alert" className="shrink-0 truncate text-base text-amber-400">{error}</p>;

  if (open) {
    return (
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1">
          <MaintenanceEditor
            key={open.id}
            entry={open}
            today={list.today}
            odometerKm={list.odometerKm}
            change={change}
            onBack={() => setShowing({ screen: "list" })}
          />
        </div>
        {notice}
      </div>
    );
  }

  if (showing.screen === "add" && list.available.length > 0) {
    const add = async (kind: MaintenanceKind) => {
      if (await change({ action: "add", kind })) setShowing({ screen: "list" });
    };
    return (
      <div className="flex h-full flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3">
          <button
            type="button"
            aria-label={t("car.maintenance.editor.back")}
            onClick={() => setShowing({ screen: "list" })}
            className="-ml-2 flex h-11 w-11 items-center justify-center rounded-full text-warm-100/60 transition-colors hover:text-warm-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
          >
            <ChevronLeft className="h-7 w-7" strokeWidth={2} />
          </button>
          <h2 className="text-3xl tracking-wide text-warm-50">{t("car.maintenance.add")}</h2>
        </header>
        <div ref={scrollRef} className={SCROLL}>
          {list.available.map((kind) => (
            <button key={kind} type="button" onClick={() => void add(kind)} className={cn(ROW, "text-2xl text-warm-100/70 hover:text-warm-50")}>
              {t(KIND_LABEL[kind])}
            </button>
          ))}
        </div>
        {notice}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {list.items.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center gap-3">
          <h2 className="text-3xl tracking-wide text-warm-50">{t("car.maintenance.emptyTitle")}</h2>
          <p className="text-xl text-warm-100/50">{t("car.maintenance.emptyBody")}</p>
        </div>
      ) : (
        <div ref={scrollRef} className={SCROLL}>
          {list.items.map((entry) => (
            <button key={entry.id} type="button" onClick={() => setShowing({ screen: "item", id: entry.id })} className={cn(ROW, "group")}>
              <span className="truncate text-2xl tracking-wide text-warm-50 group-hover:text-white">{t(KIND_LABEL[entry.kind])}</span>
              <span className={cn("ml-auto text-xl whitespace-nowrap", STATUS_TONE[entry.status])}>{dueText(entry, t, locale)}</span>
            </button>
          ))}
        </div>
      )}
      {notice}
      <ListFooter list={list} onAdd={() => setShowing({ screen: "add" })} />
    </div>
  );
}

function ListFooter({ list, onAdd }: { list: MaintenanceList; onAdd: () => void }) {
  const { t, locale } = useI18n();
  return (
    <footer className="flex h-14 shrink-0 items-center">
      {list.available.length > 0 && (
        <button
          type="button"
          onClick={onAdd}
          className="-ml-1 flex items-center gap-2 rounded-full py-2 pr-4 pl-1 text-xl text-warm-500 transition-colors hover:text-warm-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
        >
          <Plus className="h-6 w-6" strokeWidth={2} />
          {t("car.maintenance.add")}
        </button>
      )}
      {list.odometerKm !== null && (
        <span className="ml-auto text-base tabular-nums text-warm-100/40">{kmText(list.odometerKm, t, locale)}</span>
      )}
    </footer>
  );
}
