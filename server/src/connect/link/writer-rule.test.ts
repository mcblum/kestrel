// The service's `writer` never decides whose a record is (account-records.ts): after the account key changed it names
// the computer that re-sealed it. A reader that compares it would lose records again, so only these files may read it.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
/** What the service said (held-api.ts, held-feed.ts), this computer's own writes, and the fake service. */
const MAY_READ_IT = new Set(['account-records.ts', 'connect-fakes.ts', 'held-api.ts', 'held-feed.ts', 'written-plaintext.ts']);

it('no reader asks the service who wrote a record: it goes through account-records.ts', () => {
  const asking = readdirSync(HERE)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && !MAY_READ_IT.has(name))
    .filter((name) => /\.writer\b|\{[^}]*\bwriter\b[^}]*\}\s*(=|\)\s*=>)/.test(readFileSync(join(HERE, name), 'utf8')));
  expect(asking).toEqual([]);
});
