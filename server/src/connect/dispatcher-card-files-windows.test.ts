// On a Windows computer a phone is refused both reads of a card's file, whatever the card (card-files.ts,
// NOT_ON_WINDOWS): libuv's O_NOFOLLOW is 0 there. This computer is told it is Windows, so it runs on every platform.
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOT_ON_WINDOWS } from './card-files.ts';
import { designCard, desk, PNG, refused } from './test-card-desk.ts';

vi.mock('@kestrel/agent-host/host', async (original) => ({ ...(await original<typeof import('@kestrel/agent-host/host')>()), hostPlatform: () => 'windows' }));

describe('on a Windows computer', () => {
  it('file.read is refused for a good file card, saying why', async () => {
    const d = await desk();
    const session = await d.start();
    writeFileSync(join(d.scratch, 'notes.md'), '# Plan\n');
    const card = await d.sendFile(session.id, join(d.scratch, 'notes.md'));
    expect(await d.ask('file.read', { sessionId: session.id, messageId: card.id })).toEqual(refused(NOT_ON_WINDOWS));
  });

  it('design.shotRead is refused for a good screenshot, saying why', async () => {
    const d = await desk();
    writeFileSync(join(d.scratch, 'checkout-light.png'), PNG);
    const designer = await d.start('codex');
    const { host, card } = await designCard(d, [{ name: 'checkout-light.png', kind: 'raw', ref: join(d.scratch, 'checkout-light.png'), sessionId: designer.id }]);
    expect(await d.ask('design.shotRead', { sessionId: host.id, suggestionId: card.id, index: 0 })).toEqual(refused(NOT_ON_WINDOWS));
  });
});
