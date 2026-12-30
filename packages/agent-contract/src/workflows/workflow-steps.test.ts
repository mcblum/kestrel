import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '../core/roles.ts';
import { NEST_ID } from '../factories/factory-ids.ts';
import { localMinute, zonedMinute } from './job-schedule.ts';
import { parseWorkflow, workflowText, WORKFLOW_FORMAT_WORDS, type WorkflowKnown } from './workflow.ts';
import { artifactUrlStages, cutsWhole, filledParts, filledText, refsIn, STEP_ACTIONS, stepAnswers, textRefsProblem, waitLine, waitUntil, WAIT_MINUTES_MAX, writtenParts } from './workflow-steps.ts';

const known: WorkflowKnown = { roles: BUILT_IN_ROLES, agents: [] };
// Token-shaped strings are built in two pieces so the file itself holds none.
const TOKEN = `glpat-${'ABCDEFGHIJK'.repeat(2)}`;

/** One step stage, then a build stage that ends the run. */
const withStep = (does: Record<string, unknown>, prompt = '', more: Record<string, unknown> = {}) => ({
  name: 'Steps',
  start: 'step',
  stages: {
    step: { does, ...(prompt ? { prompt } : {}), to: [{ stage: 'build' }], ...more },
    build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'end' }] },
  },
});
const problemOf = (raw: unknown, k: WorkflowKnown = known): string | null => {
  const parsed = parseWorkflow(raw, k);
  return parsed.ok ? null : parsed.problem;
};

