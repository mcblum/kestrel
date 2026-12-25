// How the account's MCP servers stand on this computer (docs/designs/mcp-servers.md, section 18): from real checks only.
// A server that has its values is started or reached once, as Settings' Test does, and what came of it is kept until
// its configuration changes or ten minutes have passed. Asked about one nobody has checked, the answer is "checking" and
// the check starts; the window asks again. Answers are words of a closed list (`McpStatus`): never what a server said,
// never a value.
//
// Why a command server failed is read off this computer afterwards: its program is not on the PATH, or the file its
// arguments name is not there. One that is for projects none of which is here says that instead, whatever came of the
// check: no session on this computer gets it. Run setup is offered only for a program that a step of Set up this computer installs.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { Refused } from '@kestrel/agent-contract/core';
import { isScriptPath, type McpConfig, type McpServerDef, type McpStatus } from '@kestrel/agent-contract/connect';
import { findIn } from '@kestrel/agent-host/agents/find-program';
import { hostPlatform } from '@kestrel/agent-host/host';
import { mcpRunnerTool } from '@kestrel/setup';
import { agentStepRefusal, type SetupSteps } from '../setup-actions/steps.ts';
import { definitionKey, digest } from './definition-key.ts';
import { probeServer, type ProbeResult } from './probe.ts';
import type { McpServerStore } from './store.ts';

const FRESH_MS = 10 * 60_000;
/** Servers started or reached at once: opening Settings must not start twenty programs together. */
const AT_ONCE = 3;

export interface StatusDeps {
  store(): McpServerStore | null;
  probe?: (config: Record<string, unknown>) => Promise<ProbeResult>;
  /** This computer's Set up steps; null without Kestrel Connect. */
  steps(): Pick<SetupSteps, 'list' | 'runLine'> | null;
  /** Reads granted Vault items again: one just shared may be on its way. */
  vaultAgain?(): void;
  /** Whether a program, or a file, is on this computer; replaced in tests. */
  hasProgram?(command: string): boolean;
  hasFile?(path: string): boolean;
  now?(): number;
}

/** One server another window asks about: its record, and the definition it means (`definitionKey`). */
export interface StatusAsk {
  id: string;
  key: string;
  /** Which projects it is for (`projectsKey`); absent from a Kestrel from before it. */
  projects?: string;
}

function onPath(command: string): boolean {
  if (/[/\\]/.test(command)) return existsSync(command);
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  return dirs.some((dir) => existsSync(join(dir, command))) || findIn(dirs, command, hostPlatform(), existsSync) !== null;
}

/** The first file a command's arguments name that should be on this computer: a full path, or a script (from the home folder, where a server starts). */
function fileMissing(args: readonly string[], hasFile: (path: string) => boolean): string | null {
  return args.find((arg) => !arg.startsWith('-') && !arg.includes('://') && (isAbsolute(arg) || isScriptPath(arg)) && !hasFile(isAbsolute(arg) ? arg : join(homedir(), arg))) ?? null;
}

interface Checked {
  config: string;
  at: number;
  result: McpStatus;
}

export class McpStatuses {
  private readonly checked = new Map<string, Checked>();
  private readonly running = new Map<string, Promise<ProbeResult>>();
  private readonly settingUp = new Set<string>();
  private readonly setupFailed = new Set<string>();
  private readonly waiting: (() => void)[] = [];
  private busy = 0;

  constructor(private readonly deps: StatusDeps) {}

  private store(): McpServerStore {
    const store = this.deps.store();
    if (!store) throw new Refused('MCP servers are not available in this copy of Kestrel.');
    return store;
  }

  /** How each server stands here now; a check that is due starts and is answered as "checking". */
  async of(asks: readonly StatusAsk[]): Promise<Record<string, McpStatus>> {
    return Object.fromEntries(await Promise.all(asks.map(async (ask) => [ask.id, await this.one(ask)] as const)));
  }

