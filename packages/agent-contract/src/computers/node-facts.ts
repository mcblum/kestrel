// What a worker node publishes for its page on other screens (docs/designs/worker-nodes.md, section 10): its settings
// (shared/node-settings.ts) and the status facts the page shows, in words, made from the same value `kestrel node
// status` prints (`nodeStatusOf`), so the terminal and the page never disagree. Carried in the node's offers record
// (shared/machine-offers.ts, `node`), bounded, and cleaned with the rest of the record before it leaves the node. Pure.
import { SELECTABLE_AGENTS, type Agent } from '../core/model.ts';
import { gitStatusLines } from './node-git-status.ts';
import { lowDiskNote, sizeText } from './node-host.ts';
import { diskLevelOf, isDiskLevel, type DiskLevel } from './disk-space.ts';
import { WITHOUT_LINGERING } from './node-service.ts';
import { asNodeSettings, type NodeSettingsValues } from './computer-settings.ts';
import { projectsLine, type NodeStatus } from './node-status.ts';
import { browserFact } from './node-browser-state.ts';

/** The status facts as the page shows them: one line each, never a secret, never a path other than what `status` prints. */
export interface NodeFacts {
  /** Each agent: "Can run", or why not in the node's words for another device. */
  agents: Record<Agent, string>;
  git: string;
  sandbox: string;
  lingering: string;
  freeDisk: string;
  /** How low the disk is (shared/disk-space.ts), so the page draws urgent in the error colour. Absent from a node from before. */
  diskLevel?: DiskLevel;
  projects: string;
  /**
   * Whether the `browser_*` tools work there, and the line that says so (shared/node-browser-state.ts), so another
   * computer can tell before it sends work that needs a browser. Absent from a node from before it had one: none.
   */
  browser?: { ready: boolean; text: string };
}

/** What the node's offers record carries for its page. */
export interface NodePublished {
  settings: NodeSettingsValues;
  facts: NodeFacts;
}

/** The longest a fact may be: a projects line naming many projects is cut, so the record stays small. */
export const FACT_MAX = 1000;

const bounded = (text: string): string => (text.length > FACT_MAX ? `${text.slice(0, FACT_MAX - 1)}…` : text);
const unlabelled = (line: string, label: string): string => (line.startsWith(label) ? line.slice(label.length) : line);

function lingeringFact(s: NodeStatus): string {
  if (s.host.lingering === 'on') return 'On: the node runs with nobody logged in, and starts after a reboot.';
  if (s.host.lingering === 'unknown') return 'Not known: this system has no systemd.';
  return `Off. ${WITHOUT_LINGERING} An administrator turns it on there; "kestrel node configure" shows the command.`;
}

function diskFact(s: NodeStatus): string {
  if (!s.host.disk) return 'Could not be measured.';
  const low = lowDiskNote(s.host.disk.freeBytes);
  return low ? low.trim() : `${sizeText(s.host.disk.freeBytes)} free.`;
}

/** The facts, from the status value. Pure. */
export function nodeFactsOf(s: NodeStatus): NodeFacts {
  const agents = Object.fromEntries(SELECTABLE_AGENTS.map((agent) => {
    const state = s.agents.find((a) => a.agent === agent);
    return [agent, bounded(!state ? 'Not on this node.' : state.canRun ? 'Can run' : (state.why ?? 'Cannot run; it did not say why.'))];
  })) as Record<Agent, string>;
  return {
    agents,
    git: bounded(unlabelled(gitStatusLines(s.git)[0] ?? '', 'Git: ')),
    sandbox: bounded(s.sandbox.available ? 'Available' : `Not available. ${s.sandbox.why ?? ''}`.trim()),
    lingering: lingeringFact(s),
    freeDisk: diskFact(s),
    diskLevel: diskLevelOf(s.host.disk?.freeBytes ?? null),
    projects: bounded(s.projects ? unlabelled(projectsLine(s.projects), 'Projects: ') : 'Not read yet.'),
    browser: { ready: s.browser.ready, text: bounded(browserFact(s.browser)) },
  };
}

const obj = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const fact = (value: unknown): value is string => typeof value === 'string' && value.length <= FACT_MAX;

/** The facts as a reader may use them; null when they are not facts. */
export function asNodeFacts(raw: unknown): NodeFacts | null {
  const o = obj(raw);
  const agents = o && obj(o.agents);
  if (!o || !agents || !SELECTABLE_AGENTS.every((a) => fact(agents[a]))) return null;
  if (![o.git, o.sandbox, o.lingering, o.freeDisk, o.projects].every(fact)) return null;
  return {
    agents: Object.fromEntries(SELECTABLE_AGENTS.map((a) => [a, agents[a] as string])) as Record<Agent, string>,
    git: o.git as string,
    sandbox: o.sandbox as string,
    lingering: o.lingering as string,
    freeDisk: o.freeDisk as string,
    ...(isDiskLevel(o.diskLevel) ? { diskLevel: o.diskLevel } : {}),
    projects: o.projects as string,
    ...((b) => (b && typeof b.ready === 'boolean' && fact(b.text) ? { browser: { ready: b.ready, text: b.text } } : {}))(obj(o.browser)),
  };
}

/** Whether a computer's published facts say the browser tools work there: a node that says nothing has none. Pure. */
export const hasBrowser = (facts: NodeFacts | null | undefined): boolean => facts?.browser?.ready === true;

/** What a node published for its page, as a reader may use it; null when either part is not one. */
export function asNodePublished(raw: unknown): NodePublished | null {
  const o = obj(raw);
  const settings = o && asNodeSettings(o.settings);
  const facts = o && asNodeFacts(o.facts);
  return settings && facts ? { settings, facts } : null;
}
