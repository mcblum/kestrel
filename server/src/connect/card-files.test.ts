// The reader behind file.read and design.shotRead (card-files.ts): what it does when the file changes under it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NOT_ON_WINDOWS, NOT_THERE, readCardFile, TOO_LARGE } from './card-files.ts';

const folder = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `kestrel-${name}-`)));
const text = (answer: { data: string }) => Buffer.from(answer.data, 'base64').toString();

describe.skipIf(process.platform === 'win32')('readCardFile when the file changes under it', () => {
  it('reads a file several folders down', async () => {
    const root = folder('root');
    mkdirSync(join(root, 'a', 'b'), { recursive: true });
    writeFileSync(join(root, 'a', 'b', 'notes.md'), 'inside');
    expect(text(await readCardFile(join(root, 'a', 'b', 'notes.md'), 'notes.md', [root]))).toBe('inside');
  });

  it('refuses a folder above the file swapped for a link out of the roots after the check, the link left in place', async () => {
    const root = folder('root');
    const outside = folder('outside');
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'docs', 'notes.md'), 'inside');
    writeFileSync(join(outside, 'notes.md'), 'secret');
    const swap = () => {
      renameSync(join(root, 'docs'), join(root, 'docs-before'));
      symlinkSync(outside, join(root, 'docs'));
    };
    await expect(readCardFile(join(root, 'docs', 'notes.md'), 'notes.md', [root], { afterCheck: swap })).rejects.toThrow(NOT_THERE);
  });

  it('refuses a folder above the file swapped for a link and swapped back while the reader walks: what is read never followed a link', async () => {
    const root = folder('root');
    const outside = folder('outside');
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'docs', 'notes.md'), 'inside');
    writeFileSync(join(outside, 'notes.md'), 'secret');
    // The flipping starts only once a read has passed confinement (`afterCheck`), with the link in place as the reader
    // starts, and goes on, a flip a turn of the event loop, until that read has ended.
    let flips = 0;
    let flipping = false;
    let flipper: Promise<void> = Promise.resolve();
    const toLink = () => {
      renameSync(join(root, 'docs'), join(root, 'docs-real'));
      symlinkSync(outside, join(root, 'docs'));
    };
    const toReal = () => {
      rmSync(join(root, 'docs'));
      renameSync(join(root, 'docs-real'), join(root, 'docs'));
    };
    const startFlipping = () => {
      flipping = true;
      toLink();
      flipper = (async () => {
        let linked = true;
        while (flipping) {
          await new Promise((r) => setImmediate(r));
          if (!flipping) break;
          if (linked) toReal();
          else toLink();
          linked = !linked;
          flips += 1;
        }
        if (linked) toReal();
      })();
    };
    for (let i = 0; i < 10; i++) {
      flips = 0;
      const answer = await readCardFile(join(root, 'docs', 'notes.md'), 'notes.md', [root], { afterCheck: startFlipping }).catch((e: Error) => e);
      const during = flips;
      flipping = false;
      await flipper;
      // The folder changed while the reader ran; whatever it answered, it was never the file outside.
      expect(during).toBeGreaterThanOrEqual(2);
      if (answer instanceof Error) expect(answer.message).toBe(NOT_THERE);
      else expect(text(answer)).toBe('inside');
    }
  }, 30_000);

  it('reads the file the path names when it is replaced inside the roots after the check', async () => {
    const root = folder('root');
    writeFileSync(join(root, 'notes.md'), 'first');
    expect(text(await readCardFile(join(root, 'notes.md'), 'notes.md', [root], { afterCheck: () => writeFileSync(join(root, 'notes.md'), 'second') }))).toBe('second');
  });

  it('refuses a last part swapped for a link out after the check', async () => {
    const root = folder('root');
    const outside = folder('outside');
    writeFileSync(join(root, 'notes.md'), 'inside');
    writeFileSync(join(outside, 'secret.md'), 'secret');
    const swap = () => {
      rmSync(join(root, 'notes.md'));
      symlinkSync(join(outside, 'secret.md'), join(root, 'notes.md'));
    };
    await expect(readCardFile(join(root, 'notes.md'), 'notes.md', [root], { afterCheck: swap })).rejects.toThrow(NOT_THERE);
  });

  it('refuses a named pipe at once, without waiting for a writer', async () => {
    const root = folder('root');
    execFileSync('mkfifo', [join(root, 'log.txt')]);
    await expect(readCardFile(join(root, 'log.txt'), 'log.txt', [root])).rejects.toThrow(NOT_THERE);
  }, 5000);

  it('refuses a file over the cap, and one that grew past it after the check', async () => {
    const root = folder('root');
    writeFileSync(join(root, 'big.txt'), 'a'.repeat(100));
    await expect(readCardFile(join(root, 'big.txt'), 'big.txt', [root], { limit: 10 })).rejects.toThrow(TOO_LARGE);
    writeFileSync(join(root, 'grows.txt'), 'small');
    await expect(readCardFile(join(root, 'grows.txt'), 'grows.txt', [root], { limit: 10, afterCheck: () => writeFileSync(join(root, 'grows.txt'), 'a'.repeat(50)) })).rejects.toThrow(TOO_LARGE);
  });
});

it('refuses on Windows, where no open refuses a link at the last part, before anything is looked at', async () => {
  const root = folder('root');
  writeFileSync(join(root, 'notes.md'), 'inside');
  await expect(readCardFile(join(root, 'notes.md'), 'notes.md', [root], { platform: 'windows' })).rejects.toThrow(NOT_ON_WINDOWS);
  if (process.platform !== 'win32') expect(text(await readCardFile(join(root, 'notes.md'), 'notes.md', [root], { platform: 'linux' }))).toBe('inside');
});
