// Asking an agent to propose where a project keeps its version (release-lines-plan.md, B.13). An ordinary read-only
// session of the project, on any provider and under the same permission checks as every other, inspects the repository
// and ends its turn with a proposal as JSON. Kestrel reads that, tests it itself (check.ts) and gives it to the settings
// page as an unsaved draft: nothing here saves, and no agent tool can. Proposed commands are not run by this at all: an
// agent wrote them, so the person sees them first and tests them with a click. A proposal that does not hold is sent
// back once with the reason. What is under way is kept in memory, on the computer that holds the project.
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/core';
import { readReleaseLineConfig, type ReleaseLineConfig, type ReleaseSetup, type SetupStartRequest, type SourceCheck, type SourceCheckRequest } from '@kestrel/agent-contract/projects';
import { FILE_FORMATS, VERSION_PRESETS, VERSION_VARIABLE } from '@kestrel/release-lines';

/** How the session an agent inspects in stands. */
export type SetupTurn = { state: 'working' } | { state: 'done'; said: string } | { state: 'ended'; reason: string };

export interface SetupSessions {
  /** Starts a read-only session at the develop branch (empty: the project's base branch); answers its id. */
  start(projectId: string, developBranch: string, title: string, prompt: string): Promise<string>;
  reply(id: string, text: string): Promise<void>;
  look(id: string): Promise<SetupTurn>;
  /** Stops what it is doing and archives it. */
  end(id: string): Promise<void>;
  onChange(listener: () => void): () => void;
}

export interface SetupDeps {
  sessions: SetupSessions;
  check(req: SourceCheckRequest): Promise<SourceCheck>;
  limits?: { turnMs: number; lookMs: number };
}

const LIMITS = { turnMs: 10 * 60_000, lookMs: 5_000 };
const KEPT_MAX = 50;
const REASON_MAX = 600;

export const setupGone = 'That setup is not on this computer any more: Kestrel was restarted since. Ask the agent again.';
export const setupCancelled = 'Cancelled.';
const notReadable = 'The reply has no proposal Kestrel can read. End with one JSON block as described.';

const EXAMPLES = [
  '{"version": {"from": "file", "path": "package.json", "field": "version"}}',
  '{"version": {"from": "file", "path": "Cargo.toml", "field": "package.version", "format": "toml"}}',
  '{"version": {"from": "commands", "read": "make -s print-version", "set": "make set-version", "files": ["version.mk"]}}',
  '{"version": {"from": "tag", "pattern": "v{version}"}}',
  '{"version": null, "reason": "why nothing fits"}',
];

export const setupPrompt = (): string => [
  'Find out where this project keeps its own version, so Kestrel can read it and write the next one when a release is cut. Only read: change nothing, and do not run the project\'s release or publish commands.',
  '',
  'Look at the manifest files, the CI configuration, the release scripts and the latest Git tags. Choose the first of these that is true for this project:',
  `1. A file holds the version literally. Give its path from the repository root, the place in it, and its format, one of ${FILE_FORMATS.join(', ')} (left out for JSON). Places by format, as examples: ${VERSION_PRESETS.filter((p) => p.path && p.field).map((p) => `${p.path} ${p.field} (${p.format})`).join('; ')}. For "pattern", the place is the text around the version with {version} once in it; for "text", the file holds nothing but the version and the place is "".`,
  `2. The version is in several files, or is computed or inherited: give one command that prints the current version on one line, one that sets it from the environment variable ${VERSION_VARIABLE} and commits nothing, and every file the second one changes. Use the project's own scripts or tools.`,
  '3. No file holds it and releases are Git tags: give the tag\'s pattern with {version} once in it.',
  '',
  'Kestrel tests what you propose, and a person decides whether to save it. End your reply with exactly one JSON block in one of these shapes:',
  '```',
  ...EXAMPLES,
  '```',
].join('\n');

const againPrompt = (reason: string): string => `Kestrel could not use that proposal: ${reason}\n\nLook again, still only reading, and end with one JSON block of the same shape.`;

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const oneLine = (text: string): string => text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, REASON_MAX);

type Proposal = { config: ReleaseLineConfig } | { none: string } | { problem: string };

/** The last JSON object of a reply: its last fenced block, or its last line or lines when nothing is fenced. */
function lastObject(said: string): Record<string, unknown> | null {
  const blocks = [...said.matchAll(/```[a-z]*\s*\n([\s\S]*?)```/gi)].map((m) => m[1]!);
  const open = said.lastIndexOf('{"version"');
  for (const text of [...blocks.reverse(), ...(open < 0 ? [] : [said.slice(open, said.lastIndexOf('}') + 1)]), said]) {
    try {
      const value: unknown = JSON.parse(text);
      if (value && typeof value === 'object' && !Array.isArray(value) && 'version' in value) return value as Record<string, unknown>;
    } catch {
      // Not this one: the next candidate, or no proposal at all.
    }
  }
  return null;
}

/** What a reply proposes, put into the draft it started from: only the version source is the agent's to choose. */
export function proposalIn(said: string, draft: ReleaseLineConfig): Proposal {
  const found = lastObject(said);
  if (!found) return { problem: notReadable };
  if (found.version === null) return { none: oneLine(typeof found.reason === 'string' ? found.reason : '') || 'The agent found no version source in this repository.' };
  const read = readReleaseLineConfig({ ...draft, enabled: true, version: found.version });
  return read.ok ? { config: read.value } : { problem: read.reason };
}

interface Kept {
  projectId: string;
  view: ReleaseSetup;
}

export class SourceSetups {
  private readonly kept = new Map<string, Kept>();
  private readonly work = new Map<string, Promise<void>>();
  private readonly limits: { turnMs: number; lookMs: number };

