import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, test } from 'node:test';
import { foldersInArgs } from './open-folders.mjs';
import { createLinkSlot, isAppLink, LINK_SCHEME, linkInArgs } from './open-links.mjs';

const LINK = 'kestrel://open/artifact/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222';

describe('addresses the system hands to Kestrel', () => {
  test('only kestrel://open/ ones of a sane length are taken', () => {
    assert.equal(isAppLink(LINK), true);
    for (const other of ['', null, 'https://example.test/', 'kestrel://close/x', 'file:///etc/passwd', `kestrel://open/${'x'.repeat(300)}`]) assert.equal(isAppLink(other), false);
  });

  test('one is read from a command line (Windows and Linux), among options and folders, and is never a folder', () => {
    assert.equal(linkInArgs(['/opt/kestrel', '--no-sandbox', '/work/repo', LINK]), LINK);
    assert.equal(linkInArgs(['/opt/kestrel', '/work/repo']), null);
    assert.equal(linkInArgs([LINK]), null);
    assert.deepEqual(foldersInArgs(['/opt/kestrel', LINK], process.cwd()), []);
  });

  test('waits for the page, the newest one only, and is handed over once', () => {
    const slot = createLinkSlot();
    assert.equal(slot.take(), null);
    assert.equal(slot.put('https://example.test/'), false);
    slot.put(`${LINK}/`);
    slot.put(LINK);
    assert.equal(slot.take(), LINK);
    assert.equal(slot.take(), null);
  });

  test('the packaged app is registered for the scheme', () => {
    const config = createRequire(import.meta.url)('./electron-builder.config.cjs');
    assert.deepEqual(config.protocols.flatMap((p) => p.schemes), [LINK_SCHEME]);
  });
});
