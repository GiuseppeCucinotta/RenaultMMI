import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeNumber, numbersMatch } from "../bluetooth-service/phonebook/numbers.js";
import { contactKey, parseCallHistory, parseVCards } from "../bluetooth-service/phonebook/vcard.js";

describe("numbers", () => {
  it("normalizes national and international forms", () => {
    assert.equal(normalizeNumber("+39 333 123-4567"), "+393331234567");
    assert.equal(normalizeNumber("0039 333 1234567"), "+393331234567");
  });
  it("matches national vs international on the last 9 digits", () => {
    assert.equal(numbersMatch("3331234567", "+393331234567"), true);
  });
  it("short codes only match exactly", () => {
    assert.equal(numbersMatch("3331234567", "3331234568"), false);
    assert.equal(numbersMatch("112", "+39112"), false);
    assert.equal(numbersMatch("*21#", "*21#"), true);
  });
});

describe("vcard", () => {
  it("parses a 3.0 card with folded lines and two numbers", () => {
    const text = [
      "BEGIN:VCARD", "VERSION:3.0", "UID:abc-1", "FN:Mario",
      "  Rossi", "TEL;TYPE=CELL:+39 333 111", "TEL;TYPE=WORK,VOICE:06 1234", "END:VCARD", "",
    ].join("\r\n");
    const [c] = parseVCards(text);
    assert.equal(c?.name, "Mario Rossi");
    assert.equal(c?.uid, "abc-1");
    assert.deepEqual(c?.numbers.map((n) => n.label), ["mobile", "work"]);
  });
  it("removes exactly one character on a mid-word fold", () => {
    const [c] = parseVCards("BEGIN:VCARD\r\nFN:Mar\r\n io Rossi\r\nEND:VCARD\r\n");
    assert.equal(c?.name, "Mario Rossi");
  });
  it("parses a 2.1 quoted-printable card with a soft break and accents", () => {
    const text =
      "BEGIN:VCARD\r\nVERSION:2.1\r\nFN;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:Nicol=C3=B2 =\r\nRossi\r\nTEL;CELL:333\r\nEND:VCARD\r\n";
    const [c] = parseVCards(text);
    assert.equal(c?.name, "Nicolò Rossi");
    assert.equal(c?.numbers[0]?.label, "mobile");
  });
  it("builds the name from N, then ORG, then the number, and drops empty cards", () => {
    const text = [
      "BEGIN:VCARD", "N:Rossi;Luca;;;", "TEL;HOME:1", "END:VCARD",
      "BEGIN:VCARD", "ORG:Acme;Sales", "END:VCARD",
      "BEGIN:VCARD", "TEL:0612", "END:VCARD",
      "BEGIN:VCARD", "NOTE:nothing", "END:VCARD",
    ].join("\n");
    const cs = parseVCards(text);
    assert.deepEqual(cs.map((c) => c.name), ["Luca Rossi", "Acme Sales", "0612"]);
    assert.equal(cs[0]?.numbers[0]?.label, "home");
  });
  it("contactKey prefers UID", () => {
    assert.equal(contactKey({ uid: "u1", name: "A", numbers: [] }), "u1");
    assert.equal(contactKey({ uid: null, name: "Ann", numbers: [{ number: "0039 1", label: "other" }] }), "ann|+391");
    assert.equal(contactKey({ uid: null, name: "Ann", numbers: [] }), "ann|");
  });
  it("parses call history directions and timestamps", () => {
    const text = [
      "BEGIN:VCARD", "FN:Anna", "TEL:111", "X-IRMC-CALL-DATETIME;MISSED:20261120T104200", "END:VCARD",
      "BEGIN:VCARD", "TEL:222", "X-IRMC-CALL-DATETIME;RECEIVED:20261120T104200Z", "END:VCARD",
      "BEGIN:VCARD", "TEL:333", "X-IRMC-CALL-DATETIME;DIALED:20261120T104200", "END:VCARD",
      "BEGIN:VCARD", "TEL:444", "X-IRMC-CALL-DATETIME;DIALED:garbage", "END:VCARD",
      "BEGIN:VCARD", "TEL:555", "X-IRMC-CALL-DATETIME:20261120T104200", "END:VCARD",
    ].join("\r\n");
    const r = parseCallHistory(text);
    assert.equal(r.length, 3);
    assert.deepEqual(r.map((x) => x.direction), ["missed", "in", "out"]);
    assert.equal(r[0]?.at, new Date(2026, 10, 20, 10, 42, 0).getTime());
    assert.equal(r[1]?.at, Date.UTC(2026, 10, 20, 10, 42, 0));
    assert.equal(r[0]?.name, "Anna");
    assert.equal(r[1]?.name, null);
    assert.equal(r[1]?.number, "222");
  });
});
