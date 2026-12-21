import { mkdir, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { bundledClaudeVersion, inspectCli } from './agents/cli-install.ts';
import { opencodeTemp } from '@kestrel/provider-opencode/adapter/temp';
import { Runner } from './background/runner.ts';
import { quitCheckNow } from './quit-check-now.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import type { SessionRuntime } from './runtime.ts';
import type { CompatibilityFeed, CliModelChange, CliReceipt, CliRow, CliUpdatesView, UpdatableCli, UpdatedProvider } from './shared/cli-updates.ts';
import { runsHere } from './shared/quit-check.ts';
import type { Workspace } from './workspace.ts';

import { readCompatibility, parseCompatibility } from './provider-compatibility.ts';

const key = 'desktop-cli-updates';
const installable = ['codex', 'opencode'] as const;
type Installation = NonNullable<Awaited<ReturnType<typeof inspectCli>>>;
type Catalog = [id: string, label: string][];
type Catalogs = Partial<Record<UpdatableCli, Catalog>>;

/** Only recover a lock belonging to a process that has exited, or a legacy empty lock with an interrupted receipt. */
export async function recoverCliLock(lock: string, interrupted: boolean) {
  const owner = join(lock, 'owner');
  try {
    const pid = Number(await readFile(owner, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) return;
    try { process.kill(pid, 0); return; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return; }
    await unlink(owner);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !interrupted) return;
  }
  await rmdir(lock).catch(() => undefined);
}

export class CliUpdates {
  private readonly receipts = new Map<UpdatedProvider, CliReceipt>();
  private readonly inventory = new Map<UpdatableCli, Installation>();
  private readonly errors = new Map<UpdatableCli, string>();
  private history: CliReceipt[] = [];
  private catalogs: Catalogs = {};
  private readonly modelChanges = new Map<UpdatableCli, CliModelChange>();
  private scanOnLaunch = true;
  private startup = false;
  private openAfterLaunch = false;
  private claudeVersion: string | undefined;
  private probing: Promise<void> | undefined;
  private lastProbe = 0;
  private compatibility?: CompatibilityFeed;
  private compatibilityUnavailable = false;
  private readonly release = process.env.KESTREL_PACKAGED === '1' ? process.env.KESTREL_APP_VERSION : undefined;
  private readonly platform = `${process.platform}-${process.arch}`;
  private readonly loaded: Promise<void>;
  private readonly runner: Runner;
  private saving = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** `inspect`: OpenCode's `--version` runs with a temp folder of Kestrel's (temp.ts), so its unpacked library goes with it. */
  constructor(private workspace: Workspace, private runtime: SessionRuntime, private inspect: typeof inspectCli = (agent, execute, check) => inspectCli(agent, execute, check, opencodeTemp(runtime.dataDir))) {
    this.runner = new Runner({ name: 'CLI updates', failure: 'Could not process CLI updates', registry: workspace.background, pass: () => this.pass() });
    this.loaded = this.load();
  }

  private async load() {
    const stored = await this.workspace.readSetting(key);
    const root = process.env.KESTREL_DESKTOP_ROOT;
    if (this.release) {
      const cache = await this.workspace.readSetting('provider-compatibility');
      try { if (cache) this.compatibility = parseCompatibility(JSON.parse(cache), this.release, this.platform); }
      catch { /* A different release or platform has its own feed. */ }
    }
    if (!stored) {
      if (root) await recoverCliLock(join(root, 'cli-install.lock'), false);
      this.runner.later(0, undefined);
      return;
    }
    const record = JSON.parse(stored) as { receipts: CliReceipt[]; history: CliReceipt[]; openAfterLaunch?: boolean; catalogs?: Catalogs };
    if (root) await recoverCliLock(join(root, 'cli-install.lock'), record.receipts.some((receipt) => receipt.phase === 'installing'));
    this.openAfterLaunch = record.openAfterLaunch ?? false;
    this.history = record.history;
    this.catalogs = record.catalogs ?? {};
    for (const receipt of record.receipts) {
      if (receipt.phase === 'relaunch' || receipt.phase === 'checking') {
        if (receipt.agent !== 'claude' || process.env.KESTREL_APP_VERSION !== receipt.appVersion) {
          this.startup = this.openAfterLaunch;
          receipt.phase = 'checking';
        }
      } else if (receipt.phase === 'installing') {
        if (receipt.agent !== 'claude' && receipt.before.length) {
          const found = await this.inspect(receipt.agent, undefined, false).catch(() => null);
          if (found?.installed === receipt.to) {
            receipt.phase = 'checking';
            this.startup = true;
            this.openAfterLaunch = true;
          }
        }
        if (receipt.phase === 'installing') {
          receipt.phase = 'failed';
          receipt.reason = 'Kestrel closed before it could verify the installation.';
        }
      }
      this.receipts.set(receipt.agent, receipt);
    }
    this.runner.later(0, undefined);
  }

  private save() {
    const record = JSON.stringify({ receipts: [...this.receipts.values()], history: this.history, openAfterLaunch: this.openAfterLaunch, catalogs: this.catalogs });
    this.saving = this.saving.catch(() => undefined).then(() => this.workspace.writeSetting(key, record)).then(() => {
      for (const listener of this.listeners) listener();
    });
    return this.saving;
  }

  private async refreshCompatibility() {
    if (!this.release) return;
    try {
      const feed = await readCompatibility(this.release, this.platform,
        process.env.KESTREL_UPDATE_FEED || 'https://starfish.nationalmachine.io/kestrel/releases/-/raw/main/');
      if (JSON.stringify(feed) !== JSON.stringify(this.compatibility)) {
        await this.workspace.writeSetting('provider-compatibility', JSON.stringify(feed ?? null));
      }
      this.compatibility = feed;
      this.compatibilityUnavailable = false;
    } catch {
      this.compatibilityUnavailable = true;
    }
  }

  private refresh(force = false) {
    if (this.probing) return this.probing;
    if (!force && Date.now() - this.lastProbe < 300_000) return Promise.resolve();
    this.probing = Promise.all([this.refreshCompatibility(), ...installable.map(async (agent) => {
      if (!this.runtime.availableAgents().includes(agent) || this.receipts.get(agent)?.phase === 'installing') return;
      try {
        const found = await this.inspect(agent);
        if (found) this.inventory.set(agent, found);
        else this.inventory.delete(agent);
        this.errors.delete(agent);
      } catch {
        this.errors.set(agent, 'Kestrel could not check this installation for updates. Try checking again.');
      }
    }), bundledClaudeVersion().then((version) => { this.claudeVersion = version; })]).then(() => { this.lastProbe = Date.now(); }).finally(() => { this.probing = undefined; });
    return this.probing;
  }

  private async activity() {
    const state = await this.workspace.state();
    const sessions = [...state.sessions, ...state.archived.sessions].filter(runsHere);
    const quit = await quitCheckNow({ state: async () => state, storedDetail: (id) => this.workspace.storedDetail(id) }, (id) => this.runtime.overlay(id));
    const working = new Set(quit.working.map(({ id }) => id));
    const waiting = new Set(quit.waiting.map(({ id }) => id));
    const busy = sessions.filter((session) => working.has(session.id) || this.runtime.hasCliBackgroundWork(session.id));
    return (agent?: UpdatedProvider): string | undefined => {
      const session = agent ? busy.find((session) => session.agent === agent)
        : busy[0] ?? sessions.find(({ id }) => waiting.has(id));
      if (session) return `Waiting for “${session.title}” to finish.`;
      if (this.runtime.titler.working) return 'Waiting for background title generation to finish.';
      if (!agent && this.installing) return 'Waiting for the installation to finish.';
    };
  }

  async blockers(agent?: UpdatedProvider): Promise<string | undefined> {
    return (await this.activity())(agent);
  }

  async view(force = false): Promise<CliUpdatesView> {
    await this.loaded;
    await this.refresh(force);
    const [accountBlocker, blocker] = await Promise.all([this.accountBlocker(), this.activity()]);
    const enabled = this.runtime.availableAgents();
    const rows = installable.flatMap((agent): CliRow[] => {
      if (!enabled.includes(agent)) return [];
      const found = this.inventory.get(agent);
      const receipt = this.receipts.get(agent);
      const reason = accountBlocker ?? this.errors.get(agent) ?? found?.reason;
      if (!found && !receipt && !this.errors.has(agent)) return [];
      return [{
        agent, installed: found?.installed ?? receipt?.from ?? 'Unknown', available: accountBlocker || this.errors.has(agent) ? undefined : found?.available,
        receipt, reason, busy: blocker(agent),
      }];
    });
    if (this.claudeVersion && enabled.includes('claude')) {
      rows.push({ agent: 'claude', installed: this.claudeVersion, receipt: this.receipts.get('claude') });
    }
    return { rows, compatibility: this.compatibility, compatibilityUnavailable: this.compatibilityUnavailable, history: this.history, startup: this.startup, modelChanges: [...this.modelChanges.values()], relaunchBlocked: blocker(), computer: hostname(), checkedAt: this.lastProbe };
  }

  async action(action: unknown, agent: unknown) {
    await this.loaded;
    if (action === 'shown') {
      if (!this.startup) return;
      this.startup = false;
      this.openAfterLaunch = false;
      await this.save();
      return;
    }
    if (agent !== 'codex' && agent !== 'opencode' && agent !== 'claude') throw new Refused('Choose a CLI.');
    const current = this.receipts.get(agent);
    if (action === 'models-seen' || action === 'acknowledge') {
      const clearedNotice = agent !== 'claude' && this.modelChanges.delete(agent);
      const clearedReceipt = action === 'acknowledge' && current?.phase === 'models' && this.receipts.delete(agent);
      if (clearedNotice || clearedReceipt) await this.save();
      return;
    }
    if (action === 'prepare-app' && agent === 'claude') {
      if (current?.phase === 'relaunch') return;
      if (current) throw new Refused('Finish the previous Claude Code model check before updating again.');
      const from = await bundledClaudeVersion();
      const appVersion = process.env.KESTREL_APP_VERSION;
      if (!from || !appVersion) throw new Refused('Could not verify the bundled Claude Code version.');
      const before = (await this.catalog(agent)).map((model) => model.id);
      this.receipts.set(agent, { agent, from, to: from, appVersion, phase: 'relaunch', before, at: Date.now() });
      this.openAfterLaunch = true;
    } else if (action === 'cancel' && current?.phase === 'queued') {
      this.receipts.delete(agent);
    } else if (action === 'check-models' && current?.phase === 'check-failed') {
      this.receipts.set(agent, { ...current, phase: 'checking', reason: undefined });
    } else if (agent !== 'claude' && (action === 'now' || action === 'queue') && (!current || current.phase === 'failed')) {
      const accountBlocker = await this.accountBlocker();
      if (accountBlocker) throw new Refused(accountBlocker);
      const found = this.inventory.get(agent);
      if (!found?.available || this.errors.has(agent)) throw new Refused('Check for an available update first.');
      if (action === 'now' && await this.blockers(agent)) throw new Refused('This CLI still has work running. Queue the update to install when idle.');
      if (this.receipts.get(agent) !== current) throw new Refused('Another action already changed this update.');
      this.receipts.set(agent, { agent, from: found.installed, to: found.available, phase: 'queued', before: [], at: Date.now() });
    } else {
      throw new Refused('This update has changed. Refresh and try again.');
    }
    await this.save();
    this.runner.later(0, undefined);
  }

  private async catalog(agent: UpdatedProvider) {
    const result = await this.runtime.maintenanceModels(agent);
    const models = result.models.filter((model) => model.id);
    if (!result.fromSdk || !models.length) throw new Error('Kestrel could not read the model catalog.');
    return models;
  }

  private recordCatalog(agent: UpdatableCli, models: Awaited<ReturnType<CliUpdates['catalog']>>, beforeInstall?: string[]) {
    const previous = new Map(this.catalogs[agent]);
    const next = new Map(models.map(({ id, label }) => [id, label]));
    const before = beforeInstall ?? (this.catalogs[agent] ? [...previous.keys()] : [...next.keys()]);
    const ids = new Set(before);
    const added = [...next].filter(([id]) => !ids.has(id)).map(([, label]) => label);
    const removed = before.filter((id) => !next.has(id)).map((id) => previous.get(id) ?? id);
    if (added.length || removed.length) this.modelChanges.set(agent, { agent, added, removed });
    this.catalogs[agent] = [...next];
    return { added, removed };
  }

  private async scanCatalogs() {
    const enabled = this.runtime.availableAgents();
    const results = await Promise.all(installable.map(async (agent) => {
      const phase = this.receipts.get(agent)?.phase;
      if (!enabled.includes(agent) || phase === 'checking' || phase === 'check-failed') return false;
      const models = await this.catalog(agent).catch(() => null);
      if (!models) return false;
      this.recordCatalog(agent, models);
      return true;
    }));
    if (results.some(Boolean)) await this.save();
  }

  private async pass() {
    if (this.scanOnLaunch) {
      this.scanOnLaunch = false;
      await this.scanCatalogs();
    }
    for (const receipt of this.receipts.values()) {
      if (receipt.agent !== 'claude' && receipt.phase === 'queued') await this.install(receipt, receipt.agent);
      if (receipt.phase === 'checking') {
        try {
          if (receipt.agent === 'claude') {
            const version = await bundledClaudeVersion();
            if (!version) throw new Error('Kestrel could not verify the bundled Claude Code version after relaunch.');
            receipt.to = version;
          } else {
            const found = await this.inspect(receipt.agent, undefined, false);
            if (!found || found.installed !== receipt.to) throw new Error(`Kestrel could not verify version ${receipt.to} after relaunch.`);
          }
          const models = await this.catalog(receipt.agent);
          const { added, removed } = receipt.agent === 'claude'
            ? { added: models.filter((model) => !receipt.before.includes(model.id)).map((model) => model.label), removed: [] }
            : this.recordCatalog(receipt.agent, models, receipt.before);
          receipt.models = added;
          receipt.removedModels = removed;
          receipt.phase = added.length || removed.length ? 'models' : 'done';
          this.history = [{ ...receipt }, ...this.history].slice(0, 30);
          if (receipt.phase === 'done') this.receipts.delete(receipt.agent);
        } catch (error) {
          receipt.phase = 'check-failed';
          receipt.reason = error instanceof Error ? error.message : 'Model discovery failed.';
        }
        await this.save();
      }
    }
    if ([...this.receipts.values()].some((r) => r.phase === 'queued')) this.runner.later(2500, undefined, { retry: true });
  }

  get installing() {
    return this.runtime.cliInstallHeld;
  }

  private async accountBlocker() {
    const root = process.env.KESTREL_DESKTOP_ROOT;
    if (!root) return;
    const accounts = await readdir(join(root, 'desktop-accounts'), { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    if (accounts.some((item) => item.isDirectory() && /^(?:[a-f0-9]{64}|[a-f0-9-]{36})$/.test(item.name))) {
      return 'In-app CLI installation requires a single local account so another account cannot start this executable during installation.';
    }
  }

  private async install(receipt: CliReceipt, agent: UpdatableCli) {
    if (await this.blockers(agent)) return;
    const release = this.runtime.holdForCliInstall(agent);
    if (!release) return;
    const root = process.env.KESTREL_DESKTOP_ROOT;
    const lock = root ? join(root, 'cli-install.lock') : undefined;
    let locked = false;
    try {
      if (lock) {
        try {
          await mkdir(lock);
          locked = true;
          await writeFile(join(lock, 'owner'), String(process.pid), { flag: 'wx' });
        }
        catch (error) {
          if (!locked && (error as NodeJS.ErrnoException).code === 'EEXIST') throw new Refused('Another maintenance operation holds the CLI install lock. Try again after it finishes.');
          throw error;
        }
      }
      const accountBlocker = await this.accountBlocker();
      if (this.receipts.get(agent) !== receipt || receipt.phase !== 'queued') return;
      if (accountBlocker) throw new Refused(accountBlocker);
      if (await this.blockers(agent) || this.receipts.get(agent) !== receipt) return;
      receipt.phase = 'installing';
      await this.save();
      const found = await this.inspect(agent);
      if (!found || found.installed !== receipt.from || found.available !== receipt.to) throw new Refused('The installed or available version changed. Check for updates again.');
      try {
        const models = await this.catalog(agent);
        receipt.before = models.map((model) => model.id);
        this.catalogs[agent] = models.map(({ id, label }) => [id, label]);
      } catch {
        throw new Refused('Kestrel could not record the current model catalog. Try again once the CLI can list its models.');
      }
      await this.save();
      await found.install(receipt.to);
      receipt.phase = 'relaunch';
      this.openAfterLaunch = true;
      receipt.at = Date.now();
      this.stateAfterInstall(agent);
    } catch (error) {
      receipt.phase = 'failed';
      receipt.reason = error instanceof Refused ? error.message : 'Kestrel could not install and verify this update. Check the installation and try again.';
    } finally {
      try {
        await this.save();
      } finally {
        release();
        if (locked && lock) {
          await unlink(join(lock, 'owner')).catch((error) => { if (error.code !== 'ENOENT') throw error; });
          await rmdir(lock);
        }
      }
    }
  }

  private stateAfterInstall(agent: UpdatableCli) {
    const found = this.inventory.get(agent);
    const receipt = this.receipts.get(agent);
    if (found && receipt) this.inventory.set(agent, { ...found, installed: receipt.to, available: undefined });
  }

  close() {
    this.runner.close();
  }
}
