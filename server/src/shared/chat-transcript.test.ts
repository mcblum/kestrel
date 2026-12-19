import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { carriedFileName, chatMarkdown } from './chat-transcript.ts';

const T = Date.parse('2026-05-02T09:00:00Z');
const you = (text: string, at: number): ChatMessage => ({ author: 'you', time: '', text, sentAt: at });
const agent = (text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ author: 'agent', time: '', text, ...extra });
const chat = { title: 'Cafe menu', createdAt: T, updatedAt: T + 60_000 };

describe('chatMarkdown', () => {
  it('writes the title and dates, then who said what, in order, with times; cards and notices are left out', () => {
    const messages: ChatMessage[] = [
      you('Plan a menu.', T),
      agent('Here is one.', { activity: [{ id: 't', icon: 'check', text: 'Creating menu.md', status: 'done', detail: 'File created.' }] }),
      agent('', { notice: 'info', text: 'A notice' }),
      agent('', { imported: { origin: 'Claude', importedAt: T, startedAt: T } }),
    ];
    const { text, cut } = chatMarkdown(chat, messages, 1_000_000);
    expect(cut).toBe(0);
    expect(text).toBe([
      '# Cafe menu',
      '',
      'A chat from claude.ai, imported into Kestrel. Started 2026-05-02 09:00 UTC; last message 2026-05-02 09:01 UTC.',
      '',
      '## The user · 2026-05-02 09:00 UTC',
      '',
      'Plan a menu.',
      '',
      '## Claude · 2026-05-02 09:00 UTC',
      '',
      'Here is one.',
      '',
      '- Tool call: Creating menu.md',
      '',
      '  ````text',
      '  File created.',
      '  ````',
      '',
    ].join('\n'));
  });

  it('puts pasted text in, and names a file it does not have', () => {
    const m: ChatMessage = { ...you('See notes.', T), attachments: [{ id: 'a', name: 'notes.txt', mediaType: 'text/plain', size: 3, kind: 'file' }, { id: 'b', name: 'plan.png', mediaType: 'image/png', size: 3, kind: 'image' }] };
    const { text } = chatMarkdown(chat, [m], 1_000_000, (_, i) => (i === 0 ? 'No fryer.' : null));
    expect(text).toContain('Attached, notes.txt:\n\n````text\nNo fryer.\n````');
    expect(text).toContain('(Attached: plan.png, not carried here.)');
  });

  it('cuts a chat too long for one file from the front, and counts what was left out', () => {
    const messages = Array.from({ length: 40 }, (_, i) => you(`message ${i} ${'x'.repeat(100)}`, T + i));
    const { text, cut } = chatMarkdown(chat, messages, 2_000);
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(2_000);
    expect(cut).toBeGreaterThan(20);
    expect(text).toContain(`its first ${cut} messages are left out`);
    expect(text).toContain('message 39');
    expect(text).not.toContain('message 0 ');
  });

  it('names the file after the chat', () => {
    expect(carriedFileName('Cafe / menu')).toBe('Earlier conversation - Cafe   menu.md');
  });
});
