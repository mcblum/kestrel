// The four artifact tools (docs/designs/kestrel-artifacts.md, section 4), one host for every provider: who may reach
// which scope, the held rule of section 8 as far as step 1 goes, the card and its receipt. The rules about the record
// are shared/artifacts.ts; the bytes are artifacts/store.ts.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { KestrelToolHost, ToolResult } from '@kestrel/agent-contract';
import { Refused } from '@kestrel/agent-contract/core';
import {
  ARTIFACT_DESCRIPTION_MAX,
  ARTIFACT_LIST_PAGE,
  ARTIFACT_VERSION_MAX_BYTES,
  ARTIFACT_WORDS,
  ARTIFACT_WORDS_MAX,
  artifactDescription,
  artifactExpiryFrom,
  artifactKind,
  expiresAt,
  artifactName,
  artifactNameKey,
  artifactNameProblem,
  currentVersion,
  findVersion,
  isHeld,
  isRemoved,
  isRunnable,
  keptVersions,
  kindLabel,
  makerLine,
  readAnswer,
  sameScope,
  scopeKey,
  versionNumber,
  type ArtifactCard,
  type ArtifactExpiryInput,
  type ArtifactMaker,
  type ArtifactReceipt,
  type ArtifactRecord,
  type ArtifactScope,
  type ArtifactVersion,
} from '@kestrel/agent-contract/artifacts';
import { isShared } from '@kestrel/agent-contract/artifacts';
import type { ArtifactStore } from './store.ts';

/** What the tools need to know about the session that calls them. */
export interface ArtifactSession {
  sessionId: string;
  title: string;
  agent: string;
  /** A review of somebody else's pull request: no artifacts at all. */
  othersReview: boolean;
  /** A read-only purpose (drafting, the foreman): reads, never saves or removes. */
  readsOnly: boolean;
  /** Its project as an artifact scope (Vault's project id), with the name it is shown by; null when it has none. */
  project: { id: string; name: string } | null;
  /** The factories it may reach: its run's, else those its project is in. */
  factories: readonly { id: string; name: string }[];
  /** The run it is a stage of, here; null otherwise. */
  stage: { run: string; stage: string; factory: string | null } | null;
  factoriesOn: boolean;
}

export interface ArtifactToolsDeps {
  store: ArtifactStore;
  session(sessionId: string): Promise<ArtifactSession>;
  /** A file the agent names, confined to the folders `send_file` takes (Display.fileFor). */
  fileFor(sessionId: string, path: string): Promise<{ path: string; size: number }>;
  attachmentsDir(sessionId: string): string;
  /** Whether the conversation already shows a card with this id. */
  hasCard(sessionId: string, cardId: string): boolean;
  showCard(sessionId: string, card: { type: 'card'; id: string; artifact?: ArtifactCard; artifactReceipt?: ArtifactReceipt }): void;
  /** How a scope is named to the user ("Kestrel", "Release engineering", "Account"). */
  scopeName(scope: ArtifactScope): Promise<string>;
  /** Whether a workflow of the scope's factory names this name now: such a name is held (section 8). */
  namedNow?(scope: ArtifactScope, name: string): Promise<boolean>;
  /** A held artifact's waiting version, saved by this session: its card, which never blocks (artifacts/proposal-kind.ts). */
  proposeHeld?(sessionId: string, record: ArtifactRecord, version: ArtifactVersion): Promise<void>;
}

type Tools = Required<Pick<KestrelToolHost, 'artifactSave' | 'artifactList' | 'artifactRead' | 'artifactRemove'>>;

export const artifactCardId = (artifactId: string): string => `artifact-${artifactId}`;

const failed = (error: unknown): ToolResult => ({ isError: true, text: error instanceof Error ? error.message : String(error) });

export class ArtifactTools {
  constructor(private readonly deps: ArtifactToolsDeps) {}

