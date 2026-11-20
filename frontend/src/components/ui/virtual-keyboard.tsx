import { useState, type ReactNode } from "react";
import { ChevronDown, Delete } from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

interface VirtualKeyboardProps {
  value: string;
  onChange: (value: string) => void;
  /** The "hide" key. */
  onClose: () => void;
  className?: string;
}

const LETTER_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"] as const;
const SYMBOL_ROWS = ["1234567890", "+*#-'.,&", "()/_@!?"] as const;

const KEY_CLASS =
  "flex h-16 min-w-0 flex-1 select-none items-center justify-center rounded-xl border border-warm-500/20 bg-warm-900/70 text-2xl font-semibold text-warm-50 transition-colors active:bg-warm-600 active:text-warm-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500";

/**
 * On-screen keyboard for the touch panel: QWERTY plus a `123` layer (digits and
 * `+*#`), with backspace, space and a hide key. Keys are 64 px tall; it owns no
 * focus and listens to no physical keys, it only edits `value`.
 */
export function VirtualKeyboard({ value, onChange, onClose, className }: VirtualKeyboardProps) {
  const { t } = useI18n();
  const [symbols, setSymbols] = useState(false);
  const rows = symbols ? SYMBOL_ROWS : LETTER_ROWS;

  const type = (text: string) => onChange(value + text);
  const backspace = () => onChange(Array.from(value).slice(0, -1).join(""));

  return (
    <div className={cn("flex select-none flex-col gap-2", className)}>
      {rows.map((row, index) => (
        <div
          key={row}
          className={cn("flex gap-1.5", index === 1 && !symbols && "px-[5%]")}
        >
          {Array.from(row).map((char) => (
            <button key={char} type="button" className={KEY_CLASS} onClick={() => type(char)}>
              {char.toUpperCase()}
            </button>
          ))}
          {index === rows.length - 1 && (
            <Key label={t("keyboard.backspace")} onClick={backspace} wide>
              <Delete className="size-7" />
            </Key>
          )}
        </div>
      ))}
      <div className="flex gap-1.5">
        <Key
          label={symbols ? t("keyboard.letters") : t("keyboard.symbols")}
          onClick={() => setSymbols((on) => !on)}
          wide
        >
          <span className="text-lg tracking-[0.12em]">
            {symbols ? t("keyboard.letters") : t("keyboard.symbols")}
          </span>
        </Key>
        <Key label={t("keyboard.space")} onClick={() => type(" ")} grow>
          <span className="text-base uppercase tracking-[0.2em] text-warm-200">
            {t("keyboard.space")}
          </span>
        </Key>
        <Key label={t("keyboard.hide")} onClick={onClose} wide>
          <ChevronDown className="size-8" />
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
  children,
}: {
  label: string;
  onClick: () => void;
  wide?: boolean;
  grow?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={cn(KEY_CLASS, wide && "flex-[1.6]", grow && "flex-[5]", "bg-warm-950/80")}
    >
      {children}
    </button>
  );
}