  private async one({ id, key, projects }: StatusAsk): Promise<McpStatus> {
    const before = await this.store().projectsOf(id);
    const def = await this.store().running(id);
    // Meant to run here, and this computer has not heard so, or has an earlier definition: it reads the account next.
    if (!def || definitionKey(def) !== key) return { state: 'syncing' };
    const scope = await this.store().projectsOf(id);
    // Changed while it was read: the definition may be the one before, with the values its projects could use.
    if (before?.key !== scope?.key) return { state: 'syncing' };
    if (projects !== undefined && scope?.key !== projects) return { state: 'syncing' };
    const nowhere = scope !== null && !scope.here;
    const tool = mcpRunnerTool(def.command ?? null);
    if (tool && this.settingUp.has(tool)) return { state: 'setting-up' };
    const ready = await this.store().readiness(def);
    if ('needs' in ready) {
      // A value would not help: no session here gets the server.
      if (nowhere) return { state: 'no-project', starts: false };
      if (ready.needs.state === 'needs-vault') this.deps.vaultAgain?.();
      return ready.needs;
    }
    const config = digest(JSON.stringify(ready.config));
    const held = this.checked.get(def.name);
    const current = held?.config === config ? held : null;
    if (!current || this.now() - current.at >= FRESH_MS) void this.check(def, ready.config).catch(() => undefined);
    if (!current) return { state: 'checking' };
    return nowhere ? { state: 'no-project', starts: current.result.state === 'ready' } : current.result;
  }

  /** Settings' Test: checks now, whatever is known, and keeps what came of it. */
  async test(def: McpServerDef, config: McpConfig): Promise<ProbeResult> {
    return this.check(def, config, true);
  }

  private check(def: McpServerDef, config: McpConfig, again = false): Promise<ProbeResult> {
    const key = `${def.name}|${digest(JSON.stringify(config))}`;
    const under = this.running.get(key);
    if (under && !again) return under;
    const probe = () => (this.deps.probe ?? probeServer)(config);
    // The user's own Test does not wait behind the checks of a page being opened.
    const run = (again ? probe() : this.turn(probe)).then(async (result) => {
      this.checked.set(def.name, { config: digest(JSON.stringify(config)), at: this.now(), result: result.ok ? { state: 'ready', tools: result.tools.length } : await this.whyNot(def) });
      return result;
    }).finally(() => { if (this.running.get(key) === run) this.running.delete(key); });
    this.running.set(key, run);
    return run;
  }

  private async turn<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy >= AT_ONCE) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.busy++;
    try { return await work(); }
    finally {
      const next = this.waiting.shift();
      if (next) next(); else this.busy--;
    }
  }

  private async whyNot(def: McpServerDef): Promise<McpStatus> {
    if (def.kind !== 'stdio' || !def.command) return { state: 'failed' };
    if (!(this.deps.hasProgram ?? onPath)(def.command)) {
      const tool = mcpRunnerTool(def.command);
      const failed = tool !== null && this.setupFailed.has(tool);
      return { state: 'no-command', command: def.command, ...(tool && await this.stepFor(tool) ? { tool } : {}), ...(failed ? { setupFailed: true } : {}) };
    }
    const file = fileMissing(def.args ?? [], this.deps.hasFile ?? existsSync);
    return file ? { state: 'no-file', file } : { state: 'failed' };
  }

  /** Whether Set up this computer has a step that installs this tool and can run with nobody there. */
  private async stepFor(tool: string): Promise<boolean> {
    try {
      const list = await this.deps.steps()?.list();
      return list ? agentStepRefusal(list.lines.find((l) => l.id === `tool:${tool}`), list) === null : false;
    } catch { return false; }
  }

  /** Runs the set-up step that installs what this server's command needs. Answers at once; its status follows it. */
  async setUp(id: string): Promise<void> {
    const def = await this.store().running(id);
    if (!def) throw new Refused('That server does not run on this computer now. Reload to see where it runs.');
    const tool = mcpRunnerTool(def.command ?? null);
    const steps = this.deps.steps();
    if (!tool || !steps || !(await this.stepFor(tool))) throw new Refused(`No setup step installs what ${def.name} needs. Install ${def.command ?? 'it'} on that computer, then press Test.`);
    if (this.settingUp.has(tool)) return;
    this.settingUp.add(tool);
    this.setupFailed.delete(tool);
    void steps.runLine(`tool:${tool}`).then((report) => { if (report.failed.length || report.waiting.length) this.setupFailed.add(tool); }, () => { this.setupFailed.add(tool); })
      .finally(() => {
        this.settingUp.delete(tool);
        // Whatever was found without the program is no longer known.
        this.checked.clear();
      });
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}
