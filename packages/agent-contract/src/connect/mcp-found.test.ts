import { describe, expect, it } from 'vitest';
import type { McpFoundServer } from './setup.ts';
import { foundGroups } from './mcp-found.ts';

const found = (over: Partial<Omit<McpFoundServer, 'same'>> & { same?: Partial<NonNullable<McpFoundServer['same']>> } = {}): McpFoundServer => ({
  name: 'files', scope: 'user', kind: 'stdio', where: 'npx', folder: null, nameInKestrel: 'files', key: JSON.stringify([over.scope ?? 'user', null, over.name ?? 'files']), used: false, seen: 's',
  ...over, same: { target: 'x:t1', args: 'x:a1', names: [], variant: 'A', values: {}, ...over.same },
});
const shape = (answers: Parameters<typeof foundGroups>[0]) => foundGroups(answers).map((g) => ({ variants: g.variants.map((v) => v.copies.map((c) => `${c.computer}:${c.found.scope}`)), differs: g.differs, agree: g.agree }));

describe('the same server in several files', () => {
  it('is one group, whatever app, computer or spelling of its name, with copies that say the same as one variant', () => {
    expect(shape([{ computer: 'a', servers: [found(), found({ scope: 'codex', name: 'Files' })] }, { computer: 'b', servers: [found()] }]))
      .toEqual([{ variants: [['a:user', 'a:codex', 'b:user']], differs: ['name'], agree: 'yes' }]);
  });

  it('says in what they differ, and which values, without the values', () => {
    const one = found({ same: { names: ['TOKEN', 'REGION'], values: { TOKEN: 'A', REGION: 'A' } } });
    const two = found({ scope: 'codex', kind: 'stdio', same: { names: ['TOKEN', 'REGION'], values: { TOKEN: 'B', REGION: 'A' }, variant: 'B' } });
    const three = found({ scope: 'desktop', same: { args: 'x:a2', names: ['TOKEN'], values: { TOKEN: 'A' }, variant: 'C' } });
    const [group] = foundGroups([{ computer: 'a', servers: [one, two, three] }]);
    expect(group).toMatchObject({ differs: ['arguments', 'variables', 'values'], differing: ['TOKEN'], agree: 'no' });
    expect(group!.variants.map((v) => [v.label, v.copies.length])).toEqual([['A', 1], ['B', 1], ['C', 1]]);
  });

  it('cannot tell across computers when there is a value, or an argument that could be one, and keeps those apart', () => {
    const own = found({ same: { names: ['TOKEN'], values: { TOKEN: 'A' } } });
    expect(shape([{ computer: 'a', servers: [own] }, { computer: 'b', servers: [own] }])).toEqual([{ variants: [['a:user'], ['b:user']], differs: [], agree: 'unknown' }]);
    const hidden = found({ same: { args: 'l:A' } });
    expect(shape([{ computer: 'a', servers: [hidden] }, { computer: 'b', servers: [hidden] }])).toEqual([{ variants: [['a:user'], ['b:user']], differs: [], agree: 'unknown' }]);
    expect(shape([{ computer: 'a', servers: [hidden, { ...hidden, scope: 'codex' }] }])).toMatchObject([{ agree: 'yes' }]);
  });

  it('is never one with a server of its name that runs something else, and says so', () => {
    const groups = foundGroups([{ computer: 'a', servers: [found(), found({ scope: 'codex', same: { target: 'x:t2' } })] }]);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.sameName)).toEqual([[groups[1]!.id], [groups[0]!.id]]);
    // What only one computer can compare is not compared with another's.
    expect(foundGroups([{ computer: 'a', servers: [found({ same: { target: 'l:A' } })] }, { computer: 'b', servers: [found({ same: { target: 'l:A' } })] }])).toHaveLength(2);
    expect(foundGroups([{ computer: 'a', servers: [found(), found({ scope: 'codex', name: 'other' })] }]).map((g) => g.sameName)).toEqual([[], []]);
  });

  it('says which server of Kestrel’s list it is, and leaves an older computer’s entry by itself', () => {
    const kestrel = { id: 'k1', pin: 'p', name: 'files', differs: ['values' as const], values: 'differ' as const };
    expect(foundGroups([{ computer: 'a', servers: [found({ kestrel })] }])[0]!.kestrel).toEqual(kestrel);
    const { same: _s, seen: _e, ...old } = found();
    const groups = foundGroups([{ computer: 'a', servers: [old, { ...old, scope: 'codex', key: 'other' }] }, { computer: 'b', servers: [found()] }]);
    expect(groups).toHaveLength(3);
    expect(groups[0]).toMatchObject({ agree: 'yes', differs: [] });
    expect(new Set(groups.map((g) => g.id)).size).toBe(3);
  });
});
