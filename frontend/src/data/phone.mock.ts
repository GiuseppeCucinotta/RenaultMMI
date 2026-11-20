import type { CallRecord, Contact } from "@/types/bluetooth";

const contact = (
  key: string,
  name: string,
  numbers: Contact["numbers"],
  favorite = false,
): Contact => ({
  key,
  name,
  initials: name
    .split(/\s+/)
    .map((word) => word[0])
    .slice(0, 2)
    .join("")
    .toUpperCase(),
  favorite,
  numbers,
});

/** Browser-mode sample phonebook (Italian-style names; fake numbers). */
export const MOCK_CONTACTS: Contact[] = [
  contact("mock-1", "Alessia Bianchi", [{ number: "+39 345 555 0101", label: "mobile" }], true),
  contact("mock-2", "Bruno Esposito", [{ number: "+39 347 555 0102", label: "mobile" }]),
  contact("mock-3", "Chiara Romano", [{ number: "+39 333 555 0103", label: "mobile" }], true),
  contact("mock-4", "Davide Greco", [{ number: "+39 06 555 0104", label: "work" }]),
  contact("mock-5", "Elena Marino", [{ number: "+39 348 555 0105", label: "mobile" }]),
  contact("mock-6", "Federico Conti", [{ number: "+39 349 555 0106", label: "mobile" }]),
  contact("mock-7", "Giulia Ferrari", [{ number: "+39 320 555 0107", label: "mobile" }], true),
  contact("mock-8", "Luca De Luca", [{ number: "+39 02 555 0108", label: "home" }]),
  contact("mock-9", "Mamma", [{ number: "+39 081 555 0109", label: "home" }]),
  contact("mock-10", "Nicolò Rossi", [
    { number: "+39 333 123 4567", label: "mobile" },
    { number: "+39 011 555 0110", label: "work" },
  ]),
  contact("mock-11", "Paola Colombo", [{ number: "+39 338 555 0111", label: "mobile" }]),
  contact("mock-12", "Stefano Ricci", [{ number: "+39 339 555 0112", label: "mobile" }]),
];

/** Recents relative to `now`, so "today" and "yesterday" stay true whenever the page loads. */
export function mockRecents(now: number): CallRecord[] {
  const ago = (minutes: number) => now - minutes * 60_000;
  const byKey = (key: string) => MOCK_CONTACTS.find((entry) => entry.key === key)!;
  const record = (
    direction: CallRecord["direction"],
    key: string | null,
    minutes: number,
    number = "+39 340 555 0199",
  ): CallRecord => {
    const found = key ? byKey(key) : null;
    return {
      direction,
      number: found?.numbers[0]?.number ?? number,
      contactKey: found?.key ?? null,
      name: found?.name ?? null,
      at: ago(minutes),
    };
  };
  return [
    record("missed", "mock-10", 12),
    record("in", "mock-1", 95),
    record("out", "mock-9", 240),
    record("out", null, 420, "+39 051 555 0188"),
    record("missed", "mock-7", 60 * 26),
    record("in", "mock-3", 60 * 30),
    record("out", "mock-4", 60 * 24 * 3),
    record("in", "mock-12", 60 * 24 * 6),
  ];
}
