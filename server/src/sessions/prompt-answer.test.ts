import { expect, it } from 'vitest';
import { begun } from './prompt-answer.ts';

it('answers with the work when it is quick, its refusal included', async () => {
  const late: string[] = [];
  await begun(Promise.resolve(), (reason) => late.push(reason));
  await expect(begun(Promise.reject(new Error('Not running.')), (reason) => late.push(reason))).rejects.toThrow('Not running.');
  expect(late).toEqual([]);
});

it('answers after a moment while the work goes on, and says a later failure instead of losing it', async () => {
  const late: string[] = [];
  let fail!: (error: Error) => void;
  const work = new Promise<void>((_resolve, reject) => { fail = reject; });
  await begun(work, (reason) => late.push(reason), 5);
  expect(late).toEqual([]);
  fail(new Error('It would not stop.'));
  await expect(work).rejects.toThrow();
  await Promise.resolve();
  expect(late).toEqual(['It would not stop.']);
});