describe('the pre-made steps in a definition', () => {
  it('reads one example of each step, and writes it back the same', () => {
    const examples: [Record<string, unknown>, string][] = [
      [{ action: 'notify', channel: 'Team Slack' }, 'Run {{run.id}} of {{run.workflow}} is done.'],
      [{ action: 'notify', channel: 'On call', event: 'trigger', severity: 'critical', dedupKey: 'nightly/{{run.workflow}}' }, 'Down.'],
      [{ action: 'notify', channel: 'On call', event: 'resolve', dedupKey: 'nightly/{{run.workflow}}' }, 'Up.'],
      [{ action: 'propose-ticket-move', to: 'in-review' }, ''],
      [{ action: 'ticket-comment', ticket: 'PLAT-12' }, 'Fixed on the branch.'],
      [{ action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, 'What was found.'],
      [{ action: 'request-comment' }, 'Ready for a look.'],
      [{ action: 'request-label', label: 'needs-qa' }, ''],
      [{ action: 'wait', minutes: 90 }, ''],
      [{ action: 'wait', until: '09:00', zone: 'America/Chicago' }, ''],
      [{ action: 'store', collection: 'seen', id: '{{run.id}}', write: { state: 'started' }, read: ['count'] }, ''],
      [{ action: 'followup', key: 'daily-report', title: 'Daily report', collection: 'report-items' }, ''],
    ];
    for (const [does, prompt] of examples) {
      const parsed = parseWorkflow(withStep(does, prompt), known);
      expect(parsed.ok, JSON.stringify(does)).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.workflow.stages.step!.does).toEqual(does);
      const again = parseWorkflow(workflowText(parsed.workflow), known);
      expect(again.ok && again.workflow.stages.step!.does).toEqual(does);
    }
    expect(STEP_ACTIONS).toHaveLength(9);
  });

  it('refuses a followup step whose parameters are missing, unknown or change from run to run', () => {
    const good = { action: 'followup', key: 'daily', title: 'Daily report', collection: 'items' };
    expect(problemOf(withStep(good))).toBeNull();
    expect(problemOf(withStep({ ...good, items: ['x'] }))).toMatch(/stages\.step\.does\.items.*"key", "title", "collection"/);
    for (const key of ['key', 'title', 'collection']) expect(problemOf(withStep({ ...good, [key]: undefined }))).toMatch(new RegExp(`does\\.${key}.*missing`));
    expect(problemOf(withStep({ ...good, key: 'daily-{{run.id}}' }))).toMatch(/does\.key.*same for every run/);
    expect(problemOf(withStep({ ...good, title: 'Report {{run.id}}' }))).toMatch(/does\.title.*same for every run/);
    expect(problemOf(withStep({ ...good, title: 'x'.repeat(101) }))).toMatch(/does\.title.*at most 100/);
    expect(problemOf(withStep({ ...good, collection: 'a b' }))).toMatch(/does\.collection/);
    expect(problemOf(withStep({ ...good, title: `glpat-${'ABCDEFGHIJK'.repeat(2)}` }))).toMatch(/does\.title.*secret/);
    expect(problemOf(withStep(good), { ...known, home: { id: NEST_ID, name: 'The Nest' } } as WorkflowKnown)).toMatch(/no store/);
  });

  it('refuses a bad parameter naming its place', () => {
    expect(problemOf(withStep({ action: 'notify', channel: 'x', to: 'y' }, 'Hi'))).toMatch(/stages\.step\.does\.to/);
    expect(problemOf(withStep({ action: 'notify', channel: 'x' }))).toMatch(/stages\.step\.prompt/);
    expect(problemOf(withStep({ action: 'propose-ticket-move', to: 'done' }))).toMatch(/stages\.step\.does\.to.*never moves a ticket to done/);
    expect(problemOf(withStep({ action: 'create-ticket', source: 'trello', in: 'x', title: 't' }, 'd'))).toMatch(/stages\.step\.does\.source/);
    expect(problemOf(withStep({ action: 'wait' }))).toMatch(/stages\.step\.does/);
    expect(problemOf(withStep({ action: 'wait', minutes: WAIT_MINUTES_MAX + 1 }))).toMatch(/does\.minutes/);
    expect(problemOf(withStep({ action: 'wait', until: '25:00', zone: 'UTC' }))).toMatch(/does\.until/);
    expect(problemOf(withStep({ action: 'wait', until: '09:00', zone: 'Mars/Olympus' }))).toMatch(/does\.zone/);
    expect(problemOf(withStep({ action: 'store', collection: 'seen', id: 'a' }))).toMatch(/writes fields/);
    expect(problemOf(withStep({ action: 'request-label', label: TOKEN }))).toMatch(/does\.label.*secret/);
  });

  it('checks a notify step’s PagerDuty parameters, and that a resolve names its alert', () => {
    const notify = (more: Record<string, unknown>) => problemOf(withStep({ action: 'notify', channel: 'On call', ...more }, 'Hi'));
    expect(notify({ event: 'acknowledge' })).toMatch(/does\.event.*"trigger".*"resolve"/);
    expect(notify({ severity: 'high' })).toMatch(/does\.severity.*"critical", "error", "warning", "info"/);
    expect(notify({ event: 'resolve' })).toMatch(/does\.dedupKey.*names the alert it resolves/);
    expect(notify({ event: 'resolve', dedupKey: '  ' })).toMatch(/does\.dedupKey/);
    expect(notify({ event: 'resolve', dedupKey: 'k', severity: 'info' })).toMatch(/does\.severity.*a resolve has none/);
    expect(notify({ dedupKey: 'k'.repeat(256) })).toMatch(/does\.dedupKey.*at most 255/);
    expect(notify({ dedupKey: 'x/{{nowhere.field}}' })).toMatch(/does\.dedupKey.*nowhere\.field/);
    expect(notify({ dedupKey: TOKEN })).toMatch(/does\.dedupKey.*secret/);
  });

  it('refuses them on a channel known to be another kind, and leaves one it does not know to the sending', () => {
    const channels = [{ name: 'Team', kind: 'slack' }, { name: 'On call', kind: 'pagerduty' }];
    const notify = (channel: string, more: Record<string, unknown>, k = { ...known, channels } as WorkflowKnown) => problemOf(withStep({ action: 'notify', channel, ...more }, 'Hi'), k);
    expect(notify('team', { severity: 'info' })).toMatch(/does\.severity.*only with a PagerDuty channel, and "team" is not one/);
    expect(notify('Kestrel', { event: 'trigger', dedupKey: 'k' })).toMatch(/does\.event.*"event", "dedupKey" go only with/);
    expect(notify('on call', { severity: 'info' })).toBeNull();
    expect(notify('Later', { severity: 'info' })).toBeNull();
    expect(notify('Team', {})).toBeNull();
    // A stored definition is read back without the channels, so it never stops reading because a channel changed.
    expect(notify('Team', { severity: 'info' }, known)).toBeNull();
  });

  it('refuses a store stage in The Nest, which has no store', () => {
    expect(problemOf(withStep({ action: 'store', collection: 'seen', id: 'a', read: ['n'] }), { ...known, home: { id: NEST_ID, name: 'The Nest' } })).toMatch(/The Nest has no store/);
    expect(problemOf(withStep({ action: 'store', collection: 'seen', id: 'a', read: ['n'] }), { ...known, home: { id: 'f1', name: 'Mine' } })).toBeNull();
  });

  it('refuses a reference to nothing, naming the text', () => {
    expect(problemOf(withStep({ action: 'notify', channel: 'Kestrel' }, 'Said: {{nowhere.summary}}'))).toMatch(/stages\.step\.prompt.*nowhere\.summary/);
    expect(problemOf(withStep({ action: 'notify', channel: 'Kestrel' }, 'Said: {{build.summary}}'))).toBeNull();
    expect(problemOf(withStep({ action: 'notify', channel: 'Kestrel' }, 'A {{ broken'))).toMatch(/a reference is written/);
  });

  it('lets a condition test a field a store stage reads, and a later text use a created key', () => {
    const raw = {
      name: 'Count',
      start: 'look',
      stages: {
        look: { does: { action: 'store', collection: 'seen', id: 'all', read: ['state'] }, to: [{ stage: 'ticket', when: 'New', if: { field: 'look.state', equals: 'new' } }, { stage: 'end', when: 'Seen' }] },
        ticket: { does: { action: 'create-ticket', source: 'github', in: 'acme/app', title: 'New' }, prompt: 'Found.', to: [{ stage: 'tell' }] },
        tell: { does: { action: 'notify', channel: 'Kestrel' }, prompt: 'Made {{ticket.key}}.', to: [{ stage: 'end' }] },
      },
    };
    expect(problemOf(raw)).toBeNull();
  });

  it('tells agents about the steps once, in the format words', () => {
    expect(WORKFLOW_FORMAT_WORDS.match(/Pre-made steps/g)).toHaveLength(1);
    expect(WORKFLOW_FORMAT_WORDS).not.toMatch(/not carried out/);
  });
});

