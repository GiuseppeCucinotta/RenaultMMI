import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { IDLE_BLUETOOTH_STATE } from "../src/data/bluetooth.mock";
import { MOCK_CONTACTS } from "../src/data/phone.mock";
import { callInUse, inCallFocus } from "../src/lib/phone/pill";
import { contactSections } from "../src/lib/phone/search";
import type { BluetoothCall, BluetoothCalls, Contact } from "../src/types/bluetooth";

const person = (key: string, name: string): Contact => ({
  key,
  name,
  initials: "",
  favorite: false,
  numbers: [{ number: "+39 333 000 0000", label: "mobile" }],
});

describe("contactSections", () => {
  it("groups by the folded first letter, in alphabetical order", () => {
    const sections = contactSections([
      person("1", "Bruno"),
      person("2", "Àngela"),
      person("3", "anna"),
      person("4", "Carla"),
    ]);
    assert.deepEqual(
      sections.map((section) => [section.letter, section.contacts.map((entry) => entry.name)]),
      [
        ["A", ["Àngela", "anna"]],
        ["B", ["Bruno"]],
        ["C", ["Carla"]],
      ],
    );
  });

  it("puts names that do not start with a letter under # at the end", () => {
    const sections = contactSections([person("1", "+39 333"), person("2", "Zoe"), person("3", "112")]);
    assert.deepEqual(
      sections.map((section) => section.letter),
      ["Z", "#"],
    );
    assert.equal(sections[1]!.contacts.length, 2);
  });

  it("covers the whole mock phonebook without losing a contact", () => {
    const sections = contactSections(MOCK_CONTACTS);
    const total = sections.reduce((sum, section) => sum + section.contacts.length, 0);
    assert.equal(total, MOCK_CONTACTS.length);
  });

  it("returns no sections for no contacts", () => {
    assert.deepEqual(contactSections([]), []);
  });
});

const base: BluetoothCalls = { ...IDLE_BLUETOOTH_STATE.calls, supported: true };
const call = (state: BluetoothCall["state"], id: string): BluetoothCall => ({
  id,
  number: "+39 333 000 0000",
  contactName: null,
  state,
  multiparty: false,
  startedAt: null,
  actions: [],
});
const withCalls = (activeCallId: string | null, ...list: BluetoothCall[]): BluetoothCalls => ({
  ...base,
  activeCallId,
  calls: list,
});

describe("inCallFocus", () => {
  it("is null without calls", () => {
    assert.equal(inCallFocus(base, null), null);
  });

  it("follows the call the driver selected while it exists", () => {
    const calls = withCalls("a", call("active", "a"), call("held", "h"));
    assert.equal(inCallFocus(calls, "h")?.id, "h");
  });

  it("falls back when the selected call has gone", () => {
    const calls = withCalls("a", call("active", "a"));
    assert.equal(inCallFocus(calls, "gone")?.id, "a");
  });

  it("shows a ringing second call first, so its answer buttons are in reach", () => {
    const calls = withCalls("a", call("active", "a"), call("waiting", "w"));
    assert.equal(inCallFocus(calls, null)?.id, "w");
  });

  it("otherwise shows the call in use rather than the held one", () => {
    const calls = withCalls("a", call("held", "h"), call("active", "a"));
    assert.equal(inCallFocus(calls, null)?.id, "a");
  });
});

describe("callInUse", () => {
  it("binds End and Mute to the active call while a second call is waiting", () => {
    const calls = withCalls("a", call("active", "a"), call("waiting", "w"));
    assert.equal(callInUse(calls)?.id, "a");
    // The centre still focuses the ringing call; the two are deliberately different.
    assert.equal(inCallFocus(calls, null)?.id, "w");
  });

  it("is the active call, not the held one, with two calls up", () => {
    const calls = withCalls("a", call("held", "h"), call("active", "a"));
    assert.equal(callInUse(calls)?.id, "a");
  });

  it("is null without calls", () => {
    assert.equal(callInUse(base), null);
  });
});
