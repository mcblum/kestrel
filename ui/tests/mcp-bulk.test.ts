import { deepStrictEqual, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { availableName, runMcpRows } from '../src/mcp/bulk.ts';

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
