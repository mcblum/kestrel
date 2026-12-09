import { deepStrictEqual, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { availableName, MCP_ACTIONS, runMcpRows } from '../src/mcpBulk.ts';
import { changeListingSelection } from '../src/selection.ts';

test('range and select-all produce mixed selections with per-action eligibility', () => {
  const keys = ['enabled', 'disabled', 'external'];
  const enabled = new Map<string, boolean | null>([['enabled', true], ['disabled', false], ['external', null]]);
  const first = changeListingSelection({ picked: new Set(), anchor: null }, { type: 'row', keys, key: 'enabled', checked: true, range: false });
  const range = changeListingSelection(first, { type: 'row', keys, key: 'external', checked: true, range: true });
  deepStrictEqual([...range.picked], keys);
  deepStrictEqual(Object.values(MCP_ACTIONS).map(({ accepts }) => keys.filter(key => range.picked.has(key) && accepts(enabled.get(key)!)).length), [1, 1, 1, 2]);
  strictEqual(changeListingSelection(range, { type: 'all', keys, checked: false }).picked.size, 0);
});

test('a failed row leaves successful rows applied and reports the failure', async () => {
  const applied: string[] = [];
  const error = new Error('Refused');
  const failures = await runMcpRows(['one', 'two', 'three'], async name => {
    if (name === 'two') throw error;
    applied.push(name);
  });
  deepStrictEqual(applied, ['one', 'three']);
  deepStrictEqual(failures, [{ row: 'two', error }]);
  strictEqual(availableName('same', new Set(['same', 'same-2'])), 'same-3');
});
