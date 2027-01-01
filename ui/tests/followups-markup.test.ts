// The followups' wiring (design/bearings-followups/): one store row behind every card, the pinned column in the
// window's grid, and the item menu reachable from the keyboard.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { itemDraft } from '@kestrel/factories';

const source = (path: string): string => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

test('Bearings has Daily brief, Activity and Followups tabs, and Still open links to a followup', () => {
  const page = source('pages/BearingsPage.tsx');
  assert.match(page, /\['brief', 'activity', 'followups'\]/);
  assert.match(page, /role="tablist"/);
  assert.match(page, /<FollowupsWall focus=\{focus\}/);
  assert.match(source('bearings/DailyBrief.tsx'), /followupForMoment\(s\.followups\.rows, row\)/);
});

test('a followup is made from a reply wherever its session runs: no control hidden by the computer (Matt, 2026-12-20)', () => {
  const foot = source('components/TurnFoot.tsx');
  assert.match(foot, /const canCreate = Boolean\(where\);/);
  assert.doesNotMatch(foot, /remote/);
});

test('every followup card reads the one row in the store and checks through the one action', () => {
  assert.match(source('components/TurnFoot.tsx'), /s\.followups\?\.rows\.find/);
  assert.match(source('followups/FollowupCard.tsx'), /checkItem\(where, item/);
  assert.match(source('store.ts'), /message\.type === 'followups'\) applyFollowups/);
});

test('the pinned followup is a column of the window grid beside every page, closed by ×, with a keyboard menu per item', () => {
  const app = source('App.tsx');
  assert.match(app, /const hasColumn = pinned !== null \|\| sideColumn;/);
  // As wide as the user made it, unless a question's sidebar beside it needs the room (useRightColumnWidth).
  assert.match(app, /const columnDrawn = useRightColumnWidth\(followupWidth, sidebarDrawn\);/);
  assert.match(app, /hasColumn \? ` \$\{columnDrawn\}px` : ''/);
  // The Scope of Work and the PR workflow column sit under the pinned followup, or take the same column alone (PRWorkflowCard.tsx, scope/ScopeColumn.tsx).
  assert.match(app, /<PinnedFollowup key=\{pinned\.id\} row=\{pinned\} width=\{followupWidth\}>\s*\{scopeShown && activeId && <ScopeColumn sessionId=\{activeId\} \/>\}\s*\{workflowSidebar && <WorkflowSidebar activeId=\{activeId\} \/>\}/);
  assert.match(app, /: sideColumn && <aside className="fu-pinned"/);
  const pinned = source('followups/PinnedFollowup.tsx');
  assert.match(pinned, /<PinnedHeader onClose=\{\(\) => void pinFollowup\(null\)\}/);
  assert.match(pinned, /aria-haspopup="menu"/);
  assert.match(pinned, /<ResizeEdge width=\{width\} limits=\{FOLLOWUP_WIDTH\} onResize=\{tabActions\.setFollowupWidth\}/);
  assert.match(pinned, /e\.detail === 0/);
  assert.match(pinned, /label: 'Session unavailable here', disabled: true/);
  assert.match(pinned, /if \(status === 'live'\) return openSession\(id\)/);
  assert.match(pinned, /'Start session'[\s\S]*'Ask a question'/);
  assert.doesNotMatch(source('followups/followups.css'), /position: fixed/);
});

test('a followup is added from the sidebar: + in its bar, and New followup under the list its title opens', () => {
  const pinned = source('followups/PinnedFollowup.tsx');
  assert.match(pinned, /aria-label="New followup" title="New followup" onClick=\{openNewFollowup\}/);
  assert.match(pinned, /create=\{\{ label: 'New followup', run: openNewFollowup \}\}/);
});

