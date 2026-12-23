// The backport ledger (release-lines/ledger.ts): an observation of one attempt never lands on a retry that replaced it
// under the same key (review round 2, finding 6).
import { describe, expect, it } from 'vitest';
import { memorySettings } from '../suggestions/prefs.ts';
import { BackportLedger, type LedgerEntry } from './ledger.ts';

const entry = (sessionId: string): LedgerEntry => ({ key: 'k', projectId: 'p1', line: 'release/1.0', request: { host: 'github', number: 7, title: 'Fix', url: 'https://example.com/pull/7' }, commits: [], mainline: null, state: 'opening', sessionId, branch: 'b', requestUrl: null, requestNumber: null, bump: 'none', askedBy: null, at: 1 });

describe('BackportLedger.update with onlyFor', () => {
  it('changes the entry only while it is still that attempt', async () => {
    const ledger = new BackportLedger(memorySettings());
    await ledger.claim(entry('old'));
    // A retry replaced the attempt while an activity read of the old one was on its way.
    await ledger.release('k');
    await ledger.claim(entry('new'));
    expect(await ledger.update('k', { requestUrl: 'https://example.com/pull/90', requestNumber: 90, requestState: 'closed' }, { sessionId: 'old' })).toBeNull();
    expect(await ledger.get('k')).toMatchObject({ sessionId: 'new', requestUrl: null, requestNumber: null });
    expect(await ledger.update('k', { requestState: 'open' }, { sessionId: 'new' })).toMatchObject({ requestState: 'open' });
  });
});
