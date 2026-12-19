// Kestrel's answer to each OpenCode permission ask, by level. Pure.
import { describe, expect, it } from 'vitest';
import type { PermissionLevel } from '@kestrel/agent-contract/shared/permissions';
import { CHANGES_NOTHING, decide, readAsk, type Ask, type DecideContext } from '@kestrel/provider-opencode/adapter/decide';
import type { ToolCall } from '@kestrel/provider-opencode/adapter/map';
import { opencodePolicy, sessionRules } from '@kestrel/provider-opencode/adapter/policy';
import { ALWAYS_CHILDREN, ALWAYS_CHILDREN_LABEL } from '@kestrel/agent-host/shared/sandbox-inherit';

const DIR = '/work/alpha';
const ctx = (level: PermissionLevel, extra: Partial<DecideContext> = {}): DecideContext => ({ policy: opencodePolicy(level), directory: DIR, root: DIR, confined: false, readable: [], ...extra });
const ask = (permission: string, patterns: string[], metadata: Record<string, unknown> = {}): Ask => readAsk({ id: 'per_1', sessionID: 'ses_1', permission, patterns, metadata, tool: { messageID: 'm', callID: 'c' } })!;
const call = (tool: string, input: Record<string, unknown>): ToolCall => ({ tool, input, sessionID: 'ses_1' });
const kind = (d: ReturnType<typeof decide>) => (d.kind === 'card' ? 'card' : d.answer.reply);