test('an item is added from the sidebar without the editor, above the foot, except to an archived followup', () => {
  assert.match(source('followups/PinnedFollowup.tsx'), /<\/section>\s*\{!row\.followupArchived && <AddItem [^\n]*\s*<footer className="fu-origin">/);
  assert.match(source('followups/AddItem.tsx'), /await addItem\(row, item, said\)/);
});

test('the project is chosen in the foot, for a new followup and an existing one alike', () => {
  const editor = source('followups/EditFollowup.tsx');
  const [body, foot] = editor.split('<footer');
  assert.match(foot!, /choosesProject \? <ProjectField [\s\S]*: <span className="fu-origin-project"><ProjectName /);
  assert.doesNotMatch(body!.slice(body!.indexOf('fu-railbody')), /<Project(Field|Name)/);
  // Saved, it stays there (Matt, 2026-12-29), above the session the list came from.
  const [shown, origin] = source('followups/PinnedFollowup.tsx').split('<footer className="fu-origin"');
  assert.doesNotMatch(shown!, /<ProjectName/);
  assert.match(origin!, /<ProjectName [\s\S]*fu-source-title/);
});

test('Edit is a split button with Archive in its menu, and an archived followup offers Restore', () => {
  const card = source('followups/FollowupCard.tsx');
  assert.match(card, /<SplitButton aria-label=\{`Edit \$\{row\.title\}`\}[\s\S]*label: 'Archive'[\s\S]*>Edit<\/SplitButton>/);
  assert.match(card, /archiveFollowup\(row, false\)\}>Restore</);
  assert.doesNotMatch(card, /Ellipsis/);
});

test('shared checklist rows show current linked session status and navigate outside the title', () => {
  const card = source('followups/FollowupCard.tsx');
  // Only a session still in sight: an archived one cannot be opened, and its item may be started again.
  assert.match(card, /useApp\(s => s\.sessionsById\.get\(id\)\)/);
  assert.doesNotMatch(card, /archived\.sessions/);
  assert.match(card, /statusOf\(session\)/);
  assert.match(card, /actionClick\(newTab => openSession\(id, newTab\)\)/);
  assert.match(card, /<ItemTitle [\s\S]+<ItemSession id=\{entry\.launchedSessionId\}/);
});

test('opening the orchestrator navigates directly while the worker check is a separate action', () => {
  const run = source('followups/RunFollowup.tsx');
  assert.match(run, /actionClick\(newTab => openSession\(existing, newTab\)\)/);
  assert.match(run, /onClick=\{\(\) => void run\(\)\}[\s\S]*Check worker computer/);
});

test('both item actions launch through the new session composer with Followup context', () => {
  const dialog = source('followups/ItemDialog.tsx');
  assert.match(dialog, /projectId,\s*folderId:[\s\S]*?permission: 'auto'/);
  assert.match(dialog, /<NewSessionComposer controls=\{controls\} onChange=\{setControls\}/);
  assert.match(dialog, /if \(!asking\) \{[\s\S]*?await registerItemLaunch/);
  assert.match(dialog, /initialText=\{itemDraft\(row, action.item\)\}/);
  assert.match(dialog, /if \(!asking && launchKey.current\) await linkItemLaunch/);
  assert.match(source('components/NewSessionTab.tsx'), /actions.createSession\(\{ prompt, agent: sent.agent/);
});

test('an item a workflow keeps says under its text what the last run said of it', () => {
  assert.match(source('followups/FollowupCard.tsx'), /itemNote\(entry\) && <small className="fu-count fu-item-note">/);
  assert.match(source('factories/StepFields.tsx'), /case 'followup':[\s\S]*path=\{`\$\{path\}\.key`\}[\s\S]*path=\{`\$\{path\}\.title`\}[\s\S]*path=\{`\$\{path\}\.collection`\}/);
});

test('the editable draft quotes every todo line and includes instructions and provenance once', () => {
  const row = {
    title: 'Release',
    sessionTitle: 'Build',
    sessionId: 'source',
    turn: 'turn',
    replyId: 'reply',
    items: [{ text: 'Verify the **installer**\n\nCheck all platforms', context: 'Use a signed build.\nSave the output.', checked: false }],
  };
  assert.equal(itemDraft(row, 0), [
    '> Verify the **installer**\n> \n> Check all platforms',
    'Use a signed build.\nSave the output.',
    'Followup: "Release"\nSource session: "Build" (source). Source turn: turn. Source reply: reply.',
    '',
  ].join('\n\n'));
  assert.equal(itemDraft({ ...row, sessionId: null, items: [{ text: 'Verify', checked: false }] }, 0),
    '> Verify\n\nFollowup: "Release"\n\n');
});
