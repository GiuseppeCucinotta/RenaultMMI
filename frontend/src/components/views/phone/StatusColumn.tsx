import type { ReactNode } from "react";
import {
  Battery,
  BatteryLow,
  BatteryMedium,
  Grid3x3,
  Signal,
  SignalHigh,
  SignalLow,
  Smartphone,
} from "lucide-react";
import { useI18n } from "@/i18n";
import type { BluetoothCalls, BluetoothDevice } from "@/types/bluetooth";
import { PhoneColumn } from "./PhoneColumn";

interface StatusColumnProps {
  device: BluetoothDevice;
  calls: BluetoothCalls;
  onOpenKeypad: () => void;
  onOpenDevices: () => void;
}

/** The connected phone at a glance, plus the keypad and the device list. */
export function StatusColumn({ device, calls, onOpenKeypad, onOpenDevices }: StatusColumnProps) {
  const { t } = useI18n();

  return (
    <PhoneColumn className="px-5 pb-5 pt-5">
      <p className="line-clamp-2 break-words text-2xl font-medium leading-tight text-warm-50">{device.name}</p>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-warm-100/70">
        {device.batteryPercent != null ? (
          <span
            className="flex items-center gap-1.5 font-mono text-base tabular-nums"
            aria-label={t("phone.app.battery", { percent: device.batteryPercent })}
          >
            <BatteryGlyph percent={device.batteryPercent} />
            {device.batteryPercent}%
          </span>
        ) : null}
        {device.rssi != null ? <SignalGlyph rssi={device.rssi} /> : null}
        {calls.capabilities.hd ? (
          <span className="rounded-md border border-warm-500/50 px-1.5 py-0.5 text-[11px] font-semibold tracking-[0.18em] text-warm-400">
            {t("phone.call.hd")}
          </span>
        ) : null}
      </div>
      {!calls.supported ? (
        <p className="mt-3 text-sm leading-snug text-warm-100/50">{t("phone.app.callsUnavailable")}</p>
      ) : null}

      <div className="mt-auto flex flex-col gap-3">
        <StatusButton label={t("phone.app.keypad")} onClick={onOpenKeypad} accent>
          <Grid3x3 className="size-6" />
        </StatusButton>
        <StatusButton label={t("phone.app.devices")} onClick={onOpenDevices}>
          <Smartphone className="size-6" />
        </StatusButton>
      </div>
    </PhoneColumn>
  );
}

function StatusButton({
  label,
  onClick,
  accent,
  children,
}: {
  label: string;
  onClick: () => void;
  accent?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        accent
          ? "flex h-16 items-center justify-center gap-3 rounded-2xl bg-warm-500 text-base font-semibold uppercase tracking-[0.16em] text-warm-950 transition-colors active:bg-warm-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-300"
          : "flex h-16 items-center justify-center gap-3 rounded-2xl border border-warm-500/30 bg-warm-900/60 text-base font-semibold uppercase tracking-[0.16em] text-warm-100 transition-colors active:bg-warm-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
      }
    >
      {children}
      {label}
    </button>
  );
}

function BatteryGlyph({ percent }: { percent: number }) {
  if (percent <= 20) return <BatteryLow className="size-5" />;
  if (percent <= 60) return <BatteryMedium className="size-5" />;
  return <Battery className="size-5" />;
}

function SignalGlyph({ rssi }: { rssi: number }) {
  if (rssi <= -75) return <SignalLow aria-hidden className="size-5" />;
  if (rssi <= -60) return <Signal aria-hidden className="size-5" />;
  return <SignalHigh aria-hidden className="size-5" />;
}
