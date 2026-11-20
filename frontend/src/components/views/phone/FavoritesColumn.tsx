import { Plus } from "lucide-react";
import { ContactAvatar } from "@/components/phone/ContactAvatar";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useI18n } from "@/i18n";
import { focusSiblingOnArrow } from "@/lib/phone/arrow-focus";
import type { Contact } from "@/types/bluetooth";
import { PhoneColumn, TOUCH_SCROLL_CLASS } from "./PhoneColumn";

interface FavoritesColumnProps {
  favorites: Contact[];
  /** Tap on a tile: dial the contact's first number. */
  onCall: (contact: Contact) => void;
  /** The "+" tile: open the search to pick a contact to star. */
  onAdd: () => void;
}

const TILE_CLASS =
  "flex h-28 min-w-0 flex-col items-center justify-center gap-2 rounded-2xl border border-warm-500/20 bg-warm-950/40 px-2 transition-colors active:bg-warm-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500";

/** Fastest access: one tap, no reading. A grid of large tiles and a "+" tile. */
export function FavoritesColumn({ favorites, onCall, onAdd }: FavoritesColumnProps) {
  const { t } = useI18n();
  const listRef = useDragToScroll<HTMLDivElement>();

  return (
    <PhoneColumn title={t("phone.app.favorites")}>
      <div ref={listRef} className={TOUCH_SCROLL_CLASS} onKeyDown={focusSiblingOnArrow}>
        {favorites.length === 0 ? (
          <p className="px-1 pb-3 text-sm leading-snug text-warm-100/55">{t("phone.app.favoritesEmpty")}</p>
        ) : null}
        <div className="grid grid-cols-3 gap-3">
          {favorites.map((contact) => (
            <button
              key={contact.key}
              type="button"
              data-list-item
              aria-label={t("phone.app.callName", { name: contact.name })}
              onClick={() => onCall(contact)}
              className={TILE_CLASS}
            >
              <ContactAvatar name={contact.name} initials={contact.initials} size="md" />
              <span className="line-clamp-2 w-full break-words text-center text-sm leading-tight text-warm-50">
                {contact.name}
              </span>
            </button>
          ))}
          <button
            type="button"
            data-list-item
            aria-label={t("phone.app.addFavorite")}
            onClick={onAdd}
            className={`${TILE_CLASS} border-dashed text-warm-300`}
          >
            <Plus className="size-9" strokeWidth={1.6} />
          </button>
        </div>
      </div>
    </PhoneColumn>
  );
}