describe('decide', () => {
  const editIn = ask('edit', ['notes.txt'], { filepath: `${DIR}/notes.txt` });
  const editOut = ask('edit', ['/elsewhere/x.txt'], { filepath: '/elsewhere/x.txt' });
  const bash = ask('bash', ['rm -rf build']);
  const bashCall = call('bash', { command: 'rm -rf build' });

  it.each([
    ['ask', 'card', 'card', 'card'],
    ['edits', 'once', 'card', 'card'],
    ['auto', 'once', 'once', 'once'],
    ['bypass', 'once', 'once', 'once'],
    ['plan', 'reject', 'reject', 'card'],
    ['readonly', 'reject', 'reject', 'reject'],
  ] as const)('%s: an edit in the folder → %s, outside → %s; a command → %s', (level, inside, outside, command) => {
    expect(kind(decide(editIn, undefined, ctx(level)))).toBe(inside);
    expect(kind(decide(editOut, undefined, ctx(level)))).toBe(outside);
    expect(kind(decide(bash, bashCall, ctx(level)))).toBe(command);
  });

  it('a refusal in Plan and Read only tells the agent what to do instead', () => {
    expect(decide(editIn, undefined, ctx('readonly'))).toEqual({ kind: 'reply', answer: { reply: 'reject', message: CHANGES_NOTHING } });
  });

  it("a confined child's edit outside its worktree is a card even in Auto; inside it runs", () => {
    expect(kind(decide(editOut, undefined, ctx('auto', { confined: true })))).toBe('card');
    expect(kind(decide(editIn, undefined, ctx('auto', { confined: true })))).toBe('once');
  });

  it('a card shows the call and the diff, and its answers become replies', () => {
    const d = decide(editIn, call('edit', { filePath: `${DIR}/notes.txt`, oldString: 'two', newString: 'three' }), ctx('ask'));
    if (d.kind !== 'card') throw new Error('expected a card');
    expect(d.request).toMatchObject({ kind: 'approval', tool: 'edit' });
    expect(d.reply({ optionId: 'allow' })).toEqual({ reply: 'once' });
    expect(d.reply({ optionId: 'deny', text: 'not now' })).toEqual({ reply: 'reject', message: 'The user declined this: not now' });
  });

  it('reaching outside the folder: reads are allowed; a command runs in Auto and Bypass, and asks in Manual and in a session another session started', () => {
    const outside = ask('external_directory', ['/etc/*'], { filepath: '/etc/hosts' });
    expect(kind(decide(outside, call('read', { filePath: '/etc/hosts' }), ctx('ask')))).toBe('once');
    const cmd = ask('external_directory', ['/tmp/*']);
    expect(kind(decide(cmd, call('bash', { command: 'ls /tmp' }), ctx('auto')))).toBe('once');
    expect(kind(decide(cmd, call('bash', { command: 'ls /tmp' }), ctx('auto', { confined: true })))).toBe('card');
    expect(kind(decide(cmd, call('bash', { command: 'ls /tmp' }), ctx('ask')))).toBe('card');
    expect(kind(decide(cmd, call('bash', { command: 'ls /tmp' }), ctx('bypass')))).toBe('once');
  });

  it('a child inherits leaving its folder while the switch lets it (issue 74): its commands run, its edits outside still ask', () => {
    const cmd = ask('external_directory', ['/tmp/*']);
    const ls = call('bash', { command: 'ls /tmp' });
    expect(kind(decide(cmd, ls, ctx('auto', { confined: true, inherits: true })))).toBe('once');
    expect(kind(decide(ask('external_directory', ['/srv/*']), call('webfetch', {}), ctx('auto', { confined: true, inherits: true })))).toBe('card');
    // Its file edits stay held to its own folder.
    expect(kind(decide(editOut, undefined, ctx('auto', { confined: true, inherits: true })))).toBe('card');
    // Manual still asks, whatever the switch: the rule never lets a Manual child through.
    expect(kind(decide(cmd, ls, ctx('ask', { confined: true, inherits: true })))).toBe('card');
  });

  it('the card of a child whose starter would not be asked offers the switch, and the choice allows it once', () => {
    const cmd = ask('external_directory', ['/tmp/*']);
    const d = decide(cmd, call('bash', { command: 'ls /tmp' }), ctx('auto', { confined: true, offersChildren: true }));
    if (d.kind !== 'card') throw new Error('expected a card');
    expect(d.request.options.map((o) => o.id)).toEqual(['allow', ALWAYS_CHILDREN, 'deny']);
    expect(d.request.options.find((o) => o.id === ALWAYS_CHILDREN)?.label).toBe(ALWAYS_CHILDREN_LABEL);
    expect(d.reply({ optionId: ALWAYS_CHILDREN })).toEqual({ reply: 'once' });
    const plain = decide(cmd, call('bash', { command: 'ls /tmp' }), ctx('auto', { confined: true }));
    expect(plain.kind === 'card' && plain.request.options.map((o) => o.id)).toEqual(['allow', 'deny']);
  });

  it('Read only: a read outside the readable folders is refused with the confinement reason', () => {
    const outside = ask('external_directory', ['/private/*'], { filepath: '/private/secret' });
    const d = decide(outside, call('read', { filePath: '/private/secret' }), ctx('readonly'));
    expect(d.kind === 'reply' && d.answer.reply).toBe('reject');
  });

  it("Kestrel's acting tools ask in Manual and run in Auto; web tools run in Read only", () => {
    expect(kind(decide(ask('kestrel_browser_click', ['*']), call('kestrel_browser_click', { ref: 1 }), ctx('ask')))).toBe('card');
    expect(kind(decide(ask('kestrel_browser_click', ['*']), call('kestrel_browser_click', { ref: 1 }), ctx('auto')))).toBe('once');
    expect(kind(decide(ask('webfetch', ['https://x']), undefined, ctx('readonly')))).toBe('once');
  });

  it('a repeated call (doom loop) asks unless Bypass', () => {
    expect(kind(decide(ask('doom_loop', ['*']), undefined, ctx('auto')))).toBe('card');
    expect(kind(decide(ask('doom_loop', ['*']), undefined, ctx('bypass')))).toBe('once');
  });
});

