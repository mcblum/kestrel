// "Open in <editor>" and "Show in Finder" for one file of a session another computer runs. No app here can open that
// computer's disk, so the file is brought over the funnel (`session.fileCopy`, confined there) and a copy of it is opened
// or shown here. The copy is read-only and in a private temporary folder of its own: an edit to it would never reach the
// session, so an editor says so instead of losing it. It is never marked executable, and one that would run when opened
// is shown in its folder instead, as for a project's file (shared/runs-when-opened.ts).
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_EDITOR_ID } from '@kestrel/agent-contract/core';
import { sanitizeName } from '../attachments/naming.ts';
import { askedFile, launchFile, openInDefaultApp, type FileOpenAnswer, type FileOpenDeps } from '../file-open-api.ts';
import type { RemoteRouteAnswer } from './remote-actions.ts';

export type OpenElsewhereDeps = Pick<FileOpenDeps, 'canOpen' | 'editors' | 'run' | 'platform' | 'launch'> & {
  /** The file at `path` there, as the session's `file-copy` route answers it; a refusal with its reason. */
  bring(path: string): Promise<RemoteRouteAnswer>;
  /** That computer's name, for the words. */
  machine: string;
};

const COPY_FOLDER = 'kestrel-copy-';
const READ_ONLY = 0o400;

/** Writes the read-only copy, under the file's own name made safe for this computer. */
function writeCopy(path: string, bytes: Buffer): string {
  const target = join(mkdtempSync(join(tmpdir(), COPY_FOLDER)), sanitizeName(path));
  writeFileSync(target, bytes, { mode: 0o600, flag: 'wx' });
  chmodSync(target, READ_ONLY);
  return target;
}

/** Whether that computer runs a Kestrel from before `session.fileCopy`: its list refuses it in words meant for a phone. */
const isUnknownThere = (body: unknown): boolean => String((body as { error?: unknown } | undefined)?.error ?? '').includes('not something Kestrel Connect does');

/** Answers `open-file` or `reveal-file` for a session on another computer; null when it is another route. */
export async function openElsewhereRoute(parts: readonly string[], method: string, readBody: () => Promise<Record<string, unknown>>, deps: OpenElsewhereDeps): Promise<FileOpenAnswer | null> {
  const asked = await askedFile(parts, method, readBody, deps);
  if (!asked || 'status' in asked) return asked;
  const brought = await deps.bring(asked.path);
  if (!('bytes' in brought)) return isUnknownThere(brought.body) ? { status: 409, body: { error: `Update Kestrel on ${deps.machine} to open its files on this computer.` } } : brought;
  const copy = writeCopy(asked.path, brought.bytes);
  return asked.editor?.id === DEFAULT_EDITOR_ID ? openInDefaultApp(deps, copy) : launchFile(deps, copy, asked.editor);
}
