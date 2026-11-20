import { useState, type ReactNode } from "react";
import { AnimatePresence } from "framer-motion";
import { PhoneOff, Volume1, Volume2 } from "lucide-react";
import { ContactAvatar } from "@/components/phone/ContactAvatar";
import { Slider } from "@/components/ui/slider";
import { CALL_VOLUME_MAX } from "@/constants/entertainment";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useNow } from "@/hooks/useNow";
import { useI18n } from "@/i18n";
import { focusSiblingOnArrow } from "@/lib/phone/arrow-focus";
import { callerInitials, formatCallDuration } from "@/lib/phone/format";
import { callInUse, inCallFocus } from "@/lib/phone/pill";
import { cn } from "@/lib/utils";
import type { BluetoothCall, BluetoothCalls, CallActionRequest, Contact } from "@/types/bluetooth";
import { CallControls } from "./CallControls";
import { KeypadOverlay } from "./KeypadOverlay";
import { PhoneColumn, TOUCH_SCROLL_CLASS } from "./PhoneColumn";

interface InCallScreenProps {
  calls: BluetoothCalls;
  /** For the keypad's unique match while adding a call. */
  contacts: Contact[];
  onAction: (req: CallActionRequest) => Promise<void>;
  /** "Add call": dial through the same guard as the rest of the app; false = refused. */
  onDial: (number: string) => boolean;
}

const isTimed = (call: BluetoothCall) =>
  call.startedAt !== null && (call.state === "active" || call.state === "held");

/**
 * Replaces the main screen while any call exists (design §7.3): the call list on
 * the left, the focused call and its controls in the centre, the call volume and
 * the red End (for the call in use) on the right.
 */