describe('sessionRules', () => {
  it('Read only denies edits, commands and the acting Kestrel tools; Plan denies edits; the rest add nothing', () => {
    const readonly = sessionRules('readonly');
    expect(readonly).toEqual(expect.arrayContaining([{ permission: 'edit', pattern: '*', action: 'deny' }, { permission: 'bash', pattern: '*', action: 'deny' }, { permission: 'kestrel_sim_tap', pattern: '*', action: 'deny' }]));
    expect(readonly.some((r) => r.permission === 'kestrel_browser_read')).toBe(false);
    expect(sessionRules('plan')).toEqual([{ permission: 'edit', pattern: '*', action: 'deny' }]);
    for (const level of ['ask', 'edits', 'auto', 'bypass'] as const) expect(sessionRules(level)).toEqual([]);
  });

  it('Plan runs OpenCode’s plan agent', () => {
    expect(opencodePolicy('plan').agent).toBe('plan');
    expect(opencodePolicy('auto').agent).toBe('build');
  });
});

describe("a confined child's command in Auto, read by Kestrel (OpenCode's own outside check misses some)", () => {
  const BOUNDS = { cwd: DIR, home: '/home/me', folders: [DIR, '/tmp'] };
  const run = (command: string) => [ask('bash', [command]), call('bash', { command })] as const;
  const child = (extra: Partial<DecideContext> = {}) => ctx('auto', { confined: true, bounds: BOUNDS, ...extra });

  it('a command naming a path outside the folder is a card, also when only its redirection does', () => {
    for (const line of ["echo x > '/home/me/o.txt'", "touch '/srv/o.txt'", 'rm -rf ~/build']) {
      const d = decide(...run(line), child());
      if (d.kind !== 'card') throw new Error(`expected a card for ${line}`);
      expect(d.outside).toBe(true);
      expect(d.request.title).toMatch(/^Run outside the session folder: /);
      expect(d.reply({ optionId: 'deny' })).toEqual({ reply: 'reject', message: 'The user declined this.' });
    }
  });

  it('with no call yet, the line OpenCode names in the ask is read', () => {
    expect(kind(decide(ask('bash', ['echo x > /srv/o.txt']), undefined, child()))).toBe('card');
  });

  it('a command inside the folder or the temporary folders runs without a card', () => {
    expect(kind(decide(...run('ls -la && echo x > notes.txt'), child()))).toBe('once');
    expect(kind(decide(...run('echo x > /tmp/o.txt'), child()))).toBe('once');
  });

  it('a session the user started, Bypass, the switch (outsideInherit), and an earlier Allow for the call let it run', () => {
    const line = "echo x > '/home/me/o.txt'";
    expect(kind(decide(...run(line), ctx('auto', { bounds: BOUNDS })))).toBe('once');
    expect(kind(decide(...run(line), ctx('bypass', { confined: true, bounds: BOUNDS })))).toBe('once');
    expect(kind(decide(...run(line), child({ inherits: true })))).toBe('once');
    expect(kind(decide(...run(line), child({ approvedOutside: true })))).toBe('once');
    expect(kind(decide(ask('external_directory', ['/home/me/*']), call('bash', { command: line }), child({ approvedOutside: true })))).toBe('once');
  });

  it('Manual still asks for every command, as before', () => {
    expect(kind(decide(...run('ls'), ctx('ask', { confined: true, bounds: BOUNDS })))).toBe('card');
  });

  it('a command the always-allowed list covers runs, and a card offers the list and the switch', () => {
    const line = 'tool write /srv/data';
    const entries = [{ kind: 'command' as const, words: ['tool', 'write'] }, { kind: 'folder' as const, path: '/srv', access: 'read-write' as const }];
    const sandboxAllow = { entries: () => entries, offer: async () => ({}) } as unknown as DecideContext['sandboxAllow'];
    expect(kind(decide(...run(line), child({ sandboxAllow, bounds: { ...BOUNDS, folders: [...BOUNDS.folders, '/srv'] } })))).toBe('once');
    const offered = decide(...run("echo x > '/home/me/o.txt'"), child({ offersChildren: true }), { command: ['echo'] });
    if (offered.kind !== 'card') throw new Error('expected a card');
    expect(offered.request.options.map((o) => o.id)).toContain(ALWAYS_CHILDREN);
    expect(offered.request.sandboxOffer).toEqual({ command: ['echo'] });
  });
});
