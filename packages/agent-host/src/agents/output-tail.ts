const TAIL_BYTES = 4000;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** Keeps the last few KB written to a stream. */
export class Tail {
  private text = '';
  push(chunk: string): void {
    this.text = (this.text + chunk.replace(ANSI, '')).slice(-TAIL_BYTES);
  }
  toString(): string {
    return this.text.trim();
  }
}
