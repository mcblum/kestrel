import { expect, it } from 'vitest';
import { rememberedRun } from './start.ts';

it('asks a program once while its answer is fresh, each question for itself, and again after one that failed', async () => {
  let now = 0;
  const asked: string[] = [];
  let answer: string | null = null;
  const run = rememberedRun(async (file, args) => (asked.push([file, ...args].join(' ')), answer), 1000, () => now);
  expect(await run('unit', ['show'])).toBeNull();
  answer = 'active';
  expect(await run('unit', ['show'])).toBe('active');
  answer = 'other';
  expect(await run('unit', ['show'])).toBe('active');
  expect(await run('unit', ['list'])).toBe('other');
  now = 1001;
  expect(await run('unit', ['show'])).toBe('other');
  expect(asked).toEqual(['unit show', 'unit show', 'unit list', 'unit show']);
});