  hostFor(sessionId: string): Tools {
    const run = <A>(work: (s: ArtifactSession, args: A) => Promise<ToolResult>) => async (args: A): Promise<ToolResult> => {
      try {
        const session = await this.deps.session(sessionId);
        if (session.othersReview) throw new Refused(ARTIFACT_WORDS.noAccess);
        return await work(session, args);
      } catch (error) {
        return failed(error);
      }
    };
    return {
      artifactSave: run((s, a) => this.save(s, a)),
      artifactList: run((s, a) => this.list(s, a)),
      artifactRead: run((s, a) => this.read(s, a)),
      artifactRemove: run((s, a) => this.remove(s, a)),
    };
  }

  // ---- scopes ---------------------------------------------------------------------------------------------------------

  /** The scope a call names, or where a save goes by default (section 4). */
  private scopeOf(s: ArtifactSession, given: string | undefined): ArtifactScope {
    const named = given?.trim();
    if (!named) {
      if (s.stage?.factory && s.factoriesOn && s.factories.some((f) => f.id === s.stage!.factory)) return { kind: 'factory', factory: s.stage.factory };
      return s.project ? { kind: 'project', project: s.project.id } : { kind: 'account' };
    }
    const word = named.toLowerCase();
    if (word === 'account') return { kind: 'account' };
    if (word === 'project') {
      if (!s.project) throw new Refused(ARTIFACT_WORDS.noProject);
      return { kind: 'project', project: s.project.id };
    }
    if (!s.factoriesOn && (word === 'factory' || s.factories.some((f) => f.id === named || f.name.toLowerCase() === word))) throw new Refused(ARTIFACT_WORDS.factoriesOff);
    if (word === 'factory') {
      if (s.stage?.factory) return { kind: 'factory', factory: s.stage.factory };
      if (s.factories.length === 1) return { kind: 'factory', factory: s.factories[0]!.id };
      throw new Refused(s.factories.length ? ARTIFACT_WORDS.whichFactory(s.factories.map((f) => f.name)) : ARTIFACT_WORDS.noFactory);
    }
    const factory = s.factories.find((f) => f.id === named || f.name.toLowerCase() === word);
    if (factory) return { kind: 'factory', factory: factory.id };
    throw new Refused(ARTIFACT_WORDS.noScope(named));
  }

  /** Every scope the session reaches: its project's, its factories' (while Factories is on) and the account's. */
  private reachable(s: ArtifactSession): ArtifactScope[] {
    return [
      ...(s.project ? [{ kind: 'project', project: s.project.id } as const] : []),
      ...(s.factoriesOn ? s.factories.map((f) => ({ kind: 'factory', factory: f.id }) as const) : []),
      { kind: 'account' } as const,
    ];
  }

  private reaches(s: ArtifactSession, scope: ArtifactScope): boolean {
    return this.reachable(s).some((r) => sameScope(r, scope));
  }

  /** The artifact a read or a remove names: in the scope given, else the one reachable scope that has that name. */
  private async named(s: ArtifactSession, name: string, scope: string | undefined): Promise<ArtifactRecord> {
    const problem = artifactNameProblem(name);
    if (problem) throw new Refused(problem);
    const scopes = scope ? [this.scopeOf(s, scope)] : this.reachable(s);
    const key = artifactNameKey(name);
    const found = (await this.deps.store.list()).filter((r) => !isRemoved(r) && scopes.some((x) => sameScope(x, r.scope)) && artifactNameKey(artifactName(r)) === key);
    if (found.length === 0) throw new Refused(ARTIFACT_WORDS.notFound(name.trim()));
    if (found.length > 1) {
      const names = await Promise.all(found.map((r) => this.deps.scopeName(r.scope)));
      throw new Refused(`“${name.trim()}” is in more than one scope (${names.join(', ')}). Name the scope.`);
    }
    return found[0]!;
  }

  // ---- the tools ------------------------------------------------------------------------------------------------------

