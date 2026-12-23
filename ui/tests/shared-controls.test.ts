// Production code builds from the shared controls, never from a drawing's own. A designer's prototype may hand-roll a
// control to show a look; Build maps it to the shipped component (agents/build.md). These hold the two ways that went
// wrong (the Context & inputs switches in 0.4.0): a switch that is not the app's own, and code lifted from design/.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const files = sources(SRC).map((path) => ({ name: relative(SRC, path), text: readFileSync(path, 'utf8') }));

test('every switch is the app\'s own: a checkbox with role="switch" inside a .tag-rule-switch label', () => {
  const wrong: string[] = [];
  for (const { name, text } of files.filter((f) => f.name.endsWith('.tsx'))) {
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      if (!/role=["{']+switch/.test(line) || /\[role="switch"\]/.test(line)) return;
      const tag = line.slice(0, line.search(/role=/)).split('<').pop() ?? '';
      if (!/^input\b[^>]*type="checkbox"/.test(tag)) wrong.push(`${name}:${i + 1} gives role="switch" to something other than <input type="checkbox">`);
      else if (!lines.slice(Math.max(0, i - 3), i + 1).some((l) => l.includes('className="tag-rule-switch"'))) wrong.push(`${name}:${i + 1} is a switch outside a <label className="tag-rule-switch">`);
    });
  }
  assert.deepEqual(wrong, [], 'Use <label className="tag-rule-switch"><input type="checkbox" role="switch" …/></label>.');
});

test('no production code imports from design/', () => {
  const lifted = files.filter(({ text }) => /^\s*import[^;]*from\s+['"](?:\.\.\/)+design\//m.test(text)).map((f) => f.name);
  assert.deepEqual(lifted, [], 'design/ holds drawings and fixtures; build from the shipped components instead.');
});

test('no stylesheet draws its own switch track or knob', () => {
  const drawn = files.filter(({ name, text }) => name.endsWith('.css') && /\.(?:switch|toggle)-?(?:track|knob|thumb)\b|\.track\b[^{]*\{[^}]*border-radius/.test(text)).map((f) => f.name);
  assert.deepEqual(drawn, [], 'Switches are drawn by .tag-rule-switch alone.');
});

test('a text link is never underlined, at rest or hovered', () => {
  // Every class the app puts on a link-button, so a page's own rule for one cannot bring the underline back either.
  const classes = new Set(['link-button']);
  for (const { name, text } of files) {
    if (!name.endsWith('.tsx')) continue;
    for (const [, list] of text.matchAll(/className="([^"]*\blink-button\b[^"]*)"/g)) for (const c of list!.split(/\s+/)) if (c) classes.add(c);
  }
  const link = new RegExp(`\\.(?:${[...classes].join('|')})(?![\\w-])`);
  const wrong = files.filter(f => f.name.endsWith('.css')).flatMap(({ name, text }) =>
    [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selector, body]) => link.test(selector!) && /text-decoration(?:-line)?\s*:[^;]*underline/.test(body!))
      .map(([, selector]) => `${name}: ${selector!.trim()}`));
  assert.deepEqual(wrong, [], 'Text links carry no underline; .link-button already sets them apart.');
});
