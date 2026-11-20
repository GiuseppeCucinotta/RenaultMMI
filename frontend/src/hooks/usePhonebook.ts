import { useCallback, useEffect, useRef, useState } from "react";
import { useBluetoothContext } from "@/context/bluetooth";
import { createLatestGate } from "@/lib/phone/latest-gate";
import { phonebookListsForMode } from "@/lib/phone/phonebook-mode";
import {
  fetchContacts,
  fetchRecents,
  getBluetoothEndpoint,
  setContactFavorite,
  syncContacts,
} from "@/services/bluetooth";
import type { CallRecord, Contact, PhonebookSummary } from "@/types/bluetooth";

export interface UsePhonebookResult {
  status: PhonebookSummary["status"];
  error: string | null;
  contacts: Contact[];
  recents: CallRecord[];
  favorites: Contact[];
  toggleFavorite: (key: string) => Promise<void>;
  retry: () => Promise<void>;
}

/**
 * The active phone's contacts and recents. In service mode the lists are
 * refetched whenever `state.phonebook.revision` changes (and once on mount);
 * in mock mode they come from `data/phone.mock.ts` and favourites flip locally.
 */
export function usePhonebook(): UsePhonebookResult {
  const { state, isService, mode } = useBluetoothContext();
  const { revision, status, error } = state.phonebook;
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [recents, setRecents] = useState<CallRecord[]>([]);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const baseUrlRef = useRef<string | null>(null);
  const gateRef = useRef(createLatestGate());

  // An unmount invalidates any in-flight load.
  useEffect(() => {
    const gate = gateRef.current;
    return () => gate.invalidate();
  }, []);

  const load = useCallback(async () => {
    const id = gateRef.current.begin();
    try {
      const baseUrl = baseUrlRef.current ?? (await getBluetoothEndpoint());
      baseUrlRef.current = baseUrl;
      const [loadedContacts, loadedRecents] = await Promise.all([
        fetchContacts(baseUrl),
        fetchRecents(baseUrl),
      ]);
      if (!gateRef.current.isCurrent(id)) return;
      setContacts(loadedContacts.contacts);
      setRecents(loadedRecents.recents);
      setFetchError(null);
    } catch (error) {
      if (!gateRef.current.isCurrent(id)) return;
      setFetchError(error instanceof Error ? error.message : "Could not load the phonebook");
    }
  }, []);

  // Every mode change starts from that mode's lists: demo data in mock mode,
  // empty otherwise (the service load below refills them). A load still in
  // flight from the previous mode is dropped.
  useEffect(() => {
    gateRef.current.invalidate();
    const lists = phonebookListsForMode(mode, Date.now());
    setContacts(lists.contacts);
    setRecents(lists.recents);
    setFetchError(null);
  }, [mode]);

  useEffect(() => {
    if (isService) void load();
  }, [isService, revision, load]);

  const toggleFavorite = useCallback(
    async (key: string) => {
      const current = contacts.find((entry) => entry.key === key);
      if (!current) return;
      const on = !current.favorite;
      if (!isService) {
        setContacts((prev) => prev.map((entry) => (entry.key === key ? { ...entry, favorite: on } : entry)));
        return;
      }
      const baseUrl = baseUrlRef.current ?? (await getBluetoothEndpoint());
      await setContactFavorite(baseUrl, key, on);
      await load();
    },
    [contacts, isService, load],
  );

  const retry = useCallback(async () => {
    if (!isService) return;
    const baseUrl = baseUrlRef.current ?? (await getBluetoothEndpoint());
    await syncContacts(baseUrl);
    await load();
  }, [isService, load]);

  const mockActive = mode === "mock";
  return {
    status: mockActive ? "ready" : fetchError ? "error" : status,
    error: mockActive ? null : (fetchError ?? error),
    contacts,
    recents,
    favorites: contacts.filter((entry) => entry.favorite),
    toggleFavorite,
    retry,
  };
}
