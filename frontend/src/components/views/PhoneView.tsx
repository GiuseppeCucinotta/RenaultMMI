import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { AlertCircle, Loader2, X } from "lucide-react";
import { useBluetoothContext } from "@/context/bluetooth";
import { usePhonebook } from "@/hooks/usePhonebook";
import { useI18n } from "@/i18n";
import { DeviceListCard } from "@/components/views/phone/DeviceListCard";
import { InCallScreen } from "@/components/views/phone/InCallScreen";
import { PhoneHome } from "@/components/views/phone/PhoneHome";
import { PairingModal } from "@/components/views/phone/PairingModal";
import { BluetoothArtwork } from "@/components/views/phone/BluetoothArtwork";
import { useScanWindow } from "@/components/views/phone/useScanWindow";
import type { BluetoothDevice, ReconnectState } from "@/types/bluetooth";

/** How long an inline failure stays up unless dismissed. */
const NOTICE_MS = 6000;

/**
 * Phone app (design §7.3), three states: no phone connected → the connect
 * screen (with the auto-reconnect line); a call exists → the in-call screen;
 * otherwise the column layout. When several phones are connected the one
 * flagged `primary` wins. Every failed action surfaces as an inline notice.
 */
export function PhoneView() {
  const {
    state,
    scan,
    phoneAction,
    pairingAction,
    busyDeviceId,
    actionError,
    clearActionError,
    pairing,
    callAction,
  } = useBluetoothContext();
  const { t } = useI18n();
  const phonebook = usePhonebook();
  const [notice, setNotice] = useState<string | null>(null);

  const primary = useMemo<BluetoothDevice | null>(() => {
    const connected = state.devices.filter((device) => device.connected);
    return connected.find((device) => device.primary) ?? connected[0] ?? null;
  }, [state.devices]);

  useScanWindow(primary == null, scan);
  const reduceMotion = useReducedMotion();

  const canDial = state.calls.canDial;
  const dial = useCallback(
    (number: string): boolean => {
      const trimmed = number.trim();
      if (!trimmed) return false;
      if (!canDial) {
        setNotice(t("phone.app.cannotDial"));
        return false;
      }
      setNotice(null);
      void callAction({ action: "dial", number: trimmed });
      return true;
    },
    [callAction, canDial, t],
  );

  // A failed call or phone action from the hook (no device row to show it on).
  const shownNotice = notice ?? (actionError && actionError.deviceId == null ? actionError.message : null);
  const dismissNotice = useCallback(() => {
    setNotice(null);
    clearActionError();
  }, [clearActionError]);
  useEffect(() => {
    if (!shownNotice || !primary) return;
    const timer = window.setTimeout(dismissNotice, NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [shownNotice, primary, dismissNotice]);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: reduceMotion ? 0 : 0.3, ease: "easeOut" }}
      className="relative flex h-full w-full flex-col pr-2 pt-1"
    >
      {primary && state.calls.calls.length > 0 ? (
        <InCallScreen
          calls={state.calls}
          contacts={phonebook.contacts}
          onAction={callAction}
          onDial={dial}
        />
      ) : primary ? (
        <PhoneHome
          device={primary}
          calls={state.calls}
          phonebook={phonebook}
          onDial={dial}
          onNotice={setNotice}
          devicesPanel={{
            devices: state.devices,
            discovering: state.discovering,
            adapterPowered: state.adapter.powered,
            busyDeviceId,
            actionError,
            onRefresh: () => void scan("start"),
            onStopScan: () => void scan("stop"),
            onConnect: (device) => void phoneAction("connect", device.id),
            onForget: (device) => void phoneAction("forget", device.id),
            onDisconnect: () => void phoneAction("disconnect", primary.id),
            onDismissError: clearActionError,
          }}
        />
      ) : (
        <ConnectScreen
          devices={state.devices}
          discovering={state.discovering}
          adapterPowered={state.adapter.powered}
          available={state.available}
          reconnect={state.reconnect}
          busyDeviceId={busyDeviceId}
          actionError={actionError}
          onRefresh={() => void scan("start")}
          onConnect={(device) => void phoneAction("connect", device.id)}
          onForget={(device) => void phoneAction("forget", device.id)}
          onDismissError={clearActionError}
        />
      )}

      <AnimatePresence>
        {primary && shownNotice ? (
          <motion.div
            key="notice"
            role="alert"
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: reduceMotion ? 0 : 0.2 }}
            className="absolute left-1/2 top-3 z-30 flex max-w-[48rem] -translate-x-1/2 items-center gap-3 rounded-2xl border border-warm-400/60 bg-warm-950/95 py-2 pl-4 pr-2 shadow-[0_8px_32px_rgba(0,0,0,0.55)] backdrop-blur-md"
          >
            <AlertCircle className="size-5 shrink-0 text-warm-300" />
            <span className="min-w-0 truncate text-base text-warm-50">{shownNotice}</span>
            <button
              type="button"
              onClick={dismissNotice}
              aria-label={t("phone.app.dismiss")}
              className="flex size-12 shrink-0 items-center justify-center rounded-full text-warm-200 active:bg-warm-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
            >
              <X className="size-6" />
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/*
        The modal owns the whole pairing interaction: it is shown while the
        prompt is up *and* while the phone finishes connecting, because it swaps
        its buttons for a progress state in between. Unmounting it the moment
        the prompt was answered is what made the buttons look dead.
      */}
      {pairing.stage === "awaiting-confirmation" || pairing.stage === "pairing" ? (
        <PairingModal
          pairing={pairing}
          onAction={(action, payload) => void pairingAction(action, payload)}
        />
      ) : null}
    </motion.div>
  );
}

