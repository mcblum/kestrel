// Which computer reads Bearings for the whole account (docs/designs/bearings.md, section 4: one lead does all of
// Bearings' asking; the page and Settings name it). Pure.
//
// - No account: this computer is the lead, and nothing is said.
// - No lead yet (Bearings switched on before the lead was kept, or never switched on): the computer whose service finds
//   Bearings on claims it. Switching on claims it too (`setOn`).
// - Another computer of the account: this one asks nothing, and the status names that computer.
// - A lead no longer in the account: nobody reads until the user picks a computer; the status says so.

export interface LeadComputer {
  id: string;
  name: string;
}

export interface LeadFacts {
  /** This computer's id in the account, or null with no account. */
  me: string | null;
  /** The account's computers (desktops and worker nodes) in the keyring, this one included; null while not known. */
  computers: readonly LeadComputer[] | null;
  /** A name for a computer the list does not have (the replica's machine cards), or null. */
  nameOf(id: string): string | null;
  /** This computer's name, as the account shows it. */
  hereName?: string;
  /**
   * Why another computer cannot create the bearings (it has neither Claude nor OpenCode, by the offers it published), or
   * null when it can; undefined when it published nothing yet, which is not held against it.
   */
  cannot?(id: string): string | null | undefined;
}

/** One computer in Settings → Bearings' Computer menu. */
export interface LeadChoice {
  id: string;
  name: string;
  here: boolean;
  /** Why it cannot create the bearings; absent when it can. */
  cannot?: string;
}

/** The id the menu gives this computer when there is no account. */
export const HERE = 'here';

/**
 * Every computer that could create the bearings, this one first; one that cannot is listed with why (Matt,
 * 2026-12-06: "Just literally render all of the available things that are compatible"). `hereCannot`: why this
 * computer cannot (its reader), or null.
 */
export function leadChoices(facts: LeadFacts, hereCannot: string | null): LeadChoice[] {
  const here: LeadChoice = { id: facts.me ?? HERE, name: facts.hereName ?? 'This computer', here: true, ...(hereCannot ? { cannot: hereCannot } : {}) };
  const others = (facts.computers ?? []).filter((c) => c.id !== facts.me).map((c): LeadChoice => {
    const cannot = facts.cannot?.(c.id);
    return { id: c.id, name: c.name, here: false, ...(cannot ? { cannot } : {}) };
  });
  return [here, ...others.sort((a, b) => a.name.localeCompare(b.name))];
}

export interface LeadCheck {
  /** This computer asks. */
  here: boolean;
  /** This computer should record itself as the lead (none is recorded yet). */
  claim: boolean;
  /** The lead as the page names it, or null when there is none or no account. */
  lead: LeadComputer | null;
  /** One grey line for the page and Settings, or null when this computer reads and nothing need be said. */
  note: string | null;
}

export const LEAD_GONE_NOTE = 'The computer that created the bearings is no longer in the account. Choose another in Bearings’ settings.';

export function leadOf(lead: string | null, facts: LeadFacts): LeadCheck {
  if (facts.me === null) return { here: true, claim: false, lead: null, note: null };
  const named = (id: string): LeadComputer => ({ id, name: facts.computers?.find((c) => c.id === id)?.name ?? facts.nameOf(id) ?? 'another computer' });
  if (lead === null) return { here: true, claim: true, lead: named(facts.me), note: null };
  if (lead === facts.me) return { here: true, claim: false, lead: named(lead), note: null };
  // While the account's computers are not known (offline), the lead stays where it is.
  if (facts.computers !== null && facts.computers.length > 0 && !facts.computers.some((c) => c.id === lead)) return { here: false, claim: false, lead: null, note: LEAD_GONE_NOTE };
  const other = named(lead);
  return { here: false, claim: false, lead: other, note: `${other.name} creates the bearings.` };
}

/** Whether `id` may be chosen: one of the choices that can create the bearings. */
export const mayLead = (id: string, choices: readonly LeadChoice[]): boolean => choices.some((c) => c.id === id && !c.cannot);
