// A refusal from another computer keeps what it is about, and one that says its work broke stays unknown; a reply from an
// older Kestrel, with neither, reads as it always did.
import { expect, it } from 'vitest';
import { RemoteSessions } from './remote-sessions.ts';

const asked = (reply: Record<string, unknown>) => new RemoteSessions({ request: async () => JSON.parse(JSON.stringify(reply)) } as never).ask('mini', 'release.cut.start', {});

it('keeps the marks of a refusal it can read, and drops the rest', async () => {
  expect(await asked({ ok: false, reason: 'Choose another.', field: 'version', later: 1 })).toEqual({ ok: false, reached: true, reason: 'Choose another.', field: 'version' });
  expect(await asked({ ok: false, reason: 'Something went wrong.', failed: true })).toEqual({ ok: false, reached: true, reason: 'Something went wrong.', failed: true });
  expect(await asked({ ok: false, reason: 'No.' })).toEqual({ ok: false, reached: true, reason: 'No.' });
  expect(await asked({ ok: false, reason: 'No.', field: '<b>x</b>', failed: 'yes' })).toEqual({ ok: false, reached: true, reason: 'No.' });
});
