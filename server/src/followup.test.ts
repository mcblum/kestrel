import { describe, expect, it } from 'vitest';
import { readFollowup, scriptedFollowupAsk } from './followup.ts';

describe('the scripted followup writer', () => {
  it('takes the list lines of a reply, verbatim, so the checklist is grounded in it', async () => {
    const reply = 'Release merge order:\n\n1. Merge the schema migration.\n2. Merge the server changes.\n- Merge the desktop update';
    const { text } = await scriptedFollowupAsk().ask({ instruction: '', input: reply, model: '', timeoutMs: 1 });
    expect(readFollowup(text, reply)).toEqual({
      title: 'Release merge order',
      items: ['Merge the schema migration.', 'Merge the server changes.', 'Merge the desktop update'].map((t) => ({ text: t, checked: false })),
    });
  });

  it('finds no checklist in a reply with no list', async () => {
    const { text } = await scriptedFollowupAsk().ask({ instruction: '', input: 'All done.', model: '', timeoutMs: 1 });
    expect(readFollowup(text, 'All done.')).toBeNull();
  });
});
