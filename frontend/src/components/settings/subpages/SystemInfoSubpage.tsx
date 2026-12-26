import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Cpu, Package, RefreshCw, Server } from "lucide-react";

import { ScrollBlurArea } from "@/components/settings/ScrollBlurArea";
import { SectionLabel, StatusPill } from "@/components/ui/telemetry-primitives";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { getHardwareInfo, type HardwareInfo, type ServiceHealthSummary } from "@/services/system";

const BYTES_PER_GIB = 1024 ** 3;

const SERVICE_ORDER = ["jukebox", "bluetooth", "cd", "settings", "trip", "vehicle"] as const;

const SERVICE_LABELS: Record<string, string> = {
  jukebox: "Jukebox",
  bluetooth: "Bluetooth",
  cd: "CD",
  settings: "Settings",
  trip: "Trip",
  vehicle: "Vehicle",
};

function formatGiB(bytes: number): string {
  return (bytes / BYTES_PER_GIB).toFixed(1);
}

function formatUptime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function usagePercent(used: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((used / total) * 100)));
}

function resolveServiceRows(reported: ServiceHealthSummary[]): ServiceHealthSummary[] {
  const byId = new Map(reported.map((svc) => [svc.id, svc]));
  const rows: ServiceHealthSummary[] = SERVICE_ORDER.map(
    (id) => byId.get(id) ?? { id, ok: false },
  );
  for (const svc of reported) {
    if (!SERVICE_ORDER.includes(svc.id as (typeof SERVICE_ORDER)[number])) {
      rows.push(svc);
    }
  }
  return rows;
}

/**
 * System Info subpage (`system-info`): live hardware metrics, software/build
 * versions and local service health pills in a 3-column automotive overview.
 */
