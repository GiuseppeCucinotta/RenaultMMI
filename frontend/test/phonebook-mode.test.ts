import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MOCK_CONTACTS } from "../src/data/phone.mock";
import { phonebookListsForMode } from "../src/lib/phone/phonebook-mode";

describe("phonebookListsForMode", () => {
  it("fills the demo phonebook in mock mode", () => {
    const lists = phonebookListsForMode("mock", 0);
    assert.equal(lists.contacts, MOCK_CONTACTS);
    assert.ok(lists.recents.length > 0);
  });

  it("clears the lists when leaving mock mode, so demo contacts never show in the car", () => {
    for (const mode of ["service", "loading"] as const) {
      assert.deepEqual(phonebookListsForMode(mode, 0), { contacts: [], recents: [] });
    }
  });
});
