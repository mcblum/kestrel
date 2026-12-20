// Remove on a project's Files tab (src/projectFilesPlan.ts): gone from the list at once, a toast with Undo,
// Undo the restore route and never announced itself, and a refusal puts the list back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProjectFile, ProjectFilesView } from '@kestrel/agent-contract/shared/project-files';
import { removedText, removeWithUndo, withoutElsewhere, withoutFile, type RemoveSteps } from '../src/projectFilesPlan.ts';

const file = (id: string, size: number): ProjectFile => ({ id, name: `${id}.md`, size, mediaType: 'text/markdown', addedAt: 1, sha256: 'a'.repeat(64) });
const view = (...files: ProjectFile[]): ProjectFilesView => ({ files, total: files.reduce((n, f) => n + f.size, 0), max: 200 });

function steps(start: ProjectFilesView | null, answers: { remove: ProjectFilesView | null; restore?: ProjectFilesView | null }) {
  const puts: ProjectFilesView[] = [];
  const toasts: { message: string; undo: () => Promise<void> }[] = [];
  const asked: string[] = [];
  let heldNow = start;
  const s: RemoveSteps = {
    held: () => heldNow,
    put: (v) => void (puts.push(v), (heldNow = v)),
    remove: async () => (asked.push('remove'), answers.remove),
    restore: async () => (asked.push('restore'), answers.restore ?? null),
    toast: (message, undo) => void toasts.push({ message, undo }),
  };
  return { s, puts, toasts, asked, held: () => heldNow };
}

test('the file leaves the list before the server answers, and the toast offers Undo', async () => {
  const a = file('a', 10);
  const b = file('b', 5);
  const run = steps(view(a, b), { remove: view(b), restore: view(a, b) });
  await removeWithUndo(a, run.s);
  assert.deepEqual(run.puts[0], view(b));
  assert.deepEqual(run.held(), view(b));
  assert.equal(run.toasts.length, 1);
  assert.equal(run.toasts[0]!.message, removedText('a.md'));
  await run.toasts[0]!.undo();
  assert.deepEqual(run.asked, ['remove', 'restore']);
  assert.deepEqual(run.held(), view(a, b));
  assert.equal(run.toasts.length, 1, 'Undo is not announced');
});

test('a refused removal puts the list back and says nothing of its own', async () => {
  const a = file('a', 10);
  const run = steps(view(a), { remove: null });
  await removeWithUndo(a, run.s);
  assert.deepEqual(run.held(), view(a));
  assert.equal(run.toasts.length, 0);
});

test('an Undo the server refuses leaves the list as the server last said', async () => {
  const a = file('a', 10);
  const run = steps(view(a), { remove: view(), restore: null });
  await removeWithUndo(a, run.s);
  await run.toasts[0]!.undo();
  assert.deepEqual(run.held(), view());
});

test('the list without a file takes its size off the total, and a file not in it changes nothing', () => {
  const a = file('a', 10);
  assert.deepEqual(withoutFile(view(a, file('b', 5)), a), view(file('b', 5)));
  const only = view(file('b', 5));
  assert.equal(withoutFile(only, a), only);
});

test('another computer\'s file leaves the list at once, and only that computer\'s copy of it', async () => {
  const there = { id: 'f1', name: 'spec.md', size: 4, addedAt: 1, projectId: 'q9', note: null };
  const start: ProjectFilesView = { ...view(), elsewhere: [{ ...there, on: { id: 'node-1', name: 'Node' } }, { ...there, on: { id: 'mini-1', name: 'Mac mini' } }] };
  const run = steps(start, { remove: start, restore: start });
  await removeWithUndo(there, { ...run.s, without: (v) => withoutElsewhere(v, { id: 'f1', on: { id: 'node-1' } as never }) });
  assert.deepEqual(run.puts[0]!.elsewhere!.map((f) => f.on.id), ['mini-1']);
  assert.deepEqual(run.asked, ['remove']);
  assert.equal(run.toasts[0]!.message, removedText('spec.md'));
});
