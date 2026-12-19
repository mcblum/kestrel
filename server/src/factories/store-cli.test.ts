import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listenControl, type ControlSocket } from '../node-control/control-socket.ts';
import { nodeSocketPath } from '../node-control/socket-path.ts';
import { storeCli } from './store-cli.ts';

// A short folder: a Unix socket's path is limited to about a hundred bytes.
let dir: string;
let control: ControlSocket | null;
let asked: unknown[];
let answer: (input: { op: string }) => unknown;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ks-'));
  asked = [];
  answer = () => ({ location: 'local', written: [], refused: [] });
  control = await listenControl(nodeSocketPath(dir), {
    status: async () => { throw new Error('not in this test'); },
    stop: () => undefined,
    join: async () => ({ ok: false, text: 'not in this test' }),
    uninstall: async () => ({ ok: false as const, reason: 'not in this test' }),
    agents: async () => [],
    git: async () => ({ name: 'Worker node 1', repositories: [], others: [], accountUnknown: null, othersUnknown: null }),
    store: async (request) => {
      asked.push(request);
      return answer((request as { input: { op: string } }).input);
    },
  });
});
afterEach(async () => {
  await control?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function run(args: string[], stdin?: string) {
  const out: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((line: string) => void out.push(line));
  const error = vi.spyOn(console, 'error').mockImplementation((line: string) => void out.push(line));
  try {
    const code = await storeCli(args, { dataDir: dir, node: true, env: {}, input: (async function* () { if (stdin !== undefined) yield stdin; })() });
    return { code, out: out.map((line) => JSON.parse(line) as Record<string, unknown>) };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

describe('kestrel store', () => {
  test('put with --stdin and no id writes a JSON array of records in one request', async () => {
    const records = Array.from({ length: 300 }, (_, i) => ({ id: `R-${i}`, fields: { n: i }, ...(i === 0 ? { expect: 5 } : {}) }));
    const { code } = await run(['put', 'baseline', '--stdin', '--factory', 'Ops'], JSON.stringify(records));
    expect(code).toBe(0);
    expect(asked).toEqual([{ input: { op: 'put-many', factory: 'Ops', collection: 'baseline', records }, writer: 'Command' }]);
  });

  test('a batch with refused records exits 1 and prints which, with the reason', async () => {
    answer = () => ({ location: 'local', written: [{ id: 'A', changedAt: 2 }], refused: [{ id: 'B', reason: 'This looks like a key.' }] });
    const { code, out } = await run(['put', 'baseline', '--stdin'], JSON.stringify([{ id: 'A', fields: {} }, { id: 'B', fields: {} }]));
    expect(code).toBe(1);
    expect(out).toEqual([{ location: 'local', written: [{ id: 'A', changedAt: 2 }], refused: [{ id: 'B', reason: 'This looks like a key.' }] }]);
  });

  test('a batch that is not an array of records is refused before anything is asked', async () => {
    const { code, out } = await run(['put', 'baseline', '--stdin'], JSON.stringify({ id: 'A', fields: {} }));
    expect(code).toBe(2);
    expect(String(out[0]!.error)).toContain('JSON array of 1 to 500 records');
    expect(asked).toEqual([]);
  });

  test('a batch with a record that is not one is still sent whole: the store refuses that record alone', async () => {
    answer = () => ({ location: 'local', written: [{ id: 'A', changedAt: 2 }], refused: [{ id: 'B', reason: 'Not a record: fields.title' }] });
    const records = [{ id: 'A', fields: { title: 'ok' } }, { id: 'B', fields: { title: null } }];
    const { code, out } = await run(['put', 'baseline', '--stdin'], JSON.stringify(records));
    expect(code).toBe(1);
    expect(asked).toEqual([{ input: { op: 'put-many', collection: 'baseline', records }, writer: 'Command' }]);
    expect(out[0]).toMatchObject({ refused: [{ id: 'B' }] });
  });

  test('put with an id and --stdin still writes one record from a JSON object', async () => {
    answer = () => ({ location: 'local', record: { id: 'A' } });
    expect((await run(['put', 'baseline', 'A', '--stdin'], JSON.stringify({ seen: true }))).code).toBe(0);
    expect(asked).toEqual([{ input: { op: 'put', collection: 'baseline', id: 'A', fields: { seen: true } }, writer: 'Command' }]);
  });

  test('list takes --fields and --count', async () => {
    answer = () => ({ location: 'local', records: [] });
    await run(['list', 'baseline', '--fields', 'severity, last_seen']);
    await run(['list', 'baseline', '--fields', '']);
    await run(['list', 'baseline', '--count', '--where', 'severity=CRITICAL']);
    expect(asked.map((request) => (request as { input: unknown }).input)).toEqual([
      { op: 'list', collection: 'baseline', fields: ['severity', 'last_seen'] },
      { op: 'list', collection: 'baseline', fields: [] },
      { op: 'list', collection: 'baseline', count: true, filter: { field: 'severity', equals: 'CRITICAL' } },
    ]);
  });
});
