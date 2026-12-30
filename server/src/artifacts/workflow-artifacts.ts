// Artifacts and workflows (docs/designs/kestrel-artifacts.md, section 8): the scripts a command stage names, held so no
// run changes what it may run; the versions a run keeps from its start; supplying them into a command's private folder,
// fetched from Kestrel Connect when this computer lacks them; what a workflow's next run will use; and what a run's stages
// made. The record's rules are shared/artifacts.ts and shared/command-artifacts.ts; the bytes are artifacts/store.ts.
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { Refused } from '@kestrel/agent-contract/core';
import {
  artifactKind,
  artifactName,
  artifactNameKey,
  awaitingVersion,
  currentVersion,
  isHeld,
  isRemoved,
  isRunnable,
  keptVersions,
  kindLabel,
  versionNumber,
  type ArtifactKind,
  type ArtifactRecord,
  type ArtifactTarget,
  type ArtifactVersion,
} from '@kestrel/agent-contract/artifacts';
import { artifactsUnavailable, namedArtifacts, type PinnedArtifact } from '@kestrel/agent-contract/workflows';
import type { Workflow } from '@kestrel/agent-contract/workflows';
import type { Run } from '@kestrel/agent-contract/workflows';
import type { ArtifactStore, VersionSent } from './store.ts';
import type { RunArtifacts, SessionOutput, WorkflowScript } from '@kestrel/artifacts';

/** The version a stage of a run saved last, and whether a link to it opens on the account's other computers. */
export type LastSaved = ArtifactTarget & { name: string; keptOff: string | null; sent: VersionSent };

export type { RunArtifacts, SessionOutput, WorkflowScript };

export interface WorkflowArtifactsDeps {
  store: ArtifactStore;
  /** The account's workflows, each with its factory. */
  workflows(): Promise<readonly { id: string; factory: string; def: Workflow }[]>;
  /** This computer's name, for a stage that cannot be supplied. */
  computer(): string;
  factoriesOn(): boolean;
}

export class WorkflowArtifacts {
  constructor(private readonly deps: WorkflowArtifactsDeps) {}

  /** The names a factory's workflows name now, by name key. */
  async namedIn(factory: string): Promise<Set<string>> {
    const named = new Set<string>();
    for (const w of await this.deps.workflows()) if (w.factory === factory) for (const key of namedArtifacts(w.def.stages).keys()) named.add(key);
    return named;
  }

  /** Whether a name in a scope is held by being named (a factory's workflow names it), whatever artifact has it. */
  async namedNow(scope: ArtifactRecord['scope'], name: string): Promise<boolean> {
    return scope.kind === 'factory' && (await this.namedIn(scope.factory)).has(artifactNameKey(name));
  }

  /** Whether an artifact is held now: marked "may be run", or named by a workflow of its factory. */
  async held(record: ArtifactRecord): Promise<boolean> {
    return isHeld(record, await this.namedNow(record.scope, artifactName(record)));
  }

  /** What a tab says of a held artifact: held, the version that waits for the user, the workflows that run it. */
  async heldView(record: ArtifactRecord): Promise<{ held: boolean; awaiting: { id: string; version: number } | null; usedBy: string[] }> {
    const key = artifactNameKey(artifactName(record));
    const usedBy = record.scope.kind === 'factory'
      ? (await this.deps.workflows()).filter((w) => w.factory === (record.scope as { factory: string }).factory && namedArtifacts(w.def.stages).has(key)).map((w) => w.def.name)
      : [];
    const held = isHeld(record, usedBy.length > 0);
    const waiting = held ? awaitingVersion(record) : null;
    return { held, awaiting: waiting ? { id: waiting.id, version: versionNumber(record, waiting.id) } : null, usedBy };
  }

  /** The factory's artifact by a name a stage writes, removed ones too (to say so). */
  private async byName(factory: string, name: string): Promise<ArtifactRecord | null> {
    const key = artifactNameKey(name);
    const found = (await this.deps.store.list()).filter((r) => r.scope.kind === 'factory' && r.scope.factory === factory && artifactNameKey(artifactName(r)) === key);
    return found.find((r) => !isRemoved(r)) ?? found[0] ?? null;
  }

