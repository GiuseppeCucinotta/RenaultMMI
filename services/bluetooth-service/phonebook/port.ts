/** The seam to the phone's phonebook. The only real implementation (PBAP over obexd) lives in `pbap.ts`. */
export interface PhonebookVersion {
  databaseId: string;
  primaryCounter: string;
}

export interface PhonebookPort {
  /** `null` = the phone exposes no PBAP 1.2 folder counters. */
  pullVersion(address: string): Promise<PhonebookVersion | null>;
  /** Raw vCard text of the whole phonebook. */
  pullContacts(address: string): Promise<string>;
  /** Raw vCard text of the combined call history. */
  pullCallHistory(address: string): Promise<string>;
}
