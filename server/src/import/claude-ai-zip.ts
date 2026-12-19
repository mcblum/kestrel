// Reading claude.ai's export where it is (docs/designs/import.md, section 8): the zips the user picked, or
// the folder they are in. Only `conversations-*.zip` and `projects-*.zip` are read; the format is
// shared/claude-ai-export.ts. A zip is untrusted input: it is read through yauzl (a small, well-known
// reader; borrow, do not build), its entries are never written to disk, only the entries the export holds
// are read, into memory, each bounded (yauzl also checks each entry's real size against its header), and
// a file that is not one of these is refused saying what was expected. Nothing is fetched from claude.ai.
import { readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import { CONVERSATIONS_ENTRY, EXPECTED_FILES, EXPORT_ZIP, parseConversations, parseProject, PROJECT_ENTRY, PROJECTS_MAX, type ClaudeChat, type ClaudeProject } from '@kestrel/agent-contract/shared/claude-ai-export';

/** How much is read of an export, at most. */
export interface ExportLimits {
  /** `conversations.json`, uncompressed (the real one was 10.9 MB). */
  conversationsBytes: number;
  /** One `projects/<uuid>.json`, uncompressed. */
  projectBytes: number;
  /** Entries a zip may list. */
  entries: number;
  /** Everything read from one zip together, uncompressed: many Projects each within `projectBytes` still stop here. */
  zipBytes: number;
}

export const EXPORT_LIMITS: ExportLimits = { conversationsBytes: 256 * 1024 * 1024, projectBytes: 64 * 1024 * 1024, entries: PROJECTS_MAX + 100, zipBytes: 512 * 1024 * 1024 };

/** What the picked files hold, read and checked. */
export interface ClaudeExport {
  /** The zips read. */
  files: string[];
  chats: ClaudeChat[];
  projects: ClaudeProject[];
  /** Files that were not read, and chats in them that could not be, each with why. */
  refused: { file: string; reason: string; chat?: { id: string; title: string } }[];
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function openZip(path: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => yauzl.open(path, { lazyEntries: true, autoClose: true, validateEntrySizes: true, decodeStrings: true }, (error, zip) => (error || !zip ? reject(error ?? new Error('no zip')) : resolve(zip))));
}

/** One entry's bytes, refused past `max` whatever its header said. */
function readEntry(zip: ZipFile, entry: Entry, max: number): Promise<Buffer> {
  if (entry.uncompressedSize > max) return Promise.reject(new Error(`${entry.fileName} is ${Math.round(entry.uncompressedSize / 1024 / 1024)} MB; Kestrel reads at most ${Math.round(max / 1024 / 1024)} MB of it.`));
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) return reject(error ?? new Error('unreadable entry'));
      const parts: Buffer[] = [];
      let size = 0;
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > max) stream.destroy(new Error(`${entry.fileName} is larger than the ${Math.round(max / 1024 / 1024)} MB Kestrel reads of it.`));
        else parts.push(chunk);
      });
      stream.on('error', reject);
      stream.on('end', () => resolve(Buffer.concat(parts)));
    });
  });
}

type Kind = 'conversations' | 'projects';

/**
 * The entries of one zip that the export holds, as parsed JSON, by kind: the conversations entry, or the
 * Projects. Entries that are neither are not opened. Rejects for a file that is not a zip, or a zip past the limits.
 */
