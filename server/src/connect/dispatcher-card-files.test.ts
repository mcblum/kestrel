// A phone opens the file a card shows (Matt, 2026-12-10: "Yes. Please do it."): `file.read` by the message that holds a
// `send_file` card, `design.shotRead` by a design card and its screenshot's place. Never by a path: the desk reads the
// path the card stored, confined again, and only pictures, Markdown, PDF and plain text up to one attachment's size.
// The reads run only where the reader does (not Windows, which refuses them: dispatcher-card-files-windows.test.ts).
import { renameSync, realpathSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ATTACHMENT_MAX_FILE_BYTES } from '@kestrel/agent-contract/shared/attachments';
import { notHeldHere } from '@kestrel/agent-contract/shared/held';
import { checkRequestFrom, NEVER_REMOTE } from '@kestrel/agent-contract/shared/connect-ops';
import { NOT_THERE, OPENS_AT_COMPUTER, TOO_LARGE } from './card-files.ts';
import { designCard, desk, PNG, refused } from './test-card-desk.ts';

/** A case that reads a file: the POSIX reader's, refused on Windows. */
const posix = it.skipIf(process.platform === 'win32');

describe('file.read: the file a card shows, by the message, never by a path', () => {
  posix('reads a picture and a Markdown file an agent sent, in the shape attachment.read answers', async () => {
    const d = await desk();
    const session = await d.start('codex');
    writeFileSync(join(d.scratch, 'checkout.png'), PNG);
    writeFileSync(join(d.scratch, 'notes.md'), '# Plan\n\n- one\n');
    const picture = await d.sendFile(session.id, join(d.scratch, 'checkout.png'));
    const notes = await d.sendFile(session.id, join(d.scratch, 'notes.md'));

    expect(await d.ask('file.read', { sessionId: session.id, messageId: picture.id })).toEqual({ ok: true, result: { type: 'image/png', name: 'checkout.png', data: PNG.toString('base64') } });
    expect(await d.ask('file.read', { sessionId: session.id, messageId: notes.id })).toEqual({ ok: true, result: { type: 'text/markdown; charset=utf-8', name: 'notes.md', data: Buffer.from('# Plan\n\n- one\n').toString('base64') } });
  });

  posix('reads plain text and a PDF; refuses a file whose bytes are not what its name says', async () => {
    const d = await desk();
    const session = await d.start();
    writeFileSync(join(d.scratch, 'log.txt'), 'all green\n');
    writeFileSync(join(d.scratch, 'report.pdf'), '%PDF-1.7\n...');
    writeFileSync(join(d.scratch, 'fake.png'), 'not a picture');
    const text = await d.sendFile(session.id, join(d.scratch, 'log.txt'));
    const pdf = await d.sendFile(session.id, join(d.scratch, 'report.pdf'));
    const fake = await d.sendFile(session.id, join(d.scratch, 'fake.png'));
    expect(await d.ask('file.read', { sessionId: session.id, messageId: text.id })).toMatchObject({ ok: true, result: { type: 'text/plain; charset=utf-8', name: 'log.txt' } });
    expect(await d.ask('file.read', { sessionId: session.id, messageId: pdf.id })).toMatchObject({ ok: true, result: { type: 'application/pdf', name: 'report.pdf' } });
    expect(await d.ask('file.read', { sessionId: session.id, messageId: fake.id })).toEqual(refused(OPENS_AT_COMPUTER));
  });

  posix('reads a compaction’s summary, kept as an attachment of the session, and nothing named outside that folder', async () => {
    const d = await desk();
    const session = await d.start();
    const summary = d.runtime.attachments.saveDraft('draft-summary', { name: 'Summary.md', mediaType: 'text/markdown' }, Buffer.from('# What came before\n'));
    d.runtime.attachments.claim(session.id, { draftId: 'draft-summary', ids: [summary.id] });
    const stored = d.runtime.attachments.file(session.id, summary.id)!;
    d.runtime.showCard(session.id, { type: 'card', id: 'compacted-1', compacted: { agent: 'claude', summary: { path: stored.path, name: 'Summary.md' } } });
    writeFileSync(join(d.scratch, 'elsewhere.md'), 'x');
    d.runtime.showCard(session.id, { type: 'card', id: 'compacted-2', compacted: { agent: 'claude', summary: { path: join(d.scratch, 'elsewhere.md'), name: 'elsewhere.md' } } });
    expect(await d.ask('file.read', { sessionId: session.id, messageId: 'compacted-1' })).toEqual({ ok: true, result: { type: 'text/markdown; charset=utf-8', name: 'Summary.md', data: Buffer.from('# What came before\n').toString('base64') } });
    expect(await d.ask('file.read', { sessionId: session.id, messageId: 'compacted-2' })).toEqual(refused(NOT_THERE));
  });

  it('refuses a message that is not there, and one that shows no file', async () => {
    const d = await desk();
    const session = await d.start();
    const prompt = (await d.workspace.detail(session.id))!.messages.find((m) => m.author === 'you')!;
    expect(await d.ask('file.read', { sessionId: session.id, messageId: 'no-such-message' })).toEqual(refused('That message is no longer in this conversation.'));
    expect(await d.ask('file.read', { sessionId: session.id, messageId: prompt.id })).toEqual(refused('That message shows no file.'));
  });

  it('refuses a session kept off Kestrel Connect, as session.read does', async () => {
    let hidden = false;
    const d = await desk(() => hidden);
    const session = await d.start();
    writeFileSync(join(d.scratch, 'notes.md'), 'x');
    const card = await d.sendFile(session.id, join(d.scratch, 'notes.md'));
    hidden = true;
    expect(await d.ask('file.read', { sessionId: session.id, messageId: card.id })).toEqual(refused('That session is kept off Kestrel Connect.'));
    expect(await d.ask('session.read', { sessionId: session.id })).toEqual(refused('That session is kept off Kestrel Connect.'));
  });

  posix('refuses a file that has since moved out of its roots, or been replaced by a symlink out of them', async () => {
    const d = await desk();
    const session = await d.start();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-outside-')));
    writeFileSync(join(outside, 'secret.md'), 'not for a phone');
    writeFileSync(join(d.scratch, 'moved.md'), 'x');
    writeFileSync(join(d.scratch, 'linked.md'), 'x');
    const moved = await d.sendFile(session.id, join(d.scratch, 'moved.md'));
    const linked = await d.sendFile(session.id, join(d.scratch, 'linked.md'));

    renameSync(join(d.scratch, 'moved.md'), join(outside, 'moved.md'));
    expect(await d.ask('file.read', { sessionId: session.id, messageId: moved.id })).toEqual(refused(NOT_THERE));
    rmSync(join(d.scratch, 'linked.md'));
    symlinkSync(join(outside, 'secret.md'), join(d.scratch, 'linked.md'));
    expect(await d.ask('file.read', { sessionId: session.id, messageId: linked.id })).toEqual(refused(NOT_THERE));
  });

  posix('refuses a kind a phone does not open, and a file over one attachment’s size', async () => {
    const d = await desk();
    const session = await d.start();
    writeFileSync(join(d.scratch, 'build.zip'), 'PK');
    writeFileSync(join(d.scratch, 'big.txt'), Buffer.alloc(ATTACHMENT_MAX_FILE_BYTES + 1, 'a'));
    const zip = await d.sendFile(session.id, join(d.scratch, 'build.zip'));
    const big = await d.sendFile(session.id, join(d.scratch, 'big.txt'));
    expect(await d.ask('file.read', { sessionId: session.id, messageId: zip.id })).toEqual(refused(OPENS_AT_COMPUTER));
    expect(await d.ask('file.read', { sessionId: session.id, messageId: big.id })).toEqual(refused(TOO_LARGE));
  });

  it('reads a card file only where the session is held: another computer asked for one held elsewhere says to ask its holder', async () => {
    const d = await desk();
    await d.db.putAccountSessions([{ id: 'far', runsOn: 'mini', title: 'On the mini', agent: 'claude', state: 'done', note: '', project: null, repos: [], filing: 'unscoped', branch: null, request: null, createdAt: 1, updatedAt: 1, lastActivityAt: 1, messages: 0, chunks: 0 }]);
    expect(await d.ask('file.read', { sessionId: 'far', messageId: 'm1' })).toEqual(refused(notHeldHere('session')));
  });

  it('takes no path: an extra field is refused as for every op, and a path op stays refused', () => {
    expect(checkRequestFrom({ op: 'file.read', args: { sessionId: 's1', messageId: 'm1', path: '/etc/hosts' } }, false)).toEqual({ ok: false, reason: 'file.read takes no path.' });
    expect(checkRequestFrom({ op: 'design.shotRead', args: { sessionId: 's1', suggestionId: 'c1', index: 0, ref: '/etc/hosts' } }, false)).toEqual({ ok: false, reason: 'design.shotRead takes no ref.' });
    expect(checkRequestFrom({ op: 'design.shotRead', args: { sessionId: 's1', suggestionId: 'c1', index: -1 } }, false)).toMatchObject({ ok: false, reason: expect.stringContaining("index must be a screenshot's place") });
    expect(checkRequestFrom({ op: 'files.read', args: { path: '/etc/hosts' } }, false)).toEqual({ ok: false, reason: NEVER_REMOTE.files });
    expect(checkRequestFrom({ op: 'file.read', args: { sessionId: 's1', messageId: 'm1' } }, false)).toMatchObject({ ok: true });
  });
});

