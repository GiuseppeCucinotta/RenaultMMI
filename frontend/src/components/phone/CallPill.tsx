import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Grid3x3, Mic, MicOff, Phone, PhoneForwarded, PhoneOff } from "lucide-react";
import { useBluetoothContext } from "@/context/bluetooth";
import { useI18n } from "@/i18n";
import { OsdVolumeBar } from "@/components/OsdVolumeBar";
import { useNow } from "@/hooks/useNow";
import { ContactAvatar } from "@/components/phone/ContactAvatar";
import { DialPad } from "@/components/phone/DialPad";
import { CALL_VOLUME_MAX, VOLUME_OSD_HIDE_DELAY_MS } from "@/constants/entertainment";
import { OSD_ANCHOR_CLASS, OSD_MOTION, OSD_SURFACE_CLASS } from "@/constants/osd";
import { callerInitials, formatCallDuration } from "@/lib/phone/format";
import { pillActionError, pillCalls, shouldShowCallPill } from "@/lib/phone/pill";
import { cn } from "@/lib/utils";
import type { BluetoothActionError } from "@/lib/bluetooth-action";
import type { BluetoothCall, CallActionRequest } from "@/types/bluetooth";
import type { NavId } from "@/types/navigation";

/** How long a failed call action stays on the pill. */
const PILL_ERROR_MS = 5000;

interface CallPillProps {
  view: NavId;
  /** True when a full-screen overlay (e.g. Park Assist) covers the active view. */
  overlayActive?: boolean;
  /** True during Standby/Welcome/Goodbye when the HUD should stay hidden. */
  suppressed?: boolean;
  /** Tap on the pill body: open the phone app (which hides the pill). */
  onOpen: () => void;
}

/**
 * Global call control (design §7.1): sits where the volume overlay does, with the
 * same surface and spring, and takes its place while a call is up. Buttons come
 * strictly from each call's `actions`; the pill never works out call rules.
 */
