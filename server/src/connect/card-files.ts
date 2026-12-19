// A file a card in a conversation shows, read for a phone of the account (Matt, 2026-12-10: a phone opens the files a
// session sent, by card and never by path; kestrel-connect.md, "Files a card shows, as built"). The request names a
// card; the path comes only from what the card stored, is confined again to where such a file may be, and the file
// is read only when it is a kind a phone shows (images, Markdown, PDF, plain text) and no larger than one attachment.
// Reading by path stays refused (`NEVER_REMOTE.files`).
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { sniffImage } from '../attachments/naming.ts';
import { resolveInside } from '../files.ts';
import { ownNodeEnv } from '../own-node.ts';
import { ATTACHMENT_MAX_FILE_BYTES } from '@kestrel/agent-contract/shared/attachments';
import { VIEWABLE_TYPE } from '../shared/viewable-files.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { hostPlatform } from '@kestrel/agent-host/host';
import type { Platform } from '@kestrel/agent-contract/shared/platform';

/** What a phone is answered, as `attachment.read` answers: the content type, the name, the bytes in base64. */
export interface CardFileAnswer {
  type: string;
  name: string;
  data: string;
}

export const NOT_THERE = 'That file is no longer there. It may have been moved or deleted on the computer.';
export const OPENS_AT_COMPUTER = 'This kind of file opens on the computer, not on a phone. A phone opens pictures, Markdown, PDF and plain text.';
/**
 * Windows has no open that refuses a link at the last part (libuv's O_NOFOLLOW is 0 there), so a file swapped for a
 * link after the check could be read from outside its folder. Until Kestrel has an open there that refuses reparse
 * points, a phone does not read a card's file from a Windows computer.
 */
export const NOT_ON_WINDOWS = 'A phone cannot open this file from a Windows computer yet: Kestrel cannot read it there without risking a link out of its folder. Open it on the computer.';
export const TOO_LARGE = `That file is larger than ${ATTACHMENT_MAX_FILE_BYTES / 1024 / 1024} MB, so it opens on the computer, not on a phone.`;

type PhoneKind = 'image' | 'markdown' | 'pdf' | 'text';
const KIND_BY_EXTENSION: Readonly<Record<string, PhoneKind>> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image',
  md: 'markdown', markdown: 'markdown', mdown: 'markdown',
  pdf: 'pdf',
  txt: 'text', text: 'text', log: 'text',
};

/** The kind a phone shows a file as, by the name of the real file; null for any other. SVG is not one: it can carry script. */
export function phoneKind(path: string): PhoneKind | null {
  const name = path.split(/[\\/]/).at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? (KIND_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null) : null;
}

/** The content type the bytes are sent as, or null when they are not what the name says (a picture that is not one, a PDF that is not one, text with NULs). */
function typeOf(kind: PhoneKind, bytes: Buffer): string | null {
  if (kind === 'image') return sniffImage(bytes);
  if (kind === 'pdf') return bytes.subarray(0, 5).toString('latin1') === '%PDF-' ? VIEWABLE_TYPE.pdf : null;
  if (bytes.includes(0)) return null;
  return kind === 'markdown' ? VIEWABLE_TYPE.markdown : 'text/plain; charset=utf-8';
}

/** Where a stored path is, inside one of the roots: the root's real path, and the real path's parts below it. */
export interface Confined {
  root: string;
  parts: string[];
}

/** The real path of `stored` inside one of `roots`, as its root and parts; null when gone, or (a symlink) out of all of them. */
export function confinedPath(stored: string, roots: readonly string[]): Confined | null {
  for (const root of roots) {
    if (!existsSync(root)) continue;
    try {
      const real = resolveInside(root, stored);
      const base = realpathSync(root);
      const parts = relative(base, real).split(sep);
      if (parts.length === 0 || parts.some((p) => p === '' || p === '.' || p === '..')) continue;
      return { root: base, parts };
    } catch {
      // Not under this root (or not there at all); try the next.
    }
  }
  return null;
}

/** How long the reader may take before it is stopped and the file is said to be no longer there. */
const READ_TIMEOUT_MS = 15_000;
const EXIT_NOT_THERE = 2;
const EXIT_TOO_LARGE = 3;

