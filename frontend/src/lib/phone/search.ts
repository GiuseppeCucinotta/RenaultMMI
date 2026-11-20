import type { Contact } from "@/types/bluetooth";

/** Lower-case and strip diacritics so "Nicolò" and "nico" compare equal. */
function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function digitsOf(text: string): string {
  return text.replace(/\D/g, "");
}

/**
 * Accent/case-insensitive word-prefix match on the name, digit substring match
 * on the numbers. An empty query returns every contact.
 */
export function searchContacts(contacts: Contact[], query: string): Contact[] {
  const trimmed = query.trim();
  if (!trimmed) return contacts;
  const needle = fold(trimmed);
  const queryDigits = digitsOf(trimmed);
  return contacts.filter((contact) => {
    const words = fold(contact.name).split(/\s+/);
    if (words.some((word) => word.startsWith(needle))) return true;
    // A multi-word query matches as a prefix of the whole name too ("nicolo ro").
    if (fold(contact.name).startsWith(needle)) return true;
    return (
      queryDigits.length > 0 &&
      contact.numbers.some((entry) => digitsOf(entry.number).includes(queryDigits))
    );
  });
}

/** The single contact whose number contains `digits` (needs at least 3), else null. */
export function uniqueNumberMatch(contacts: Contact[], digits: string): Contact | null {
  const wanted = digitsOf(digits);
  if (wanted.length < 3) return null;
  const matches = contacts.filter((contact) =>
    contact.numbers.some((entry) => digitsOf(entry.number).includes(wanted)),
  );
  return matches.length === 1 ? matches[0]! : null;
}