interface ConnectScreenProps {
  devices: BluetoothDevice[];
  discovering: boolean;
  adapterPowered: boolean;
  available: boolean;
  reconnect: ReconnectState;
  busyDeviceId: string | null;
  actionError: { deviceId: string | null; message: string } | null;
  onRefresh: () => void;
  onConnect: (device: BluetoothDevice) => void;
  onForget: (device: BluetoothDevice) => void;
  onDismissError: () => void;
}

/** The "Phone not connected" layout from the reference design. */
function ConnectScreen({
  devices,
  discovering,
  adapterPowered,
  available,
  reconnect,
  busyDeviceId,
  actionError,
  onRefresh,
  onConnect,
  onForget,
  onDismissError,
}: ConnectScreenProps) {
  const { t } = useI18n();
  const reduceMotion = useReducedMotion();

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] grid-rows-[minmax(0,1fr)] gap-8">
      <motion.div
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 40 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 240, damping: 26 }}
        className="flex h-full min-h-0 flex-col justify-center"
      >
        <DeviceListCard
          devices={devices}
          discovering={discovering}
          adapterPowered={adapterPowered}
          busyDeviceId={busyDeviceId}
          error={actionError}
          onRefresh={onRefresh}
          onConnect={onConnect}
          onForget={onForget}
          onDismissError={onDismissError}
        />
      </motion.div>

      <div className="flex min-h-0 items-center gap-6">
        <motion.div
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 22 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: "spring", stiffness: 280, damping: 24, delay: reduceMotion ? 0 : 0.12 }}
          className="min-w-0 flex-1"
        >
          <h1 className="text-4xl font-medium leading-tight tracking-wide text-amber-50">
            {t("phone.notConnected.title")}
          </h1>
          <p className="mt-4 max-w-lg text-lg leading-relaxed text-amber-100/75">
            {t("phone.notConnected.subtitle")}
          </p>

          {reconnect.status === "searching" ? (
            <p className="mt-6 flex items-center gap-3 text-lg text-amber-200/80" role="status">
              <Loader2 className="size-5 animate-spin" />
              {t("phone.reconnect.searching", { name: reconnect.target ?? "" })}
            </p>
          ) : null}

          {!available ? (
            <p className="mt-6 text-sm text-amber-200/60">{t("phone.notConnected.serviceDown")}</p>
          ) : null}
        </motion.div>

        <motion.div
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{
            duration: reduceMotion ? 0 : 0.5,
            ease: "easeOut",
            delay: reduceMotion ? 0 : 0.24,
          }}
          className="h-full min-h-0 shrink-0"
        >
          <BluetoothArtwork
            className="-my-6 h-full max-h-[24rem] w-auto shrink-0 -scale-x-100"
            alt={t("phone.imageAlt")}
          />
        </motion.div>
      </div>
    </div>
  );
}
