// What a factory's stages and command steps do in a run: the factory's store from a stage, runs of commands alone, and runs
// started by hand in a plain folder, at a gate or with a design stage.
import { createKestrelServer } from '../http.ts';
import { publishStoreLaunch, storeBin } from './store-launch.ts';
import { newLaunchToken } from '../security.ts';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addFolder, setDefaultFolder } from '../project-store.ts';
import { Intake } from '../workflows/inputs/intake.ts';
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import { foremanTests, quiet, DESKTOP, who, oneStage, type ToolText, world, route } from './foreman-test-support.ts';

foremanTests();

describe("a factory's foreman", () => {
  it.each(process.platform === 'win32' ? ['windows'] : ['login', 'non-login'])('runs kestrel store from a real %s command stage ahead of an older installation', async (mode) => {
    const w = await world();
    const token = newLaunchToken();
    const server = createKestrelServer(w.workspace, { token, allowedOrigins: [], port: 0 }, w.runtime);
    await server.listen();
    w.runtime.factoryStoreBin = storeBin(w.dataDir, {});
    const unpublish = publishStoreLaunch(w.dataDir, server.port(), token);
    const older = join(w.dataDir, 'older');
    mkdirSync(older);
    const shell = process.env.SHELL;
    const path = process.env.PATH;
    const profile = join(w.dataDir, 'profile');
    if (mode === 'windows') {
      writeFileSync(join(older, 'kestrel.cmd'), '@echo old kestrel\r\n@exit /b 2\r\n');
      process.env.PATH = `${older};${path ?? ''}`;
    } else {
      writeFileSync(join(older, 'kestrel'), '#!/bin/sh\necho old kestrel\nexit 2\n', { mode: 0o700 });
      writeFileSync(profile, `export PATH="${older}:$PATH"
`);
      const shim = join(w.dataDir, 'shell');
      writeFileSync(shim, `#!/bin/sh
[ "$1" != -l ] || shift
${mode === 'login' ? `. "${profile}"
` : ''}exec /bin/sh "$@"
`, { mode: 0o700 });
      process.env.SHELL = shim;
      if (mode === 'non-login') process.env.PATH = `${older}:${path ?? ''}`;
    }
    const executable = mode === 'windows' ? '"%KESTREL_COMMAND%"' : '"$KESTREL_COMMAND"';
    try {
      await w.runtime.workflows.save(null, {
        ...oneStage('Write store'),
        stages: { build: {
          does: { command: `kestrel store put tickets CASE-1 seen=false && ${executable} store get tickets CASE-1` },
          to: [{ stage: 'end', on: 'pass' }],
        } },
      }, w.factory);
      await w.runtime.foreman.fromYou(w.factory, { project: 'Desktop', workflow: 'Write store' });
      await quiet(async () => (await w.runs())[0]?.state === 'ended', 'command wrote and read the store');
      const [run] = await w.runs();
      expect(run!.history[0]?.summary).toContain('"seen":false');
      const reply = await fetch(`http://127.0.0.1:${server.port()}/api/factories/${w.factory}/store/tickets/CASE-1`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(reply.status).toBe(200);
      expect(await reply.json()).toMatchObject({ record: { fields: { seen: false }, writer: `Run ${run!.id} command build`, sync: { state: 'local' } } });
      expect([...w.claude.turns, ...w.codex.turns, ...w.opencode.turns]).toEqual([]);
    } finally {
      if (shell === undefined) delete process.env.SHELL;
      else process.env.SHELL = shell;
      if (path === undefined) delete process.env.PATH;
      else process.env.PATH = path;
      unpublish();
      await server.close();
    }
  });

  it.each(['claude', 'codex', 'opencode'] as const)('lets a %s project session write its factory store and refuses a foreign factory', async (agent) => {
    const w = await world();
    let result: ToolText[] | undefined;
    w[agent].script = async (turn) => {
      const store = turn.options.tools.factoryStore!;
      result = await Promise.all([
        store({ op: 'put', collection: 'tickets', id: 'CASE-1', fields: { state: 'open' } }),
        store({ op: 'list', factory: 'The Nest' }),
      ]);
    };
    await w.runtime.start({ agent, projectId: w.desktop.id, prompt: 'Check the store.', permission: 'auto', byUser: true });
    await quiet(() => result !== undefined, 'store tools answered');
    expect(result![0]).not.toHaveProperty('isError', true);
    expect(result![1]).toMatchObject({ isError: true, text: expect.stringContaining('no access') });
    expect(await w.workspace.factoryStore.get(w.factory, 'tickets', 'CASE-1')).toMatchObject({ fields: { state: 'open' } });
  });

  it('lets a stage and the foreman write, and gives the drafting session read access only', async () => {
    const w = await world();
    let foremanStore: ToolText | undefined;
    let stageStore: ToolText | undefined;
    let draftStore: ToolText[] | undefined;
    w.foreman(async (turn) => {
      foremanStore = await turn.options.tools.factoryStore!({ op: 'put', collection: 'tickets', id: 'CASE-1', fields: { seen: false } });
      return route(turn, [{ project: 'Desktop', workflow: 'Feature' }]);
    });
    w.codex.script = async (turn) => {
      stageStore = await turn.options.tools.factoryStore!({ op: 'put', collection: 'tickets', id: 'CASE-1', fields: { seen: true } });
      await turn.options.tools.stageReport({ outcome: 'done', to: 'end', headline: 'Stage reported', summary: 'Built.' });
    };
    await w.arrive('Check the factory store.');
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'stage reported');
    expect(foremanStore).not.toHaveProperty('isError', true);
    expect(stageStore).not.toHaveProperty('isError', true);
    const [run] = await w.runs();
    expect(await w.workspace.factoryStore.get(w.factory, 'tickets', 'CASE-1')).toMatchObject({
      fields: { seen: true }, writer: `Run ${run!.id} stage build`,
    });

    w.claude.script = async (turn) => {
      const store = turn.options.tools.factoryStore!;
      draftStore = await Promise.all([
        store({ op: 'get', collection: 'tickets', id: 'CASE-1' }),
        store({ op: 'delete', collection: 'tickets', id: 'CASE-1' }),
      ]);
    };
    await w.runtime.factoryDrafts.start('Revise the factory.', w.factory);
    await quiet(() => draftStore !== undefined, 'draft store tools answered');
    expect(draftStore![0]).not.toHaveProperty('isError', true);
    expect(draftStore![1]).toMatchObject({ isError: true, text: 'A drafting session can only read the factory store.' });
  });

  it('runs a pinned ticket through commands on its lead branch without an agent or foreman turn', async () => {
    const w = await world();
    const script = 'cat "$KESTREL_ARRIVAL_FILE"; git branch --show-current; exit 3';
    const saved = await w.runtime.workflows.save(null, {
      ...oneStage('Commands'),
      start: 'check',
      stages: {
        check: { does: { command: script }, prompt: 'Check the ticket.', to: [{ stage: 'end', when: 'Passed', on: 'pass' }, { stage: 'fallback', when: 'Failed', on: 'fail' }] },
        fallback: { does: { command: 'cat "$KESTREL_ARRIVAL_TEXT_FILE"' }, prompt: 'Report input.', to: [{ stage: 'end', on: 'pass' }] },
      },
    }, w.factory);
    const intake = new Intake({
      factory: async () => ({
        factory: { id: w.factory, name: 'Kestrel', projects: [DESKTOP] },
        inputs: [{ id: 'tickets', factory: w.factory, name: 'Tickets', on: true, pin: { workflow: saved.id, project: DESKTOP }, spec: { kind: 'ticket', source: null, assigned: true, label: null }, at: 1 }],
      }),
      workflows: { view: () => w.runtime.workflows.view(), workflow: (id) => w.runtime.workflows.workflow(id), switches: async () => ({ schedule: true, hook: true, ticket: true, 'pull-request': true }) },
      arrivals: w.workspace.arrivals, runner: w.runtime.workflowRunner,
      machine: () => ({ id: w.runtime.workflows.machine(), account: false, names: [] }),
      claims: () => null, keptOff: async () => [], takesWork: () => true, now: Date.now,
    });
    const taken = await intake.take({ factory: w.factory, input: 'tickets', key: 'ticket-1', text: 'Fix the toolbar', data: { priority: 2 }, from: { kind: 'ticket', label: 'Tickets', repository: DESKTOP } });
    expect(taken).toMatchObject({ taken: 'started', run: expect.any(String) });
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'both commands finished');
    const [run] = await w.runs();
    const lead = (await w.workspace.state()).sessions.find((s) => s.id === run!.lead);
    expect(lead).toMatchObject({ state: 'done', worktreePath: expect.any(String), branch: expect.any(String) });
    expect(run!.history).toEqual([
      expect.objectContaining({ stage: 'check', to: 'fallback', summary: expect.stringContaining('Exit 3.') }),
      expect.objectContaining({ stage: 'fallback', to: 'end', summary: expect.stringContaining('Fix the toolbar') }),
    ]);
    expect(run!.history[0]!.summary).toMatch(/"priority":\s*2/);
    expect(run!.history[0]!.summary).toContain(lead!.branch);
    expect([...w.claude.turns, ...w.codex.turns, ...w.opencode.turns]).toEqual([]);
  });

  it('runs a hand-started command in a default plain folder without a turn', async () => {
    const w = await world();
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-plain-workflow-')));
    const project = await addFolder(w.workspace, w.desktop.id, folder);
    await setDefaultFolder(w.workspace, project.id, project.folders.find((f) => f.path === folder)!.id);
    await w.runtime.workflows.save(null, {
      ...oneStage('Plain command'),
      stages: { build: { does: { command: 'pwd' }, prompt: 'Show working directory.', to: [{ stage: 'end', on: 'pass' }] } },
    }, w.factory);
    await w.runtime.foreman.fromYou(w.factory, { project: DESKTOP, workflow: 'Plain command' });
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the command finished');
    expect((await w.runs())[0]?.history[0]?.summary).toContain(folder);
    expect([...w.claude.turns, ...w.codex.turns, ...w.opencode.turns]).toEqual([]);
  });

  it('started by hand with its first stage left out, a gate waits on the run\'s page and its answer goes on', async () => {
    const w = await world();
    const gated = {
      name: 'Gated', project: 'all',
      options: [{ id: 'order', label: 'Order', kind: 'choice', values: [{ id: 'draft', label: 'Draft first' }, { id: 'review', label: 'Review first' }], required: true }],
      start: 'draft',
      stages: {
        draft: { does: { role: 'build' }, prompt: 'Open a draft.', only: { field: 'order', equals: 'draft' }, to: [{ stage: 'brief' }] },
        brief: { does: { gate: true }, prompt: 'Brief the review.', form: [{ id: 'focus', label: 'Focus', kind: 'text', required: true }], to: [{ stage: 'build', when: 'Go.' }] },
        build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'end' }] },
      },
      limits: { stages: 6, minutes: 60 },
    };
    await w.runtime.workflows.save(null, gated, w.factory);
    await w.runtime.foreman.fromYou(w.factory, { project: 'Desktop', workflow: 'Gated', options: { order: 'review' } });
    await quiet(async () => (await w.runs())[0]?.state === 'waiting', 'waiting at the gate');
    const [run] = await w.runs();
    expect(run).toMatchObject({ lead: expect.any(String), at: 'brief', state: 'waiting' });
    expect(run!.history[0]).toMatchObject({ stage: 'draft', outcome: 'left out' });
    await w.runtime.workflowRunner.control(run!.id, { type: 'answer', stage: 'brief', answers: { focus: 'The settings page' } });
    await quiet(async () => (await w.runs())[0]?.state === 'ended', 'the end');
    const ended = (await w.runs())[0]!;
    expect(ended.reason ?? '').not.toContain('could not be shown');
    expect(ended.history.map((h) => h.stage)).toEqual(['draft', 'brief', 'build']);
  });

  it('started by hand with a design stage first, the stage is a Design part and raises its card', async () => {
    const w = await world();
    await w.runtime.whoDoesWhat.set({ ...who, roles: { ...who.roles, design: 'astra' } });
    const designFirst = { name: 'Design first', project: 'all', start: 'design', stages: {
      design: { does: { role: 'design' }, prompt: 'Draw it.', retries: 0, to: [{ stage: 'end', when: 'Approved.' }] },
    }, limits: { stages: 4, minutes: 60 } };
    await w.runtime.workflows.save(null, designFirst, w.factory);
    w.codex.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'drawing.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
      await turn.options.tools.sendFile({ path: 'drawing.png', caption: 'Drawing' });
    };
    await w.runtime.foreman.fromYou(w.factory, { project: 'Desktop', workflow: 'Design first' });
    await quiet(async () => (await w.runs())[0]?.state === 'waiting', 'waiting on the design');
    const [run] = await w.runs();
    expect(run!.ask).toMatchObject({ kind: 'design' });
    const cards = await w.runtime.suggestions.cardsIn(run!.lead!);
    expect(cards.find((c) => c.kind === DESIGN_KIND && c.state === 'open')).toBeTruthy();
  });
});