  private async save(s: ArtifactSession, args: { path?: string; name?: string; scope?: string; description?: string } & ArtifactExpiryInput): Promise<ToolResult> {
    if (s.readsOnly) throw new Refused(ARTIFACT_WORDS.readOnly);
    const given = typeof args.path === 'string' ? args.path.trim() : '';
    if (!given) throw new Refused(ARTIFACT_WORDS.emptyPath);
    const file = await this.deps.fileFor(s.sessionId, given);
    const name = (typeof args.name === 'string' && args.name.trim()) || basename(file.path);
    const problem = artifactNameProblem(name);
    if (problem) throw new Refused(problem);
    const description = typeof args.description === 'string' ? args.description.trim() : undefined;
    if (description && (description.length > ARTIFACT_DESCRIPTION_MAX || /[\r\n]/.test(description))) throw new Refused(ARTIFACT_WORDS.descriptionLong);
    // An expiry, when asked for: checked before anything is kept. Left out, a new version keeps the one there is.
    const expiry = artifactExpiryFrom(args, Date.now());
    if ('problem' in expiry) throw new Refused(expiry.problem);
    const scope = this.scopeOf(s, args.scope);
    const existing = await this.deps.store.named(scope, name);
    // Held (section 8): a run never changes what it may run, nor makes a script a workflow names; anyone else's save
    // waits for the user. No card for a run: a run does not get to ask.
    const named = (await this.deps.namedNow?.(scope, existing ? artifactName(existing) : name)) ?? false;
    const held = existing ? isHeld(existing, named) : named;
    if (held && s.stage) throw new Refused(ARTIFACT_WORDS.heldByRun(existing ? artifactName(existing) : name));
    // What may be run is changed only by the user's word, and an expiry would take it away.
    if (held && 'at' in expiry) throw new Refused(ARTIFACT_WORDS.heldExpiry(existing ? artifactName(existing) : name));
    if (file.size > ARTIFACT_VERSION_MAX_BYTES) throw new Refused(ARTIFACT_WORDS.tooLarge(file.size));
    const by: ArtifactMaker = s.stage
      ? { kind: 'run', run: s.stage.run, stage: s.stage.stage, session: s.sessionId, title: s.title }
      : { kind: 'session', session: s.sessionId, agent: s.agent, title: s.title };
    const saved = await this.deps.store.save({
      scope,
      name: existing ? artifactName(existing) : name,
      bytes: readFileSync(file.path),
      ...(description ? { description } : {}),
      by,
      keepCurrent: !!existing && held,
      ...('at' in expiry ? { expires: expiry.at } : {}),
    });
    const number = versionNumber(saved.record, saved.version.id);
    const scopeWords = await this.deps.scopeName(scope);
    const card: ArtifactCard = {
      artifactId: saved.record.id,
      name: artifactName(saved.record),
      versionId: saved.version.id,
      version: number,
      kind: artifactKind(artifactName(saved.record), saved.version.mediaType),
      mediaType: saved.version.mediaType,
      size: saved.version.size,
      scope: scopeWords,
      ...(saved.pending ? { pending: true as const } : {}),
    };
    const cardId = artifactCardId(saved.record.id);
    const again = this.deps.hasCard(s.sessionId, cardId);
    // A held artifact's waiting version does not replace the card of the version in use; it leaves its line.
    if (!saved.pending || !again) this.deps.showCard(s.sessionId, { type: 'card', id: cardId, artifact: card });
    if (again) this.deps.showCard(s.sessionId, { type: 'card', id: `artifact-receipt-${randomUUID()}`, artifactReceipt: { artifactId: card.artifactId, name: card.name, version: number, ...(saved.pending ? { pending: true as const } : {}) } });
    if (saved.pending) {
      await this.deps.proposeHeld?.(s.sessionId, saved.record, saved.version).catch((error: unknown) => console.error('[kestrel] could not raise the card for a held artifact', error instanceof Error ? error.message : String(error)));
      const inUse = currentVersion(saved.record);
      return { text: ARTIFACT_WORDS.heldKept(card.name, number, inUse ? versionNumber(saved.record, inUse.id) : number) };
    }
    const expires = expiresAt(saved.record);
    const until = expires === null ? '' : ` It moves to the user's Removed at ${new Date(expires).toISOString()}.`;
    return { text: `Kept ${card.name} as ${saved.created ? 'a new artifact' : `version ${number}`} in ${scopeWords}, and showed it to the user.${until}` };
  }

