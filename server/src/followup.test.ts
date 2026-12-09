import { describe, expect, it } from 'vitest';
import { readFollowup, scriptedFollowupAsk } from './followup.ts';

describe('the scripted followup writer', () => {
  it('takes the list lines of a reply, verbatim, so the checklist is grounded in it', async () => {
    const reply = 'Release merge order:\n\n1. Merge the schema migration.\n2. Merge the server changes.\n- Merge the desktop update';
    const { text } = await scriptedFollowupAsk().ask({ instruction: '', input: reply, model: '', timeoutMs: 1 });
    expect(readFollowup(text, reply)).toEqual({
      title: 'Release merge order', description: 'Release merge order:',
      items: ['Merge the schema migration.', 'Merge the server changes.', 'Merge the desktop update'].map((t) => ({ text: t, checked: false })),
    });
  });

  it('preserves children, grandchildren and a return to the top level', async () => {
    const reply = 'Release:\n- Prepare\n  - Build\n    - Verify\n  - Package\n- Publish';
    const { text } = await scriptedFollowupAsk().ask({ instruction: '', input: reply, model: '', timeoutMs: 1 });
    expect(readFollowup(text, reply)?.items.map(item => [item.text, item.depth ?? 0])).toEqual([
      ['Prepare', 0], ['Build', 1], ['Verify', 2], ['Package', 1], ['Publish', 0],
    ]);
  });

  it('rejects skipped levels and ungrounded substeps', () => {
    const read = (text: string, depth: number) => readFollowup(
      JSON.stringify({ title: 'Release', items: ['Prepare', { text, depth }] }), 'Prepare and build');
    expect(() => read('build', 2)).toThrow(/depth/);
    expect(() => read('publish', 1)).toThrow(/Ungrounded/);
  });

  it('keeps only verbatim supporting context from the reply', () => {
    const reply = 'After CI passes, consult release.yml. Merge the schema. Publish the client.';
    const followup = readFollowup(JSON.stringify({ title: 'Release', description: 'Prepare the release after CI passes.', items: [
      { text: 'Merge the schema.', context: 'After CI passes, consult release.yml.' },
      { text: 'Publish the client.', context: 'Invented condition.' },
    ] }), reply);
    expect(followup?.items).toEqual([
      { text: 'Merge the schema.', checked: false, context: 'After CI passes, consult release.yml.' },
      { text: 'Publish the client.', checked: false },
    ]);
  });

  it('keeps the extracted checklist when its description is missing or invalid', () => {
    const generate = (description?: unknown) => readFollowup(JSON.stringify({ title: 'Release', description, items: ['Ship'] }), 'Ship');
    for (const invalid of [undefined, '  ', null, 42, 'a'.repeat(501)]) {
      expect(generate(invalid)).toEqual({ title: 'Release', items: [{ text: 'Ship', checked: false }] });
    }
    expect(generate('a'.repeat(500))?.description).toHaveLength(500);
  });

  it('finds no checklist in a reply with no list', async () => {
    const { text } = await scriptedFollowupAsk().ask({ instruction: '', input: 'All done.', model: '', timeoutMs: 1 });
    expect(readFollowup(text, 'All done.')).toBeNull();
  });
});