describe('texts and references', () => {
  it('fills references from answers, summaries and the run, and clips long values', () => {
    const from = { id: 'r1', workflowName: 'Fix', declared: new Set<string>(), answers: { 'look.state': 'new', 'gate.ok': true }, summaries: { build: 'Built it.' } };
    expect(filledText('{{run.id}} {{run.workflow}} {{look.state}} {{gate.ok}} {{build.summary}} {{missing.summary}}|', from)).toBe('r1 Fix new true Built it. |');
    expect(filledText('{{a.b}}', { ...from, answers: { 'a.b': 'x'.repeat(5000) } }).length).toBe(1000);
    expect(refsIn('{{ a.b }} and {{run.id}}')).toEqual(['a.b', 'run.id']);
  });

  it('cuts a text as it reads, then writes what was filled in, so an escape neither shortens it nor is cut', () => {
    const escape = (value: string) => value.replace(/&/g, '&amp;');
    const from = { id: 'r1', workflowName: 'Fix', declared: new Set<string>(), answers: { 'a.b': '&'.repeat(20) }, summaries: {} };
    const parts = filledParts('  {{a.b}} & end  ', from);
    expect(writtenParts(parts, 100, escape)).toBe(`${'&amp;'.repeat(20)} & end`);
    expect(writtenParts(parts, 100)).toBe(filledText('{{a.b}} & end', from));
    expect(writtenParts(parts, 10, escape)).toBe(`${'&amp;'.repeat(9)}…`);
    expect(writtenParts(parts, 24, escape)).toBe(`${'&amp;'.repeat(20)} & …`);
    expect(writtenParts(filledParts(' {{no.value}} ', from), 10, escape)).toBe('');
    // A value is told only of the author's words after it that the message keeps.
    const afters: string[] = [];
    const tell = (value: string, { after }: { after: string }) => (afters.push(after), value);
    writtenParts(parts, 100, tell);
    writtenParts(parts, 24, tell);
    writtenParts(parts, 10, tell);
    expect(afters).toEqual([' & end', ' & ', '']);
    // A later value the message keeps is told of as a word, and one that is empty or cut off is not.
    const laters: string[] = [];
    writtenParts(filledParts('{{run.id}}-{{no.value}}-{{a.b}}-{{a.b}}', from), 30, (value, { later }) => (laters.push(later), value));
    expect(laters).toEqual(['--x-x', '-x-x', '-x', '']);
    laters.length = 0;
    writtenParts(filledParts('{{run.id}}-{{a.b}}-{{a.b}}', from), 10, (value, { later }) => (laters.push(later), value));
    expect(laters).toEqual(['-x', '', '']);
  });

  it('takes "stage.artifactUrl" of a stage that can save an artifact, and a field of that name first', () => {
    const def = (does: unknown, prompt: string) => ({
      name: 'Report', start: 'report', stages: {
        report: { does, prompt: 'Write it.', to: [{ stage: 'tell' }] },
        tell: { does: { action: 'notify', channel: 'Kestrel' }, prompt, to: [{ stage: 'end' }] },
      },
    });
    expect(problemOf(def({ role: 'build' }, '<{{report.artifactUrl}}|Open>'))).toBeNull();
    expect(problemOf(def({ command: 'true' }, '{{report.artifactUrl}}'))).toBeNull();
    expect(problemOf(def({ action: 'wait', minutes: 1 }, '{{report.artifactUrl}}'))).toMatch(/"report" cannot save one/);
    expect(problemOf(def({ role: 'build' }, '{{other.artifactUrl}}'))).toMatch(/nothing called/);
    expect(textRefsProblem('{{read.artifactUrl}}', new Set(['read']), new Map([['read.artifactUrl', {}]]), new Set())).toBeNull();
    expect(artifactUrlStages(['{{a.artifactUrl}} {{b.artifactUrl}}', '{{a.artifactUrl}} {{c.summary}}'], { declared: new Set(['b.artifactUrl']) })).toEqual(['a']);
  });

  it('brings a link in whole however long, and says when a cut would shorten it', () => {
    const url = `https://example.test/${'p'.repeat(1_100)}`;
    const from = { id: 'r1', workflowName: 'Fix', declared: new Set<string>(), answers: {}, summaries: { a: 's'.repeat(5_000) }, artifactUrls: { a: url } };
    expect(filledText('{{a.artifactUrl}}', from)).toBe(url);
    const last = filledParts('{{a.summary}} {{a.artifactUrl}}', from);
    expect(cutsWhole(last, 4_000)).toBe(false);
    expect(cutsWhole(last, 2_121)).toBe(true);
    expect(cutsWhole(last, 500)).toBe(true);
    expect(cutsWhole(filledParts('{{a.artifactUrl}} {{a.summary}}', from), 1_200)).toBe(false);
    expect(cutsWhole(filledParts('{{a.summary}}', from), 10)).toBe(false);
    // A link the author wrote around it is whole only with its name and its closing bracket.
    const named = filledParts('<{{a.artifactUrl}}|Open {{run.workflow}} now> {{a.summary}}', from);
    const closed = `<${url}|Open Fix now>`.length;
    expect(cutsWhole(named, closed)).toBe(true);
    expect(cutsWhole(named, closed + 1)).toBe(false);
    expect(cutsWhole(filledParts('<https://example.test|x> {{a.artifactUrl}} then {{a.summary}} >', from), url.length + 40)).toBe(false);
  });

  it('keeps only the fields a step records', () => {
    expect(stepAnswers({ action: 'store', collection: 'c', id: 'i', read: ['n'] }, { n: 3, other: 'x' })).toEqual({ n: '3' });
    expect(stepAnswers({ action: 'create-ticket', source: 'jira', in: 'P', title: 't' }, { key: 'jira:P-1' })).toEqual({ key: 'jira:P-1' });
    expect(stepAnswers({ action: 'notify', channel: 'x' }, { key: 'y' })).toEqual({});
  });
});

