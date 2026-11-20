/** Pure vCard 2.1 / 3.0 and call-history (X-IRMC-CALL-DATETIME) parsing. */
import { normalizeNumber } from "./numbers.js";

export type NumberLabel = "mobile" | "home" | "work" | "other";

export interface ParsedContact {
  uid: string | null;
  name: string;
  numbers: { number: string; label: NumberLabel }[];
}

export interface ParsedCallRecord {
  direction: "in" | "out" | "missed";
  number: string;
  name: string | null;
  at: number;
}

interface Prop {
  name: string;
  params: string[]; // upper-cased "KEY=VALUE" or bare tokens
  value: string; // decoded, still escaped for non-QP text
  qp: boolean;
}

function decodeQuotedPrintable(s: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const hex = s.slice(i + 1, i + 3);
    if (s[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(s[i] ?? "", "utf8"));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

function unescapeText(s: string): string {
  return s.replace(/\\([nN,;\\])/g, (_m, c: string) => (c === "n" || c === "N" ? "\n" : c));
}

function unfold(text: string): string[] {
  const raw = text.split(/\r\n|\n|\r/);
  const out: string[] = [];
  for (const line of raw) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else {
      out.push(line);
    }
  }
  // Quoted-printable soft breaks: a trailing "=" joins the next line.
  const merged: string[] = [];
  for (let i = 0; i < out.length; i++) {
    let line = out[i] ?? "";
    if (/QUOTED-PRINTABLE/i.test(line.split(":")[0] ?? "")) {
      while (line.endsWith("=") && i + 1 < out.length) {
        line = line.slice(0, -1) + (out[++i] ?? "");
      }
    }
    merged.push(line);
  }
  return merged;
}

function parseProp(line: string): Prop | null {
  const colon = line.indexOf(":");
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  const parts = head.split(";");
  const rawName = (parts[0] ?? "").toUpperCase();
  const name = rawName.includes(".") ? rawName.slice(rawName.lastIndexOf(".") + 1) : rawName;
  const params = parts.slice(1).map((p) => p.trim().toUpperCase()).filter(Boolean);
  const qp = params.some((p) => p === "ENCODING=QUOTED-PRINTABLE" || p === "QUOTED-PRINTABLE");
  let value = line.slice(colon + 1);
  if (qp) value = decodeQuotedPrintable(value);
  return { name, params, value, qp };
}

function records(text: string): Prop[][] {
  const result: Prop[][] = [];
  let current: Prop[] | null = null;
  for (const line of unfold(text)) {
    const upper = line.trim().toUpperCase();
    if (upper === "BEGIN:VCARD") {
      current = [];
    } else if (upper === "END:VCARD") {
      if (current) result.push(current);
      current = null;
    } else if (current) {
      const p = parseProp(line);
      if (p) current.push(p);
    }
  }
  return result;
}

function labelOf(params: string[]): NumberLabel {
  const tokens = params.flatMap((p) => {
    const eq = p.indexOf("=");
    const v = eq >= 0 && p.slice(0, eq) === "TYPE" ? p.slice(eq + 1) : eq >= 0 ? "" : p;
    return v.split(",");
  });
  if (tokens.includes("CELL")) return "mobile";
  if (tokens.includes("HOME")) return "home";
  if (tokens.includes("WORK")) return "work";
  return "other";
}

function displayName(props: Prop[]): string {
  const fn = props.find((p) => p.name === "FN");
  const fnValue = fn ? (fn.qp ? fn.value : unescapeText(fn.value)).trim() : "";
  if (fnValue) return fnValue;
  const n = props.find((p) => p.name === "N");
  if (n) {
    const [family, given] = n.value.split(";").map((x) => (n.qp ? x : unescapeText(x)).trim());
    const joined = [given, family].filter(Boolean).join(" ");
    if (joined) return joined;
  }
  const org = props.find((p) => p.name === "ORG");
  if (org) {
    const o = org.value.split(";").map((x) => (org.qp ? x : unescapeText(x)).trim()).filter(Boolean).join(" ");
    if (o) return o;
  }
  return "";
}

function numbersOf(props: Prop[]): { number: string; label: NumberLabel }[] {
  return props
    .filter((p) => p.name === "TEL" && p.value.trim() !== "")
    .map((p) => ({ number: p.value.trim(), label: labelOf(p.params) }));
}

export function parseVCards(text: string): ParsedContact[] {
  const contacts: ParsedContact[] = [];
  for (const props of records(text)) {
    const numbers = numbersOf(props);
    let name = displayName(props);
    if (!name) name = numbers[0]?.number ?? "";
    if (!name && numbers.length === 0) continue;
    const uid = props.find((p) => p.name === "UID")?.value.trim() || null;
    contacts.push({ uid, name, numbers });
  }
  return contacts;
}

function parseDateTime(value: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/i.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const at = m[7] ? Date.UTC(y, mo - 1, d, h, mi, s) : new Date(y, mo - 1, d, h, mi, s).getTime();
  return Number.isNaN(at) ? null : at;
}

export function parseCallHistory(text: string): ParsedCallRecord[] {
  const out: ParsedCallRecord[] = [];
  for (const props of records(text)) {
    const stamp = props.find((p) => p.name === "X-IRMC-CALL-DATETIME");
    if (!stamp) continue;
    const at = parseDateTime(stamp.value);
    if (at === null) continue;
    const direction = stamp.params.includes("MISSED")
      ? "missed"
      : stamp.params.includes("DIALED")
        ? "out"
        : stamp.params.includes("RECEIVED")
          ? "in"
          : null;
    if (!direction) continue;
    const number = numbersOf(props)[0]?.number ?? "";
    out.push({ direction, number, name: displayName(props) || null, at });
  }
  return out;
}

export function contactKey(c: ParsedContact): string {
  if (c.uid) return c.uid;
  return `${c.name.toLowerCase()}|${normalizeNumber(c.numbers[0]?.number ?? "")}`;
}
