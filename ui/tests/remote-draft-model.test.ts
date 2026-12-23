// A new session's draft aimed at another computer (RemoteAgentControls.tsx; start-computer.ts `draftThere`): until the
// user picks a model the draft takes the one that computer would start itself, not the one this computer remembers.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act, createElement as h, useState } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

interface Draft {
  agent: string;
  model: string;
  modelChosen?: boolean;
}

test('a draft nobody picked a model for takes the other computer’s saved model, and a picked one stands', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite, root) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    const w = window as unknown as Record<string, unknown>;
    Object.assign(globalThis, { WebSocket: class { close() {} send() {} }, MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement });
    // Nothing answers: what this computer's agent offers is not known, and the desk says what it lists itself.
    globalThis.fetch = (async () => Response.json({ error: 'no' }, { status: 404 })) as typeof fetch;
    const { RemoteAgentControls } = await vite.ssrLoadModule('/src/components/controls/RemoteAgentControls.tsx');

    // The desk lists Opus and Sonnet, and remembers Opus for Claude.
    const status = {
      state: 'ready',
      choices: {
        here: 'Desk', allowed: true, agents: ['claude'], presets: [], missing: [], projects: [],
        start: { agent: 'claude', model: 'opus', effort: '', fast: false, permission: 'ask' },
        providers: [{ agent: 'claude', name: 'Claude', default: 'opus', saved: 'opus', listed: true, models: [{ id: 'opus', name: 'Opus 5.6' }, { id: 'sonnet', name: 'Sonnet 5.6' }] }],
      },
    };
    let draft: Draft = { agent: 'claude', model: '' };
    // The draft as ComposerControls holds it: what the control says is kept, the pick with it.
    const Host = ({ start }: { start: Draft }) => {
      const [value, setValue] = useState(start);
      draft = value;
      const control = (part: 'agent' | 'model') => h(RemoteAgentControls, {
        key: part, part, agent: value.agent, model: value.model, machine: 'desk', status,
        modelPicked: value.modelChosen === true,
        onChange: (next: Partial<Draft>) => setValue((held) => ({ ...held, ...next })),
      });
      return h('div', null, control('agent'), control('model'));
    };
    const draw = (start: Draft) => act(async () => { root.render(h(Host, { key: JSON.stringify(start), start })); });
    const shown = () => document.querySelector('.ctl-model .ctl-label')?.textContent;

    // Opened here, where Sonnet is remembered: not a pick, so the session starts as one begun at the desk would.
    await draw({ agent: 'claude', model: 'sonnet' });
    assert.deepEqual([draft.model, draft.modelChosen, shown()], ['opus', false, 'Opus 5.6']);

    // Sonnet picked by hand stands, though the desk remembers Opus.
    await draw({ agent: 'claude', model: 'sonnet', modelChosen: true });
    assert.deepEqual([draft.model, draft.modelChosen, shown()], ['sonnet', true, 'Sonnet 5.6']);

    // Already the desk's own choice: nothing to change.
    await draw({ agent: 'claude', model: 'opus' });
    assert.deepEqual([draft.model, draft.modelChosen], ['opus', undefined]);
  });
});

test('Enter before the other computer has answered sends no model that nobody picked', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, { WebSocket: class { close() {} send() {} } });
    const sent: Record<string, unknown>[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(url)).pathname !== '/api/sessions' || init?.method !== 'POST') return Response.json({ error: 'no' }, { status: 404 });
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      sent.push(body);
      return Response.json({ id: body.startId });
    }) as typeof fetch;
    const { startThere } = await vite.ssrLoadModule('/src/startThere.ts');
    // The box as it stands the moment the desk is chosen: this computer's remembered Sonnet, the desk's offers not in yet.
    const box = { agent: 'claude', model: 'sonnet', effort: '', fast: false, permission: 'ask', projectId: null, machine: 'desk' };
    const start = (controls: object, tabId: string) => act(async () => { await startThere({ tabId, controls, machine: { id: 'desk', name: 'Desk' }, prompt: 'Fix the build', refs: null, mode: 'ask' }); });

    // Nobody picked it: the desk starts what it remembers for Claude.
    await start(box, 'tab-1');
    assert.deepEqual([sent[0]!.machine, sent[0]!.agent, 'model' in sent[0]!], ['desk', 'claude', false]);
    // Picked by hand, it is sent; Default picked by hand is sent as Default.
    await start({ ...box, modelChosen: true }, 'tab-2');
    await start({ ...box, model: '', modelChosen: true }, 'tab-3');
    assert.deepEqual(sent.slice(1).map((body) => body.model), ['sonnet', '']);
  });
});
