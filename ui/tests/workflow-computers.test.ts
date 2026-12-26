// A workflow names its computers by id, and the window shows them by name: in the definition's text, its drafts, and
// Runs on. A draft of what is already saved, or a rename, is no change.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement as h } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

const STUDIO = '0b9d6d0e-6c1e-4b8e-9a37-1f0d2c3b4a5e';
const WORKER = '1c8e7f1f-7d2f-4c9f-8b48-2e1c3d4b5a6f';
const GONE = '3e6a9b3b-9f4b-4ebb-8d6a-4c3a5b6c7d8f';

test('a workflow’s computers are shown by name, typed by name, and kept by id', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { useWorkflowDraft } = await vite.ssrLoadModule('/src/factories/useWorkflowDraft.ts');
    const { runsOn } = await vite.ssrLoadModule('/src/factories/FlowTab.tsx');
    const { drafts, setApp } = await vite.ssrLoadModule('/src/store.ts');
    const { parseWorkflow, STORED } = await vite.ssrLoadModule('@kestrel/agent-contract/workflows');
    const def = (on: string[]) => parseWorkflow({ name: 'Check', on, stages: { read: { does: { command: 'true' }, to: [{ stage: 'end' }] } } }, STORED).workflow;
    const workflow = { id: 'w', factory: 'f', version: 1, versions: [], def: def([STUDIO]) };
    const computers = (worker: string) => ({ state: 'read', here: STUDIO, computers: [{ id: STUDIO, name: 'Studio' }, { id: WORKER, name: worker }] });
    const know = (worker: string) => act(() => setApp({ workflows: { workflows: [workflow], runs: [], inputs: {}, missed: [], computers: computers(worker) } }));
    let draft: { raw: string; editable: { on: string[] }; error?: { problem: string }; set(def: unknown): void; setRaw(text: string): void };
    const Probe = () => { draft = useWorkflowDraft(workflow, () => {}); return null; };
    await know('Worker');
    await act(() => root.render(h(Probe)));
    const named = () => JSON.parse(draft.raw).on;
    assert.deepEqual([named(), draft!.editable.on], [['Studio'], [STUDIO]]);

    // Edited in the page: kept by id, so a rename while the draft waits changes only what it is called.
    await act(() => draft.set(def([STUDIO, WORKER])));
    assert.deepEqual([named(), draft!.editable.on, draft!.error], [['Studio', 'Worker'], [STUDIO, WORKER], undefined]);
    assert.ok(drafts.get('workflow:w:1').includes(WORKER));
    await know('Build box');
    assert.deepEqual([named(), draft!.editable.on], [['Studio', 'Build box'], [STUDIO, WORKER]]);

    // An earlier version put back names a computer that is gone.
    await act(() => draft.set(def([GONE])));
    assert.deepEqual([draft!.editable.on, draft!.error], [[GONE], undefined]);

    // Typed: a name is read to its id, and one nothing is called is refused in the editor.
    await act(() => draft.setRaw(JSON.stringify({ ...def([]), on: ['build box'] })));
    assert.deepEqual([draft!.editable.on, draft!.error], [[WORKER], undefined]);
    await act(() => draft.setRaw(JSON.stringify({ ...def([]), on: ['Attic'] })));
    assert.match(draft!.error!.problem, /There is no computer "Attic" in your account\. The computers are: Studio, Build box\./);

    assert.equal(runsOn([WORKER, GONE], computers('Build box')), 'Build box, a computer that is not in your account');
    assert.equal(runsOn([], computers('Build box')), 'Any computer');
  });
});
