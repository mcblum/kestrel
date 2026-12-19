// What of a project's instructions and files goes in its record, how another computer reads it back, and which
// computer's instructions a session runs with (issue 92).
import { describe, expect, it } from 'vitest';
import { asMaterialRecord, laterInstructions, materialRecordOf, RECORD_FILES_MAX, type MaterialThere } from '@kestrel/agent-contract/shared/project-material-record';
import type { ProjectFile } from '@kestrel/agent-contract/shared/project-files';

const TOKEN = 'ghp_' + 'Q7m2Lx9Vb4Nc8Rt1Zw6Yk3Pd5Hs0Jf2Ga7Ue';
const file = (id: string, name = `${id}.md`): ProjectFile => ({ id, name, size: 10, mediaType: 'text/markdown', addedAt: 5, sha256: 'a'.repeat(64) });
const there = (name: string, instructions: MaterialThere['material']['instructions']): MaterialThere => ({ machine: { id: name.toLowerCase(), name }, projectId: 'p', material: { instructions, files: [], more: 0, filesHeld: false } });

describe('materialRecordOf', () => {
  it('carries the text and the list, and only a mark and a name for what has a key shape in it', () => {
    expect(materialRecordOf({ text: 'Use pnpm.', updatedAt: 7 }, [file('f1'), file('f2', 'deploy.env')], new Set(['f2']), true)).toEqual({
      instructions: { text: 'Use pnpm.', updatedAt: 7 },
      files: [file('f1'), { id: 'f2', name: 'deploy.env', size: 10, mediaType: 'text/markdown', addedAt: 5, withheld: true }],
      more: 0,
      filesHeld: true,
    });
    const keyed = materialRecordOf({ text: `token: ${TOKEN}`, updatedAt: 9 }, [], new Set(), false);
    expect(keyed.instructions).toEqual({ withheld: true, updatedAt: 9 });
    expect(JSON.stringify(keyed)).not.toContain(TOKEN);
  });

  it('is bounded: past RECORD_FILES_MAX files are counted, not carried', () => {
    const many = Array.from({ length: RECORD_FILES_MAX + 3 }, (_, i) => file(`f${i}`));
    const record = materialRecordOf(null, many, new Set(), false);
    expect(record.files).toHaveLength(RECORD_FILES_MAX);
    expect(record.more).toBe(3);
  });
});

describe('asMaterialRecord', () => {
  it('reads back what was sealed', () => {
    const sealed = materialRecordOf({ text: 'Hi', updatedAt: 1 }, [file('f1')], new Set(), true);
    expect(asMaterialRecord(JSON.parse(JSON.stringify(sealed)))).toEqual(sealed);
  });

  it('drops a file whose name would be a path, a file without its hash, and text over the limit', () => {
    const read = asMaterialRecord({
      instructions: { text: 'x'.repeat(9000), updatedAt: 1 },
      files: [file('ok'), { ...file('f2'), name: '../../etc/passwd' }, { ...file('f3'), name: '.hidden' }, { ...file('f4'), sha256: 'nope' }, { ...file('../x') }],
      filesHeld: true,
    });
    expect(read).toEqual({ instructions: null, files: [file('ok')], more: 0, filesHeld: true });
    expect(asMaterialRecord(undefined)).toBeNull();
  });

  it('drops a name no computer can hold, and a second name that differs from one before it only by case', () => {
    const read = asMaterialRecord({
      files: [file('ok'), { ...file('f2'), name: 'CON.txt' }, { ...file('f3'), name: 'a:b.md' }, { ...file('f4'), name: 'notes.' }, { ...file('f5'), name: 'Spec.md' }, { ...file('f6'), name: 'spec.md' }],
      filesHeld: true,
    });
    expect(read!.files.map((f) => f.id)).toEqual(['ok', 'f5']);
  });
});

describe('laterInstructions: the later edit wins', () => {
  it('takes the newest of this computer’s and every other’s', () => {
    expect(laterInstructions({ text: 'here', updatedAt: 1 }, [there('Mac mini', { text: 'there', updatedAt: 2 })])).toEqual({ text: 'there', from: { id: 'mac mini', name: 'Mac mini' }, updatedAt: 2, withheldOn: null });
    expect(laterInstructions({ text: 'here', updatedAt: 3 }, [there('Mac mini', { text: 'there', updatedAt: 2 })])).toEqual({ text: 'here', from: null, updatedAt: 3, withheldOn: null });
  });

  it('gives a tie to this computer, then to the computer first by name', () => {
    expect(laterInstructions({ text: 'here', updatedAt: 2 }, [there('Mac mini', { text: 'there', updatedAt: 2 })]).text).toBe('here');
    expect(laterInstructions(null, [there('Zed', { text: 'z', updatedAt: 2 }), there('Alpha', { text: 'a', updatedAt: 2 })]).text).toBe('a');
  });

  it('counts a clearing as an edit', () => {
    expect(laterInstructions({ text: 'here', updatedAt: 1 }, [there('Mac mini', { text: '', updatedAt: 2 })]).text).toBeNull();
  });

  it('uses the newest that was sent when the later one has a key shape, and names where it is', () => {
    expect(laterInstructions({ text: 'here', updatedAt: 1 }, [there('Mac mini', { withheld: true, updatedAt: 2 })])).toEqual({ text: 'here', from: null, updatedAt: 1, withheldOn: 'Mac mini' });
    expect(laterInstructions(null, [there('Mac mini', { withheld: true, updatedAt: 2 })])).toEqual({ text: null, from: null, updatedAt: null, withheldOn: 'Mac mini' });
  });
});
