// The settings list is resized like the app's other columns: the shared edge, the shared limits, and a width that is
// kept with the sidebar's other choices.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { steppedWidth } from '../src/components/resize-step.ts';
import { SETTINGS_WIDTH } from '@kestrel/agent-contract/sidebar';

const source = (path: string): string => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

test('the settings list has the shared edge on its right, over the kept width', () => {
  const page = source('pages/SettingsPage.tsx');
  assert.match(page, /<ResizeEdge side="right" width=\{width \?\? SETTINGS_WIDTH\.initial\} limits=\{SETTINGS_WIDTH\} onResize=\{tabActions\.setSettingsWidth\}/);
  assert.match(page, /v\.sidebar\.settingsWidth/);
});

test('every settings layout takes the width, and never more than its share of a narrow window', () => {
  const rules = source('styles/settings.css').match(/\.kestrel \.settings \{ grid-template-columns: [^}]+\}/g) ?? [];
  assert.equal(rules.length, 2);
  for (const rule of rules) assert.match(rule, /min\(var\(--settings-width, \d+px\), 40%\)/);
  assert.doesNotMatch(source('styles/app.css'), /\.kestrel \.settings \{[^}]*grid-template-columns/);
});

test('the usual width lies inside the limits', () => {
  assert.ok(SETTINGS_WIDTH.min < SETTINGS_WIDTH.initial && SETTINGS_WIDTH.initial < SETTINGS_WIDTH.max);
});

test('an arrow key steps from the width a narrow window shows, and widening never lowers the one kept', () => {
  assert.equal(steppedWidth(400, 248, -24), 224);
  assert.equal(steppedWidth(400, 248, 24), 400);
  assert.equal(steppedWidth(240, 240, 24), 264);
  assert.equal(steppedWidth(240, 240, -24), 216);
  // Rounded by the browser, or not laid out: the kept width.
  assert.equal(steppedWidth(240, 240.4, -24), 216);
  assert.equal(steppedWidth(240, 0, -24), 216);
});
