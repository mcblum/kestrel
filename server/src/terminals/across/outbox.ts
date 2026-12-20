// What one channel's terminal socket says, on its way to the desk that shows it (protocol.ts). Output is gathered for a
// moment and sent in frames of at most FRAME_CHARS; no more than WINDOW_CHARS go unacknowledged, and no more than
// QUEUE_CHARS wait behind them. A shell printing faster than the link carries it (`yes`) loses its oldest waiting output,
// and the terminal says so in Kestrel's dimmed line when it resumes; everything that is not output (an exit, a list, a
// new tab) always goes. Neither side's memory grows with the burst.
import { noticeLine } from '../terminals.ts';
import { FLUSH_MS, FRAME_CHARS, QUEUE_CHARS, WINDOW_CHARS } from './protocol.ts';

type Message = Record<string, unknown>;

export interface OutboxOptions {
  frameChars?: number;
  windowChars?: number;
  queueChars?: number;
  flushMs?: number;
}

export interface OutFrame {
  seq: number;
  messages: Message[];
  chars: number;
}

const isData = (m: Message): m is Message & { data: string; terminalId: string } => m.type === 'term-data' && typeof m.data === 'string';
const keyOf = (m: Message) => `${String(m.terminalId)}|${String(m.attach)}`;

export class Outbox {
  private queue: Message[] = [];
  private queuedChars = 0;
  private sent = 0;
  private acked = 0;
  private seq = 0;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  /** Attachments whose output was skipped and whose next output says so. */
  private readonly skipped = new Set<string>();
  private readonly frameChars: number;
  private readonly windowChars: number;
  private readonly queueChars: number;
  private readonly flushMs: number;

  constructor(private readonly send: (frame: OutFrame) => void, private readonly skippedText: string, options: OutboxOptions = {}) {
    this.frameChars = options.frameChars ?? FRAME_CHARS;
    this.windowChars = options.windowChars ?? WINDOW_CHARS;
    this.queueChars = options.queueChars ?? QUEUE_CHARS;
    this.flushMs = options.flushMs ?? FLUSH_MS;
  }

  /** Characters of output waiting here; for tests. */
  waiting(): number {
    return this.queuedChars;
  }

  /** Characters sent and not yet acknowledged; for tests. */
  inFlight(): number {
    return this.sent - this.acked;
  }

  add(message: Message): void {
    if (this.closed) return;
    if (isData(message)) this.addData(message);
    else this.queue.push(message);
    this.schedule();
  }

  /** The desk has passed this many characters (cumulative) to its window. An old or impossible count changes nothing. */
  ack(total: number): void {
    if (total <= this.acked || total > this.sent) return;
    this.acked = total;
    this.schedule();
  }

  /** Sends what the window allows now. Called by the timer; tests call it so they need not wait. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    while (!this.closed && this.queue.length) {
      const frame = this.take();
      if (!frame.messages.length) return;
      this.send({ seq: ++this.seq, ...frame });
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
    this.queuedChars = 0;
    this.skipped.clear();
  }

  private addData(message: Message & { data: string }): void {
    const last = this.queue[this.queue.length - 1];
    // Joined to the output just before it for the same attachment, up to a frame.
    if (last && isData(last) && keyOf(last) === keyOf(message) && last.data.length + message.data.length <= this.frameChars) {
      this.queue[this.queue.length - 1] = { ...last, data: last.data + message.data };
    } else {
      // A single write larger than a frame goes in frame-sized pieces.
      for (let at = 0; at < message.data.length; at += this.frameChars) this.queue.push({ ...message, data: message.data.slice(at, at + this.frameChars) });
    }
    this.queuedChars += message.data.length;
    this.trim();
  }

  /** Past QUEUE_CHARS, the oldest waiting output goes. */
  private trim(): void {
    while (this.queuedChars > this.queueChars) {
      const at = this.queue.findIndex(isData);
      if (at < 0) return;
      const dropped = this.queue[at] as Message & { data: string };
      this.queue.splice(at, 1);
      this.queuedChars -= dropped.data.length;
      this.skipped.add(keyOf(dropped));
    }
  }

  /** The next frame: messages in order, output only while the window and the frame have room. */
  private take(): { messages: Message[]; chars: number } {
    const messages: Message[] = [];
    let chars = 0;
    while (this.queue.length) {
      const next = this.queue[0]!;
      if (isData(next)) {
        const key = keyOf(next);
        const data = this.skipped.has(key) ? noticeLine(this.skippedText) + next.data : next.data;
        const room = Math.min(this.frameChars - chars, this.windowChars - (this.sent - this.acked));
        // Kestrel's line may take a piece past a frame; it still goes when nothing else is out, so it cannot stall.
        if (data.length > room && !(chars === 0 && this.sent === this.acked)) break;
        this.queue.shift();
        this.queuedChars -= next.data.length;
        this.skipped.delete(key);
        messages.push({ ...next, data });
        chars += data.length;
        this.sent += data.length;
      } else {
        messages.push(this.queue.shift()!);
      }
    }
    return { messages, chars };
  }

  private schedule(): void {
    if (this.timer || this.closed || !this.queue.length) return;
    this.timer = setTimeout(() => this.flush(), this.flushMs);
    this.timer.unref?.();
  }
}