describe('design.shotRead: a design card’s screenshot, by the card and its place', () => {
  posix('reads a raw shot from the designer’s folder, and one carried as an attachment', async () => {
    const d = await desk();
    const designer = await d.start('codex');
    const host = await d.start('claude');
    writeFileSync(join(d.scratch, 'checkout-light.png'), PNG);
    // Carried up from another computer: the screenshot is an attachment of the session the card is in.
    const attachment = d.runtime.attachments.saveDraft('draft-shot', { name: 'checkout-dark.png', mediaType: 'image/png' }, PNG);
    d.runtime.attachments.claim(host.id, { draftId: 'draft-shot', ids: [attachment.id] });
    const { card } = await designCard(d, [
      { name: 'checkout-light.png', kind: 'raw', ref: join(d.scratch, 'checkout-light.png'), sessionId: designer.id },
      { name: 'checkout-dark.png', kind: 'attachment', ref: attachment.id, sessionId: host.id },
    ], host);

    expect(await d.ask('design.shotRead', { sessionId: host.id, suggestionId: card.id, index: 0 })).toEqual({ ok: true, result: { type: 'image/png', name: 'checkout-light.png', data: PNG.toString('base64') } });
    expect(await d.ask('design.shotRead', { sessionId: host.id, suggestionId: card.id, index: 1 })).toEqual({ ok: true, result: { type: 'image/png', name: 'checkout-dark.png', data: PNG.toString('base64') } });
    expect(await d.ask('design.shotRead', { sessionId: host.id, suggestionId: card.id, index: 2 })).toEqual(refused('That design card has no screenshot there.'));
    expect(await d.ask('design.shotRead', { sessionId: host.id, suggestionId: 'no-card', index: 0 })).toEqual(refused('That design card is no longer in this conversation.'));
  });

  posix('reads a raw shot the designer published from its own attachments folder, as the window’s raw route does; a relative one stays in its folder', async () => {
    const d = await desk();
    const designer = await d.start('codex');
    const saved = d.runtime.attachments.saveDraft('draft-own', { name: 'checkout-wide.png', mediaType: 'image/png' }, PNG);
    d.runtime.attachments.claim(designer.id, { draftId: 'draft-own', ids: [saved.id] });
    const stored = d.runtime.attachments.file(designer.id, saved.id)!;
    const below = relative(d.runtime.attachments.sessionDir(designer.id), stored.path);
    const { host, card } = await designCard(d, [
      { name: 'checkout-wide.png', kind: 'raw', ref: stored.path, sessionId: designer.id },
      { name: 'checkout-wide.png', kind: 'raw', ref: below, sessionId: designer.id },
    ]);
    expect(await d.ask('design.shotRead', { sessionId: host.id, suggestionId: card.id, index: 0 })).toEqual({ ok: true, result: { type: 'image/png', name: 'checkout-wide.png', data: PNG.toString('base64') } });
    expect(await d.ask('design.shotRead', { sessionId: host.id, suggestionId: card.id, index: 1 })).toEqual(refused(NOT_THERE));
  });

  posix('refuses a raw shot outside the designer’s folder, or swapped for a symlink out of it', async () => {
    const d = await desk();
    const designer = await d.start('codex');
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-outside-')));
    writeFileSync(join(outside, 'elsewhere.png'), PNG);
    symlinkSync(join(outside, 'elsewhere.png'), join(d.scratch, 'linked.png'));
    const { host, card } = await designCard(d, [
      { name: 'elsewhere.png', kind: 'raw', ref: join(outside, 'elsewhere.png'), sessionId: designer.id },
      { name: 'linked.png', kind: 'raw', ref: join(d.scratch, 'linked.png'), sessionId: designer.id },
    ]);
    expect(await d.ask('design.shotRead', { sessionId: host.id, suggestionId: card.id, index: 0 })).toEqual(refused(NOT_THERE));
    expect(await d.ask('design.shotRead', { sessionId: host.id, suggestionId: card.id, index: 1 })).toEqual(refused(NOT_THERE));
  });
});
