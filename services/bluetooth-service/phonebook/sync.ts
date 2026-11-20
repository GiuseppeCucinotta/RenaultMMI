import type { PhonebookVersion } from "./port.js";

/**
 * Whether the contacts must be downloaded. Only a cache whose folder version
 * equals the phone's current one may be reused; a phone without counters (or a
 * missing cache) always pulls, because a count alone misses same-size edits.
 */
export function shouldPullContacts(
  cached: PhonebookVersion | null,
  remote: PhonebookVersion | null,
  hasCache: boolean,
): boolean {
  if (!hasCache || !cached || !remote) return true;
  return cached.databaseId !== remote.databaseId || cached.primaryCounter !== remote.primaryCounter;
}
