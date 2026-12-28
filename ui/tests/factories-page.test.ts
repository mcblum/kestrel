// The Factories page and an agent's page: their routes, the shared controls they are held to, and that nothing on them
// is sample data.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseViewPath, selectsRow, viewPath } from '@kestrel/navigation';
import { parseWorkflow, STORED, workflowText } from '@kestrel/agent-contract/workflows';
import { askedByRun, decisionLabel, isSessionOrigin, listingControl, runDecisionOwner, runStatus } from '../src/factories/floorModel.ts';
import { newRun, type Run } from '@kestrel/agent-contract/workflows';
import { PR_WORKFLOW_ID } from '@kestrel/agent-contract/reviews';
import { workflowCardKey, type PRWorkflowProgress } from '@kestrel/agent-contract/reviews';
import type { Group, Project, SessionView } from '@kestrel/agent-contract/core';
import { inboundWays, insertStage, removeStage } from '../src/factories/workflowEdits.ts';
import { MENU_ITEMS } from '@kestrel/agent-contract/sidebar';
import { definitionOf, formChanged, formOf, serversOf } from '../src/factories/agentForm.ts';
import { runnerChoices, runnerLabel, startingRunner } from '../src/factories/runners.ts';

const dir = new URL('../src/factories/', import.meta.url);
const source = (file: string) => readFileSync(new URL(file, dir), 'utf8');
const files = readdirSync(dir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));

test('workflow routes survive tab and history round trips and select the Factories row', () => {
  for (const path of ['#/factories', '#/factories/agents/new', '#/factories/agents/a%20b', '#/factories/roles/new']) {
    const view = parseViewPath(path);
    assert.equal(view.kind, 'factories');
    assert.equal(viewPath(view), path);
    assert.equal(selectsRow(view, { kind: 'factories' }), true);
  }
  assert.ok((MENU_ITEMS as readonly string[]).includes('factories'));
});

