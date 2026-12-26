import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  GitBranch,
  GitCommitHorizontal,
  RefreshCw,
  RotateCw,
} from "lucide-react";

import { ScrollBlurArea } from "@/components/settings/ScrollBlurArea";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  applyUpdate,
  checkUpdates,
  getHardwareInfo,
  type GitApplyResult,
  type GitUpdateStatus,
  type HardwareInfo,
} from "@/services/system";

function formatWithCount(template: string, count: number): string {
  return template.includes(String(count)) ? template : `${template} (${count})`;
}

/**
 * System Updates subpage (`system-updates`): shows current branch/commit,
 * checks git remote status, lists pending commits, and applies updates safely.
 */
export function SystemUpdatesSubpage() {
  const { t } = useI18n();
  const [hwInfo, setHwInfo] = useState<HardwareInfo | null>(null);
  const [status, setStatus] = useState<GitUpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<GitApplyResult | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getHardwareInfo()
      .then((data) => {
        if (!cancelled) setHwInfo(data);
      })
      .catch(() => {
        // Non-fatal: the user can still trigger a manual update check.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCheck = useCallback(async () => {
    setChecking(true);
    setRequestError(null);
    setApplyResult(null);
    try {
      const next = await checkUpdates();
      setStatus(next);
    } catch (err) {
      setRequestError(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  }, []);

  const handleApply = useCallback(async () => {
    setApplying(true);
    setRequestError(null);
    try {
      const result = await applyUpdate();
      setApplyResult(result);
      if (result.ok) {
        const refreshedHw = await getHardwareInfo().catch(() => null);
        if (refreshedHw) setHwInfo(refreshedHw);
        if (result.updated) {
          setStatus((prev) =>
            prev
              ? {
                  ...prev,
                  available: false,
                  behindCount: 0,
                  currentCommit: result.currentCommit ?? prev.currentCommit,
                  commits: [],
                }
              : prev,
          );
        }
      }
    } catch (err) {
      setRequestError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  }, []);

  const branch = status?.branch ?? hwInfo?.gitBranch ?? "—";
  const commit = status?.currentCommit ?? hwInfo?.gitCommit ?? "—";
  const appVersion = hwInfo?.appVersion;
  const errorText = requestError ?? status?.error ?? (applyResult && !applyResult.ok ? applyResult.message : null);
  const canInstall = Boolean(status?.available && !status.dirty && !status.error);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Top build metadata + touch actions */}
      <div className="mb-3 flex shrink-0 items-center justify-between gap-4 pl-8 pr-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          {appVersion ? (
            <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs">
              <span className="uppercase tracking-[0.14em] text-warm-100/45">
                {t("settings.subpages.systemUpdates.currentVersion")}
              </span>
              <span className="font-mono font-semibold text-warm-50">v{appVersion}</span>
            </div>
          ) : null}

          <div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs">
            <GitBranch className="size-3.5 shrink-0 text-warm-400" />
            <span className="uppercase tracking-[0.14em] text-warm-100/45">
              {t("settings.subpages.systemUpdates.branch")}
            </span>
            <span className="max-w-[14rem] truncate font-mono font-medium text-warm-100">
              {branch}
            </span>
          </div>

          <div className="flex items-center gap-1.5 rounded-full border border-warm-500/30 bg-warm-500/10 px-3 py-1.5 text-xs">
            <GitCommitHorizontal className="size-3.5 shrink-0 text-warm-400" />
            <span className="uppercase tracking-[0.14em] text-warm-200/70">
              {t("settings.subpages.systemUpdates.commit")}
            </span>
            <span className="font-mono font-semibold text-warm-300">{commit}</span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <button
            type="button"
            data-settings-focusable
            disabled={checking || applying}
            onClick={() => void handleCheck()}
            className="flex h-11 items-center gap-2 rounded-full border border-warm-500/45 bg-warm-500/15 px-5 text-sm font-medium tracking-wide text-warm-100 transition-colors hover:border-warm-400 hover:bg-warm-500/25 active:bg-warm-500/35 disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
          >
            <RefreshCw className={cn("size-4 text-warm-300", checking && "animate-spin")} />
            <span>
              {checking
                ? t("settings.subpages.systemUpdates.checking")
                : t("settings.subpages.systemUpdates.check")}
            </span>
          </button>

          {status?.available ? (
            <button
              type="button"
              data-settings-focusable
              disabled={!canInstall || checking || applying}
              onClick={() => void handleApply()}
              className="flex h-11 items-center gap-2 rounded-full bg-warm-500 px-5 text-sm font-semibold tracking-wide text-warm-950 transition-colors hover:bg-warm-400 active:bg-warm-600 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-300"
            >
              <Download className={cn("size-4", applying && "animate-bounce")} />
              <span>
                {applying
                  ? t("settings.subpages.systemUpdates.applying")
                  : t("settings.subpages.systemUpdates.apply")}
              </span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Scrollable status & commit list */}
      <ScrollBlurArea syncKey={`${status?.checkedAt ?? 0}-${applyResult?.currentCommit ?? ""}`}>
        {status?.dirty ? (
          <div className="flex items-center gap-3 rounded-2xl border border-warm-500/45 bg-warm-500/15 px-4 py-3 text-sm text-warm-100">
            <AlertTriangle className="size-5 shrink-0 text-warm-400" />
            <span>{t("settings.subpages.systemUpdates.dirtyWarning")}</span>
          </div>
        ) : null}

        {errorText ? (
          <div className="flex items-center gap-3 rounded-2xl border border-red-400/35 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            <AlertCircle className="size-5 shrink-0 text-red-400" />
            <span className="min-w-0 break-words">{errorText}</span>
          </div>
        ) : null}

        {applyResult?.ok && applyResult.needsRestart ? (
          <div className="flex items-center gap-3 rounded-2xl border border-emerald-400/35 bg-emerald-500/15 px-4 py-3 text-sm text-emerald-100">
            <RotateCw className="size-5 shrink-0 text-emerald-300" />
            <span>{t("settings.subpages.systemUpdates.restartHint")}</span>
          </div>
        ) : null}

        {!status && !checking ? (
          <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-6">
            <p className="text-base text-warm-100/65">
              {t("settings.subpages.systemUpdates.notChecked")}
            </p>
          </div>
        ) : status && !status.error && !status.available ? (
          <div className="flex items-center gap-3.5 rounded-2xl border border-emerald-400/25 bg-emerald-500/[0.08] px-5 py-5">
            <CheckCircle2 className="size-6 shrink-0 text-emerald-300" />
            <div className="min-w-0">
              <p className="text-base font-medium tracking-wide text-warm-50">
                {t("settings.subpages.systemUpdates.upToDate")}
              </p>
              {status.remoteCommit ? (
                <p className="mt-0.5 font-mono text-xs text-warm-100/50">
                  {status.branch} @ {status.remoteCommit}
                </p>
              ) : null}
            </div>
          </div>
        ) : status && !status.error && status.available ? (
          <section className="flex flex-col gap-2.5 rounded-2xl border border-warm-500/30 bg-white/[0.03] p-4">
            <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-2.5">
              <span className="text-sm font-semibold tracking-wide text-warm-300">
                {formatWithCount(
                  t("settings.subpages.systemUpdates.updatesAvailable", {
                    count: status.behindCount,
                  }),
                  status.behindCount,
                )}
              </span>
              {status.remoteCommit ? (
                <span className="rounded-full border border-warm-500/35 bg-warm-500/15 px-2.5 py-0.5 font-mono text-xs text-warm-300">
                  {status.currentCommit ?? "—"} → {status.remoteCommit}
                </span>
              ) : null}
            </div>

            <ul className="flex flex-col divide-y divide-white/5">
              {status.commits.map((entry) => (
                <li key={entry.hash} className="flex items-center gap-3 py-2 text-sm">
                  <span className="shrink-0 rounded bg-warm-500/15 px-2 py-0.5 font-mono text-xs font-medium text-warm-300">
                    {entry.hash}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-warm-50">{entry.subject}</span>
                  <span className="shrink-0 text-xs text-warm-100/45 [font-variant-numeric:tabular-nums]">
                    {entry.date}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </ScrollBlurArea>
    </div>
  );
}
