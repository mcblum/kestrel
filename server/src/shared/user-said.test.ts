// The user's own words carried to a Design part (issue 145, part 2): which messages count, the bounds, the images, the
// snapshot passed down, what may leave this computer, and the words.
import { describe, expect, it } from 'vitest';
import type { Attachment } from '@kestrel/agent-contract/shared/attachments';
import { checkRequest } from '@kestrel/agent-contract/shared/connect-ops';
import {
  boundSaid,
  checkWireSaid,
  cutMark,
  fromWire,
  imagesLeftOn,
  keepingImages,
  KEY_LINE_LEFT_OUT,
  leftLine,
  NOTHING_TYPED,
  saidImages,
  sanitizeUserSaid,
  toWire,
  typedByUser,
  USER_SAID_CHARS,
  USER_SAID_END,
  USER_SAID_HEADING,
  USER_SAID_IMAGES,
  USER_SAID_MESSAGES,
  USER_SAID_ONLY,
  userSaidOf,
  userSaidText,
  withoutKeyLines,
  type SaidSource,
} from '@kestrel/agent-contract/shared/user-said';

const you = (text: string, extra: Partial<SaidSource> = {}): SaidSource => ({ author: 'you', text, ...extra });
const image = (id: string): Attachment => ({ id, name: `${id}.png`, mediaType: 'image/png', size: 10, kind: 'image' });
const file = (id: string): Attachment => ({ id, name: `${id}.pdf`, mediaType: 'application/pdf', size: 10, kind: 'file' });

describe('which messages are the user\'s', () => {
  it('counts only what the user typed: not the agent, a child\'s brief, work or a note from a session, Kestrel\'s lines or a round', () => {
    const conversation: SaidSource[] = [
      you('Make the sidebar calmer.'),
      { author: 'agent', text: 'Sure.' },
      you('[Kestrel] A brief from the session that started this one.', { byAgent: true }),
      { author: 'agent', text: 'From Lead: use the grey.', notice: 'info', from: { sessionId: 's', title: 'Lead' } },
      { author: 'agent', text: '"Docs" finished.', notice: 'info' },
      { author: 'agent', text: 'Refused.', notice: 'error' },
      you('Fix the failed checks.', { composed: true }),
      you('Review pull request 12 of acme/app.', { composed: true }),
      you('   '),
      you('Paste:\n```\nconst x = 1;\n```'),
    ];
    expect(conversation.filter(typedByUser).map((m) => m.text)).toEqual(['Make the sidebar calmer.', 'Paste:\n```\nconst x = 1;\n```']);
    expect(userSaidOf(null, conversation).messages.map((m) => m.text)).toEqual(['Make the sidebar calmer.', 'Paste:\n```\nconst x = 1;\n```']);
  });

  it('counts a message of files alone', () => {
    expect(typedByUser(you('', { attachments: [image('a')] }))).toBe(true);
  });
});

describe('the bounds', () => {
  it(`keeps the ${USER_SAID_MESSAGES} most recent, oldest first, and counts the earlier ones left out`, () => {
    const said = userSaidOf(null, Array.from({ length: 9 }, (_, i) => you(`m${i + 1}`)));
    expect(said.messages.map((m) => m.text)).toEqual(['m4', 'm5', 'm6', 'm7', 'm8', 'm9']);
    expect(said.left).toBe(3);
    expect(userSaidText(said)).toContain(leftLine(3));
    expect(leftLine(1)).toBe('One earlier message from the user is not carried here.');
  });

  it(`keeps at most ${USER_SAID_CHARS} characters in all, cutting the oldest kept at its end with a mark`, () => {
    const said = userSaidOf(null, [you('a'.repeat(100)), you(`${'b'.repeat(2000)}END`), you('c'.repeat(USER_SAID_CHARS - 1000))]);
    expect(said.messages).toHaveLength(2);
    expect(said.left).toBe(1);
    expect(said.messages[0]!.text).toBe('b'.repeat(1000));
    expect(said.messages[0]!.cut).toBe(1003);
    expect(said.messages.reduce((n, m) => n + m.text.length, 0)).toBe(USER_SAID_CHARS);
    expect(userSaidText(said)).toContain(`${'b'.repeat(1000)}\n${cutMark(1003)}`);
  });

  it('cuts one message longer than the whole bound, and keeps nothing older', () => {
    const said = userSaidOf(null, [you('older'), you('x'.repeat(USER_SAID_CHARS + 5))]);
    expect(said.messages).toEqual([{ text: 'x'.repeat(USER_SAID_CHARS), cut: 5 }]);
    expect(said.left).toBe(1);
  });

  it(`carries the ${USER_SAID_IMAGES} most recent images and counts the rest; other files are named, not carried`, () => {
    const said = userSaidOf(null, [you('first', { attachments: [image('a'), image('b'), file('spec')] }), you('second', { attachments: [image('c'), image('d'), image('e'), image('f'), image('g')] })]);
    expect(saidImages(said).map((a) => a.id)).toEqual(['a', 'c', 'd', 'e', 'f', 'g']);
    expect(said.messages[0]!.dropped).toBe(1);
    expect(said.messages[0]!.files).toEqual(['spec.pdf']);
    const text = userSaidText(said);
    expect(text).toContain('(One more image the user attached to it is not carried: at most 6 are.)');
    expect(text).toContain('(The user also attached spec.pdf, not carried here.)');
    expect(text).toContain('(The user attached 5 images to this message; they are attached to this one, in order.)');
  });
});

