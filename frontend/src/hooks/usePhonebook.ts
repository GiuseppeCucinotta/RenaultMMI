import { useCallback, useEffect, useRef, useState } from "react";
import { useBluetoothContext } from "@/context/bluetooth";
import { MOCK_CONTACTS, mockRecents } from "@/data/phone.mock";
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
  const baseUrlRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    const baseUrl = baseUrlRef.current ?? (await getBluetoothEndpoint());
    baseUrlRef.current = baseUrl;
    try {
      const [loadedContacts, loadedRecents] = await Promise.all([
        fetchContacts(baseUrl),
        fetchRecents(baseUrl),
      ]);
      setContacts(loadedContacts.contacts);
      setRecents(loadedRecents.recents);
    } catch {
      // keep what we have; the summary status carries the user-facing error
    }
  }, []);

  useEffect(() => {
    if (mode === "mock") {
      setContacts(MOCK_CONTACTS);
      setRecents(mockRecents(Date.now()));
    }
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
    status: mockActive ? "ready" : status,
    error: mockActive ? null : error,
    contacts,
    recents,
    favorites: contacts.filter((entry) => entry.favorite),
    toggleFavorite,
    retry,
  };
}