export function InCallScreen({ calls, contacts, onAction, onDial }: InCallScreenProps) {
  const { t } = useI18n();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [keypad, setKeypad] = useState<{ mode: "dtmf" | "dial"; callId: string } | null>(null);
  const focus = inCallFocus(calls, selectedId);
  // End and Mute act on the call being talked on, even while a waiting call
  // holds the centre (a waiting call has no `hangup`).
  const inUse = callInUse(calls);
  // Tones belong to one call: the keypad closes if that call ends.
  const openKeypad =
    keypad && (keypad.mode === "dial" || calls.calls.some((call) => call.id === keypad.callId))
      ? keypad
      : null;
  const now = useNow(1000, calls.calls.some(isTimed));

  const nameOf = (call: BluetoothCall) => call.contactName ?? call.number ?? t("phone.call.unknownCaller");
  const detailOf = (call: BluetoothCall) =>
    isTimed(call) && call.state === "active"
      ? formatCallDuration(now - call.startedAt!)
      : t(`phone.call.state.${call.state}`);

  const send = (req: CallActionRequest) => void onAction(req);

  return (
    <div className="relative grid h-full min-h-0 grid-cols-[minmax(0,20rem)_minmax(0,1fr)_minmax(0,19rem)] grid-rows-[minmax(0,1fr)] gap-5">
      <CallList
        calls={calls.calls}
        focusId={focus?.id ?? null}
        nameOf={nameOf}
        detailOf={detailOf}
        onSelect={setSelectedId}
      />

      <PhoneColumn className="col-start-2 row-start-1 justify-center px-8">
        {focus ? (
          <div className="flex flex-col gap-8">
            <div className="flex min-w-0 items-center gap-6">
              <ContactAvatar name={nameOf(focus)} initials={callerInitials(focus.contactName)} size="lg" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-4xl font-medium text-warm-50">{nameOf(focus)}</p>
                <div className="mt-2 flex min-w-0 items-center gap-4 text-warm-100/70">
                  {focus.contactName && focus.number ? (
                    <span className="truncate font-mono text-lg">{focus.number}</span>
                  ) : null}
                  <span className="shrink-0 font-mono text-xl tabular-nums text-warm-100">
                    {detailOf(focus)}
                  </span>
                  {focus.multiparty ? (
                    <span className="shrink-0 text-sm uppercase tracking-[0.18em] text-warm-300">
                      {t("phone.call.conference")}
                    </span>
                  ) : null}
                  {calls.capabilities.hd ? (
                    <span className="shrink-0 rounded-md border border-warm-500/50 px-1.5 py-0.5 text-[11px] font-semibold tracking-[0.18em] text-warm-400">
                      {t("phone.call.hd")}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
            <CallControls
              call={focus}
              inUse={inUse}
              muted={calls.muted}
              canDial={calls.canDial}
              onAction={(req) => {
                // After swap/answer/merge the screen follows the call in use again.
                setSelectedId(null);
                send(req);
              }}
              onOpenKeypad={(mode) => setKeypad({ mode, callId: focus.id })}
            />
          </div>
        ) : null}
      </PhoneColumn>

      <CallVolume
        volume={calls.volume}
        onAction={onAction}
        end={
          inUse && inUse.actions.includes("hangup") ? (
            <button
              type="button"
              onClick={() => send({ action: "hangup", callId: inUse.id })}
              className="flex h-16 w-full items-center justify-center gap-3 rounded-2xl bg-red-600 text-base font-semibold uppercase tracking-[0.16em] text-white transition-colors active:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
            >
              <PhoneOff className="size-6" />
              {t("phone.call.end")}
            </button>
          ) : null
        }
      />

      <AnimatePresence>
        {openKeypad ? (
          <KeypadOverlay
            key={openKeypad.mode}
            mode={openKeypad.mode}
            contacts={contacts}
            canDial={calls.canDial}
            onDial={(number) => {
              // A refused dial keeps the keypad and the typed number up.
              if (onDial(number)) setKeypad(null);
            }}
            onTone={(digits) => send({ action: "dtmf", callId: openKeypad.callId, digits })}
            onClose={() => setKeypad(null)}
            className="col-span-2 col-start-2 row-start-1"
          />
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function CallList({
  calls,
  focusId,
  nameOf,
  detailOf,
  onSelect,
}: {
  calls: BluetoothCall[];
  focusId: string | null;
  nameOf: (call: BluetoothCall) => string;
  detailOf: (call: BluetoothCall) => string;
  onSelect: (id: string) => void;
}) {
  const listRef = useDragToScroll<HTMLDivElement>();
  return (
    <PhoneColumn className="col-start-1 row-start-1">
      <div ref={listRef} className={TOUCH_SCROLL_CLASS} onKeyDown={focusSiblingOnArrow}>
        <ul className="flex flex-col gap-2">
          {calls.map((call) => (
            <li key={call.id}>
              <button
                type="button"
                data-list-item
                aria-current={call.id === focusId}
                onClick={() => onSelect(call.id)}
                className={cn(
                  "flex min-h-20 w-full items-center gap-3 rounded-2xl border px-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500",
                  call.id === focusId
                    ? "border-warm-500/60 bg-warm-800/40"
                    : "border-transparent active:bg-warm-800/40",
                )}
              >
                <ContactAvatar name={nameOf(call)} initials={callerInitials(call.contactName)} size="md" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-lg text-warm-50">{nameOf(call)}</span>
                  <span
                    className={cn(
                      "block truncate font-mono text-sm tabular-nums",
                      call.state === "held" ? "text-warm-100/45" : "text-warm-300",
                    )}
                  >
                    {detailOf(call)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </PhoneColumn>
  );
}

function CallVolume({
  volume,
  onAction,
  end,
}: {
  volume: number;
  onAction: (req: CallActionRequest) => Promise<void>;
  end: ReactNode;
}) {
  const { t } = useI18n();
  // While the finger is on the slider it shows the finger, not the last state frame.
  const [local, setLocal] = useState<number | null>(null);
  const shown = local ?? volume;

  const commit = (next: number) => {
    const clamped = Math.min(CALL_VOLUME_MAX, Math.max(0, Math.round(next)));
    setLocal(clamped);
    void onAction({ action: "volume", volume: clamped }).finally(() => setLocal(null));
  };

  return (
    <PhoneColumn title={t("phone.call.volumeTitle")} className="col-start-3 row-start-1 px-5 pb-5">
      <p className="px-1 font-mono text-5xl tabular-nums text-warm-50">{shown}</p>
      <div className="mt-5 flex items-center gap-2">
        <VolumeStep label={t("phone.call.volumeDown")} disabled={shown <= 0} onClick={() => commit(shown - 1)}>
          <Volume1 className="size-6" />
        </VolumeStep>
        <Slider
          value={[shown]}
          min={0}
          max={CALL_VOLUME_MAX}
          step={1}
          aria-label={t("phone.call.volumeTitle")}
          onValueChange={([next]) => setLocal(next ?? volume)}
          onValueCommit={([next]) => commit(next ?? volume)}
          className="h-14 flex-1"
          trackClassName="h-2 bg-white/10"
          rangeClassName="bg-warm-500"
          thumbClassName="size-7 border-warm-500 bg-warm-50"
        />
        <VolumeStep
          label={t("phone.call.volumeUp")}
          disabled={shown >= CALL_VOLUME_MAX}
          onClick={() => commit(shown + 1)}
        >
          <Volume2 className="size-6" />
        </VolumeStep>
      </div>
      <div className="mt-auto">{end}</div>
    </PhoneColumn>
  );
}

function VolumeStep({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-14 shrink-0 items-center justify-center rounded-full border border-warm-500/25 text-warm-100 transition-colors active:bg-warm-800 disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
    >
      {children}
    </button>
  );
}