describe('passed down', () => {
  it('puts what a session was given before its own user\'s messages, and bounds the whole, newest kept', () => {
    const given = boundSaid([{ text: 'o1' }, { text: 'o2' }, { text: 'o3' }, { text: 'o4' }], 2);
    const said = userSaidOf(given, [you('own1'), you('own2'), you('own3')]);
    expect(said.messages.map((m) => m.text)).toEqual(['o2', 'o3', 'o4', 'own1', 'own2', 'own3']);
    expect(said.left).toBe(3);
  });

  it('gives a child with nothing of its own typed exactly what its starter was given', () => {
    const given = userSaidOf(null, [you('Make it calmer.', { attachments: [image('a')] })]);
    expect(userSaidOf(given, [you('brief', { byAgent: true }), { author: 'agent', text: 'ok' }])).toEqual(given);
  });

  it('keeps only the images copied with it, counting one that was gone', () => {
    const said = userSaidOf(null, [you('look', { attachments: [image('a'), image('b')] })]);
    const kept = keepingImages(said, [image('b')]);
    expect(saidImages(kept).map((a) => a.id)).toEqual(['b']);
    expect(kept.messages[0]!.dropped).toBe(1);
  });
});

describe('across computers', () => {
  const key = 'ghp_' + 'a1B2'.repeat(9);

  it('leaves out each line with a key shape, saying so where it was, and only there', () => {
    const said = userSaidOf(null, [you(`Use this:\ntoken ${key}\nand make it grey.`)]);
    expect(withoutKeyLines(said).messages[0]!.text).toBe(`Use this:\n${KEY_LINE_LEFT_OUT}\nand make it grey.`);
    // On the same computer nothing is left out.
    expect(said.messages[0]!.text).toContain(key);
  });

  it('sends images as a count and takes them back in order from the pictures that arrived', () => {
    const said = userSaidOf(null, [you('one', { attachments: [image('a')] }), you('two', { attachments: [image('b'), image('c')] })]);
    const wire = toWire(said);
    expect(wire.messages.map((m) => m.images)).toEqual([1, 2]);
    expect(checkWireSaid(wire)).toEqual(wire);
    const back = fromWire(wire, [image('x'), image('y'), image('z')]);
    expect(back.messages.map((m) => (m.images ?? []).map((a) => a.id))).toEqual([['x'], ['y', 'z']]);
    // Pictures that did not arrive are counted, not invented.
    expect(fromWire(wire, [image('x')]).messages[1]!.dropped).toBe(2);
  });

  it('says where images are that could not come along', () => {
    const said = imagesLeftOn(userSaidOf(null, [you('look', { attachments: [image('a')] })]), 'Mac mini');
    expect(saidImages(said)).toEqual([]);
    expect(userSaidText(said)).toContain('(An image the user attached is on Mac mini.)');
    expect(userSaidText(imagesLeftOn(userSaidOf(null, [you('look', { attachments: [image('a'), image('b')] })]), 'Mac mini'))).toContain('2 images the user attached are on Mac mini.');
  });

  it('refuses words not in the shape Kestrel sends', () => {
    expect(checkWireSaid({ left: -1, messages: [] })).toBeNull();
    expect(checkWireSaid({ left: 0, messages: Array.from({ length: USER_SAID_MESSAGES + 1 }, () => ({ text: 'x' })) })).toBeNull();
    expect(checkWireSaid({ left: 0, messages: [{ text: 'x', images: USER_SAID_IMAGES + 1 }] })).toBeNull();
    expect(checkWireSaid({ left: 0, messages: [{ text: 1 }] })).toBeNull();
  });

  it('is a field of session.start that goes with a start id, from a desk only', () => {
    const userSaid = toWire(userSaidOf(null, [you('Make it calmer.')]));
    expect(checkRequest({ op: 'session.start', args: { text: 'Draw it.', startId: '6f1c2a5e-7d43-4b8e-9a10-3c2d1e0f9a8b', role: 'design', title: 'Look', userSaid } }).ok).toBe(true);
    expect(checkRequest({ op: 'session.start', args: { text: 'Draw it.', userSaid } })).toMatchObject({ ok: false });
    expect(checkRequest({ op: 'session.start', args: { text: 'Draw it.', startId: '6f1c2a5e-7d43-4b8e-9a10-3c2d1e0f9a8b', userSaid: { left: 0 } } })).toMatchObject({ ok: false });
  });
});

describe('stored', () => {
  it('reads back what it wrote, and nothing from a record not in its shape', () => {
    const said = userSaidOf(null, [you('one', { attachments: [image('a')] }), you('two')]);
    expect(sanitizeUserSaid(JSON.parse(JSON.stringify(said)))).toEqual(said);
    expect(sanitizeUserSaid({ messages: 'no' })).toBeNull();
    expect(sanitizeUserSaid(undefined)).toBeNull();
  });
});

describe('in words', () => {
  it('puts the heading first, the words verbatim, and where they end and the brief begins last', () => {
    const typed = 'Make the *sidebar* calmer.\n\n> not like before';
    const text = userSaidText(userSaidOf(null, [you(typed)]));
    expect(text.startsWith(`${USER_SAID_HEADING}\n`)).toBe(true);
    expect(text).toContain(`--- The user's message 1 ---\n${typed}`);
    expect(text.endsWith(USER_SAID_END)).toBe(true);
    expect(userSaidText(userSaidOf(null, [you(typed)]), false).endsWith(USER_SAID_ONLY)).toBe(true);
  });

  it('says plainly that the user typed nothing, and invents nothing, when nobody up the chain did', () => {
    expect(userSaidText(userSaidOf(null, [you('Work this ticket: PLAT-12 …', { composed: true })]))).toBe(`${USER_SAID_HEADING}\n${NOTHING_TYPED}`);
  });
});
