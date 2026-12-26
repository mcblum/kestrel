import { expect, it } from 'vitest';
import type { Job } from '@kestrel/factories';
import { JOB_STAGGER_MS, jobStep, type ClaimAnswer, type JobStep } from './job-step.ts';

const occurrence = { id: '60', at: 3_600_000 };
const job: Job = {
  id: 'build', head: { at: 0, by: 'one' }, on: ['one', 'two'], paused: false, runs: [],
  def: { name: 'Build', project: 'example.org/team/repo', prompt: 'Build.', agent: 'codex', model: '', timeoutMinutes: 1, needs: [], check: null },
  schedule: { from: '1970-01-01T00:00', zone: 'UTC', rule: 'FREQ=HOURLY' },
};

const cases: [string, JobStep, ClaimAnswer?, Partial<Job>?, string?, number?, boolean?][] = [
  ['claim', 'claim'],
  ['yours', 'run', 'yours'],
  ['held', 'wait', 'held'],
  ['done', 'skip', 'done'],
  ['no room with several computers', 'wait', 'no-room'],
  ['no room with one computer', 'wait', 'no-room', { on: ['one'] }],
  ['no room past catch-up', 'missed', 'no-room', { on: ['one'] }, 'one', 1_800_001],
  ['unreachable with one computer', 'run', 'unreachable', { on: ['one'] }],
  ['unreachable with several computers', 'wait', 'unreachable'],
  ['no account', 'run', undefined, {}, 'local', 0, false],
  ['paused', 'skip', 'yours', { paused: true }],
  ['outside the computer list', 'skip', 'yours', {}, 'three'],
  ['second place before its stagger', 'wait', undefined, {}, 'two', JOB_STAGGER_MS - 1],
  ['second place at its stagger', 'claim', undefined, {}, 'two', JOB_STAGGER_MS],
  ['still running the previous occurrence', 'wait', undefined, {
    runs: [{ occurrence: '0', claim: { by: 'two', session: 'prior', at: 0 } }],
  }],
  ['past catch-up', 'missed', undefined, {}, 'one', 1_800_001],
];

it.each(cases)('%s', (_name, expected, answer, patch = {}, computer = 'one', offset = 0, account = true) => {
  expect(jobStep({ ...job, ...patch }, occurrence, computer, occurrence.at + offset, account, answer)).toBe(expected);
});
