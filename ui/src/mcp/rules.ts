// What the MCP server pages say, as pure rules over the account's list (docs/designs/mcp-servers.md, section 18).
// No React or store here, so tests import it.
import {
  isScriptPath, KIND_LABEL, type McpAccountList, type McpAccountServer, type McpComputer, type McpDifference, type McpFoundServer, type McpFoundThere, type McpKind, type McpStatus, type McpValueView, type McpVersionView,
} from '@kestrel/agent-contract/connect';

/** How each server stands on one computer, by the server's name; a computer not read yet has no entry. */
export type StatusesByComputer = ReadonlyMap<string, Readonly<Record<string, McpStatus>>>;

export const KINDS: readonly McpKind[] = ['http', 'sse', 'stdio'];

/** The server a page's address means: the id of any of its versions, else its name, the account's server first. */
export function findServer(list: McpAccountList, ref: string): McpAccountServer | null {
  return list.servers.find((s) => s.id === ref || s.versions.some((v) => v.id === ref))
    ?? list.servers.find((s) => s.name === ref && s.stays === null)
    ?? list.servers.find((s) => s.name === ref) ?? null;
}

/** A server's address in Settings: its name, or its id while a server of this computer's own shares the name. */
export const refOf = (list: McpAccountList, server: McpAccountServer): string => (findServer(list, server.name) === server ? server.name : server.id);

const COUNT_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
export const countWord = (n: number): string => COUNT_WORDS[n] ?? String(n);