/**
 * The reader, run as a child process of Kestrel's own Node (the server's `process.execPath`; in the app that is
 * Electron's, given `ELECTRON_RUN_AS_NODE` back by `ownNodeEnv` so it starts as Node). Node has no open-beneath (`openat`), so the walk
 * holds each folder as the process's working folder, which is held by inode, never by path: from the filesystem's root
 * down through the root's real path and then the file's parts, each part is lstat'd (a link is refused), entered, and
 * `.` must then be that very inode. No part of the path is ever resolved by name in one go. A folder swapped at any moment of
 * the walk is caught, because `.` cannot be redirected. The last part is opened relative to the folder held, not
 * following a link and not waiting on a pipe, must be an ordinary file, and at most the cap and one byte are read.
 * Arguments: the cap, the root, the parts. Exit 2: not there; 3: too large.
 */
const READER = `
const fs = require('fs');
const path = require('path');
const c = fs.constants;
const [limitText, root, ...below] = process.argv.slice(1);
const limit = Number(limitText);
const out = (code) => process.exit(code);
try {
  const top = path.parse(root).root;
  const parts = [...path.relative(top, root).split(path.sep).filter(Boolean), ...below];
  process.chdir(top);
  for (const part of parts.slice(0, -1)) {
    if (part === '.' || part === '..') out(${EXIT_NOT_THERE});
    const entry = fs.lstatSync(part);
    if (!entry.isDirectory()) out(${EXIT_NOT_THERE});
    process.chdir(part);
    const now = fs.statSync('.');
    if (now.dev !== entry.dev || now.ino !== entry.ino) out(${EXIT_NOT_THERE});
  }
  const fd = fs.openSync(parts[parts.length - 1], c.O_RDONLY | (c.O_NOFOLLOW || 0) | (c.O_NONBLOCK || 0));
  const opened = fs.fstatSync(fd);
  if (!opened.isFile()) out(${EXIT_NOT_THERE});
  if (opened.size > limit) out(${EXIT_TOO_LARGE});
  const buffer = Buffer.alloc(limit + 1);
  let filled = 0;
  while (filled < buffer.length) {
    const read = fs.readSync(fd, buffer, filled, buffer.length - filled, filled);
    if (read === 0) break;
    filled += read;
  }
  if (filled > limit) out(${EXIT_TOO_LARGE});
  process.stdout.write(buffer.subarray(0, filled));
} catch {
  out(${EXIT_NOT_THERE});
}
`;

/** Runs the reader on a confined path: the bytes, or a refusal. Never more than the cap and one byte is taken in. */
function readConfined({ root, parts }: Confined, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', READER, '--', String(limit), root, ...parts], { stdio: ['ignore', 'pipe', 'ignore'], env: ownNodeEnv(process.env) });
    const chunks: Buffer[] = [];
    let taken = 0;
    let over = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), READ_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      taken += chunk.length;
      if (taken > limit) {
        over = true;
        child.kill('SIGKILL');
        return;
      }
      chunks.push(chunk);
    });
    child.on('error', () => {
      clearTimeout(timer);
      reject(new Refused(NOT_THERE));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (over || code === EXIT_TOO_LARGE) reject(new Refused(TOO_LARGE));
      else if (code !== 0) reject(new Refused(NOT_THERE));
      else resolve(Buffer.concat(chunks));
    });
  });
}

/** Test seams: a step between the check and the read, the cap (one attachment's size), and the platform (`hostPlatform`). */
export interface ReadOptions {
  afterCheck?: () => void | Promise<void>;
  limit?: number;
  platform?: Platform;
}

/**
 * Reads the file a card stored at `stored`, confined to `roots`, for a phone; each refusal says what the person can do.
 * The path is confined here to choose the root and parts; the read itself walks them again by inode (`READER`), so what
 * is read is inside the root whatever changes meanwhile.
 */
export async function readCardFile(stored: string, name: string, roots: readonly string[], options: ReadOptions = {}): Promise<CardFileAnswer> {
  if ((options.platform ?? hostPlatform()) === 'windows') throw new Refused(NOT_ON_WINDOWS);
  const limit = options.limit ?? ATTACHMENT_MAX_FILE_BYTES;
  const confined = confinedPath(stored, roots);
  if (!confined) throw new Refused(NOT_THERE);
  const kind = phoneKind(confined.parts[confined.parts.length - 1]!);
  if (!kind) throw new Refused(OPENS_AT_COMPUTER);
  await options.afterCheck?.();
  const bytes = await readConfined(confined, limit);
  const type = typeOf(kind, bytes);
  if (!type) throw new Refused(OPENS_AT_COMPUTER);
  return { type, name, data: bytes.toString('base64') };
}
