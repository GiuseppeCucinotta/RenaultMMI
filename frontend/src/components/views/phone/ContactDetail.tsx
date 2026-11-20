import { ArrowLeft, Phone, Star } from "lucide-react";
import { ContactAvatar } from "@/components/phone/ContactAvatar";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useI18n } from "@/i18n";
import { focusSiblingOnArrow } from "@/lib/phone/arrow-focus";
import { cn } from "@/lib/utils";
import type { Contact } from "@/types/bluetooth";
import { TOUCH_SCROLL_CLASS } from "./PhoneColumn";

interface ContactDetailProps {
  contact: Contact;
  onBack: () => void;
  onCall: (number: string) => void;
  onToggleFavorite: () => void;
}

const ROUND_BUTTON_CLASS =
  "flex size-14 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500";

/**
 * Second level of the contacts list (design §7.3): the contact's numbers, each a
 * tap to dial, with the favourite star and a way back. Opens in the column.
 */
export function ContactDetail({ contact, onBack, onCall, onToggleFavorite }: ContactDetailProps) {
  const { t } = useI18n();
  const listRef = useDragToScroll<HTMLDivElement>();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-3 pb-3">
        <button
          type="button"
          onClick={onBack}
          aria-label={t("phone.app.back")}
          className={cn(ROUND_BUTTON_CLASS, "text-warm-200 active:bg-warm-800/60")}
        >
          <ArrowLeft className="size-7" />
        </button>
        <ContactAvatar name={contact.name} initials={contact.initials} size="md" />
        <span className="min-w-0 flex-1 truncate text-2xl font-medium text-warm-50">{contact.name}</span>
        <button
          type="button"
          onClick={onToggleFavorite}
          aria-pressed={contact.favorite}
          aria-label={t(contact.favorite ? "phone.app.unstar" : "phone.app.star")}
          className={cn(
            ROUND_BUTTON_CLASS,
            "border border-warm-500/30 active:bg-warm-800/60",
            contact.favorite ? "text-warm-400" : "text-warm-100/50",
          )}
        >
          <Star className={cn("size-7", contact.favorite && "fill-current")} strokeWidth={1.6} />
        </button>
      </div>

      <div ref={listRef} className={TOUCH_SCROLL_CLASS} onKeyDown={focusSiblingOnArrow}>
        <ul className="flex flex-col gap-2">
          {contact.numbers.map((entry) => (
            <li key={`${entry.label}-${entry.number}`}>
              <button
                type="button"
                data-list-item
                onClick={() => onCall(entry.number)}
                aria-label={t("phone.app.callName", { name: `${contact.name} ${entry.number}` })}
                className="flex min-h-16 w-full items-center gap-4 rounded-2xl border border-warm-500/20 bg-warm-950/40 px-4 text-left transition-colors active:bg-warm-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-xs uppercase tracking-[0.18em] text-warm-200/60">
                    {t(`phone.app.numberLabel.${entry.label}`)}
                  </span>
                  <span className="block truncate font-mono text-xl text-warm-50">{entry.number}</span>
                </span>
                <Phone className="size-6 shrink-0 text-warm-400" />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
