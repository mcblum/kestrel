// A session's window never scrolls as a whole: the boxes around it clip rather than hide, so neither an
// overflowing child nor a focus or scrollIntoView can push the conversation up and leave a blank window below.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8');

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = css.match(new RegExp(`${escaped} \\{([^}]*)\\}`));
  assert.ok(found, `no rule for ${selector}`);
  return found[1];
}

test('the boxes around a session clip and never scroll', () => {
  for (const selector of ['.kestrel .tab-body:has(> .session-workspace)', '.kestrel .session-workspace', '.kestrel .studio-main', '.kestrel .workspace-pane']) {
    assert.match(rule(selector), /overflow: clip;/, selector);
  }
});

test('centring a message scrolls the transcript alone', async () => {
  const { centreWithin } = await import('../src/scrollWithin.ts');
  const scroller = { scrollTop: 500, getBoundingClientRect: () => ({ top: 100, height: 400 }) };
  centreWithin(scroller, { getBoundingClientRect: () => ({ top: 650, height: 100 }) });
  assert.equal(scroller.scrollTop, 500 + 700 - 300);
  // With the dock laid over the transcript from 350 down, the middle of what shows is 225, not 300.
  centreWithin(scroller, { getBoundingClientRect: () => ({ top: 650, height: 100 }) }, { getBoundingClientRect: () => ({ top: 350, height: 150 }) });
  assert.equal(scroller.scrollTop, 900 + 700 - 225);
  const list = readFileSync(new URL('../src/components/MessageList.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(list, /scrollIntoView/);
});
