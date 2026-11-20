import { PhoneIncoming, PhoneMissed, PhoneOutgoing } from "lucide-react";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useNow } from "@/hooks/useNow";
import { useI18n } from "@/i18n";
import { focusSiblingOnArrow } from "@/lib/phone/arrow-focus";
import { formatRecentTime } from "@/lib/phone/format";
import { cn } from "@/lib/utils";
import type { UsePhonebookResult } from "@/hooks/usePhonebook";
import type { CallRecord } from "@/types/bluetooth";
import { PhoneColumn, PhonebookNotice, TOUCH_SCROLL_CLASS } from "./PhoneColumn";

interface RecentsColumnProps {
  phonebook: Pick<UsePhonebookResult, "status" | "error" | "recents">;
  onRetry: () => void;
  /** Tap on a row: redial its number. */
  onCall: (number: string) => void;
}

const DIRECTION_ICON = {
  in: PhoneIncoming,
  out: PhoneOutgoing,
  missed: PhoneMissed,
} as const;

/** Call history, newest first; a tap redials. Missed calls are the only red. */
export function RecentsColumn({ phonebook, onRetry, onCall }: RecentsColumnProps) {
  const { t, locale } = useI18n();
  const listRef = useDragToScroll<HTMLDivElement>();
  const now = useNow(60_000);
  const { recents } = phonebook;

  return (
    <PhoneColumn title={t("phone.app.recents")}>
      <div ref={listRef} className={TOUCH_SCROLL_CLASS} onKeyDown={focusSiblingOnArrow}>
        <PhonebookNotice
          phonebook={phonebook}
          empty={recents.length === 0}
          emptyText={t("phone.app.recentsEmpty")}
          onRetry={onRetry}
        />
        <ul className="flex flex-col">
          {recents.map((record, index) => (
            <li key={`${record.at}-${record.number}-${index}`}>
              <RecentRow
                record={record}
                time={formatRecentTime(record.at, now, locale)}
                divider={index > 0}
                onCall={() => onCall(record.number)}
              />
            </li>
          ))}
        </ul>
      </div>
    </PhoneColumn>
  );
}

function RecentRow({
  record,
  time,
  divider,
  onCall,
}: {
  record: CallRecord;
  time: string;
  divider: boolean;
  onCall: () => void;
}) {
  const { t } = useI18n();
  const Icon = DIRECTION_ICON[record.direction];
  const missed = record.direction === "missed";
  const label = record.name ?? record.number;

  return (
    <button
      type="button"
      data-list-item
      onClick={onCall}
      aria-label={`${t(`phone.app.direction.${record.direction}`)} · ${t("phone.app.callName", { name: label })}`}
      className={cn(
        "flex min-h-16 w-full items-center gap-3 rounded-xl px-2 text-left transition-colors active:bg-warm-800/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500",
        divider && "border-t border-warm-500/10",
      )}
    >
      <Icon
        className={cn("size-5 shrink-0", missed ? "text-red-400" : "text-warm-400")}
        strokeWidth={1.8}
        aria-hidden
      />
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-lg", missed ? "text-red-300" : "text-warm-50")}>
          {label}
        </span>
        {record.name ? (
          <span className="block truncate font-mono text-xs text-warm-100/45">{record.number}</span>
        ) : null}
      </span>
      <span className="shrink-0 font-mono text-sm tabular-nums text-warm-100/60">{time}</span>
    </button>
  );
}
