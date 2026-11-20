import { MOCK_CONTACTS, mockRecents } from "@/data/phone.mock";
import type { BluetoothMode, CallRecord, Contact } from "@/types/bluetooth";

export interface PhonebookLists {
  contacts: Contact[];
  recents: CallRecord[];
}

/**
 * The lists `usePhonebook` starts from in a mode: the demo phonebook in mock
 * mode, nothing otherwise. Leaving mock mode must clear the demo contacts —
 * in the car they would read as the driver's own; the service refetches the
 * real ones on its own.
 */
export function phonebookListsForMode(mode: BluetoothMode, now: number): PhonebookLists {
  if (mode === "mock") return { contacts: MOCK_CONTACTS, recents: mockRecents(now) };
  return { contacts: [], recents: [] };
}
