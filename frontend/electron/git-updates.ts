import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GitApplyResult, GitCommitInfo, GitUpdateStatus } from "../src/types/system-api";

const execFileAsync = promisify(execFile);

const GIT_QUICK_TIMEOUT_MS = 5_000;
const GIT_NETWORK_TIMEOUT_MS = 20_000;

/** Format string passed to `git log --format=...` and parsed by {@link parseGitLogCommits}. */
export const GIT_LOG_FORMAT = "%h%x1f%s%x1f%cI";

/**
 * Parses `git log --format=%h%x1f%s%x1f%cI` output into structured commit summaries.
 */
export function parseGitLogCommits(stdout: string): GitCommitInfo[] {
  const commits: GitCommitInfo[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const parts = line.includes("\x1f") ? line.split("\x1f") : line.split("|");
    if (parts.length < 2) continue;

    const hash = parts[0].trim();
    const date = parts.length >= 3 ? parts[parts.length - 1].trim() : "";
    const subject =
      parts.length >= 3
        ? parts.slice(1, parts.length - 1).join(line.includes("\x1f") ? "\x1f" : "|").trim()
        : parts[1].trim();

    if (!hash || !subject) continue;
    commits.push({ hash, subject, date });
  }

  return commits;
}

/**
 * Returns true if `git status --porcelain` reports any modified, staged, or untracked entries.
 */
export function parseGitStatusDirty(stdout: string): boolean {
  return stdout.split(/\r?\n/).some((line) => line.trim().length > 0);
}

function formatGitError(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const stderr = "stderr" in error ? String((error as { stderr?: unknown }).stderr ?? "").trim() : "";
    if (stderr) return stderr;
    if ("message" in error && typeof (error as { message?: unknown }).message === "string") {
      return (error as { message: string }).message;
    }
  }
  return String(error);
}

async function runGit(repoRoot: string, args: string[], timeout = GIT_QUICK_TIMEOUT_MS): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd: repoRoot,
    timeout,
    encoding: "utf8",
  });
  return stdout;
}

export async function getGitInfo(
  repoRoot: string,
): Promise<{ branch: string | null; commit: string | null }> {
  let branch: string | null = null;
  let commit: string | null = null;

  try {
    const rawBranch = (await runGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    branch = rawBranch || null;
  } catch {
    branch = null;
  }

  try {
    const rawCommit = (await runGit(repoRoot, ["rev-parse", "--short", "HEAD"])).trim();
    commit = rawCommit || null;
  } catch {
    commit = null;
  }

  return { branch, commit };
}

export async function checkGitUpdates(repoRoot: string): Promise<GitUpdateStatus> {
  const checkedAt = Date.now();
  const { branch, commit: currentCommit } = await getGitInfo(repoRoot);

  if (!currentCommit) {
    return {
      available: false,
      branch,
      currentCommit: null,
      remoteCommit: null,
      behindCount: 0,
      dirty: false,
      commits: [],
      checkedAt,
      error: "Git repository unavailable",
    };
  }

  let dirty = false;
  try {
    dirty = parseGitStatusDirty(await runGit(repoRoot, ["status", "--porcelain"]));
  } catch {
    dirty = false;
  }

  try {
    await runGit(repoRoot, ["fetch", "--quiet"], GIT_NETWORK_TIMEOUT_MS);
  } catch (error) {
    return {
      available: false,
      branch,
      currentCommit,
      remoteCommit: null,
      behindCount: 0,
      dirty,
      commits: [],
      checkedAt,
      error: formatGitError(error),
    };
  }

  let remoteCommit: string | null = null;
  try {
    const rawRemote = (await runGit(repoRoot, ["rev-parse", "--short", "@{u}"])).trim();
    remoteCommit = rawRemote || null;
  } catch (error) {
    return {
      available: false,
      branch,
      currentCommit,
      remoteCommit: null,
      behindCount: 0,
      dirty,
      commits: [],
      checkedAt,
      error: formatGitError(error),
    };
  }

  let behindCount = 0;
  try {
    const rawCount = (await runGit(repoRoot, ["rev-list", "--count", "HEAD..@{u}"])).trim();
    const parsed = Number.parseInt(rawCount, 10);
    behindCount = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch (error) {
    return {
      available: false,
      branch,
      currentCommit,
      remoteCommit,
      behindCount: 0,
      dirty,
      commits: [],
      checkedAt,
      error: formatGitError(error),
    };
  }

  let commits: GitCommitInfo[] = [];
  if (behindCount > 0) {
    try {
      const logOut = await runGit(repoRoot, [
        "log",
        "HEAD..@{u}",
        "--max-count=20",
        `--format=${GIT_LOG_FORMAT}`,
      ]);
      commits = parseGitLogCommits(logOut);
    } catch {
      commits = [];
    }
  }

  return {
    available: behindCount > 0,
    branch,
    currentCommit,
    remoteCommit,
    behindCount,
    dirty,
    commits,
    checkedAt,
  };
}

export async function applyGitUpdate(repoRoot: string): Promise<GitApplyResult> {
  const { commit: previousCommit } = await getGitInfo(repoRoot);
  if (!previousCommit) {
    return {
      ok: false,
      updated: false,
      message: "Git repository unavailable",
      previousCommit: null,
      currentCommit: null,
      needsRestart: false,
    };
  }

  try {
    const dirty = parseGitStatusDirty(await runGit(repoRoot, ["status", "--porcelain"]));
    if (dirty) {
      return {
        ok: false,
        updated: false,
        message: "Working tree has uncommitted changes; update aborted",
        previousCommit,
        currentCommit: previousCommit,
        needsRestart: false,
      };
    }
  } catch (error) {
    return {
      ok: false,
      updated: false,
      message: formatGitError(error),
      previousCommit,
      currentCommit: previousCommit,
      needsRestart: false,
    };
  }

  try {
    await runGit(repoRoot, ["pull", "--ff-only"], GIT_NETWORK_TIMEOUT_MS);
  } catch (error) {
    const { commit: afterErrorCommit } = await getGitInfo(repoRoot);
    return {
      ok: false,
      updated: false,
      message: formatGitError(error),
      previousCommit,
      currentCommit: afterErrorCommit ?? previousCommit,
      needsRestart: false,
    };
  }

  const { commit: currentCommit } = await getGitInfo(repoRoot);
  const updated = Boolean(currentCommit && currentCommit !== previousCommit);

  return {
    ok: true,
    updated,
    message: updated
      ? `Updated from ${previousCommit} to ${currentCommit}`
      : "Already up to date",
    previousCommit,
    currentCommit: currentCommit ?? previousCommit,
    needsRestart: updated,
  };
}
