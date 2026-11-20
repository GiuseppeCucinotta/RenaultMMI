import { useMemo, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Delete, Phone, X } from "lucide-react";
import { ContactAvatar } from "@/components/phone/ContactAvatar";
import { DialPad } from "@/components/phone/DialPad";
import { useI18n } from "@/i18n";
import { uniqueNumberMatch } from "@/lib/phone/search";
import { cn } from "@/lib/utils";
import type { Contact } from "@/types/bluetooth";
import { COLUMN_SURFACE_CLASS } from "./PhoneColumn";

interface KeypadOverlayProps {
  /** `dial`: type a number and call it; `dtmf`: every key is sent as a tone. */
  mode: "dial" | "dtmf";
  /** Looked up for the unique match while dialing. */
  contacts: Contact[];
  canDial: boolean;
  onDial: (number: string) => void;
  onTone: (digit: string) => void;
  onClose: () => void;
  className?: string;
}

/**
 * The keypad panel (design §7.3): slides in from the right over the lists. The
 * number reads on the left with backspace, the dial button and the matching
 * contact; the 3×4 pad sits on the right.
 */
export function KeypadOverlay({
  mode,
  contacts,
  canDial,
  onDial,
  onTone,
  onClose,
  className,
}: KeypadOverlayProps) {
  const { t } = useI18n();
  const reduceMotion = useReducedMotion();
  const [digits, setDigits] = useState("");
  const match = useMemo(
    () => (mode === "dial" ? uniqueNumberMatch(contacts, digits) : null),
    [mode, contacts, digits],
  );
  const dialing = mode === "dial";

  const press = (digit: string) => {
    setDigits((current) => current + digit);
    if (!dialing) onTone(digit);
  };

  return (
    <motion.div
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, x: 96 }}
      animate={{ opacity: 1, x: 0 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: 96 }}
      transition={{ type: "spring", stiffness: 320, damping: 32 }}
      role="dialog"
      aria-label={dialing ? t("phone.app.keypad") : t("phone.app.sendTones")}
      className={cn(
        COLUMN_SURFACE_CLASS,
        "z-10 flex-row gap-6 bg-warm-950/90 px-6 py-3 shadow-[0_8px_32px_rgba(0,0,0,0.55)] backdrop-blur-md",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col py-2">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.22em] text-warm-200/80">
            {dialing ? t("phone.app.keypad") : t("phone.app.sendTones")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("phone.app.close")}
            className="flex size-14 items-center justify-center rounded-full text-warm-200 active:bg-warm-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
          >
            <X className="size-8" />
          </button>
        </div>

        <div className="mt-4 flex items-center gap-3 border-b border-warm-500/25 pb-3">
          <span
            className={cn(
              "flex min-w-0 flex-1 justify-end overflow-hidden whitespace-nowrap font-mono text-5xl tabular-nums",
              digits ? "text-warm-50" : "text-2xl text-warm-100/35",
            )}
            aria-live="polite"
          >
            {digits || (dialing ? t("phone.app.enterNumber") : "")}
          </span>
          <button
            type="button"
            onClick={() => setDigits((current) => current.slice(0, -1))}
            disabled={digits === ""}
            aria-label={t("phone.app.backspace")}
            className="flex size-14 shrink-0 items-center justify-center rounded-full text-warm-200 active:bg-warm-800/60 disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
          >
            <Delete className="size-8" />
          </button>
        </div>

        <div className="flex min-h-16 items-center gap-3 pt-3">
          {match ? (
            <>
              <ContactAvatar name={match.name} initials={match.initials} size="sm" />
              <span className="truncate text-lg text-warm-100">{match.name}</span>
            </>
          ) : null}
        </div>

        {dialing ? (
          <button
            type="button"
            onClick={() => onDial(digits)}
            disabled={!canDial || digits === ""}
            className="mt-auto flex h-16 items-center justify-center gap-3 rounded-2xl bg-warm-500 text-lg font-semibold uppercase tracking-[0.16em] text-warm-950 transition-colors active:bg-warm-600 disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-300"
          >
            <Phone className="size-6" />
            {t("phone.app.dial")}
          </button>
        ) : null}
      </div>

      <div className="flex w-[25rem] shrink-0 items-center">
        <div className="w-full">
          <DialPad size="full" onDigit={press} />
        </div>
      </div>
    </motion.div>
  );
}
