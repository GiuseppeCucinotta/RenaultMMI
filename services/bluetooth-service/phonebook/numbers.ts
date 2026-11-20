/** Pure phone-number helpers: normalisation and tolerant matching. */

/** Keeps a leading "+", digits, "*" and "#"; a leading "00" becomes "+". */
export function normalizeNumber(raw: string): string {
  let s = raw.trim();
  const plus = s.startsWith("+");
  s = s.replace(/[^0-9*#]/g, "");
  if (plus) return `+${s}`;
  if (s.startsWith("00")) return `+${s.slice(2)}`;
  return s;
}

function digitsOf(s: string): string {
  return s.replace(/\D/g, "");
}

/** Equal once normalised, or both carry at least 9 digits and share the last 9. */
export function numbersMatch(a: string, b: string): boolean {
  const na = normalizeNumber(a);
  const nb = normalizeNumber(b);
  if (na === nb) return true;
  if (/[*#]/.test(na) || /[*#]/.test(nb)) return false;
  const da = digitsOf(na);
  const db = digitsOf(nb);
  if (da.length < 9 || db.length < 9) return false;
  return da.slice(-9) === db.slice(-9);
}