export function CallPill({ view, overlayActive = false, suppressed = false, onOpen }: CallPillProps) {
  const { state, callAction, actionError, clearActionError } = useBluetoothContext();
  const { t } = useI18n();
  const calls = state.calls;
  const { primary, waiting } = pillCalls(calls);
  const visible =
    !suppressed &&
    shouldShowCallPill(view, calls, overlayActive) &&
    (primary !== null || waiting !== null);

  const [keypadFor, setKeypadFor] = useState<string | null>(null);
  const keypadOpen =
    primary !== null && keypadFor === primary.id && primary.actions.includes("dtmf");
  const showVolume = useCallVolumeFlash(calls.volume, visible);
  const timed =
    visible &&
    primary !== null &&
    primary.startedAt !== null &&
    (primary.state === "active" || primary.state === "held");
  const now = useNow(1000, timed);
  const errorLine = useTransientCallError(actionError, clearActionError, visible);

  const send = (req: CallActionRequest) => {
    void callAction(req);
  };

  const nameOf = (call: BluetoothCall) =>
    call.contactName ?? call.number ?? t("phone.call.unknownCaller");

  const controlsFor = (call: BluetoothCall): ReactNode => {
    const has = (action: BluetoothCall["actions"][number]) => call.actions.includes(action);
    return (
      <>
        {has("hangup") && (
          <PillButton
            label={t(calls.muted ? "phone.call.unmute" : "phone.call.mute")}
            pressed={calls.muted}
            onClick={() => send({ action: calls.muted ? "unmute" : "mute", callId: call.id })}
          >
            {calls.muted ? <MicOff className="size-6" /> : <Mic className="size-6" />}
          </PillButton>
        )}
        {has("dtmf") && (
          <PillButton
            label={t("phone.call.keypad")}
            pressed={keypadOpen}
            onClick={() => setKeypadFor(keypadOpen ? null : call.id)}
          >
            <Grid3x3 className="size-6" />
          </PillButton>
        )}
        {has("hold-and-answer") && (
          <PillButton
            label={t("phone.call.holdAndAnswer")}
            tone="accent"
            onClick={() => send({ action: "hold-and-answer", callId: call.id })}
          >
            <PhoneForwarded className="size-5" />
            {t("phone.call.holdAndAnswer")}
          </PillButton>
        )}
        {has("release-and-answer") && (
          <PillButton
            label={t("phone.call.endAndAnswer")}
            onClick={() => send({ action: "release-and-answer", callId: call.id })}
          >
            <Phone className="size-5" />
            {t("phone.call.endAndAnswer")}
          </PillButton>
        )}
        {has("reject") && (
          <PillButton
            label={t("phone.call.reject")}
            tone="danger"
            onClick={() => send({ action: "reject", callId: call.id })}
          >
            <PhoneOff className="size-6" />
          </PillButton>
        )}
        {has("answer") && (
          <PillButton
            label={t("phone.call.answer")}
            tone="accent"
            onClick={() => send({ action: "answer", callId: call.id })}
          >
            <Phone className="size-6" />
          </PillButton>
        )}
        {has("hangup") && (
          <PillButton
            label={t("phone.call.end")}
            tone="danger"
            onClick={() => send({ action: "hangup", callId: call.id })}
          >
            <PhoneOff className="size-6" />
            {t("phone.call.end")}
          </PillButton>
        )}
      </>
    );
  };

  const detailOf = (call: BluetoothCall): ReactNode => {
    if (call.state === "dialing" || call.state === "alerting") {
      return <span className="text-base text-warm-300">{t("phone.call.calling")}</span>;
    }
    if (call.state === "incoming" || call.state === "waiting") {
      return call.contactName && call.number ? (
        <span className="truncate font-mono text-base text-warm-300">{call.number}</span>
      ) : null;
    }
    return (
      <>
        {call.startedAt !== null && (
          <span className="font-mono text-xl font-semibold tabular-nums text-warm-100">
            {formatCallDuration(now - call.startedAt)}
          </span>
        )}
        {calls.capabilities.hd && (
          <span className="rounded-md border border-warm-500/50 px-1.5 py-0.5 text-[11px] font-semibold tracking-[0.18em] text-warm-400">
            {t("phone.call.hd")}
          </span>
        )}
      </>
    );
  };

  return (
    <div className={OSD_ANCHOR_CLASS}>
      <AnimatePresence>
        {visible && (
          <motion.div
            key="call-pill"
            {...OSD_MOTION}
            className={cn(OSD_SURFACE_CLASS, "pointer-events-auto flex max-w-[1200px] flex-col gap-3 px-5 py-3")}
          >
            {keypadOpen && primary && (
              <div className="flex justify-center pb-1">
                <DialPad
                  size="pill"
                  onDigit={(digits) => send({ action: "dtmf", callId: primary.id, digits })}
                />
              </div>
            )}

            {errorLine && (
              <p
                role="alert"
                className="flex items-center gap-2 text-base font-medium text-warm-200"
              >
                <AlertTriangle className="size-5 shrink-0 text-warm-400" aria-hidden />
                <span className="truncate">{errorLine}</span>
              </p>
            )}

            {primary && (
              <div className="flex items-center gap-6">
                <button
                  type="button"
                  onClick={onOpen}
                  className="flex min-h-14 min-w-0 flex-1 items-center gap-4 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
                >
                  <ContactAvatar
                    name={nameOf(primary)}
                    initials={callerInitials(primary.contactName)}
                    size="md"
                  />
                  <span className="max-w-[22rem] truncate text-xl font-semibold text-warm-50">
                    {nameOf(primary)}
                  </span>
                  {detailOf(primary)}
                </button>
                <div className="flex shrink-0 items-center gap-3">
                  {showVolume ? (
                    <span role="status" aria-live="polite">
                      <OsdVolumeBar
                        label={t("phone.call.callVolume")}
                        value={calls.volume}
                        max={CALL_VOLUME_MAX}
                      />
                    </span>
                  ) : (
                    controlsFor(primary)
                  )}
                </div>
              </div>
            )}

            {waiting && (
              <div
                className={cn(
                  "flex items-center gap-6",
                  primary && "border-t border-warm-500/20 pt-3",
                )}
              >
                <button
                  type="button"
                  onClick={onOpen}
                  className="flex min-h-14 min-w-0 flex-1 items-center gap-4 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
                >
                  <ContactAvatar
                    name={nameOf(waiting)}
                    initials={callerInitials(waiting.contactName)}
                    size="sm"
                  />
                  <span className="max-w-[26rem] truncate text-lg font-semibold text-warm-100">
                    {t("phone.call.isCalling", { name: nameOf(waiting) })}
                  </span>
                  {detailOf(waiting)}
                </button>
                <div className="flex shrink-0 items-center gap-3">{controlsFor(waiting)}</div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

interface PillButtonProps {
  label: string;
  onClick: () => void;
  tone?: "neutral" | "accent" | "danger";
  pressed?: boolean;
  children: ReactNode;
}

function PillButton({ label, onClick, tone = "neutral", pressed, children }: PillButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex h-14 min-w-14 shrink-0 select-none items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold uppercase tracking-[0.14em] transition-colors focus-visible:outline-none focus-visible:ring-2",
        tone === "danger" && "bg-red-600 text-white focus-visible:ring-red-400 active:bg-red-700",
        tone === "accent" && "bg-warm-500 text-warm-950 focus-visible:ring-warm-300 active:bg-warm-600",
        tone === "neutral" &&
          (pressed
            ? "bg-warm-500 text-warm-950 focus-visible:ring-warm-300 active:bg-warm-600"
            : "border border-warm-500/25 bg-warm-900/70 text-warm-100 focus-visible:ring-warm-500 active:bg-warm-800"),
      )}
    >
      {children}
    </button>
  );
}

/**
 * The failed call action to show on the pill (amber, not red: red is only for
 * reject/end and missed calls). It clears itself after `PILL_ERROR_MS`, and a
 * call-action error is dropped whenever the pill shows or hides, so an error
 * never lingers into the phone app or comes back stale on the pill.
 */
function useTransientCallError(
  actionError: BluetoothActionError | null,
  clearActionError: () => void,
  visible: boolean,
): string | null {
  const message = pillActionError(actionError, visible);
  const visibleRef = useRef(visible);
  const isCallError = actionError?.origin === "call" && actionError.deviceId == null;

  useEffect(() => {
    if (visibleRef.current === visible) return;
    visibleRef.current = visible;
    if (isCallError) clearActionError();
  }, [visible, isCallError, clearActionError]);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(clearActionError, PILL_ERROR_MS);
    return () => window.clearTimeout(timer);
  }, [message, actionError, clearActionError]);

  return message;
}

/**
 * True for `VOLUME_OSD_HIDE_DELAY_MS` after the call volume changes while the
 * pill is showing. The first value seen (mount, first service frame) never flashes.
 */
function useCallVolumeFlash(volume: number, visible: boolean): boolean {
  const [flash, setFlash] = useState(false);
  const previousRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = volume;
    if (previous === null || previous === volume || !visible) return;
    setFlash(true);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setFlash(false), VOLUME_OSD_HIDE_DELAY_MS);
  }, [volume, visible]);

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return flash && visible;
}