  constructor(private readonly deps: SetupDeps) {
    this.limits = deps.limits ?? LIMITS;
  }

  private isLive(id: string): boolean {
    const state = this.kept.get(id)?.view.state;
    return state === 'inspecting' || state === 'testing';
  }

  /** Changes a setup still under way; one that ended (cancelled meanwhile) stays as it ended. */
  private set(id: string, change: Partial<ReleaseSetup>): boolean {
    const now = this.kept.get(id);
    if (!now || !this.isLive(id)) return false;
    this.kept.set(id, { ...now, view: { ...now.view, ...change } });
    return true;
  }

  /** Starts one; an earlier one of the same project still under way is cancelled, as nobody may be watching it. */
  async start(req: SetupStartRequest): Promise<ReleaseSetup> {
    for (const [id, k] of this.kept) if (k.projectId === req.projectId && this.isLive(id)) await this.cancel(req.projectId, id);
    const id = randomUUID();
    this.kept.set(id, { projectId: req.projectId, view: { id, state: 'inspecting', sessionId: null } });
    for (const old of [...this.kept.keys()].slice(0, Math.max(0, this.kept.size - KEPT_MAX))) if (!this.isLive(old)) this.kept.delete(old);
    let sessionId: string;
    try {
      sessionId = await this.deps.sessions.start(req.projectId, req.config.developBranch, 'Set up release versions', setupPrompt());
    } catch (error) {
      this.kept.delete(id);
      throw error;
    }
    // Cancelled (or the server closing) while the session was being made: it goes again.
    if (!this.set(id, { sessionId })) await this.endSession(sessionId);
    else this.work.set(id, this.carry(id, req, sessionId).finally(() => this.work.delete(id)));
    return this.kept.get(id)!.view;
  }

  read(projectId: string, id: string): ReleaseSetup {
    const kept = this.kept.get(id);
    if (!kept || kept.projectId !== projectId) throw new Refused(setupGone);
    return kept.view;
  }

  /** Cancels one under way and ends its session; one that ended already is answered as it is. */
  async cancel(projectId: string, id: string): Promise<ReleaseSetup> {
    const { sessionId } = this.read(projectId, id);
    if (this.set(id, { state: 'cancelled', reason: setupCancelled }) && sessionId) await this.endSession(sessionId);
    return this.read(projectId, id);
  }

  /** Waits for what is under way (tests). */
  async settled(): Promise<void> {
    while (this.work.size) await Promise.all(this.work.values());
  }

  async close(): Promise<void> {
    for (const id of this.kept.keys()) this.set(id, { state: 'cancelled', reason: setupCancelled });
    await this.settled();
  }

  private async endSession(sessionId: string): Promise<void> {
    await this.deps.sessions.end(sessionId).catch((error: unknown) => console.error('[kestrel] could not archive a version setup\'s session', sessionId, reasonOf(error)));
  }

  private async carry(id: string, req: SetupStartRequest, sessionId: string): Promise<void> {
    try {
      let problem = await this.attempt(id, req, sessionId);
      if (problem !== null && this.isLive(id)) {
        this.set(id, { state: 'inspecting' });
        await this.deps.sessions.reply(sessionId, againPrompt(problem));
        problem = await this.attempt(id, req, sessionId);
      }
      if (problem !== null) this.set(id, { state: 'failed', reason: oneLine(problem) });
    } catch (error) {
      this.set(id, { state: 'failed', reason: oneLine(reasonOf(error)) });
    }
    // Cancelling ended the session itself.
    if (this.kept.get(id)?.view.state !== 'cancelled') await this.endSession(sessionId);
  }

  /** One turn and the test of what it proposed. Answers why the proposal does not hold, or null when the setup is over. */
  private async attempt(id: string, req: SetupStartRequest, sessionId: string): Promise<string | null> {
    const said = await this.turn(id, sessionId);
    if (said === null) return null;
    const proposal = proposalIn(said, req.config);
    if ('problem' in proposal) return proposal.problem;
    if ('none' in proposal) {
      this.set(id, { state: 'failed', reason: proposal.none });
      return null;
    }
    const { config } = proposal;
    if (config.version.from === 'commands') {
      this.set(id, { state: 'proposed', config, untested: true });
      return null;
    }
    this.set(id, { state: 'testing' });
    try {
      const check = await this.deps.check({ projectId: req.projectId, config });
      this.set(id, { state: 'proposed', config, check });
      return null;
    } catch (error) {
      return reasonOf(error);
    }
  }

  /** What the agent said when its turn ended; null once the setup is over. Throws when the turn failed or took too long. */
  private async turn(id: string, sessionId: string): Promise<string | null> {
    const until = Date.now() + this.limits.turnMs;
    while (this.isLive(id)) {
      const changed = this.nextChange();
      const now = await this.deps.sessions.look(sessionId);
      if (now.state !== 'working') changed.stop();
      if (now.state === 'done') return now.said;
      if (now.state === 'ended') throw new Error(now.reason);
      if (Date.now() >= until) {
        changed.stop();
        throw new Error(`The agent did not finish within ${Math.round(this.limits.turnMs / 60_000)} minutes.`);
      }
      await changed.wait;
    }
    return null;
  }

  /** Resolves at the next change of a session, or after a moment for one that is not told. */
  private nextChange(): { wait: Promise<void>; stop: () => void } {
    let stop = (): void => undefined;
    const wait = new Promise<void>((resolve) => {
      const off = this.deps.sessions.onChange(() => stop());
      const timer = setTimeout(() => stop(), this.limits.lookMs);
      stop = () => {
        clearTimeout(timer);
        off();
        resolve();
      };
    });
    return { wait, stop: () => stop() };
  }
}
