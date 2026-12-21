// A request's one-line title (shared/request-title.ts): what an agent gives, cleaned and capped, and the shorter line read
// from the text when it gave none (older records, hooks, email), with a leading "Label:" or "(...)" preamble dropped.
import { describe, expect, it } from 'vitest';
import { cleanRequestTitle, REQUEST_TITLE_MAX, shortLineOf } from '@kestrel/agent-contract/shared/request-title';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow } from '@kestrel/agent-contract/shared/workflow';
import { asRun, newRun, runJson, type RunInput } from '@kestrel/agent-contract/shared/workflow-run';

describe('a request title an agent gives', () => {
  it('is kept as one plain line', () => {
    expect(cleanRequestTitle('Runner 03: concurrency 2')).toBe('Runner 03: concurrency 2');
    expect(cleanRequestTitle('  Runner 03:\n concurrency\t2\u0007 ')).toBe('Runner 03: concurrency 2');
    expect(cleanRequestTitle('a‮b​c')).toBe('abc');
  });

  it('is capped at its bound, clipped at a word', () => {
    const t = cleanRequestTitle('Raise the memory of the Ubuntu GitLab runner to sixteen gibibytes today')!;
    expect(t.length).toBeLessThanOrEqual(REQUEST_TITLE_MAX);
    expect(t).toBe('Raise the memory of the Ubuntu GitLab runner to sixteen…');
  });

  it('is none when it is empty, blank or not text', () => {
    expect(cleanRequestTitle('')).toBeNull();
    expect(cleanRequestTitle(' \n\u0000 ')).toBeNull();
    expect(cleanRequestTitle(undefined)).toBeNull();
    expect(cleanRequestTitle(42)).toBeNull();
  });
});

describe('the short line of a text with no title', () => {
  it('drops a leading label and clips at a word', () => {
    const text = 'Requested outcome (approved by Matt): the Ubuntu GitLab runner gitlab-runner03 (GitLab runner id 11 on the docker host) runs with 16 GiB of memory and concurrency 2.\n\nMore here.';
    expect(shortLineOf(text)).toBe('The Ubuntu GitLab runner gitlab-runner03 (GitLab runner id…');
    expect(shortLineOf(text).length).toBeLessThanOrEqual(REQUEST_TITLE_MAX);
  });

  it('drops a leading parenthesis', () => {
    expect(shortLineOf('(Asked on behalf of the release stage) bump the worker bundle')).toBe('Bump the worker bundle');
  });

  it('keeps a label that names something (a ticket, a number)', () => {
    expect(shortLineOf('Jira ABC-12: login broken')).toBe('Jira ABC-12: login broken');
    expect(shortLineOf('TypeError: x is undefined')).toBe('TypeError: x is undefined');
  });

  it('keeps a line that is only a label, and skips blank lines', () => {
    expect(shortLineOf('\n\nSummary:\nmore')).toBe('Summary:');
    expect(shortLineOf('   ')).toBe('');
  });

  it('clips a line with no space', () => {
    const s = shortLineOf('y'.repeat(500));
    expect(s.length).toBe(REQUEST_TITLE_MAX);
    expect(s.endsWith('…')).toBe(true);
  });
});

describe('a run started for a request', () => {
  const parsed = parseWorkflow({ name: 'DNS', start: 'do', stages: { do: { does: { role: 'Build' }, prompt: 'Do it.', to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
  if (!parsed.ok) throw new Error(parsed.problem);
  const run = (input: RunInput, id: string) => newRun({ id, workflow: { id: 'w1', version: 1, name: 'DNS' }, def: parsed.workflow, machine: 'm1', lead: null, project: 'p1', input }, 0);
  const back = (r: ReturnType<typeof run>) => asRun(JSON.parse(JSON.stringify(runJson(r))))!;

  it('keeps its title through a store and a sync, for an arrival\'s run and a led one alike', () => {
    const a = run({ kind: 'you', text: 'Long words.', session: null, key: 'request:1', from: 'the run', data: {}, arrival: 'a-1', title: 'Runner 03: concurrency 2' }, 'r1');
    const b = run({ kind: 'session', text: 'Other words.', session: 'lead', title: 'DNS for shop' }, 'r2');
    expect(back(a).input.title).toBe('Runner 03: concurrency 2');
    expect(back(b).input.title).toBe('DNS for shop');
  });

  it('cleans a title read back, and an older run has none', () => {
    const r = run({ kind: 'you', text: 'x', session: null, key: 'k', from: 'f', data: {}, title: 'two\nlines\u0000' }, 'r3');
    expect(back(r).input.title).toBe('two lines');
    const older = back(run({ kind: 'you', text: 'x', session: null, key: 'k', from: 'f', data: {} }, 'r4'));
    expect('title' in older.input).toBe(false);
  });
});
