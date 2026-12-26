// Whose a sealed account record is (docs/designs/account-history-sync.md, section 4). Every record is sealed under the
// account key and names, inside, the computer it is about; its id is the tag of a label made of that computer or of the
// item it holds. Those say whose it is. The service's `writer` does not: it is the device that made the last write, so
// after the account key changed it is the computer that re-sealed the record, or nobody once that one left the account.

/** What an opened record says of itself: the computer it is about, and the label its id must be the tag of. */
export interface RecordSays {
  machine: string;
  label: string;
}

/**
 * Whether a record that opened under the account key is what it says: it is about a computer of the keyring (`members`),
 * and is held under the id its own words make, so one record can never stand in for another.
 */
export function isRecordAsSaid(id: string, says: RecordSays, tag: (label: string) => string, members: { has(machine: string): boolean }): boolean {
  return says.machine.length > 0 && members.has(says.machine) && id === tag(says.label);
}
