import { useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Unplug, X } from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import type { UsePhonebookResult } from "@/hooks/usePhonebook";
import type { BluetoothCalls, BluetoothDevice } from "@/types/bluetooth";
import { ContactsColumn } from "./ContactsColumn";
import { DeviceListCard } from "./DeviceListCard";
import { FavoritesColumn } from "./FavoritesColumn";
import { KeypadOverlay } from "./KeypadOverlay";
import { RecentsColumn } from "./RecentsColumn";
import { StatusColumn } from "./StatusColumn";

export interface DevicesPanelProps {
  devices: BluetoothDevice[];
  discovering: boolean;
  adapterPowered: boolean;
  busyDeviceId: string | null;
  actionError: { deviceId: string | null; message: string } | null;
  onRefresh: () => void;
  onStopScan: () => void;
  onConnect: (device: BluetoothDevice) => void;
  onForget: (device: BluetoothDevice) => void;
  onDisconnect: () => void;
  onDismissError: () => void;
}

interface PhoneHomeProps {
  device: BluetoothDevice;
  calls: BluetoothCalls;
  phonebook: UsePhonebookResult;
  /** False when the dial was refused (the notice explains why). */
  onDial: (number: string) => boolean;
  /** Shows a failure inline; nothing in the app fails silently. */
  onNotice: (message: string) => void;
  devicesPanel: DevicesPanelProps;
}

const failureText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Connected, no call (design §7.3): Favorites | Recents | Contacts | Status side
 * by side, fastest access on the left, with no in-app menu. The keypad slides in
 * over Recents + Contacts; search widens Contacts over Recents.
 */
export function PhoneHome({ device, calls, phonebook, onDial, onNotice, devicesPanel }: PhoneHomeProps) {
  const { t } = useI18n();
  const reduceMotion = useReducedMotion();
  const [searchOpen, setSearchOpen] = useState(false);
  const [pickMode, setPickMode] = useState(false);
  const [query, setQuery] = useState("");
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [keypadOpen, setKeypadOpen] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);

  const detail = detailKey ? (phonebook.contacts.find((entry) => entry.key === detailKey) ?? null) : null;

  const closeSearch = () => {
    setSearchOpen(false);
    setPickMode(false);
  };
  const dial = (number: string) => {
    closeSearch();
    onDial(number);
  };
  const retry = () => {
    phonebook.retry().catch((error: unknown) => onNotice(failureText(error)));
  };
  const toggleFavorite = (key: string) => {
    phonebook.toggleFavorite(key).catch((error: unknown) => onNotice(failureText(error)));
  };
  const closeDevices = () => {
    if (devicesPanel.discovering) devicesPanel.onStopScan();
    setDevicesOpen(false);
  };

  return (
    <div className="relative grid h-full min-h-0 grid-cols-[minmax(0,22rem)_minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,17rem)] grid-rows-[minmax(0,1fr)] gap-5">
      <div className="col-start-1 row-start-1 min-h-0">
        <FavoritesColumn
          favorites={phonebook.favorites}
          onCall={(contact) => {
            const first = contact.numbers[0];
            if (first) dial(first.number);
          }}
          onAdd={() => {
            setDetailKey(null);
            setQuery("");
            setPickMode(true);
            setSearchOpen(true);
            setKeypadOpen(false);
          }}
        />
      </div>

      {!searchOpen ? (
        <div className="col-start-2 row-start-1 min-h-0">
          <RecentsColumn phonebook={phonebook} onRetry={retry} onCall={dial} />
        </div>
      ) : null}

      <div className={cn("row-start-1 min-h-0", searchOpen ? "col-span-2 col-start-2" : "col-start-3")}>
        <ContactsColumn
          phonebook={phonebook}
          onRetry={retry}
          query={query}
          onQueryChange={setQuery}
          searchOpen={searchOpen}
          onOpenSearch={() => {
            setDetailKey(null);
            setSearchOpen(true);
          }}
          onCloseSearch={closeSearch}
          pickMode={pickMode}
          detail={detail}
          onOpenDetail={(key) => {
            closeSearch();
            setDetailKey(key);
          }}
          onCloseDetail={() => setDetailKey(null)}
          onCall={dial}
          onToggleFavorite={toggleFavorite}
        />
      </div>

      <div className="col-start-4 row-start-1 min-h-0">
        <StatusColumn
          device={device}
          calls={calls}
          onOpenKeypad={() => {
            closeSearch();
            setKeypadOpen(true);
          }}
          onOpenDevices={() => setDevicesOpen(true)}
        />
      </div>

      <AnimatePresence>
        {keypadOpen ? (
          <KeypadOverlay
            key="keypad"
            mode="dial"
            contacts={phonebook.contacts}
            canDial={calls.canDial}
            onDial={(number) => {
              // A refused dial keeps the keypad and the typed number up.
              if (onDial(number)) setKeypadOpen(false);
            }}
            onTone={() => undefined}
            onClose={() => setKeypadOpen(false)}
            className="col-span-2 col-start-2 row-start-1"
          />
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {devicesOpen ? (
          <motion.div
            key="devices"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.2 }}
            className="absolute inset-0 z-20 flex items-center justify-center gap-5 rounded-3xl bg-warm-950/80 backdrop-blur-md"
          >
            <div className="h-[21rem] w-[46rem] min-w-0">
              <DeviceListCard
                devices={devicesPanel.devices}
                discovering={devicesPanel.discovering}
                adapterPowered={devicesPanel.adapterPowered}
                busyDeviceId={devicesPanel.busyDeviceId}
                error={devicesPanel.actionError}
                onRefresh={devicesPanel.onRefresh}
                onConnect={devicesPanel.onConnect}
                onForget={devicesPanel.onForget}
                onDismissError={devicesPanel.onDismissError}
              />
            </div>
            <div className="flex h-[21rem] w-56 flex-col justify-between">
              <button
                type="button"
                onClick={closeDevices}
                aria-label={t("phone.app.close")}
                className="flex size-16 items-center justify-center self-end rounded-full border border-warm-500/30 text-warm-100 active:bg-warm-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
              >
                <X className="size-8" />
              </button>
              <button
                type="button"
                // The overlay stays up: success unmounts this screen, and a failure
                // shows on the phone's row in the list.
                onClick={devicesPanel.onDisconnect}
                disabled={devicesPanel.busyDeviceId === device.id}
                className="flex h-16 items-center justify-center gap-3 rounded-2xl border border-warm-500/30 bg-warm-900/60 text-base font-semibold uppercase tracking-[0.16em] text-warm-100 transition-colors active:bg-warm-800 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
              >
                <Unplug className="size-6" />
                {t("phone.app.disconnect")}
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