async function readZip(path: string, limits: ExportLimits): Promise<{ kind: Kind | null; values: { entry: string; value: unknown }[] }> {
  const zip = await openZip(path);
  if (zip.entryCount > limits.entries) {
    zip.close();
    throw new Error(`it lists ${zip.entryCount} entries; an export's zip has at most ${limits.entries}.`);
  }
  return new Promise((resolve, reject) => {
    const values: { entry: string; value: unknown }[] = [];
    let kind: Kind | null = null;
    /** What is left of `zipBytes` for the entries still to read. */
    let left = limits.zipBytes;
    const fail = (error: unknown) => {
      zip.close();
      reject(error);
    };
    zip.on('error', fail);
    zip.on('end', () => resolve({ kind, values }));
    zip.on('entry', (entry: Entry) => {
      const name = entry.fileName;
      const which: Kind | null = name === CONVERSATIONS_ENTRY ? 'conversations' : PROJECT_ENTRY.test(name) ? 'projects' : null;
      if (!which || (kind !== null && kind !== which)) return zip.readEntry();
      kind = which;
      const own = which === 'conversations' ? limits.conversationsBytes : limits.projectBytes;
      if (left < Math.min(own, entry.uncompressedSize)) return fail(new Error(`its entries come to more than the ${Math.round(limits.zipBytes / 1024 / 1024)} MB Kestrel reads of one zip, at most.`));
      readEntry(zip, entry, Math.min(own, left))
        .then((bytes) => {
          left -= bytes.length;
          try {
            values.push({ entry: name, value: JSON.parse(bytes.toString('utf8')) });
          } catch {
            throw new Error(`${name} in it is not valid JSON.`);
          }
          zip.readEntry();
        })
        .catch(fail);
    });
    zip.readEntry();
  });
}

/** The zips to read: each picked file, and in a picked folder the export's two kinds by name, in order. */
function zipsOf(paths: readonly string[], refused: ClaudeExport['refused']): string[] {
  const zips: string[] = [];
  for (const path of paths) {
    let isDir = false;
    try {
      isDir = statSync(path).isDirectory();
    } catch {
      refused.push({ file: path, reason: `${basename(path)} is not there any more. ${EXPECTED_FILES}` });
      continue;
    }
    if (!isDir) {
      zips.push(path);
      continue;
    }
    const found = readdirSync(path).filter((name) => EXPORT_ZIP.test(name)).sort().map((name) => join(path, name));
    if (found.length === 0) refused.push({ file: path, reason: `${basename(path)} has no conversations or projects zip of a claude.ai export in it. ${EXPECTED_FILES}` });
    zips.push(...found);
  }
  return [...new Set(zips)];
}

/**
 * Reads the picked zips, or their folder, in place: every chat and Project they hold, checked, a category
 * in several parts read as one (a chat or Project that appears twice is taken once). A file that is not
 * one of the export's two is refused, saying what was expected; the others are still read.
 */
export async function readClaudeExport(paths: readonly string[], limits: ExportLimits = EXPORT_LIMITS): Promise<ClaudeExport> {
  const refused: ClaudeExport['refused'] = [];
  const files: string[] = [];
  const chats = new Map<string, ClaudeChat>();
  const projects = new Map<string, ClaudeProject>();
  for (const zip of zipsOf(paths, refused)) {
    const name = basename(zip);
    let read: Awaited<ReturnType<typeof readZip>>;
    try {
      read = await readZip(zip, limits);
    } catch (error) {
      const why = reason(error);
      refused.push({ file: zip, reason: /end of central directory|invalid signature|not a zip/i.test(why) ? `${name} is not a zip file. ${EXPECTED_FILES}` : `${name} could not be read: ${why}` });
      continue;
    }
    if (!read.kind) {
      refused.push({ file: zip, reason: `${name} is not the conversations or projects zip of a claude.ai export. ${EXPECTED_FILES}` });
      continue;
    }
    files.push(zip);
    if (read.kind === 'conversations') {
      const parsed = parseConversations(read.values[0]?.value);
      if ('refused' in parsed) {
        refused.push({ file: zip, reason: `${name}: ${parsed.refused}` });
        continue;
      }
      for (const chat of parsed.chats) if (!chats.has(chat.id)) chats.set(chat.id, chat);
      for (const u of parsed.unread) refused.push({ file: zip, reason: u.reason, chat: { id: u.id, title: u.title } });
      continue;
    }
    for (const { entry, value } of read.values) {
      const project = parseProject(value, entry);
      if ('refused' in project) refused.push({ file: zip, reason: project.refused });
      else if (!projects.has(project.id)) projects.set(project.id, project);
    }
  }
  return { files, chats: [...chats.values()], projects: [...projects.values()], refused };
}