  private async list(s: ArtifactSession, args: { scope?: string; words?: string; page?: number }): Promise<ToolResult> {
    const scopes = args.scope ? [this.scopeOf(s, args.scope)] : this.reachable(s);
    const words = typeof args.words === 'string' ? args.words.trim().toLowerCase() : '';
    if (words.length > ARTIFACT_WORDS_MAX) throw new Refused(ARTIFACT_WORDS.wordsLong);
    const terms = words.split(/\s+/).filter(Boolean);
    const all = (await this.deps.store.list())
      .filter((r) => !isRemoved(r) && scopes.some((x) => sameScope(x, r.scope)))
      .filter((r) => terms.every((t) => `${artifactName(r)} ${artifactDescription(r) ?? ''}`.toLowerCase().includes(t)))
      .sort((a, b) => artifactName(a).localeCompare(artifactName(b)));
    const page = Math.max(1, Math.floor(args.page ?? 1));
    const shown = all.slice((page - 1) * ARTIFACT_LIST_PAGE, page * ARTIFACT_LIST_PAGE);
    const names = new Map<string, string>();
    for (const r of shown) if (!names.has(scopeKey(r.scope))) names.set(scopeKey(r.scope), await this.deps.scopeName(r.scope));
    const rows = shown.map((r) => {
      const current = currentVersion(r);
      return {
        name: artifactName(r),
        scope: names.get(scopeKey(r.scope)),
        kind: current ? kindLabel(artifactKind(artifactName(r), current.mediaType)) : null,
        ...(artifactDescription(r) ? { description: artifactDescription(r) } : {}),
        ...(isRunnable(r) ? { mayBeRun: true } : {}),
        ...(expiresAt(r) !== null ? { expires: new Date(expiresAt(r)!).toISOString() } : {}),
        // Public (section 15): what is saved here is seen by anyone with its link.
        ...(isShared(r, Date.now()) ? { shared: true } : {}),
        current: current ? versionNumber(r, current.id) : null,
        versions: keptVersions(r).map((v) => ({ version: versionNumber(r, v.id), size: v.size, at: new Date(v.at).toISOString(), by: makerLine(v.by) })),
      };
    });
    return { text: JSON.stringify({ artifacts: rows, page, ...(all.length > page * ARTIFACT_LIST_PAGE ? { next_page: page + 1 } : {}), total: all.length }) };
  }

  private async read(s: ArtifactSession, args: { name?: string; scope?: string; version?: string | number }): Promise<ToolResult> {
    const record = await this.named(s, String(args.name ?? ''), args.scope);
    const version = findVersion(record, args.version);
    if (!version) throw new Refused(ARTIFACT_WORDS.versionNotFound(artifactName(record), String(args.version)));
    const number = versionNumber(record, version.id);
    // Under the session's own attachments folder, by version, with the name's folders: names never hold `..` or a leading dot.
    const target = join(this.deps.attachmentsDir(s.sessionId), 'artifacts', `version-${number}`, ...artifactName(record).split('/'));
    await this.deps.store.writeTo(record, version, target);
    return { text: readAnswer(target, artifactName(record), number, artifactKind(artifactName(record), version.mediaType)) };
  }

  private async remove(s: ArtifactSession, args: { name?: string; scope?: string }): Promise<ToolResult> {
    if (s.readsOnly) throw new Refused(ARTIFACT_WORDS.readOnly);
    const record = await this.named(s, String(args.name ?? ''), args.scope);
    if (!this.reaches(s, record.scope)) throw new Refused(ARTIFACT_WORDS.notFound(artifactName(record)));
    const mine = record.versions.every((v) => (v.by.kind === 'session' && v.by.session === s.sessionId) || (v.by.kind === 'run' && !!s.stage && v.by.run === s.stage.run));
    if (!mine) throw new Refused(ARTIFACT_WORDS.removeNotYours(artifactName(record)));
    await this.deps.store.remove(record.id);
    return { text: ARTIFACT_WORDS.removed(artifactName(record)) };
  }
}
