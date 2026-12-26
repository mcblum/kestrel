// The account at Kestrel Connect's limit, in the words the Jobs page and a factory's inputs show.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { factoryRoomWords, jobsRoomWords } from '../src/factories/roomWords.ts';

const job = (name: string, room?: 'due' | 'next', factory?: string) => ({ def: { name, ...(factory ? { factoryInput: { factory, input: 'main' } } : {}) }, ...(room ? { room } : {}) }) as never;

test('nothing is said while there is room', () => {
  assert.equal(jobsRoomWords([job('Build')]), null);
  assert.equal(factoryRoomWords('f', undefined, null), null);
  assert.equal(factoryRoomWords('f', ['other'], [job('Build', 'due'), job('Hourly', 'due', 'other')]), null);
});

test('runs that are due are named before those only not registered, and a long list is cut', () => {
  assert.equal(jobsRoomWords([job('Build', 'due'), job('Nightly', 'next')])?.title, 'Build is waiting to start');
  assert.equal(jobsRoomWords(['A', 'B', 'C', 'D', 'E'].map((name) => job(name, 'due')))?.title, 'A, B, C, and 2 more are waiting to start');
  assert.match(jobsRoomWords([job('Nightly', 'next')])!.text, /next run of Nightly could not be registered yet/);
  assert.match(jobsRoomWords([job('A', 'next'), job('B', 'next')])!.text, /next runs of A and B could not .* they are due/);
});

test('a factory says it for what arrived and for its own schedules', () => {
  assert.ok(factoryRoomWords('f', ['f'], null));
  assert.ok(factoryRoomWords('f', undefined, [job('Hourly', 'next', 'f')]));
});

test('both places show it with the shipped notice', () => {
  const source = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  assert.equal(source('pages/JobsPage.tsx').match(/<JobsRoomNotice /g)?.length, 2);
  assert.match(source('factories/FactoryContext.tsx'), /<FactoryRoomNotice factory=\{f\.id\} \/>\s*<InputsListing/);
  assert.match(source('components/RoomNotice.tsx'), /className="computer-notice warn" role="status"/);
});

test('what arrives at a factory is said to wait, never to be lost', () => {
  const { text } = factoryRoomWords('f', ['f'], null)!;
  assert.match(text, /waits until there is room/);
  assert.doesNotMatch(text, /could not be taken|missed|lost/);
  // A schedule's own run does have a time to start in.
  assert.match(factoryRoomWords('f', undefined, [job('Hourly', 'due', 'f')])!.text, /scheduled run .* recorded as missed/);
});
