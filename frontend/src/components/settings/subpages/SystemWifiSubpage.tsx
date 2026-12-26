import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Eye,
  EyeOff,
  Lock,
  RefreshCw,
  Unplug,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";

import { ScrollBlurArea } from "@/components/settings/ScrollBlurArea";
import { VirtualKeyboard } from "@/components/ui/virtual-keyboard";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  connectWifi,
  disconnectWifi,
  getWifiStatus,
  scanWifi,
  type WifiNetwork,
  type WifiStatus,
} from "@/services/system";

function formatWithSsid(template: string, ssid: string): string {
  return template.includes(ssid) ? template : `${template} ${ssid}`;
}

function formatBand(frequencyMHz: number | null): string | null {
  if (!frequencyMHz) return null;
  return frequencyMHz >= 4900 ? "5 GHz" : "2.4 GHz";
}

function SignalBars({ signal, active }: { signal: number; active: boolean }) {
  const filled = signal >= 75 ? 4 : signal >= 50 ? 3 : signal >= 25 ? 2 : 1;
  const heights = ["h-1.5", "h-2.5", "h-3.5", "h-4"] as const;
  return (
    <span aria-hidden="true" className="flex items-end gap-0.5">
      {heights.map((height, idx) => (
        <span
          key={height}
          className={cn(
            "w-1 rounded-full transition-colors",
            height,
            idx < filled ? (active ? "bg-warm-400" : "bg-warm-200/85") : "bg-white/15",
          )}
        />
      ))}
    </span>
  );
}

/**
 * System Wi-Fi subpage (`system-wifi`): displays current connection status,
 * scans nearby networks, connects to open networks with one tap, and opens an
 * inline touch-keyboard password entry view for secured networks.
 */
