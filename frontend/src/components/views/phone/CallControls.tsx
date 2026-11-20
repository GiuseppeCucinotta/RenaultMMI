import type { ReactNode } from "react";
import {
  ArrowLeftRight,
  Grid3x3,
  Merge,
  Mic,
  MicOff,
  Phone,
  PhoneForwarded,
  PhoneOff,
  Plus,
} from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import type { BluetoothCall, CallAction, CallActionRequest } from "@/types/bluetooth";

interface CallControlsProps {
  call: BluetoothCall;
  /** The call being talked on; Mute is offered while it can be hung up. */
  inUse: BluetoothCall | null;
  muted: boolean;
  /** `calls.canDial`: offers "Add call". */
  canDial: boolean;
  onAction: (req: CallActionRequest) => void;
  /** `dtmf` from the Keypad button, `dial` from "Add call". */
  onOpenKeypad: (mode: "dtmf" | "dial") => void;
}

/**
 * The in-call buttons, strictly from `call.actions` (design §6.3) plus mute (for
 * the call in use, from its own actions) and "Add call" when `canDial`. Never works out a multi-call rule itself.
 * `hangup` is not here: the in-call screen renders it as the red End button
 * beside the volume, from the same `actions`.
 */
export function CallControls({ call, inUse, muted, canDial, onAction, onOpenKeypad }: CallControlsProps) {
  const { t } = useI18n();
  const has = (action: CallAction) => call.actions.includes(action);
  const send = (action: CallActionRequest["action"]) => onAction({ action, callId: call.id });

  return (
    <div className="flex flex-wrap items-center justify-center gap-3">
      {has("answer") && (
        <ControlButton label={t("phone.call.answer")} tone="accent" onClick={() => send("answer")}>
          <Phone className="size-6" />
        </ControlButton>
      )}
      {has("reject") && (
        <ControlButton label={t("phone.call.reject")} tone="danger" onClick={() => send("reject")}>
          <PhoneOff className="size-6" />
        </ControlButton>
      )}
      {has("hold-and-answer") && (
        <ControlButton
          label={t("phone.call.holdAndAnswer")}
          tone="accent"
          onClick={() => send("hold-and-answer")}
        >
          <PhoneForwarded className="size-6" />
        </ControlButton>
      )}
      {has("release-and-answer") && (
        <ControlButton label={t("phone.call.endAndAnswer")} onClick={() => send("release-and-answer")}>
          <Phone className="size-6" />
        </ControlButton>
      )}
      {inUse !== null && inUse.actions.includes("hangup") && (
        <ControlButton
          label={t(muted ? "phone.call.unmute" : "phone.call.mute")}
          pressed={muted}
          onClick={() => onAction({ action: muted ? "unmute" : "mute", callId: inUse.id })}
        >
          {muted ? <MicOff className="size-6" /> : <Mic className="size-6" />}
        </ControlButton>
      )}
      {has("dtmf") && (
        <ControlButton label={t("phone.call.keypad")} onClick={() => onOpenKeypad("dtmf")}>
          <Grid3x3 className="size-6" />
        </ControlButton>
      )}
      {has("swap") && (
        <ControlButton label={t("phone.call.swap")} onClick={() => send("swap")}>
          <ArrowLeftRight className="size-6" />
        </ControlButton>
      )}
      {has("merge") && (
        <ControlButton label={t("phone.call.merge")} onClick={() => send("merge")}>
          <Merge className="size-6" />
        </ControlButton>
      )}
      {canDial && (
        <ControlButton label={t("phone.call.addCall")} onClick={() => onOpenKeypad("dial")}>
          <Plus className="size-6" />
        </ControlButton>
      )}
    </div>
  );
}

interface ControlButtonProps {
  label: string;
  onClick: () => void;
  tone?: "neutral" | "accent" | "danger";
  pressed?: boolean;
  children: ReactNode;
}

function ControlButton({ label, onClick, tone = "neutral", pressed, children }: ControlButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex h-16 min-w-36 select-none items-center justify-center gap-3 rounded-2xl px-5 text-sm font-semibold uppercase tracking-[0.14em] transition-colors focus-visible:outline-none focus-visible:ring-2",
        tone === "danger" && "bg-red-600 text-white focus-visible:ring-red-400 active:bg-red-700",
        tone === "accent" && "bg-warm-500 text-warm-950 focus-visible:ring-warm-300 active:bg-warm-600",
        tone === "neutral" &&
          (pressed
            ? "bg-warm-500 text-warm-950 focus-visible:ring-warm-300 active:bg-warm-600"
            : "border border-warm-500/25 bg-warm-900/70 text-warm-100 focus-visible:ring-warm-500 active:bg-warm-800"),
      )}
    >
      {children}
      {label}
    </button>
  );
}
