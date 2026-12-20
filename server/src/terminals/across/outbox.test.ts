import { afterEach, describe, expect, it, vi } from 'vitest';
import { Outbox, type OutFrame } from './outbox.ts';

const data = (text: string, terminalId = 't1') => ({ type: 'term-data', sessionId: 's1', terminalId, data: text });
const make = (options = { frameChars: 10, windowChars: 20, queueChars: 30, flushMs: 5 }) => {
  const frames: OutFrame[] = [];
  return { frames, out: new Outbox((f) => frames.push(f), 'Some output was skipped.', options) };
};
const text = (frames: OutFrame[]) => frames.flatMap((f) => f.messages).filter((m) => m.type === 'term-data').map((m) => m.data).join('');

describe('a terminal’s output on its way to another computer', () => {
  afterEach(() => void vi.useRealTimers());

  it('gathers a busy shell’s writes into one frame after a moment', async () => {
    vi.useFakeTimers();
    const { frames, out } = make();
    out.add(data('ab'));
    out.add(data('cd'));
    out.add(data('ef'));
    expect(frames).toEqual([]);
    await vi.advanceTimersByTimeAsync(5);
    expect(frames).toEqual([{ seq: 1, messages: [data('abcdef')], chars: 6 }]);
  });

  it('keeps each frame within its size, and splits a write larger than one', () => {
    const { frames, out } = make();
    out.add(data('0123456789AB'));
    out.flush();
    expect(frames.map((f) => f.chars)).toEqual([10, 2]);
    expect(frames.map((f) => f.seq)).toEqual([1, 2]);
    expect(text(frames)).toBe('0123456789AB');
  });

  it('sends no more than its window until the other side acknowledges, then the rest in order', () => {
    const { frames, out } = make();
    for (const piece of ['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc']) out.add(data(piece, piece[0]));
    out.flush();
    expect(text(frames)).toBe('aaaaaaaaaabbbbbbbbbb');
    expect(out.inFlight()).toBe(20);
    out.ack(10);
    out.flush();
    expect(text(frames)).toBe('aaaaaaaaaabbbbbbbbbbcccccccccc');
  });

  it('ignores an acknowledgement of more than was sent, or less than before', () => {
    const { out } = make();
    out.add(data('abcdefghij'));
    out.flush();
    out.ack(99);
    expect(out.inFlight()).toBe(10);
    out.ack(4);
    out.ack(2);
    expect(out.inFlight()).toBe(6);
  });

  it('skips the oldest waiting output past its limit, says so when output resumes, and never holds more', () => {
    const { frames, out } = make({ frameChars: 10, windowChars: 100, queueChars: 30, flushMs: 5 });
    for (let i = 0; i < 100; i++) out.add(data('y\n'.repeat(5)));
    expect(out.waiting()).toBeLessThanOrEqual(30);
    out.flush();
    expect(out.inFlight()).toBeLessThanOrEqual(100);
    const first = String(frames[0]!.messages[0]!.data);
    expect(first.startsWith('\x1b[2m[Kestrel] Some output was skipped.\x1b[0m\r\n')).toBe(true);
    // Said once, not on every frame after it.
    out.ack(out.inFlight() + (frames.reduce((n, f) => n + f.chars, 0) - out.inFlight()));
    out.flush();
    expect(frames.slice(1).some((f) => f.messages.some((m) => String(m.data).includes('skipped')))).toBe(false);
  });

  it('never drops what is not output, and keeps it in order behind the output before it', () => {
    const { frames, out } = make();
    out.add(data('aaaaaaaaaa'));
    out.add(data('bbbbbbbbbb', 't2'));
    out.add(data('cccccccccc', 't3'));
    out.add({ type: 'term-exit', sessionId: 's1', terminalId: 't3', code: 0 });
    for (let i = 0; i < 10; i++) out.add(data('dddddddddd', 't4'));
    out.add({ type: 'term-list', sessionId: 's1', terminals: [] });
    out.flush();
    for (let round = 0; round < 20; round++) {
      out.ack(frames.reduce((n, f) => n + f.chars, 0));
      out.flush();
    }
    const types = frames.flatMap((f) => f.messages).map((m) => m.type);
    expect(types.filter((t) => t !== 'term-data')).toEqual(['term-exit', 'term-list']);
    expect(types.lastIndexOf('term-data')).toBeLessThan(types.indexOf('term-list'));
  });

  it('sends nothing after it is closed', async () => {
    vi.useFakeTimers();
    const { frames, out } = make();
    out.add(data('ab'));
    out.close();
    out.add(data('cd'));
    await vi.advanceTimersByTimeAsync(50);
    expect(frames).toEqual([]);
    expect(out.waiting()).toBe(0);
  });
});
