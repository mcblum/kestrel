import { describe, expect, it } from 'vitest';
import { HERE, LEAD_GONE_NOTE, leadChoices, leadOf, mayLead } from './bearings-lead.ts';

const computers = [{ id: 'mac', name: 'Laptop' }, { id: 'mini', name: 'Mac mini' }];
const facts = (me: string | null, list: typeof computers | null = computers) => ({ me, computers: list, nameOf: (id: string) => (id === 'old' ? 'Old Mac' : null) });

describe('Bearings’ lead', () => {
  it('with no account, this computer reads and nothing is said', () => {
    expect(leadOf('mini', facts(null))).toEqual({ here: true, claim: false, lead: null, note: null });
  });

  it('with none recorded, this computer claims it', () => {
    expect(leadOf(null, facts('mac'))).toMatchObject({ here: true, claim: true, lead: { id: 'mac', name: 'Laptop' } });
  });

  it('another computer reads: this one asks nothing and names it', () => {
    expect(leadOf('mini', facts('mac'))).toEqual({ here: false, claim: false, lead: { id: 'mini', name: 'Mac mini' }, note: 'Mac mini creates the bearings.' });
    expect(leadOf('mac', facts('mac'))).toMatchObject({ here: true, claim: false, note: null });
  });

  it('a lead no longer in the account leaves Bearings with none; offline, the lead stays where it was', () => {
    expect(leadOf('gone', facts('mac'))).toEqual({ here: false, claim: false, lead: null, note: LEAD_GONE_NOTE });
    expect(leadOf('old', facts('mac', null))).toMatchObject({ here: false, lead: { id: 'old', name: 'Old Mac' } });
  });

  it('lists this computer first, then the account’s others; one that cannot create them says why and cannot be picked', () => {
    const choices = leadChoices({ ...facts('mac'), hereName: 'Laptop', cannot: (id) => (id === 'mini' ? 'it has neither Claude nor OpenCode ready.' : null) }, null);
    expect(choices).toEqual([{ id: 'mac', name: 'Laptop', here: true }, { id: 'mini', name: 'Mac mini', here: false, cannot: 'it has neither Claude nor OpenCode ready.' }]);
    expect(mayLead('mac', choices)).toBe(true);
    expect(mayLead('mini', choices)).toBe(false);
    expect(mayLead('phone', choices)).toBe(false);
  });

  it('with no account, this computer is the one choice', () => {
    expect(leadChoices({ ...facts(null, null), hereName: 'Laptop' }, null)).toEqual([{ id: HERE, name: 'Laptop', here: true }]);
  });
});