export function SystemInfoSubpage() {
  const { t } = useI18n();
  const [info, setInfo] = useState<HardwareInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (isCancelled?: () => boolean) => {
    setLoading(true);
    setError(null);
    try {
      const data = await getHardwareInfo();
      if (isCancelled?.()) return;
      setInfo(data);
    } catch (err) {
      if (isCancelled?.()) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!isCancelled?.()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void load(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [load]);

  const memUsed = info ? Math.max(0, info.memoryTotalBytes - info.memoryFreeBytes) : 0;
  const memPct = info ? usagePercent(memUsed, info.memoryTotalBytes) : 0;

  const hasDisk = info !== null && info.diskTotalBytes !== null && info.diskFreeBytes !== null;
  const diskUsed =
    hasDisk && info.diskTotalBytes !== null && info.diskFreeBytes !== null
      ? Math.max(0, info.diskTotalBytes - info.diskFreeBytes)
      : 0;
  const diskPct =
    hasDisk && info.diskTotalBytes !== null ? usagePercent(diskUsed, info.diskTotalBytes) : 0;

  const tempTone =
    info?.cpuTempC === null || info?.cpuTempC === undefined
      ? "text-warm-100/45"
      : info.cpuTempC > 75
        ? "text-red-400"
        : info.cpuTempC >= 65
          ? "text-warm-300"
          : "text-warm-50";

  const services = info ? resolveServiceRows(info.services) : [];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="mb-3 flex shrink-0 items-center justify-between gap-4 pl-8 pr-2">
        <div className="flex min-w-0 items-center gap-3">
          {info ? (
            <>
              <span className="truncate text-sm font-medium tracking-wide text-warm-100/85">
                {info.hostname}
              </span>
              <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 font-mono text-xs text-warm-100/60">
                {info.platform} / {info.arch}
              </span>
            </>
          ) : (
            <span className="text-sm text-warm-100/50">
              {loading ? t("settings.subpages.systemInfo.loading") : t("settings.subpages.unavailable")}
            </span>
          )}
        </div>

        <button
          type="button"
          data-settings-focusable
          disabled={loading}
          onClick={() => void load()}
          className="flex h-10 shrink-0 items-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 text-sm font-medium tracking-wide text-warm-100 transition-colors hover:border-warm-500/50 hover:bg-warm-500/15 hover:text-warm-50 active:bg-warm-500/25 disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
        >
          <RefreshCw className={cn("size-4 text-warm-400", loading && "animate-spin")} />
          <span>{t("settings.subpages.systemInfo.refresh")}</span>
        </button>
      </div>

      {error && !info ? (
        <div className="flex min-h-0 flex-1 items-center justify-center pl-8 pr-2">
          <div className="flex items-center gap-3 rounded-2xl border border-warm-500/35 bg-warm-500/10 px-5 py-4 text-sm text-warm-200">
            <AlertCircle className="size-5 shrink-0 text-warm-400" />
            <span>{error || t("settings.subpages.unavailable")}</span>
          </div>
        </div>
      ) : !info ? (
        <div className="grid grid-cols-3 gap-4 pl-8 pr-2">
          {[0, 1, 2].map((slot) => (
            <div
              key={slot}
              className="h-56 animate-pulse rounded-2xl border border-white/10 bg-white/[0.03]"
            />
          ))}
        </div>
      ) : (
        <ScrollBlurArea syncKey={info}>
          <div className="grid grid-cols-3 gap-4">
            {/* Hardware card */}
            <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
              <div className="flex items-center gap-2 border-b border-white/10 pb-2.5">
                <Cpu className="size-4 shrink-0 text-warm-400" />
                <SectionLabel as="h3">{t("settings.subpages.systemInfo.hardware")}</SectionLabel>
              </div>

              <dl className="flex flex-col gap-2.5">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="shrink-0 text-xs uppercase tracking-[0.14em] text-warm-100/45">
                    {t("settings.subpages.systemInfo.cpu")}
                  </dt>
                  <dd className="min-w-0 truncate text-right text-sm font-medium text-warm-50">
                    {info.cpuModel}
                    <span className="ml-1.5 text-xs text-warm-300 [font-variant-numeric:tabular-nums]">
                      ({info.cpuCores}×)
                    </span>
                  </dd>
                </div>

                <div className="flex items-baseline justify-between gap-3">
                  <dt className="shrink-0 text-xs uppercase tracking-[0.14em] text-warm-100/45">
                    {t("settings.subpages.systemInfo.temp")}
                  </dt>
                  <dd
                    className={cn(
                      "text-sm font-semibold [font-variant-numeric:tabular-nums]",
                      tempTone,
                    )}
                  >
                    {info.cpuTempC !== null ? `${info.cpuTempC.toFixed(1)} °C` : "—"}
                  </dd>
                </div>

                <div className="flex flex-col gap-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="shrink-0 text-xs uppercase tracking-[0.14em] text-warm-100/45">
                      {t("settings.subpages.systemInfo.memory")}
                    </dt>
                    <dd className="text-xs font-medium text-warm-50 [font-variant-numeric:tabular-nums]">
                      {formatGiB(memUsed)} / {formatGiB(info.memoryTotalBytes)} GB
                      <span className="ml-1.5 text-warm-100/50">{memPct}%</span>
                    </dd>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all duration-300",
                        memPct >= 88 ? "bg-red-400" : "bg-warm-500",
                      )}
                      style={{ width: `${memPct}%` }}
                    />
                  </div>
                </div>

                {hasDisk && info.diskTotalBytes !== null ? (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-baseline justify-between gap-3">
                      <dt className="shrink-0 text-xs uppercase tracking-[0.14em] text-warm-100/45">
                        {t("settings.subpages.systemInfo.storage")}
                      </dt>
                      <dd className="text-xs font-medium text-warm-50 [font-variant-numeric:tabular-nums]">
                        {formatGiB(diskUsed)} / {formatGiB(info.diskTotalBytes)} GB
                        <span className="ml-1.5 text-warm-100/50">{diskPct}%</span>
                      </dd>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className={cn(
                          "h-full rounded-full transition-all duration-300",
                          diskPct >= 90 ? "bg-red-400" : "bg-warm-500",
                        )}
                        style={{ width: `${diskPct}%` }}
                      />
                    </div>
                  </div>
                ) : null}

                <div className="flex items-baseline justify-between gap-3">
                  <dt className="shrink-0 text-xs uppercase tracking-[0.14em] text-warm-100/45">
                    {t("settings.subpages.systemInfo.uptime")}
                  </dt>
                  <dd className="text-sm font-medium text-warm-50 [font-variant-numeric:tabular-nums]">
                    {formatUptime(info.uptimeSeconds)}
                  </dd>
                </div>
              </dl>
            </section>

            {/* Software card */}
            <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
              <div className="flex items-center gap-2 border-b border-white/10 pb-2.5">
                <Package className="size-4 shrink-0 text-warm-400" />
                <SectionLabel as="h3">{t("settings.subpages.systemInfo.software")}</SectionLabel>
              </div>

              <dl className="flex flex-col gap-2.5">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="shrink-0 text-xs uppercase tracking-[0.14em] text-warm-100/45">
                    {t("settings.subpages.systemInfo.appVersion")}
                  </dt>
                  <dd className="font-mono text-sm font-semibold text-warm-300">
                    v{info.appVersion}
                  </dd>
                </div>

                <div className="flex items-baseline justify-between gap-3">
                  <dt className="shrink-0 text-xs uppercase tracking-[0.14em] text-warm-100/45">
                    {t("settings.subpages.systemInfo.gitBuild")}
                  </dt>
                  <dd className="min-w-0 truncate text-right font-mono text-xs text-warm-100">
                    {info.gitBranch || info.gitCommit ? (
                      <>
                        {info.gitBranch ? (
                          <span className="text-warm-100/80">{info.gitBranch}</span>
                        ) : null}
                        {info.gitCommit ? (
                          <span className="ml-1.5 rounded bg-warm-500/15 px-1.5 py-0.5 text-warm-300">
                            {info.gitCommit}
                          </span>
                        ) : null}
                      </>
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>

                <div className="flex flex-col gap-1.5 border-t border-white/5 pt-2">
                  <dt className="text-xs uppercase tracking-[0.14em] text-warm-100/45">
                    {t("settings.subpages.systemInfo.runtime")}
                  </dt>
                  <dd className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-xs">
                    <span className="text-warm-100/50">Electron</span>
                    <span className="truncate text-right text-warm-50">{info.electronVersion}</span>
                    <span className="text-warm-100/50">Node</span>
                    <span className="truncate text-right text-warm-50">{info.nodeVersion}</span>
                    <span className="text-warm-100/50">Chrome</span>
                    <span className="truncate text-right text-warm-50">{info.chromeVersion}</span>
                    <span className="text-warm-100/50">OS</span>
                    <span className="truncate text-right text-warm-50">
                      {info.platform}/{info.arch}
                    </span>
                  </dd>
                </div>
              </dl>
            </section>

            {/* Local Services card */}
            <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
              <div className="flex items-center gap-2 border-b border-white/10 pb-2.5">
                <Server className="size-4 shrink-0 text-warm-400" />
                <SectionLabel as="h3">{t("settings.subpages.systemInfo.services")}</SectionLabel>
              </div>

              <ul className="flex flex-col gap-2">
                {services.map((svc) => {
                  const isSuspended =
                    svc.ok && (svc.suspended === true || svc.phase === "suspended");
                  const pillLabel = !svc.ok
                    ? t("settings.subpages.systemInfo.offline")
                    : isSuspended
                      ? t("settings.subpages.systemInfo.suspended")
                      : t("settings.subpages.systemInfo.online");
                  const pillTone = !svc.ok
                    ? "border-red-400/35 bg-red-500/15 text-red-300"
                    : isSuspended
                      ? "border-warm-500/35 bg-warm-500/15 text-warm-300"
                      : "border-emerald-400/35 bg-emerald-500/15 text-emerald-300";

                  return (
                    <li
                      key={svc.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-white/5 bg-white/[0.02] px-3 py-1.5"
                    >
                      <span className="truncate text-sm font-medium tracking-wide text-warm-50">
                        {SERVICE_LABELS[svc.id] ?? svc.id}
                      </span>
                      <StatusPill label={pillLabel} toneClassName={pillTone} />
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>
        </ScrollBlurArea>
      )}
    </div>
  );
}
