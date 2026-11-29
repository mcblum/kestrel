// For tests only: a zip made in memory from named entries, deflated, so a test of the export's reader
// needs no zip program and no binary file in the repository. The made-up export is
// shared/fixtures/claude-ai-export/, unzipped; `exportZips` writes its two zips as claude.ai names them.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const FIXTURE = join(import.meta.dirname, '..', 'shared', 'fixtures', 'claude-ai-export');

/** A zip of `entries` (name → content), each deflated. `lie` gives an entry a smaller size in its header than it has. */
export function zipOf(entries: Record<string, string | Buffer>, lie?: { entry: string; size: number }): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const packed = deflateRawSync(data);
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const size = lie?.entry === name ? lie.size : data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** The made-up export's files: `conversations.json` and each `projects/<uuid>.json`. */
export function fixtureEntries(): { conversations: string; projects: Record<string, string> } {
  const projects = Object.fromEntries(readdirSync(join(FIXTURE, 'projects')).filter((n) => n.endsWith('.json')).map((n) => [`projects/${n}`, readFileSync(join(FIXTURE, 'projects', n), 'utf8')]));
  return { conversations: readFileSync(join(FIXTURE, 'conversations.json'), 'utf8'), projects };
}

/** Writes the made-up export's two zips into `dir`, as claude.ai names them; answers their paths. */
export function exportZips(dir: string, change?: (chats: unknown[]) => unknown[]): { conversations: string; projects: string } {
  const entries = fixtureEntries();
  const conversations = join(dir, 'conversations-000.zip');
  const projects = join(dir, 'projects-000.zip');
  const chats = JSON.parse(entries.conversations) as unknown[];
  writeFileSync(conversations, zipOf({ 'conversations.json': JSON.stringify(change ? change(chats) : chats) }));
  writeFileSync(projects, zipOf(entries.projects));
  return { conversations, projects };
}
