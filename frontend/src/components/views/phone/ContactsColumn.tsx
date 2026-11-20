import { useMemo } from "react";
import { ChevronRight, Search, Star, X } from "lucide-react";
import { ContactAvatar } from "@/components/phone/ContactAvatar";
import { VirtualKeyboard } from "@/components/ui/virtual-keyboard";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useI18n } from "@/i18n";
import { focusSiblingOnArrow } from "@/lib/phone/arrow-focus";
import { contactSections, searchContacts } from "@/lib/phone/search";
import { cn } from "@/lib/utils";
import type { UsePhonebookResult } from "@/hooks/usePhonebook";
import type { Contact } from "@/types/bluetooth";
import { ContactDetail } from "./ContactDetail";
import { PhoneColumn, PhonebookNotice, TOUCH_SCROLL_CLASS } from "./PhoneColumn";

interface ContactsColumnProps {
  phonebook: Pick<UsePhonebookResult, "status" | "error" | "contacts">;
  onRetry: () => void;
  query: string;
  onQueryChange: (query: string) => void;
  /** The on-screen keyboard is up (the column is widened by the parent). */
  searchOpen: boolean;
  onOpenSearch: () => void;
  onCloseSearch: () => void;
  /** Opened from the favourites "+": a tap opens the contact instead of dialing. */
  pickMode: boolean;
  detail: Contact | null;
  onOpenDetail: (key: string) => void;
  onCloseDetail: () => void;
  onCall: (number: string) => void;
  onToggleFavorite: (key: string) => void;
  className?: string;
}

/**
 * Slowest access, every contact: a search field over an A–Z list. One number
 * dials on tap; several open the contact's numbers in the same column.
 */
export function ContactsColumn({
  phonebook,
  onRetry,
  query,
  onQueryChange,
  searchOpen,
  onOpenSearch,
  onCloseSearch,
  pickMode,
  detail,
  onOpenDetail,
  onCloseDetail,
  onCall,
  onToggleFavorite,
  className,
}: ContactsColumnProps) {
  const { t } = useI18n();

  if (detail) {
    return (
      <PhoneColumn className={className}>
        <ContactDetail
          contact={detail}
          onBack={onCloseDetail}
          onCall={onCall}
          onToggleFavorite={() => onToggleFavorite(detail.key)}
        />
      </PhoneColumn>
    );
  }

  const list = (
    <ContactList
      phonebook={phonebook}
      query={query}
      onRetry={onRetry}
      onSelect={(contact) => {
        if (pickMode || contact.numbers.length !== 1) onOpenDetail(contact.key);
        else onCall(contact.numbers[0]!.number);
      }}
      onOpenDetail={onOpenDetail}
      className={searchOpen ? "w-[34%] flex-none" : undefined}
    />
  );

  return (
    <PhoneColumn className={className}>
      <div className="flex shrink-0 items-center gap-2 pb-3">
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label={t("phone.app.searchPlaceholder")}
          aria-expanded={searchOpen}
          className={cn(
            "flex h-14 min-w-0 flex-1 items-center gap-3 rounded-2xl border bg-warm-950/50 px-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500",
            searchOpen ? "border-warm-500/70" : "border-warm-500/25",
          )}
        >
          <Search className="size-6 shrink-0 text-warm-300" />
          <span className={cn("truncate text-xl", query ? "text-warm-50" : "text-warm-100/45")}>
            {query || t("phone.app.searchPlaceholder")}
          </span>
          {searchOpen ? <span aria-hidden className="-ml-2 h-7 w-0.5 shrink-0 animate-pulse bg-warm-400" /> : null}
        </button>
        {query ? (
          <button
            type="button"
            onClick={() => onQueryChange("")}
            aria-label={t("phone.app.clearSearch")}
            className="flex size-14 shrink-0 items-center justify-center rounded-full text-warm-200 active:bg-warm-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
          >
            <X className="size-7" />
          </button>
        ) : null}
      </div>

      {searchOpen ? (
        <div className="flex min-h-0 flex-1 gap-4">
          {list}
          <VirtualKeyboard
            value={query}
            onChange={onQueryChange}
            onClose={onCloseSearch}
            className="min-w-0 flex-1 self-end"
          />
        </div>
      ) : (
        list
      )}
    </PhoneColumn>
  );
}

function ContactList({
  phonebook,
  query,
  onRetry,
  onSelect,
  onOpenDetail,
  className,
}: {
  phonebook: Pick<UsePhonebookResult, "status" | "error" | "contacts">;
  query: string;
  onRetry: () => void;
  onSelect: (contact: Contact) => void;
  onOpenDetail: (key: string) => void;
  className?: string;
}) {
  const { t } = useI18n();
  const listRef = useDragToScroll<HTMLDivElement>();
  const sections = useMemo(
    () => contactSections(searchContacts(phonebook.contacts, query)),
    [phonebook.contacts, query],
  );
  const noMatch = phonebook.contacts.length > 0 && sections.length === 0;

  return (
    <div ref={listRef} className={cn(TOUCH_SCROLL_CLASS, className)} onKeyDown={focusSiblingOnArrow}>
      <PhonebookNotice
        phonebook={phonebook}
        empty={phonebook.contacts.length === 0}
        emptyText={t("phone.app.contactsEmpty")}
        onRetry={onRetry}
      />
      {noMatch ? (
        <p className="px-1 py-2 text-sm text-warm-100/55">{t("phone.app.noResults", { query: query.trim() })}</p>
      ) : null}
      {sections.map((section) => (
        <section key={section.letter} aria-label={section.letter}>
          <h3 className="flex items-center gap-3 px-1 pb-1 pt-2 text-xs font-semibold tracking-[0.2em] text-warm-400">
            {section.letter}
            <span aria-hidden className="h-px flex-1 bg-warm-500/20" />
          </h3>
          <ul className="flex flex-col">
            {section.contacts.map((contact) => (
              <li key={contact.key} className="flex items-center">
                <button
                  type="button"
                  data-list-item
                  onClick={() => onSelect(contact)}
                  className="flex min-h-16 min-w-0 flex-1 items-center gap-3 rounded-xl px-2 text-left transition-colors active:bg-warm-800/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
                >
                  <ContactAvatar name={contact.name} initials={contact.initials} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-lg text-warm-50">{contact.name}</span>
                      {contact.favorite ? (
                        <Star aria-hidden className="size-4 shrink-0 fill-current text-warm-400" />
                      ) : null}
                    </span>
                    <span className="block truncate font-mono text-xs text-warm-100/45">
                      {contact.numbers.length === 1
                        ? contact.numbers[0]!.number
                        : t("phone.app.numbers", { count: contact.numbers.length })}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenDetail(contact.key)}
                  aria-label={t("phone.app.details", { name: contact.name })}
                  className="flex size-14 shrink-0 items-center justify-center rounded-full text-warm-200/70 active:bg-warm-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
                >
                  <ChevronRight className="size-6" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
