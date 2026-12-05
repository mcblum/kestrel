// The Import page says how to get a claude.ai export before it asks for one, and a sidebar heading's
// switch keeps the right edge when the heading also has a +.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = (path: string): string => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

test('"Import Claude chats and Projects…" opens the steps, and only their button opens the picker', () => {
  const page = source('pages/ImportPage.tsx');
  assert.match(page, />Import Claude chats and Projects…\s*(?:<ArrowRight aria-hidden \/>)?<\/button>/);
  assert.match(page, /aria-expanded=\{exportHelp\}[^\n]*onClick=\{\(\) => setExportHelp\(/);
  assert.match(page, /exportHelp && <ImportClaudeAiHelp[^\n]*onChoose=\{\(\) => void chooseExport\(\)\}/);
  const help = source('pages/ImportClaudeAiHelp.tsx');
  assert.match(help, /Settings → Privacy/);
  assert.match(help, /Export data/);
  assert.match(help, /conversations<\/strong> and <strong>projects/);
  assert.match(help, /disabled=\{disabled \|\| !canPick\}/);
});

test('a heading draws its + before its switch, so the switch ends at the heading’s right edge', () => {
  const heading = source('components/SidebarHeading.tsx');
  assert.ok(heading.indexOf('<Plus />') < heading.indexOf('{end}\n'));
  const css = source('styles/sidebar-rhythm.css');
  assert.match(css, /\.icon-button:has\(\+ \.heading-switch\) \{ margin-left: auto;/);
  assert.match(css, /\.icon-button \+ \.heading-switch \{ margin-left: 0; \}/);
});

test('an agent’s question is drawn as Markdown with its line breaks kept, in both kinds of question card', () => {
  const card = source('components/Decisions.tsx');
  assert.equal(card.match(/<QuestionText text=/g)?.length, 2);
  assert.doesNotMatch(card, /<p className="decision-title">\{q(uestion)?\.question\}/);
  assert.match(source('styles/app.css'), /\.decision-question p \{ white-space: pre-line;/);
});
