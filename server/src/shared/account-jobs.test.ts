import { expect, it } from 'vitest';
import { arriving, bookWithChange, bookWithNew, bookWithRun, JOB_RUNS_KEPT, compactsBeforeRun, jobFieldsOf, jobModeWords, REUSE_COMPACT_AT, jobOf, jobPermission, jobProblem, jobsOf, jobStays, kept, LOCAL_JOB_MACHINE, MAX_JOBS, travelling, type JobFields } from './account-jobs.ts';

// Text with a key's shape, put together here so the source itself holds none (scripts/public/sync-github.sh --check).
const KEY_SHAPED = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');

const fields: JobFields = {
  def: { name: 'Build', project: 'example.org/team/repo', prompt: 'Build.', preset: 'build', timeoutMinutes: 20, needs: ['make'], check: 'make check', retryElsewhere: true, tellWhenDone: true },
  schedule: { from: '2026-01-01T00:00', zone: 'UTC', rule: 'FREQ=HOURLY' },
  on: [LOCAL_JOB_MACHINE], paused: true,
};
const privacy = { me: 'one', keptOff: [] };
const head = { at: 1, by: LOCAL_JOB_MACHINE };

it('round trips the fields and adopts local jobs on joining', () => {
  const book = bookWithNew({}, 'build', head, fields, 1);
  expect(jobOf(book, 'build')).toEqual({ id: 'build', head, ...jobFieldsOf(fields), runs: [] });
  const joined = kept(book, null, privacy, 2);
  const sent = travelling(joined, privacy);
  expect(arriving(sent, { ...privacy, me: 'two' })).toEqual(sent);
  expect(jobOf(sent, 'build')).toMatchObject({ head: { by: 'one' }, on: ['one'] });
});

it('bounds the stored run history and visible jobs', () => {
  let book = bookWithNew({}, 'build', head, fields, 1);
  for (let i = 0; i <= JOB_RUNS_KEPT; i++) {
    book = bookWithRun(book, 'build', String(i), 'end', { at: i, outcome: 'ok', summary: String(i) }, i + 2);
  }
  expect(jobOf(book, 'build')?.runs).toHaveLength(JOB_RUNS_KEPT);
  expect(book['j|build|r|0|end']).toBeUndefined();
  for (let i = 0; i < MAX_JOBS; i++) book = bookWithNew(book, String(i), { ...head, at: i + 2 }, fields, i + 2);
  expect(jobsOf(book)).toHaveLength(MAX_JOBS);
  expect(jobsOf(kept(book)).some(({ id }) => id === 'build')).toBe(false);
});

it('withdraws a shared job containing key-shaped text and clears the withdrawal after a safe edit', () => {
  const shared = kept(bookWithNew({}, 'build', head, fields, 1), null, privacy, 2);
  const sensitive = bookWithChange(shared, 'build', { def: { ...fields.def, prompt: KEY_SHAPED } }, 3);
  expect(jobStays(jobOf(sensitive, 'build')!, privacy)).toBe(true);
  const withdrawn = kept(sensitive, null, privacy, 4);
  expect(travelling(withdrawn, privacy)).toEqual({ 'jw|build': [4, 'one'] });
  expect(jobOf(kept({ ...shared, ...travelling(withdrawn, privacy) }, null, { ...privacy, me: 'two' }, 5), 'build')).toBeNull();
  const corrected = kept(bookWithChange(withdrawn, 'build', { def: fields.def }, 6), null, privacy, 7);
  expect(travelling(corrected, privacy)['jw|build']).toEqual([7, null]);
});

it('runs in Auto unless the job says read-only, and never anything else', () => {
  expect(jobPermission(fields.def)).toBe('auto');
  expect(jobPermission({ readOnly: false })).toBe('auto');
  expect(jobPermission({ readOnly: true })).toBe('readonly');
  expect(jobModeWords({ readOnly: true })).toContain('cannot edit files or run commands');
  expect(jobFieldsOf(fields).def.readOnly).toBe(false);
  expect(jobFieldsOf({ ...fields, def: { ...fields.def, readOnly: true } }).def.readOnly).toBe(true);
  expect(jobProblem({ ...fields, def: { ...fields.def, readOnly: 'yes' as unknown as boolean } })).toMatch(/read-only/);
});

it('compacts a reused session only when its agent says its window is that full', () => {
  expect(REUSE_COMPACT_AT).toBe(0.6);
  expect(compactsBeforeRun(null)).toBe(false);
  expect(compactsBeforeRun({ usedTokens: 119_999, windowTokens: 200_000 })).toBe(false);
  expect(compactsBeforeRun({ usedTokens: 120_000, windowTokens: 200_000 })).toBe(true);
  expect(compactsBeforeRun({ usedTokens: 5, windowTokens: 0 })).toBe(false);
});

it("writes a workflow's schedule under its old name too, and reads one a computer from before the rename wrote", () => {
  const schedule: JobFields = { ...fields, def: { name: 'Nightly: schedule', project: 'example.org/team/repo', prompt: 'Start it.', timeoutMinutes: 5, needs: [], check: null, workflow: { id: 'f1', input: 0 } } };
  const book = bookWithNew({}, 'factory-f1-0', head, schedule, 1);
  // A computer not yet updated reads `factory`.
  expect(book['j|factory-f1-0|def']?.[1]).toMatchObject({ workflow: { id: 'f1', input: 0 }, factory: { id: 'f1', input: 0 } });
  expect(jobOf(book, 'factory-f1-0')?.def.workflow).toEqual({ id: 'f1', input: 0 });
  // What such a computer wrote: `factory` alone.
  const { workflow: _named, ...old } = schedule.def;
  const written = { ...book, 'j|factory-f1-0|def': [1, { ...old, factory: { id: 'f1', input: 0 } }] as [number, never] };
  expect(jobOf(written, 'factory-f1-0')?.def).toMatchObject({ workflow: { id: 'f1', input: 0 } });
  expect(jobOf(written, 'factory-f1-0')?.def).not.toHaveProperty('factory');
});