test('the runs table, which has item actions, uses the shared listing selection, kept per account, and deleting asks first', () => {
  const runs = source('Queue.tsx');
  for (const control of ['useListingSelection', 'ListingCheckbox', 'rangeClick']) assert.match(runs, new RegExp(control));
  assert.match(source('AgentPage.tsx'), /askDialog\(/);
  assert.match(source('remembered.ts'), /accountStorageKey\(/);
});

test('an agent page registers one draft under the one Save bar, and has no Save button of its own', () => {
  const page = source('AgentPage.tsx');
  assert.match(page, /useDraft\(/);
  assert.equal(page.match(/<SaveBar\b/g)?.length, 1);
  for (const file of files) assert.doesNotMatch(source(file), />\s*Save\b/, file);
});

test('nothing on the pages is sample data, and what cannot work yet is not offered', () => {
  for (const file of files) {
    const text = source(file);
    assert.doesNotMatch(text, /preview\/|fixtures|samples/, file);
    assert.doesNotMatch(text, /Learning mode|Open definition|>Archive</, file);
    // New factory works now (a New session that ends in workflow_propose): every button that says it opens that.
    for (const button of text.match(/<button[^>]*>(?:(?!<\/button>).)*New workflow<\/button>/g) ?? []) assert.match(button, /onClick=\{openNewWorkflow\}/, file);
  }
  assert.match(source('workflowsData.ts'), /openNewWorkflow = \(factory: .*tabActions\.openTeach\(`For the factory/);
});

test('Teach and Fold open a New session marked as teaching the agent, filled and not sent; Delete asks first', () => {
  const page = source('AgentPage.tsx');
  assert.match(page, /Teach this agent/);
  assert.match(page, /tabActions\.openTeach\(teachPrompt\(agent\.def\.name, work\), projectId, agent\.id\)/);
  assert.match(page, /teachAgent\(agent, scopes, 'fold'\)/);
  assert.match(source('AgentLessons.tsx'), /Fold lessons into the instructions/);
  assert.match(source('NewAgentPage.tsx'), /openTeach\(DESCRIBE_AGENT_PROMPT, null, null\)/);
  assert.match(page, /askDialog\(.*'Delete agent'\)/);
  assert.match(source('agentSessions.ts'), /s\.teaches === agentId/);
});

test('the configuration form saves the definition the fields say', () => {
  const def = { name: 'Shop QA', role: 'qa', scope: 'all', runner: { preset: 'Quick' }, fallbacks: [], servers: ['Kestrel'], done: '', run: null };
  const agent = { id: 'a', head: { at: 1, by: 'local' }, def, text: { text: '', version: 1 }, versions: [], files: [], learn: null };
  assert.deepEqual(serversOf(' Kestrel, docs ,,Kestrel'), ['Kestrel', 'docs']);
  const form = formOf(def);
  assert.equal(formChanged(form, agent, false), false);
  assert.equal(formChanged({ ...form, servers: 'Kestrel, ' }, agent, false), false);
  assert.equal(formChanged({ ...form, name: 'Shop verify' }, agent, false), true);
  assert.deepEqual(definitionOf(form, true).run, { command: '', ready: '', url: '' });
});

test('a runner is chosen from the presets, keeping one the definition names that is not among them', () => {
  const who = { presets: [{ id: 'q', name: 'Quick', agent: 'claude', model: 'haiku', effort: '', fast: true }], roles: { design: 'q', build: null, review: null } } as never;
  const nameOf = () => 'GPT-6.2';
  // The select's value is the preset's id (the account's); what it shows is the preset's name.
  assert.deepEqual(runnerChoices(who, { preset: 'quick' }, nameOf).map((c) => [c.value, c.label]), [['q', 'Quick']]);
  assert.deepEqual(runnerChoices(who, { agent: 'codex', model: 'gpt', effort: 'high' } as never, nameOf).map((c) => [c.value, c.label]), [['codex · gpt · high', 'Codex · GPT-6.2 · High'], ['q', 'Quick']]);
  assert.equal(runnerLabel(who, { preset: 'quick' }, nameOf), 'Quick');
  assert.equal(runnerLabel(who, { preset: '' }, nameOf), 'Default');
  assert.deepEqual(startingRunner(who, { id: 'design', name: 'Design', kind: 'design', about: '' }), { preset: 'Quick', id: 'q' });
});

test('lessons use the shared listing selection, Remove is in its toolbar, and removing offers Undo by the route the other way', () => {
  const lessons = source('AgentLessons.tsx');
  for (const control of ['ListingControls', 'useListingSelection', 'selectionKey(', 'ListingCheckbox']) assert.match(lessons, new RegExp(control.replace('(', '\\(')));
  assert.match(lessons, /toasts\.show\(.*async \(\) => void \(await restoreLessons\(/);
  assert.match(lessons, /pendingLessons\(/);
});

test('Settings → Factories saves the learning mode as it is changed, with no Save button', () => {
  const setting = source('LearningSetting.tsx');
  assert.match(setting, /onChange=\{\(e\) => void setLearning\(/);
  assert.doesNotMatch(setting, /<SaveBar|>\s*Save\b/);
  assert.equal(parseViewPath('#/settings/factories').kind, 'settings');
});

test('workflow Stage flow maps every stage in one list with per-stage editing and insertion', () => {
  const flow = source('FlowTab.tsx');
  assert.match(flow, /entries\.map\(\(\[id, stage\], index\)/);
  assert.doesNotMatch(flow, /flowPages|FLOW_PAGE_SIZE|Stage range|entries\.slice/);
  assert.match(flow, /const StageCard = memo/);
  assert.match(flow, /id === opened && <WorkflowStageEditor/);
  assert.match(flow, /insertStage\(def, after, edge, id, stage\)/);
  assert.match(flow, /aria-label="Jump to stage"/);
  assert.match(flow, /locked \? 'wf-sequence locked'/);
});

test('the workflow inline editor exposes the definition fields and identifies inbound ways before removal', () => {
  const editor = source('WorkflowStageEditor.tsx');
  for (const label of ['Run as', 'Role', 'Named agent', 'Shell command', 'Action', 'Workflow', 'Factory', 'Gate form', 'Outcome', 'When', 'Go to', 'Route condition', 'Vault secrets', 'Stage condition', 'Retries', 'Time limit (minutes)']) {
    assert.ok(editor.includes(label), label);
  }
  // A pre-made step's parameters are edited with the same fields (StepFields.tsx).
  assert.match(editor, /<StepFields does=\{does\}/);
  const steps = source('StepFields.tsx');
  for (const label of ['Channel', 'PagerDuty event', 'Severity', 'Dedup key', 'Move to', 'Tracker', 'Title', 'Label', 'Minutes', 'Time zone', 'Collection', 'Record id', 'Write', 'Read']) assert.ok(steps.includes(label), label);
  assert.match(editor, /inboundWays\(def, id\)/);
  assert.match(editor, /Their ways remain in the draft and must be retargeted before saving/);
  assert.match(editor, /set=\{stage => change\(retargetWay\(way, stage\)\)\}/);
});

test('workflow tabs share the persistent draft, canonical save path, validation and built-in lock', () => {
  const page = source('WorkflowPage.tsx');
  const draft = source('useWorkflowDraft.ts');
  assert.equal(page.match(/<SaveBar\b/g)?.length, 1);
  assert.match(page, /raw=\{draft.raw\} setRaw=\{draft.setRaw\}/);
  assert.match(page, /def=\{draft.editable\} set=\{draft.set\}/);
  assert.match(page, /problem=\{draft.error\?\.problem\} field=\{draft.error\?\.path\}/);
  assert.match(page, /!workflow.builtIn && <SaveBar/);
  assert.match(draft, /drafts.subscribe\(draftId, listener\)/);
  assert.match(draft, /parseWorkflow\(raw,/);
  assert.match(draft, /const canonical = workflowText\(parsed.workflow\)/);
  assert.match(draft, /await writeWorkflowVersion\(workflow.id, canonical\)/);
  assert.match(draft, /setSavedText\(canonical\);\s*discard\(\)/);
  assert.match(draft, /remember\(''\)/);
  assert.match(source('workflowPageData.ts'), /workflowPath\(id\), json\('PUT', \{ def: text \}\)/);
});

test('stopped and failed runs offer retry and move controls in the table and run detail', () => {
  assert.equal(runStatus({ state: 'stopped' } as Run), 'Stopped');
  assert.equal(runStatus({ state: 'waiting', wait: { tone: 'failed' } } as Run), 'Stopped');
  const queue = source('Queue.tsx');
  const floor = source('RunFloor.tsx');
  // On the run's page, Retry stage is the stopped stage's own action, in its split (StageSplit.tsx); Move run stays with the run.
  const split = source('StageSplit.tsx');
  assert.match(queue, /Retry stage/);
  assert.match(queue, /Move run/);
  assert.match(floor, /Move run/);
  assert.match(split, /controlRun\(run.id, 'retry'\)}>Retry stage/);
  assert.match(queue, /const control = listingControl\(run, useFailedRunDays\(\)\)/);
  assert.match(queue, /controlRun\(run.id, control\)/);
});

function sampleRun(overrides: Partial<Run> = {}): Run {
  const parsed = parseWorkflow({ name: 'Ship', start: 'review', stages: {
    review: { name: 'Review', does: { gate: true }, prompt: 'Ready?', to: [{ stage: 'end', when: 'Yes.' }] },
  } }, { roles: [], agents: [] });
  if (!parsed.ok) assert.fail(parsed.problem);
  return { ...newRun({ id: 'run', lead: 'owner', project: null, machine: 'desk', input: { kind: 'you', text: 'Ship', session: null },
    workflow: { id: 'ship', name: 'Ship', version: 1 }, def: parsed.workflow }, 0), ...overrides };
}

test('run listing offers controls for custom runs on any computer of the account in the appropriate states', () => {
  assert.equal(listingControl(sampleRun()), 'pause');
  assert.equal(listingControl(sampleRun({ state: 'paused' })), 'resume');
  assert.equal(listingControl(sampleRun({ state: 'stopped' })), 'retry');
  assert.equal(listingControl(sampleRun({ state: 'waiting', wait: { line: 'Failed', tone: 'failed' } })), 'retry');
  // Matt, 2026-12-20: a run another computer holds takes the same control, carried to that computer.
  assert.equal(listingControl(sampleRun({ machine: 'other-desk' })), 'pause');
  assert.equal(listingControl(sampleRun({ machine: 'other-desk', state: 'stopped' })), 'retry');
  assert.equal(listingControl(sampleRun({ workflow: { id: PR_WORKFLOW_ID, name: 'Pull request', version: 1 } })), undefined);
  assert.equal(listingControl(sampleRun({ state: 'ended' })), undefined);
});

test('waiting runs are labeled by the decision the user can make', () => {
  for (const [kind, label] of [['question', 'Answer question'], ['design', 'Review design'], ['verify', 'Review finding']] as const) {
    assert.equal(decisionLabel(sampleRun({ state: 'waiting', ask: { kind, stage: 'review', session: 'owner', line: 'Ready?', at: 0, left: null } })), label);
  }
  assert.equal(decisionLabel(sampleRun({ state: 'waiting', at: 'review' })), 'Answer gate');
  assert.equal(decisionLabel(sampleRun({ state: 'waiting' })), 'Answer');
  assert.equal(decisionLabel(sampleRun({ state: 'waiting', startWait: { at: 0, given: {} } })), 'Choose options');
  assert.equal(decisionLabel(sampleRun()), undefined);
  const builtIn = sampleRun({ state: 'waiting', workflow: { id: PR_WORKFLOW_ID, name: 'Pull request', version: 1 } });
  assert.equal(decisionLabel(builtIn), 'Open workflow card');
  assert.equal(decisionLabel({ ...builtIn, data: { awaitingStart: true } }), 'Choose options');
});

test('the run decision finds its exact card, or identifies why the owner cannot open it', () => {
  const run = sampleRun();
  const flow = { id: run.id } as PRWorkflowProgress;
  const owner = { id: 'owner', title: 'Owner', groupId: 'group', filing: { projectId: 'project' }, prWorkflows: [flow] } as SessionView;
  const empty = { sessions: [], groups: [], projects: [] };
  const open = new Set<string>();
  const closed = new Set([workflowCardKey(owner.id, flow)]);
  assert.deepEqual(runDecisionOwner(run, owner, empty, open), { kind: 'card', session: owner });
  assert.deepEqual(runDecisionOwner(run, owner, empty, closed), { kind: 'unavailable', session: owner });
  const awaitingStart = { ...owner, prWorkflows: [{ ...flow, awaitingStart: true }] };
  assert.deepEqual(runDecisionOwner(run, awaitingStart, empty, closed), { kind: 'card', session: awaitingStart });
  assert.equal(runDecisionOwner({ ...run, id: 'another-run' }, owner, empty, open).kind, 'unavailable');
  assert.deepEqual(runDecisionOwner(run, undefined, empty, open), { kind: 'missing' });

  const archived = { ...empty, sessions: [owner] };
  assert.deepEqual(runDecisionOwner(run, undefined, archived, open), { kind: 'archived', session: owner, container: undefined });
  const group = { id: 'group', name: 'Research' } as Group;
  assert.deepEqual(runDecisionOwner(run, undefined, { ...archived, groups: [group] }, open), { kind: 'archived', session: owner, container: 'Research' });
  const project = { id: 'project', name: 'Website' } as Project;
  assert.deepEqual(runDecisionOwner(run, undefined, { ...archived, projects: [project] }, open), { kind: 'archived', session: owner, container: 'Website' });
});

test('factory approval preserves its applied receipt and a successful by-hand save clears before leaving', () => {
  const pages = source('DraftPages.tsx');
  assert.match(pages, /r.state === 'applied'/);
  assert.match(pages, /review \? <ReviewCard r=\{r\} \/> : <SessionCard r=\{r\} \/>/);
  assert.match(pages, /useState<DraftApplied \| null>\(null\);[\s\S]*?useMinimized\(r.session, 'review'\);[\s\S]*?if \(applied\)/);
  assert.match(pages, /factory: applied.factory \}\}>Open the factory<\/To>/);
  assert.match(pages, /Open the factory/);
  assert.match(pages, /if \(applied\) return <Applied applied=\{applied\} \/>;/);
  assert.match(pages, /const answer = await approveDraft\(r.session\);[\s\S]*?if \(answer.addresses.length \|\| answer.notes.length\) setApplied\(answer\)/);
  assert.match(pages, /address/);
  assert.match(source('ChangeFactory.tsx'), /saved: \(\) => back\(f\)/);
  const unsaved = readFileSync(new URL('../src/unsaved.ts', import.meta.url), 'utf8');
  assert.match(unsaved, /current.changed = false;\s*emit\(\);\s*draft.saved\(\)/);
});

test('a twenty-stage workflow survives visual and raw round trips, with route insertion and removal validated', () => {
  const stages = Object.fromEntries(Array.from({ length: 20 }, (_, i) => {
    const id = `s${i + 1}`;
    return [id, { name: id, does: { command: 'true' }, to: [{ stage: i === 19 ? 'end' : `s${i + 2}`, when: 'Continue' }] }];
  }));
  stages.s1!.to.push({ stage: 'end', when: 'Finish early' });
  const original = parseWorkflow({ name: 'Long workflow', start: 's1', stages }, STORED);
  assert.ok(original.ok);
  const draft = insertStage(original.workflow, 's1', 0, 'inserted', { ...original.workflow.stages.s1!, name: 'Inserted' });
  assert.equal(Object.keys(draft.stages).length, 21);
  assert.deepEqual(draft.stages.s1?.to.map(way => way.stage), ['inserted', 'end']);
  assert.equal(draft.stages.inserted?.to[0]?.stage, 's2');

  const raw = workflowText(draft);
  const reloaded = parseWorkflow(raw, STORED);
  assert.ok(reloaded.ok);
  assert.equal(workflowText(reloaded.workflow), raw);
  assert.deepEqual(inboundWays(reloaded.workflow, 'inserted'), ['s1']);
  const removed = removeStage(reloaded.workflow, 'inserted');
  const invalid = parseWorkflow(workflowText(removed), STORED);
  assert.ok(!invalid.ok);
  assert.equal(invalid.path, 'stages.s1.to[0].stage');
  assert.match(invalid.problem, /there is no stage "inserted"/);
  removed.stages.s1!.to[0] = { ...removed.stages.s1!.to[0]!, stage: 's2' };
  assert.ok(parseWorkflow(workflowText(removed), STORED).ok);
});

test('a run asked for by an ordinary session links no run, and a run origin still links its run', () => {
  assert.equal(isSessionOrigin('session:abc'), true);
  assert.equal(askedByRun({ input: { kind: 'factory', text: '', session: null, data: { fromRun: 'session:abc' } } } as never), null);
  assert.equal(askedByRun({ input: { kind: 'factory', text: '', session: null, data: { fromRun: 'run-1' } } } as never), 'run-1');
});
