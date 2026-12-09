// Regression checks for the live header, sample gating and source metadata.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = (path: string): string => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

test('the normal Bearings header offers regeneration and refresh', () => {
  const page = source('pages/BearingsPage.tsx');
  assert.match(page, /bearingsActions\.regenerate\(\)/);
  assert.match(page, /openFrom\(event.currentTarget/);
  assert.match(page, /bearingsActions\.refresh\(\)/);
  assert.match(page, /aria-haspopup="menu"/);
});

test('sample controls require an explicit development preview and are loaded lazily', () => {
  const page = source('pages/BearingsPage.tsx');
  assert.match(page, /import\.meta\.env\.DEV && new URLSearchParams\(location\.search\)\.has\('bearings-preview'\)/);
  assert.match(page, /lazy\(\(\) => import\('\.\.\/bearings\/SamplePage\.tsx'\)/);
  assert.doesNotMatch(page, /<select|PreviewMenu/);
});

test("a moment's session title stays on one line and a long one is cut with an ellipsis", () => {
  const item = source('bearings/MomentItem.tsx');
  assert.match(item, /className="br-source-title"[^>]*>\s*\{m\.title\}/);
  const css = source('bearings/bearings.css');
  const rule = css.match(/\.br-source-title \{([^}]*)\}/)?.[1] ?? '';
  for (const part of ['overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap', 'min-width: 0']) assert.ok(rule.includes(part), `.br-source-title has ${part}`);
  assert.match(css, /\.br-moment-open \.br-source \{[^}]*flex-wrap: nowrap[^}]*min-width: 0/);
});

test('real data and examples use the same page frame without repeating the tab title', () => {
  for (const file of ['pages/BearingsPage.tsx', 'bearings/SamplePage.tsx']) {
    assert.match(source(file), /<BearingsFrame/);
  }
  assert.match(source('bearings/BearingsFrame.tsx'), /<PageHeader title=\{title\} actions=\{actions\} line=\{line\} views=\{views\} \/>/);
});
