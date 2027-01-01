import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextStepOf, saidLines } from '../src/followups/plan/item-words.ts';

test('a line is read with the label it starts with, and a link, a time or a sentence is none', () => {
  assert.deepEqual(saidLines('Evidence: 12 files are missing.\n\nhttps://example.com/log: see it\n07:00: the report is due\nThe log said this yesterday evening again: nothing'), [
    { label: 'Evidence', text: '12 files are missing.' }, { label: null, text: 'https://example.com/log: see it' },
    { label: null, text: '07:00: the report is due' }, { label: null, text: 'The log said this yesterday evening again: nothing' },
  ]);
});

test('what to do is the line that says so, else how the words start', () => {
  assert.equal(nextStepOf('Evidence: a log.\nNext step: Read the log.'), 'Read the log.');
  assert.equal(nextStepOf('Which apps?\nP14 · Next step: Choose the apps.'), 'Choose the apps.');
  assert.equal(nextStepOf('\nAsk which evening suits everyone.\nThen book it.'), 'Ask which evening suits everyone.');
  assert.equal(nextStepOf(undefined), null);
});