  /** The version in use of every artifact the run's definition names, by name: written on the run when it starts. */
  async pin(run: Run): Promise<Record<string, PinnedArtifact>> {
    const pins: Record<string, PinnedArtifact> = {};
    const factory = run.inFactory?.id;
    for (const name of namedArtifacts(run.def.stages).values()) {
      const record = factory ? await this.byName(factory, name) : null;
      const current = record && !isRemoved(record) ? currentVersion(record) : null;
      pins[name] = { artifact: record?.id ?? null, version: current?.id ?? null, number: record && current ? versionNumber(record, current.id) : null };
    }
    return pins;
  }

  /**
   * A command stage's artifacts, at the run's versions, written into `folder` (0700; each file 0600, or 0700 when it may
   * be run). One that cannot be supplied is refused naming it and this computer; nothing is left half written.
   */
  async supply(run: Run, names: readonly string[], folder: string): Promise<void> {
    if (!this.deps.factoriesOn()) throw new Refused(artifactsUnavailable.factoriesOff);
    const factory = run.inFactory;
    if (!factory) throw new Refused(artifactsUnavailable.noFactory);
    const computer = this.deps.computer() || 'this computer';
    const files: { name: string; bytes: Buffer; runnable: boolean }[] = [];
    for (const name of names) {
      const pinned = run.artifacts?.[name] ?? Object.entries(run.artifacts ?? {}).find(([n]) => artifactNameKey(n) === artifactNameKey(name))?.[1];
      // A run from before it kept versions, or a name that had no artifact when it started: the one there is now.
      const record = pinned?.artifact ? await this.deps.store.get(pinned.artifact) : await this.byName(factory.id, name);
      if (!record) throw new Refused(artifactsUnavailable.none(name, factory.name));
      if (isRemoved(record)) throw new Refused(artifactsUnavailable.removed(name));
      const version: ArtifactVersion | null = pinned?.version ? (keptVersions(record).find((v) => v.id === pinned.version) ?? null) : currentVersion(record);
      if (!version) throw new Refused(artifactsUnavailable.missing(name, pinned?.number ?? null, computer, 'that version is no longer kept.'));
      let bytes: Buffer;
      try {
        bytes = await this.deps.store.read(record, version);
      } catch (error) {
        throw new Refused(artifactsUnavailable.missing(name, versionNumber(record, version.id), computer, error instanceof Error ? error.message : String(error)));
      }
      // Under the name the stage declares: renaming the artifact after the run pinned it never moves the command's file.
      files.push({ name, bytes, runnable: isRunnable(record) });
    }
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const root = resolve(folder);
    for (const file of files) {
      // Names never hold `..` or a leading dot (artifactNameProblem); checked again so nothing lands outside the folder.
      const target = resolve(root, ...file.name.split('/'));
      if (!target.startsWith(root + sep)) throw new Refused(artifactsUnavailable.missing(file.name, null, computer, 'its name does not fit in a folder.'));
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, file.bytes, { mode: file.runnable ? 0o700 : 0o600 });
      await chmod(target, file.runnable ? 0o700 : 0o600);
    }
  }

  /** Naming an artifact in a definition holds it from that save on: marked "may be run", the user's own word. */
  async holdNamed(factory: string, def: Workflow): Promise<void> {
    for (const name of namedArtifacts(def.stages).values()) {
      const record = await this.byName(factory, name);
      if (record && !isRemoved(record) && !isRunnable(record)) await this.deps.store.setFields(record.id, { runnable: true });
    }
  }

  /** The scripts a definition runs and the version the next run of it will use (section 10). */
  async scripts(factory: string, def: Workflow): Promise<WorkflowScript[]> {
    const out: WorkflowScript[] = [];
    for (const name of namedArtifacts(def.stages).values()) {
      const record = await this.byName(factory, name);
      const current = record && !isRemoved(record) ? currentVersion(record) : null;
      const waiting = record && !isRemoved(record) ? awaitingVersion(record) : null;
      out.push({
        name: record ? artifactName(record) : name,
        artifactId: record?.id ?? null,
        version: record && current ? versionNumber(record, current.id) : null,
        versionId: current?.id ?? null,
        kind: record && current ? artifactKind(artifactName(record), current.mediaType) : null,
        awaiting: record && waiting ? { version: versionNumber(record, waiting.id), versionId: waiting.id } : null,
        removed: !!record && isRemoved(record),
      });
    }
    return out;
  }

  /** What a run kept when it started and what its stages saved, each under its stage. */
  async ofRun(run: Run): Promise<RunArtifacts> {
    const records = await this.deps.store.list();
    const used = Object.entries(run.artifacts ?? {}).map(([name, pin]) => ({ name: (pin.artifact && records.find((r) => r.id === pin.artifact) ? artifactName(records.find((r) => r.id === pin.artifact)!) : name), artifactId: pin.artifact, version: pin.number, versionId: pin.version }));
    const made: RunArtifacts['made'] = [];
    for (const record of records) {
      if (isRemoved(record)) continue;
      for (const v of keptVersions(record)) {
        if (v.by.kind !== 'run' || v.by.run !== run.id) continue;
        made.push({ name: artifactName(record), artifactId: record.id, version: versionNumber(record, v.id), versionId: v.id, stage: v.by.stage, kind: artifactKind(artifactName(record), v.mediaType) });
      }
    }
    made.sort((a, b) => a.stage.localeCompare(b.stage) || a.name.localeCompare(b.name) || a.version - b.version);
    return { used, made };
  }

  /**
   * The version a stage of a run saved last, of whatever artifact, still kept: what `{{stage.artifactUrl}}` opens.
   * `since`: only what it saved from then on, for a step that links to what its own visit saved.
   * `keptOff`: why it never leaves this computer, or null. `sent`: whether Kestrel Connect holds this very version yet.
   */
  async lastSaved(run: Pick<Run, 'id'>, stage: string, since = 0): Promise<LastSaved | null> {
    const saved = (await this.deps.store.list())
      .filter((record) => !isRemoved(record))
      .flatMap((record) => keptVersions(record).filter((v) => v.by.kind === 'run' && v.by.run === run.id && v.by.stage === stage && v.at >= since).map((version) => ({ record, version })))
      .sort((a, b) => b.version.at - a.version.at)[0];
    if (!saved) return null;
    const { record, version } = saved;
    const { keptOff } = await this.deps.store.place(record);
    const sent: VersionSent = keptOff ? { state: 'pending' } : await this.deps.store.sent(record, version);
    return { artifactId: record.id, versionId: version.id, name: artifactName(record), keptOff, sent };
  }

  /** What the sessions named saved (a session and those under it): the newest version each made of each artifact. */
  async ofSessions(ids: ReadonlySet<string>): Promise<SessionOutput[]> {
    const out: SessionOutput[] = [];
    for (const record of await this.deps.store.list()) {
      if (isRemoved(record)) continue;
      const mine = keptVersions(record).filter((v) => (v.by.kind === 'session' || v.by.kind === 'run') && !!v.by.session && ids.has(v.by.session));
      const newest = mine[mine.length - 1];
      if (!newest) continue;
      const session = newest.by.kind === 'session' || newest.by.kind === 'run' ? newest.by.session! : '';
      out.push({ name: artifactName(record), artifactId: record.id, version: versionNumber(record, newest.id), versionId: newest.id, kind: kindLabel(artifactKind(artifactName(record), newest.mediaType)), session, at: newest.at });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /**
   * What a computer that takes factory work fetches ahead (section 6): the version in use of every artifact a workflow
   * names, and a version waiting for approval, whose bytes are not here.
   */
  async wanted(): Promise<{ record: ArtifactRecord; version: ArtifactVersion }[]> {
    if (!this.deps.factoriesOn()) return [];
    const byFactory = new Map<string, Set<string>>();
    for (const w of await this.deps.workflows()) {
      const keys = byFactory.get(w.factory) ?? new Set<string>();
      for (const key of namedArtifacts(w.def.stages).keys()) keys.add(key);
      byFactory.set(w.factory, keys);
    }
    const out: { record: ArtifactRecord; version: ArtifactVersion }[] = [];
    for (const record of await this.deps.store.list()) {
      if (isRemoved(record) || record.scope.kind !== 'factory' || !byFactory.get(record.scope.factory)?.has(artifactNameKey(artifactName(record)))) continue;
      const current = currentVersion(record);
      if (current && !this.deps.store.hasBytes(current)) out.push({ record, version: current });
    }
    return out;
  }
}

