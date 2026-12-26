import { useState, type ReactNode } from "react";
import { ArrowUp, ChevronDown, Delete } from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

interface VirtualKeyboardProps {
  value: string;
  onChange: (value: string) => void;
  /** The "hide" key. */
  onClose: () => void;
  /** Enables a Shift toggle key for case-sensitive entry (e.g. Wi-Fi passwords). */
  allowShift?: boolean;
  /** Uses slightly shorter 48 px keys for tight vertical layouts (e.g. subpages). */
  compact?: boolean;
  className?: string;
}

const LETTER_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"] as const;
const SYMBOL_ROWS = ["1234567890", "+*#-'.,&", "()/_@!?"] as const;

const BASE_KEY_CLASS =
  "flex min-w-0 flex-1 select-none items-center justify-center rounded-xl border border-warm-500/20 bg-warm-900/70 font-semibold text-warm-50 transition-colors active:bg-warm-600 active:text-warm-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500";

/**
 * On-screen keyboard for the touch panel: QWERTY plus a `123` layer (digits and
 * `+*#`), with optional Shift, backspace, space and a hide key. Keys are 64 px
 * tall (48 px in compact mode); it owns no focus and listens to no physical
 * keys, it only edits `value`.
 */
export function VirtualKeyboard({
  value,
  onChange,
  onClose,
  allowShift = false,
  compact = false,
  className,
}: VirtualKeyboardProps) {
  const { t } = useI18n();
  const [symbols, setSymbols] = useState(false);
  const [shift, setShift] = useState(false);
  const rows = symbols ? SYMBOL_ROWS : LETTER_ROWS;

  const keySizeClass = compact ? "h-12 text-xl" : "h-16 text-2xl";
  const keyClass = cn(BASE_KEY_CLASS, keySizeClass);

  const type = (text: string) => onChange(value + text);
  const backspace = () => onChange(Array.from(value).slice(0, -1).join(""));

  return (
    <div className={cn("flex select-none flex-col", compact ? "gap-1.5" : "gap-2", className)}>
      {rows.map((row, index) => (
        <div
          key={row}
          className={cn("flex gap-1.5", index === 1 && !symbols && "px-[5%]")}
        >
          {index === rows.length - 1 && allowShift && !symbols && (
            <Key
              label={t("keyboard.shift")}
              onClick={() => setShift((on) => !on)}
              wide
              compact={compact}
              pressed={shift}
              activeClassName="border-warm-400 bg-warm-500 text-warm-950 shadow-[0_0_12px_rgba(218,140,5,0.4)]"
            >
              <ArrowUp className={compact ? "size-5" : "size-7"} />
            </Key>
          )}
          {Array.from(row).map((char) => {
            const output =
              allowShift && !symbols ? (shift ? char.toUpperCase() : char.toLowerCase()) : char;
            const face = allowShift && !symbols ? output : char.toUpperCase();
            return (
              <button
                key={char}
                type="button"
                className={keyClass}
                onClick={() => type(output)}
              >
                {face}
              </button>
            );
          })}
          {index === rows.length - 1 && (
            <Key label={t("keyboard.backspace")} onClick={backspace} wide compact={compact}>
              <Delete className={compact ? "size-5" : "size-7"} />
            </Key>
          )}
        </div>
      ))}
      <div className="flex gap-1.5">
        <Key
          label={symbols ? t("keyboard.letters") : t("keyboard.symbols")}
          onClick={() => setSymbols((on) => !on)}
          wide
          compact={compact}
        >
          <span className={cn("tracking-[0.12em]", compact ? "text-base" : "text-lg")}>
            {symbols ? t("keyboard.letters") : t("keyboard.symbols")}
          </span>
        </Key>
        <Key label={t("keyboard.space")} onClick={() => type(" ")} grow compact={compact}>
          <span
            className={cn(
              "uppercase tracking-[0.2em] text-warm-200",
              compact ? "text-sm" : "text-base",
            )}
          >
            {t("keyboard.space")}
          </span>
        </Key>
        <Key label={t("keyboard.hide")} onClick={onClose} wide compact={compact}>
          <ChevronDown className={compact ? "size-6" : "size-8"} />
        </Key>
      </div>
    </div>
  );
}

function Key({
  label,
  onClick,
  wide,
  grow,
  compact,
  pressed,
  activeClassName,
  children,
}: {
  label: string;
  onClick: () => void;
  wide?: boolean;
  grow?: boolean;
  compact?: boolean;
  pressed?: boolean;
  activeClassName?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        BASE_KEY_CLASS,
        compact ? "h-12 text-xl" : "h-16 text-2xl",
        wide && "flex-[1.6]",
        grow && "flex-[5]",
        pressed ? activeClassName : "bg-warm-950/80",
      )}
    >
      {children}
    </button>
  );
}