describe('waitUntil', () => {
  const now = Date.UTC(2026, 11, 17, 20, 0); // 14:00 in Chicago
  it('waits minutes from now', () => {
    expect(waitUntil({ minutes: 30 }, now, zonedMinute, localMinute)).toEqual({ at: now + 30 * 60_000 });
  });
  it('waits for the next 09:00 in a zone, and a date and time', () => {
    expect(waitUntil({ until: '09:00', zone: 'America/Chicago' }, now, zonedMinute, localMinute)).toEqual({ at: Date.UTC(2026, 11, 18, 15, 0) });
    expect(waitUntil({ until: '15:00', zone: 'America/Chicago' }, now, zonedMinute, localMinute)).toEqual({ at: Date.UTC(2026, 11, 17, 21, 0) });
    expect(waitUntil({ until: '2026-12-20T08:30', zone: 'UTC' }, now, zonedMinute, localMinute)).toEqual({ at: Date.UTC(2026, 11, 20, 8, 30) });
  });
  it('refuses a time passed or beyond thirty days', () => {
    expect(waitUntil({ until: '2026-12-01T08:30', zone: 'UTC' }, now, zonedMinute, localMinute)).toMatchObject({ problem: expect.stringMatching(/has passed/) });
    expect(waitUntil({ until: '2027-06-01T08:30', zone: 'UTC' }, now, zonedMinute, localMinute)).toMatchObject({ problem: expect.stringMatching(/thirty days/) });
  });
  it('says when it resumes in the zone', () => {
    expect(waitLine(Date.UTC(2026, 11, 18, 15, 0), 'America/Chicago')).toBe('Waits until Fri 18 Dec, 09:00 (America/Chicago).');
  });
});
