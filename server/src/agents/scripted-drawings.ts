// SCRIPTED: a design stage that hands over drawings (agents/scripted.ts), so the design card's one decision per drawing
// can be tried by hand with fake data: a stage whose prompt says "/drawings" draws three screens, each in light and dark,
// and hands them over with send_file; sent back, it redraws only the drawings the note names beside them. The pictures
// are made here (a small PNG of a tide curve), so nothing is read from outside.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SCRIPTED_DRAWINGS = ['North Beach', 'Marina Pier', 'Station index'] as const;

const W = 480;
const H = 270;

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** A picture of a tide curve: its phase from the drawing, its colours from the appearance, a darker band on a redraw. */
export function drawingPng(index: number, dark: boolean, pass: number): Buffer {
  const bg = dark ? 30 : 248;
  const ink = dark ? 220 : 40;
  const rows: Buffer[] = [];
  for (let y = 0; y < H; y++) {
    const row = Buffer.alloc(1 + W * 3, bg);
    row[0] = 0;
    for (let x = 0; x < W; x++) {
      const curve = H / 2 + Math.sin((x / W) * Math.PI * (2 + index) + index) * (H / 4);
      const onCurve = Math.abs(y - curve) < 2;
      const band = y < 28 && x < 60 + pass * 40;
      const v = onCurve || band ? ink : y === H - 30 ? (dark ? 70 : 210) : bg;
      row.fill(v, 1 + x * 3, 4 + x * 3);
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(W, 0);
  header.writeUInt32BE(H, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

/** The drawings a message asks for: all three on the stage's first turn, else those a send-back names beside a note. */
export function drawingsAsked(text: string, first: boolean): string[] {
  if (first) return [...SCRIPTED_DRAWINGS];
  const named = SCRIPTED_DRAWINGS.filter((name) => text.includes(`“${name}”:`));
  return named.length ? named : [...SCRIPTED_DRAWINGS];
}

/** Write each asked drawing in light and dark into the folder; the files to hand over, with their captions. */
export function writeDrawings(directory: string, names: readonly string[], pass: number): { path: string; caption: string }[] {
  return names.flatMap((name) => {
    const index = SCRIPTED_DRAWINGS.indexOf(name as (typeof SCRIPTED_DRAWINGS)[number]);
    return (['light', 'dark'] as const).map((scheme) => {
      const path = `${name.toLowerCase().replace(/\s+/g, '-')}-${scheme}.png`;
      writeFileSync(join(directory, path), drawingPng(index, scheme === 'dark', pass));
      return { path, caption: `${name} · ${scheme}` };
    });
  });
}
