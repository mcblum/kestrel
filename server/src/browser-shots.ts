// A browser screenshot kept as a file, so an agent can hand it over by path (`send_file`, `verify_report`): the one
// place both browsers keep theirs, a worker node's headless one (headless-browser/) and the window's pane
// (browser-tools.ts). In Kestrel's scratch folder, one folder a session, the newest `SHOTS_KEPT`.
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** As many screenshots as a session's folder keeps; older ones are deleted. */
export const SHOTS_KEPT = 20;

/** Where a session's screenshots are kept. */
export const shotsDirOf = (dataDir: string, sessionId: string): string => join(dataDir, 'scratch', 'browser', sessionId);

/** The picture written into `dir`, the oldest past `SHOTS_KEPT` deleted: its path, or null when it could not be written. */
export function keepScreenshot(dir: string, bytes: Buffer, at: number): string | null {
  try {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `screenshot-${at}.png`);
    writeFileSync(path, bytes);
    const shots = readdirSync(dir)
      .filter((f) => /^screenshot-\d+\.png$/.test(f))
      .map((f) => ({ f, at: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at || b.f.localeCompare(a.f));
    for (const old of shots.slice(SHOTS_KEPT)) rmSync(join(dir, old.f), { force: true });
    return path;
  } catch {
    return null;
  }
}
