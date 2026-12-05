// The followups' wiring (design/bearings-followups/): one store row behind every card, the pinned column in the
// window's grid, and the item menu reachable from the keyboard.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = (path: string): string => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

test('Bearings has Daily brief, Activity and Followups tabs, and Still open links to a followup', () => {
  const page = source('pages/BearingsPage.tsx');
  assert.match(page, /\['brief', 'activity', 'followups'\]/);
  assert.match(page, /role="tablist"/);
  assert.match(page, /<FollowupsWall focus=\{focus\}/);
  assert.match(source('bearings/DailyBrief.tsx'), /followupForMoment\(s\.followups\.rows, row\)/);
});

test('every followup card reads the one row in the store and checks through the one action', () => {
  assert.match(source('components/TurnFoot.tsx'), /s\.followups\?\.rows\.find/);
  assert.match(source('followups/FollowupCard.tsx'), /checkItem\(where, item/);
  assert.match(source('store.ts'), /message\.type === 'followups'\) applyFollowups/);
});

test('the pinned followup is a column of the window grid beside every page, closed by ×, with a keyboard menu per item', () => {
  const app = source('App.tsx');
  assert.match(app, /pinned \? ` \$\{followupWidth\}px` : ''/);
  assert.match(app, /<PinnedFollowup key=\{pinned\.id\} row=\{pinned\} width=\{followupWidth\} \/>/);
  const pinned = source('followups/PinnedFollowup.tsx');
  assert.match(pinned, /<PinnedHeader onClose=\{\(\) => void pinFollowup\(null\)\}/);
  assert.match(pinned, /aria-haspopup="menu"/);
  assert.match(pinned, /<ResizeEdge width=\{width\} limits=\{FOLLOWUP_WIDTH\} onResize=\{tabActions\.setFollowupWidth\}/);
  assert.match(pinned, /e\.detail === 0/);
  assert.match(pinned, /'Start session'[\s\S]*'Ask a question'/);
  assert.doesNotMatch(source('followups/followups.css'), /position: fixed/);
});

test('shared checklist rows show current linked session status and navigate outside the checkbox label', () => {
  const card = source('followups/FollowupCard.tsx');
  assert.match(card, /s\.sessionsById\.get\(id\) \?\? s\.workspace\?\.archived\.sessions/);
  assert.match(card, /statusOf\(session\)/);
  assert.match(card, /actionClick\(newTab => openSession\(id, newTab\)\)/);
  assert.match(card, /<\/Label>[\s\S]+<ItemSession id=\{entry\.launchedSessionId\}/);
});

test('opening the orchestrator navigates directly while the worker check is a separate action', () => {
  const run = source('followups/RunFollowup.tsx');
  assert.match(run, /actionClick\(newTab => openSession\(existing, newTab\)\)/);
  assert.match(run, /onClick=\{\(\) => void run\(\)\}[\s\S]*Check worker computer/);
});