export function joined(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export type ProjectNamer = (id: string) => string;

/** "All projects", or the projects it is for, by name. */
export function scopeText(version: Pick<McpVersionView, 'everyProject' | 'projects'>, nameOf: ProjectNamer): string {
  if (version.everyProject) return 'All projects';
  return version.projects.length ? version.projects.map(nameOf).join(', ') : 'No projects';
}

/** One more or one fewer project; '' is every project. The last one stays: a server for no project is a removal. */
export function toggledProjects(now: 'all' | readonly string[], id: string): 'all' | readonly string[] {
  if (id === '') return 'all';
  if (now === 'all') return [id];
  if (!now.includes(id)) return [...now, id];
  return now.length === 1 ? now : now.filter((p) => p !== id);
}

/** Why a server stays on this computer, in words; null when the account shares it. */
export function staysText(server: Pick<McpAccountServer, 'stays' | 'versions'>, keptOff: ReadonlySet<string>, here: string, nameOf: ProjectNamer): string | null {
  if (server.stays === null) return null;
  if (server.stays === 'key') return `Something in its command, arguments, address or plain values looks like a key, so this server stays on ${here}. Move it to a secret variable or header, or to Vault, to share the server.`;
  if (server.stays === 'size') return `This server is too long to share, so it stays on ${here}.`;
  const off = server.versions.flatMap((v) => v.projects).filter((id) => keptOff.has(id)).map(nameOf);
  return `${off.length ? joined([...new Set(off)]) : 'A project it is for'} ${off.length > 1 ? 'are' : 'is'} off Kestrel Connect. This server stays on ${here}.`;
}

// ---- how a server stands on one computer ----------------------------------------------------------

export type StatusAction = 'test' | 'share' | 'setup' | 'vault' | 'enter';
export interface StatusWords {
  tone: 'ready' | 'warn' | 'quiet';
  text: string;
  /** A quiet line under it. */
  detail?: string;
  action: StatusAction | null;
}

/** What a status is said about: the server's projects by name (null: one this window does not list), and its arguments. */
export interface StatusAbout {
  everyProject: boolean;
  projects: readonly (string | null)[];
  args: readonly string[];
}
const NOTHING_ABOUT: StatusAbout = { everyProject: true, projects: [], args: [] };

export const aboutOf = (version: Pick<McpVersionView, 'everyProject' | 'projects' | 'server'>, nameOf: (id: string) => string | null): StatusAbout =>
  ({ everyProject: version.everyProject, projects: version.projects.map(nameOf), args: version.server.args ?? [] });

/** Which projects a computer has none of. The computer says only that it has none: the names are this window's. */
function projectsMissing(projects: readonly (string | null)[]): string {
  const names = projects.filter((name): name is string => name !== null);
  if (projects.length === 1) return `${names[0] ?? 'Its project'} isn’t on this computer`;
  if (projects.length === 2 && names.length === 2) return `${joined(names)} aren’t on this computer`;
  return `None of its ${countWord(projects.length)} projects is on this computer`;
}

/** Arguments that could be the file a computer lacks: with more than one, its row says which. */
const fileArgs = (args: readonly string[]): number => args.filter((arg) => !arg.startsWith('-') && !arg.includes('://') && (/[/\\]/.test(arg) || isScriptPath(arg))).length;

/** Whether sessions there can use it, as far as its computer could tell. */
const isUsable = (status: McpStatus | undefined): boolean => status?.state === 'ready' && !status.unsure;
const isUnsure = (status: McpStatus | undefined): boolean => status?.state === 'ready' && status.unsure === true;

/** What a list row says under the name of a computer with a problem. */
function shortProblem(status: McpStatus): string | null {
  switch (status.state) {
    case 'needs-vault': return 'Needs Vault access';
    case 'needs-secret': return 'Needs a value';
    case 'no-command': return 'Command missing';
    case 'no-file': return isScriptPath(status.file) ? 'Script missing' : 'File missing';
    case 'no-project': return 'Project missing';
    case 'failed': return 'Test failed';
    case 'older': return 'Older Kestrel';
    default: return null;
  }
}

/** A Vault secret as the page knows it: its name and the computers it is shared with; undefined when it is gone. */
export type VaultLookup = (id: string) => { name: string; access: readonly string[] } | undefined;

/** A server's status on one computer in full, and the one thing that would help. */
export function statusWords(status: McpStatus | undefined, computer: McpComputer, vault: VaultLookup, about: StatusAbout = NOTHING_ABOUT): StatusWords {
  const warn = (text: string, action: StatusAction | null = null): StatusWords => ({ tone: 'warn', text, action });
  const quiet = (text: string, action: StatusAction | null = null): StatusWords => ({ tone: 'quiet', text, action });
  if (!status) return quiet('Checking…');
  switch (status.state) {
    case 'ready': {
      const tools = `${status.tools} tool${status.tools === 1 ? '' : 's'}`;
      return status.unsure ? { ...quiet(`Starts · ${tools}`, 'test'), detail: 'Update Kestrel there to see whether sessions can use it.' } : { tone: 'ready', text: `Ready · ${tools}`, action: 'test' };
    }
    case 'off': return quiet('Off');
    case 'checking': return quiet('Checking…');
    case 'setting-up': return quiet('Setup is running…');
    case 'syncing': return quiet(`Waiting for ${computer.name} to read this change.`);
    case 'offline': return quiet('Offline. Not known until it connects.');
    case 'older': return warn('Older Kestrel · update to use this list');
    case 'failed': return warn('The test failed.', 'test');
    case 'no-file': return { ...warn(`${isScriptPath(status.file) ? 'Script' : 'File'} not found at this path`, 'test'), ...(fileArgs(about.args) > 1 ? { detail: status.file } : {}) };
    case 'no-project':
      // Put on every project a moment ago: that computer is asked again.
      if (about.everyProject || !about.projects.length) return quiet('Checking…');
      return { ...warn(projectsMissing(about.projects), 'test'), detail: status.starts ? 'Server starts, but no sessions here can use it.' : 'No sessions here can use it.' };
    case 'no-command':
      if (status.setupFailed) return warn(`Setup could not install ${status.command}.`, status.tool ? 'setup' : 'test');
      return status.tool ? warn(`Missing ${status.command}. Available in setup.`, 'setup') : warn(`Missing ${status.command}. Install it there.`, 'test');
    case 'needs-secret':
      return warn(`${joined(status.values)} ${status.values.length > 1 ? 'are' : 'is'} missing ${computer.here ? 'here' : `on ${computer.name}`}.`, 'enter');
    case 'needs-vault': {
      const items = shareable(status, computer.id, vault);
      if (items.length) return warn(`${joined(items.map((i) => i.name))} ${items.length > 1 ? 'aren’t' : 'isn’t'} shared with ${computer.name}.`, 'share');
      return warn(`${joined(status.values.map((v) => v.key))} can’t be read from Vault there.`, 'vault');
    }
  }
}

/** The one note under the computers when any of them lacks a file the command names; null when none does. */
export function filesNote(statuses: readonly (McpStatus | undefined)[]): string | null {
  const files = statuses.flatMap((status) => (status?.state === 'no-file' ? [status.file] : []));
  if (!files.length) return null;
  return files.every(isScriptPath)
    ? 'Kestrel shares the command, but doesn’t copy the script. Install it at the path in Arguments or select only the computers where it’s installed.'
    : 'Kestrel shares the command, but doesn’t copy the file. Put it at the path in Arguments or select only the computers that have it.';
}

/** The Vault secrets a computer lacks that sharing would give it. One it has and still cannot open is another matter. */
export function shareable(status: McpStatus | undefined, computer: string, vault: VaultLookup): { id: string; name: string }[] {
  if (status?.state !== 'needs-vault') return [];
  const ids = [...new Set(status.values.flatMap((v) => (v.vaultId ? [v.vaultId] : [])))];
  return ids.flatMap((id) => {
    const item = vault(id);
    return item && !item.access.includes(computer) ? [{ id, name: item.name }] : [];
  });
}

export const isMoving = (status: McpStatus): boolean => status.state === 'checking' || status.state === 'setting-up' || status.state === 'syncing';

/** Whether a version runs on every computer there is: one for all of them may still leave some out. */
export const everywhere = (version: Pick<McpVersionView, 'everyComputer' | 'runsOn'>, computers: readonly McpComputer[]): boolean => version.everyComputer && computers.every((c) => version.runsOn.includes(c.id));

/**
 * The line under a server's name: where sessions can use it, from what each computer that runs it last said. A computer
 * still checking, offline or too old to tell is never counted either way: it is named as such beside what is known.
 */
export function accessText(computers: readonly McpComputer[], runsOn: readonly string[], statusOf: (computer: string) => McpStatus | undefined): string {
  const hosts = computers.filter((c) => runsOn.includes(c.id));
  const alone = computers.length === 1;
  if (!hosts.length) return alone ? 'Off' : 'Off on all computers';
  const states = hosts.map((computer) => ({ computer, status: statusOf(computer.id) }));
  const able = states.filter(({ status }) => isUsable(status)).map(({ computer }) => computer.name);
  const offline = states.filter(({ status }) => status?.state === 'offline').length;
  const moving = states.filter(({ status }) => !status || isMoving(status)).length;
  const unsure = states.filter(({ status }) => isUnsure(status)).length;
  const unknown = [moving ? `${moving} checking` : '', offline ? `${offline} offline` : '', unsure ? `${unsure} not known` : ''].filter(Boolean);
  const say = (text: string) => [text, ...unknown].join(' · ');
  if (!able.length) {
    if (moving === hosts.length) return 'Checking where sessions can use it…';
    if (offline === hosts.length) return hosts.length === 1 ? `${hosts[0]!.name} is offline, so availability isn’t known` : 'Its computers are offline, so availability isn’t known';
    if (unknown.length) return say('No computer found yet where sessions can use it');
    return hosts.length === 1 ? `Not available to sessions on ${alone ? 'this computer' : hosts[0]!.name}` : `Not available to sessions on any of its ${hosts.length} computers`;
  }
  if (alone) return 'Available to sessions on this computer';
  if (able.length === computers.length) return `Available to sessions on ${able.length === 2 ? 'both' : `all ${able.length}`} computers`;
  if (able.length === 1) return unknown.length ? say(`Available to sessions on ${able[0]}`) : `Available to sessions on ${able[0]} only`;
  return say(`${able.length} of ${hosts.length} selected computers have session access`);
}

/** The Computers column of the list. */
export interface ComputersCell {
  warn: boolean;
  title: string;
  detail: string;
}

export function computersCell(server: McpAccountServer, computers: readonly McpComputer[], statuses: StatusesByComputer): ComputersCell {
  const named = (ids: readonly string[]) => computers.filter((c) => ids.includes(c.id));
  if (server.versions.length > 1) {
    const ids = server.versions.flatMap((v) => v.runsOn);
    return { warn: true, title: `Review ${countWord(server.versions.length)} versions`, detail: named(ids).map((c) => c.name).join(', ') };
  }
  const version = server.versions[0]!;
  const runs = named(version.runsOn);
  if (!runs.length) return { warn: false, title: 'Off', detail: '' };
  const found = runs.map((computer) => ({ computer, status: statuses.get(computer.id)?.[server.name] }));
  const ready = found.filter(({ status }) => isUsable(status)).length;
  const unsure = found.filter(({ status }) => isUnsure(status)).length;
  const offline = found.filter(({ status }) => status?.state === 'offline').length;
  const moving = found.filter(({ status }) => !status || isMoving(status)).length;
  const counts = [ready ? `${ready} ready` : '', offline ? `${offline} offline` : '', moving ? `${moving} checking` : '', unsure ? `${unsure} not known` : ''].filter(Boolean);
  const problems = found.flatMap(({ computer, status }) => {
    const text = status ? shortProblem(status) : null;
    return text ? [{ name: computer.name, text }] : [];
  });
  if (!problems.length) {
    return { warn: false, title: everywhere(version, computers) && computers.length > 1 ? 'All computers' : runs.map((c) => c.name).join(', '), detail: counts.join(' · ') };
  }
  const kinds = [...new Set(problems.map((p) => p.text))];
  return { warn: true, title: problems.map((p) => p.name).join(', '), detail: [...kinds, ...counts].join(' · ') };
}

export function matchesSearch(server: McpAccountServer, query: string, computers: readonly McpComputer[], nameOf: ProjectNamer): boolean {
  const words = [server.name, ...server.versions.flatMap((v) => [KIND_LABEL[v.server.kind], v.server.where, scopeText(v, nameOf), ...(everywhere(v, computers) ? ['All computers'] : []), ...computers.filter((c) => v.runsOn.includes(c.id)).map((c) => c.name)])];
  return words.join(' ').toLowerCase().includes(query.trim().toLowerCase());
}

/** What a Test of one server came to on each computer that runs it; `error` null: it started. */
export function testedText(name: string, results: readonly { computer: McpComputer; error: string | null }[]): string {
  if (!results.length) return `${name} is off, so there was nothing to test.`;
  const failed = results.filter((r) => r.error !== null);
  if (!failed.length) return `${name} works on ${joined(results.map((r) => r.computer.name))}.`;
  return `${name}: ${failed.map((r) => `${r.computer.name}: ${r.error}`).join(' ')}${failed.length < results.length ? ` It works on ${joined(results.filter((r) => r.error === null).map((r) => r.computer.name))}.` : ''}`;
}

// ---- versions that differ -------------------------------------------------------------------------

const DIFFERENCE_LABEL: Record<McpDifference, string> = { kind: 'Kind', address: 'Address', command: 'Command', arguments: 'Arguments', variables: 'Variables', headers: 'Headers', projects: 'Projects' };
const DIFFERENCE_WORDS: Record<McpDifference, string> = { kind: 'kinds', address: 'addresses', command: 'commands', arguments: 'arguments', variables: 'variables', headers: 'headers', projects: 'projects' };

export const versionsQuestion = (name: string, differs: readonly McpDifference[]): string => {
  const only = differs.length === 1 ? differs[0]! : null;
  if (only === 'address' || only === 'command' || only === 'kind') return `Which ${only} should ${name} use?`;
  if (only !== null) return `Which ${DIFFERENCE_WORDS[only]} should ${name} have?`;
  return `Which version of ${name} should your computers use?`;
};

export const versionsHelp = (differs: readonly McpDifference[], versions: number): string =>
  `These computers use different ${joined(differs.map((d) => DIFFERENCE_WORDS[d]))}. Everything else matches. ${versions === 2 ? 'Both' : 'All'} keep working as before until you choose.`;

/** One value's name and where it comes from. A secret is only ever said to be typed or in Vault. */
function valueText(value: McpValueView, vault: VaultLookup): string {
  if (!value.secret) return `${value.key} = ${value.value || '(empty)'}`;
  if (value.vaultId) return `${value.key} (Vault: ${vault(value.vaultId)?.name ?? 'a secret'})`;
  if (value.vaultRef) return `${value.key} (Vault: ${value.vaultRef.name})`;
  return `${value.key} (${value.vaultTemplate ? 'Vault template' : value.plain ? 'text per computer' : 'secret per computer'})`;
}

/** What one version has where the versions differ. */
export function differenceText(version: McpVersionView, difference: McpDifference, nameOf: ProjectNamer, vault: VaultLookup): string {
  const { server } = version;
  const values = (list: readonly McpValueView[], none: string) => list.map((v) => valueText(v, vault)).join(', ') || none;
  switch (difference) {
    case 'kind': return KIND_LABEL[server.kind];
    case 'address': return server.url ?? '';
    case 'command': return server.command ?? server.url ?? '';
    case 'arguments': return (server.args ?? []).join(' ') || 'No arguments';
    case 'variables': return values(server.env, 'No variables');
    case 'headers': return values(server.headers, 'No headers');
    case 'projects': return scopeText(version, nameOf);
  }
}

export interface VersionLine { label: string; text: string }

export const versionLines = (version: McpVersionView, differs: readonly McpDifference[], nameOf: ProjectNamer, vault: VaultLookup): VersionLine[] =>
  differs.map((d) => ({ label: DIFFERENCE_LABEL[d], text: differenceText(version, d, nameOf, vault) }));

/** The names of the computers a version runs on, for its row. */
export const versionComputers = (version: McpVersionView, computers: readonly McpComputer[]): string =>
  computers.filter((c) => version.runsOn.includes(c.id)).map((c) => c.name).join(', ') || 'No computer now';

/** Whether a version has a secret typed on one computer, which the others will not get with it. */
export const hasTypedSecret = (version: McpVersionView): boolean => [...version.server.env, ...version.server.headers].some((v) => v.secret && !v.vaultId && !v.vaultTemplate);

/** What one computer said about servers in its other apps; `failed`: this Kestrel could not ask. */
export type FoundThere = McpFoundThere | { state: 'failed'; reason: string };

/** What is said of a found server its computer's sessions get as it is. */
export const foundUse = (found: Pick<McpFoundServer, 'used'>): string | null => (found.used ? 'Used in sessions as it is' : null);

/** Why some computers' found servers, or some of them, are not in the list. */
export function foundNotes(computers: readonly McpComputer[], answers: ReadonlyMap<string, FoundThere>): string[] {
  return computers.flatMap(({ id, name }) => {
    const there = answers.get(id);
    switch (there?.state) {
      case 'offline': return [`${name} is offline, so what its other apps have is not listed.`];
      case 'older': return [`${name} runs an older Kestrel. Update it to list what its other apps have.`];
      case 'failed': return [`${name}: ${there.reason}`];
      case 'ready': return there.withheld ? [`${name} has more, in projects kept off Kestrel Connect.`] : [];
      default: return [];
    }
  });
}

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** Why these names cannot be given to the versions kept, or null. */
export function namesProblem(names: readonly string[], taken: ReadonlySet<string>): string | null {
  const bad = names.find((name) => !NAME.test(name));
  if (bad !== undefined) return 'A server name is 1 to 64 letters, digits, - or _.';
  if (new Set(names).size !== names.length) return 'Give each version its own name.';
  const used = names.find((name) => taken.has(name));
  return used ? `There is already a server named ${used}.` : null;
}