export function SystemWifiSubpage() {
  const { t } = useI18n();
  const [status, setStatus] = useState<WifiStatus | null>(null);
  const [networks, setNetworks] = useState<WifiNetwork[]>([]);
  const [scanning, setScanning] = useState(false);
  const [connectingSsid, setConnectingSsid] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [pendingNetwork, setPendingNetwork] = useState<WifiNetwork | null>(null);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (isCancelled?: () => boolean) => {
    setScanning(true);
    setError(null);
    try {
      const [nextStatus, nextNetworks] = await Promise.all([getWifiStatus(), scanWifi()]);
      if (isCancelled?.()) return;
      setStatus(nextStatus);
      setNetworks(nextNetworks);
    } catch (err) {
      if (isCancelled?.()) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!isCancelled?.()) setScanning(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void refresh(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const busy = connectingSsid !== null || disconnecting;

  const performConnect = useCallback(
    async (ssid: string, pass?: string) => {
      setConnectingSsid(ssid);
      setError(null);
      try {
        const result = await connectWifi(ssid, pass);
        if (!result.ok) {
          setError(result.message ?? t("settings.subpages.unavailable"));
          return;
        }
        setPendingNetwork(null);
        setPassword("");
        setShowPassword(false);
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setConnectingSsid(null);
      }
    },
    [refresh, t],
  );

  const handleDisconnect = useCallback(async () => {
    setDisconnecting(true);
    setError(null);
    try {
      const result = await disconnectWifi();
      if (!result.ok) {
        setError(result.message ?? t("settings.subpages.unavailable"));
        return;
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDisconnecting(false);
    }
  }, [refresh, t]);

  const handleSelectNetwork = (net: WifiNetwork) => {
    if (busy || net.active) return;
    setError(null);
    if (!net.secured) {
      void performConnect(net.ssid);
      return;
    }
    setPendingNetwork(net);
    setPassword("");
    setShowPassword(false);
  };

  const closePasswordView = () => {
    if (busy) return;
    setPendingNetwork(null);
    setPassword("");
    setShowPassword(false);
    setError(null);
  };

  if (pendingNetwork) {
    const isSubmitting = connectingSsid === pendingNetwork.ssid;
    const maskedPassword = showPassword ? password : "•".repeat(Array.from(password).length);

    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col justify-between">
        <div className="flex shrink-0 flex-col gap-2 pl-8 pr-2">
          <div className="flex items-center gap-2.5">
            <div className="flex shrink-0 items-center gap-2 rounded-xl border border-warm-500/30 bg-warm-500/10 px-3 py-2 text-sm font-medium text-warm-200">
              <Lock className="size-4 shrink-0 text-warm-400" />
              <span className="max-w-[16rem] truncate">
                {formatWithSsid(
                  t("settings.subpages.systemWifi.passwordFor", { ssid: pendingNetwork.ssid }),
                  pendingNetwork.ssid,
                )}
              </span>
            </div>

            <div className="flex h-12 min-w-0 flex-1 items-center gap-2 rounded-xl border border-warm-500/50 bg-warm-950/60 px-3.5">
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-lg tracking-wide",
                  password ? "text-warm-50" : "text-warm-100/40",
                  showPassword && "font-mono text-base",
                )}
              >
                {password ? maskedPassword : t("settings.subpages.systemWifi.passwordPlaceholder")}
              </span>
              <span aria-hidden="true" className="h-5 w-0.5 shrink-0 animate-pulse bg-warm-400" />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="flex size-9 shrink-0 items-center justify-center rounded-lg text-warm-200/75 transition-colors hover:bg-white/10 hover:text-warm-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
              >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
              {password ? (
                <button
                  type="button"
                  onClick={() => setPassword("")}
                  aria-label={t("settings.subpages.systemWifi.cancel")}
                  className="flex size-9 shrink-0 items-center justify-center rounded-lg text-warm-200/75 transition-colors hover:bg-white/10 hover:text-warm-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500"
                >
                  <X className="size-4" />
                </button>
              ) : null}
            </div>

            <button
              type="button"
              data-settings-focusable
              disabled={isSubmitting}
              onClick={closePasswordView}
              className="flex h-12 shrink-0 items-center rounded-xl border border-white/15 bg-white/5 px-4 text-sm font-medium tracking-wide text-warm-100 transition-colors hover:border-white/25 hover:bg-white/10 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
            >
              {t("settings.subpages.systemWifi.cancel")}
            </button>

            <button
              type="button"
              data-settings-focusable
              disabled={isSubmitting || password.length === 0}
              onClick={() => void performConnect(pendingNetwork.ssid, password)}
              className="flex h-12 shrink-0 items-center gap-2 rounded-xl bg-warm-500 px-5 text-sm font-semibold tracking-wide text-warm-950 transition-colors hover:bg-warm-400 active:bg-warm-600 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-300"
            >
              {isSubmitting ? <RefreshCw className="size-4 animate-spin" /> : null}
              <span>
                {isSubmitting
                  ? t("settings.subpages.systemWifi.connecting")
                  : t("settings.subpages.systemWifi.connect")}
              </span>
            </button>
          </div>

          {error ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-warm-500/45 bg-warm-500/15 px-3 py-1.5 text-xs text-warm-100">
              <div className="flex min-w-0 items-center gap-2">
                <AlertCircle className="size-4 shrink-0 text-warm-400" />
                <span className="truncate">{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setError(null)}
                aria-label={t("settings.subpages.systemWifi.cancel")}
                className="shrink-0 rounded p-0.5 text-warm-200/70 hover:text-warm-50"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ) : null}
        </div>

        <VirtualKeyboard
          allowShift
          compact
          value={password}
          onChange={setPassword}
          onClose={closePasswordView}
          className="pl-8 pr-2"
        />
      </div>
    );
  }

  const wifiUnavailable = status !== null && !status.available;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Top status bar */}
      <div className="mb-3 flex shrink-0 items-center justify-between gap-4 pl-8 pr-2">
        <div className="flex min-w-0 items-center gap-3">
          {wifiUnavailable ? (
            <>
              <WifiOff className="size-5 shrink-0 text-warm-100/45" />
              <span className="truncate text-sm text-warm-100/60">
                {t("settings.subpages.systemWifi.unavailable")}
              </span>
            </>
          ) : status?.connected && status.ssid ? (
            <>
              <Wifi className="size-5 shrink-0 text-warm-400" />
              <span className="truncate text-base font-medium text-warm-50">
                {formatWithSsid(
                  t("settings.subpages.systemWifi.connectedTo", { ssid: status.ssid }),
                  status.ssid,
                )}
              </span>
              {status.ipAddress ? (
                <span className="shrink-0 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 font-mono text-xs text-warm-100/65">
                  {status.ipAddress}
                </span>
              ) : null}
              {status.signal !== null ? (
                <span className="shrink-0 text-xs font-medium text-warm-300 [font-variant-numeric:tabular-nums]">
                  {status.signal}%
                </span>
              ) : null}
            </>
          ) : (
            <>
              <WifiOff className="size-5 shrink-0 text-warm-100/45" />
              <span className="truncate text-sm text-warm-100/60">
                {t("settings.subpages.systemWifi.disconnected")}
              </span>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {status?.connected ? (
            <button
              type="button"
              data-settings-focusable
              disabled={busy}
              onClick={() => void handleDisconnect()}
              className="flex h-10 items-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 text-sm font-medium tracking-wide text-warm-100 transition-colors hover:border-warm-500/45 hover:bg-white/10 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
            >
              <Unplug className="size-4 text-warm-300" />
              <span>{t("settings.subpages.systemWifi.disconnect")}</span>
            </button>
          ) : null}

          <button
            type="button"
            data-settings-focusable
            disabled={scanning || busy || wifiUnavailable}
            onClick={() => void refresh()}
            className="flex h-10 items-center gap-2 rounded-full border border-warm-500/45 bg-warm-500/15 px-4 text-sm font-medium tracking-wide text-warm-100 transition-colors hover:border-warm-400 hover:bg-warm-500/25 active:bg-warm-500/35 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
          >
            <RefreshCw className={cn("size-4 text-warm-300", scanning && "animate-spin")} />
            <span>
              {scanning
                ? t("settings.subpages.systemWifi.scanning")
                : t("settings.subpages.systemWifi.scan")}
            </span>
          </button>
        </div>
      </div>

      {error ? (
        <div className="mb-2.5 flex shrink-0 items-center justify-between gap-3 pl-8 pr-2">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-warm-500/45 bg-warm-500/15 px-3.5 py-2 text-sm text-warm-100">
            <AlertCircle className="size-4 shrink-0 text-warm-400" />
            <span className="truncate">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label={t("settings.subpages.systemWifi.cancel")}
              className="ml-auto shrink-0 rounded p-0.5 text-warm-200/70 hover:text-warm-50"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>
      ) : null}

      {wifiUnavailable ? (
        <div className="flex min-h-0 flex-1 items-center justify-center pl-8 pr-2">
          <div className="flex flex-col items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.03] px-8 py-6 text-center">
            <WifiOff className="size-8 text-warm-100/35" />
            <p className="text-base font-medium text-warm-100/80">
              {t("settings.subpages.systemWifi.unavailable")}
            </p>
            {status.error ? (
              <p className="text-xs text-warm-100/45">{status.error}</p>
            ) : null}
          </div>
        </div>
      ) : (
        <ScrollBlurArea syncKey={networks.length}>
          {!scanning && networks.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-6 text-center">
              <p className="text-sm text-warm-100/55">{t("settings.subpages.systemWifi.empty")}</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {networks.map((net) => {
                const isConnecting = connectingSsid === net.ssid;
                const band = formatBand(net.frequencyMHz);
                const securityText = net.secured
                  ? net.security || t("settings.subpages.systemWifi.securedNetwork")
                  : t("settings.subpages.systemWifi.openNetwork");

                return (
                  <button
                    key={net.ssid}
                    type="button"
                    data-settings-focusable
                    disabled={busy && !isConnecting}
                    onClick={() => handleSelectNetwork(net)}
                    className={cn(
                      "flex min-h-16 items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
                      net.active
                        ? "border-warm-500/60 bg-warm-500/15 shadow-[0_0_16px_rgba(218,140,5,0.12)]"
                        : "border-white/10 bg-white/[0.03] hover:border-warm-500/35 hover:bg-white/[0.06] active:bg-warm-500/20",
                      busy && !isConnecting && "opacity-50",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <SignalBars signal={net.signal} active={net.active} />
                      <div className="min-w-0">
                        <p
                          className={cn(
                            "truncate text-base font-medium tracking-wide",
                            net.active ? "text-warm-300" : "text-warm-50",
                          )}
                        >
                          {net.ssid}
                        </p>
                        <p className="truncate text-xs text-warm-100/50">
                          {securityText}
                          {band ? ` · ${band}` : ""}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2.5">
                      {isConnecting ? (
                        <RefreshCw className="size-4 animate-spin text-warm-300" />
                      ) : net.secured ? (
                        <Lock
                          aria-label={t("settings.subpages.systemWifi.securedNetwork")}
                          className={cn(
                            "size-4",
                            net.active ? "text-warm-300" : "text-warm-100/45",
                          )}
                        />
                      ) : null}
                      <span
                        className={cn(
                          "w-10 text-right text-xs font-medium [font-variant-numeric:tabular-nums]",
                          net.active ? "text-warm-300" : "text-warm-100/55",
                        )}
                      >
                        {net.signal}%
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </ScrollBlurArea>
      )}
    </div>
  );
}
