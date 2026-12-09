import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const component = (name: string) => readFileSync(new URL(`../src/components/${name}.tsx`, import.meta.url), 'utf8');

test('only the New Session page shows a composer pin control', () => {
  assert.match(component('NewSessionTab'), /tabId && <PinButton /);
  assert.doesNotMatch(component('SessionWorkspace'), /SessionPin|PinButton|\bpin=\{/);
  assert.doesNotMatch(component('Conversation'), /<PinButton|\{pin\}/);
});
