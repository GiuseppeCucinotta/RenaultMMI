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

export interface ContactSection {
  /** "A"…"Z", or "#" for names that do not start with a letter. */
  letter: string;
  contacts: Contact[];
}

/** A–Z sections for the contacts list, accent-insensitive; "#" comes last. */
export function contactSections(contacts: Contact[]): ContactSection[] {
  const keyed = contacts.map((contact) => {
    const folded = fold(contact.name.trim());
    const first = folded.charAt(0).toUpperCase();
    return { contact, folded, letter: /^\p{L}$/u.test(first) ? first : "#" };
  });
  keyed.sort((a, b) => {
    if (a.letter === "#" && b.letter !== "#") return 1;
    if (b.letter === "#" && a.letter !== "#") return -1;
    return a.folded.localeCompare(b.folded);
  });
  const sections: ContactSection[] = [];
  for (const entry of keyed) {
    const last = sections[sections.length - 1];
    if (last && last.letter === entry.letter) last.contacts.push(entry.contact);
    else sections.push({ letter: entry.letter, contacts: [entry.contact] });
  }
  return sections;
}
