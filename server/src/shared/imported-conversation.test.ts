import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@kestrel/agent-contract';
import { claudeCompactSummary, claudeUserText, codexUserText, COMPACT_SUMMARY_MAX, compactedAction, importedEvents, opencodeUserText, summaryMarkdown, userAction, withoutTags } from '@kestrel/agent-contract/shared/imported-conversation';

const userLine = (content: unknown, extra: Record<string, unknown> = {}) => ({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, ...extra });

describe('claudeUserText', () => {
  it('keeps what the user typed, as a string or as text blocks', () => {
    expect(claudeUserText(userLine('Add a price list.'))).toBe('Add a price list.');
    expect(claudeUserText(userLine([{ type: 'text', text: 'First.' }, { type: 'text', text: 'Second.' }]))).toBe('First.\n\nSecond.');
  });

  it('shows a slash command as the command, with its arguments', () => {
    const text = '<command-message>review is running…</command-message>\n<command-name>/review</command-name>\n<command-args>12</command-args>';
    expect(claudeUserText(userLine(text))).toBe('/review 12');
    expect(claudeUserText(userLine('<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>'))).toBe('/clear');
  });

  it('shows a ! shell line as typed, and leaves its output out', () => {
    expect(claudeUserText(userLine('<bash-input>ls</bash-input>'))).toBe('!ls');
    expect(claudeUserText(userLine('<bash-stdout>a.txt</bash-stdout><bash-stderr></bash-stderr>'))).toBeNull();
  });

  it('leaves out reminders, hook and command output, notifications and messages from elsewhere', () => {
    for (const text of [
      '<system-reminder>Be brief.</system-reminder>',
      '<local-command-stdout>Set model to a smaller one</local-command-stdout>',
      '<local-command-caveat>Caveat: the messages below were made by local commands.</local-command-caveat>',
      '<user-prompt-submit-hook>checked</user-prompt-submit-hook>',
      '<task-notification><task-id>b1</task-id><status>completed</status></task-notification>',
      '<cross-session-message from="another">hello</cross-session-message>',
    ])
      expect(claudeUserText(userLine(text))).toBeNull();
  });

  it('keeps the typed blocks of a line that also carries a reminder', () => {
    expect(claudeUserText(userLine([{ type: 'text', text: '<system-reminder>Be brief.</system-reminder>' }, { type: 'text', text: 'Keep the prices in euros.' }]))).toBe('Keep the prices in euros.');
  });

  it('leaves out lines Claude Code wrote itself: meta lines, a compacted conversation’s summary, an interrupt', () => {
    expect(claudeUserText(userLine('Caveat: made by a command.', { is_meta: true }))).toBeNull();
    expect(claudeUserText(userLine('This session is being continued from a previous conversation that ran out of context.', { isCompactSummary: true }))).toBeNull();
    expect(claudeUserText(userLine('This session is being continued from a previous conversation that ran out of context.'))).toBeNull();
    expect(claudeUserText(userLine([{ type: 'text', text: '[Request interrupted by user]' }]))).toBeNull();
    expect(claudeUserText(userLine([{ type: 'text', text: '[Request interrupted by user for tool use]' }]))).toBeNull();
  });

  it('is not the user speaking: tool results, a sub-agent’s lines, the agent’s lines', () => {
    expect(claudeUserText(userLine([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]))).toBeNull();
    expect(claudeUserText(userLine('Look in the docs folder.', { parent_tool_use_id: 'task-1' }))).toBeNull();
    expect(claudeUserText({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }] } })).toBeNull();
  });
});

// Measured on made-up lines in the shapes Claude Code and Claude Desktop write (counts and tag names only, 2026-11-29).
describe('claudeUserText: what the user typed around the tags that are not theirs', () => {
  it('keeps what the user typed after a reminder in the same block (a session’s first message)', () => {
    const text = '<system-reminder>\nThe date changed.\n</system-reminder>\nPlease add a price list to the menu.';
    expect(claudeUserText(userLine(text))).toBe('Please add a price list to the menu.');
    expect(claudeUserText(userLine([{ type: 'text', text }]))).toBe('Please add a price list to the menu.');
  });

  it('keeps the typed text around several blocks that are not the user’s, and takes them out wherever they sit', () => {
    const text = 'Before.\n<system-reminder>a</system-reminder>\n<side-sessions-event>b</side-sessions-event>\nAfter.\n<ide_opened_file>c</ide_opened_file>';
    expect(claudeUserText(userLine(text))).toBe('Before.\n\nAfter.');
  });

  it('keeps pasted content as pasted, unwrapped, whether it leads the block or follows typed text', () => {
    const inline = 'Here is the log:\n\n<pasted_content id="p1">\nline one\nline two\n</pasted_content id="p1">\nWhat failed?';
    expect(claudeUserText(userLine(inline))).toBe('Here is the log:\n\nline one\nline two\n\nWhat failed?');
    const leading = '<pasted_content id="p2">\nonly the paste\n</pasted_content id="p2">\n';
    expect(claudeUserText(userLine(leading))).toBe('only the paste');
    expect(claudeUserText(userLine('<pasted_content>plain closing</pasted_content>'))).toBe('plain closing');
  });

  it('keeps angle-bracket words that are no tag of Claude Code’s: they are the user’s text', () => {
    expect(claudeUserText(userLine('Use <T> here and keep the <div> in the template.'))).toBe('Use <T> here and keep the <div> in the template.');
    expect(claudeUserText(userLine('<summary>my own words</summary>'))).toBe('<summary>my own words</summary>');
  });

  it('leaves out a line from elsewhere: a task notification, another session or agent, whatever text it holds', () => {
    expect(claudeUserText(userLine('<task-notification><task-id>t1</task-id></task-notification>', { origin: { kind: 'task-notification' } }))).toBeNull();
    expect(claudeUserText(userLine('<agent-message from="a">hello</agent-message>\nreply soon', { origin: { kind: 'peer' }, is_meta: true }))).toBeNull();
    expect(claudeUserText(userLine('<cross-session-message from="b">hi</cross-session-message>\nmore', { origin: { kind: 'peer' } }))).toBeNull();
    expect(claudeUserText(userLine('Typed by the person.', { origin: { kind: 'human' } }))).toBe('Typed by the person.');
  });

  it('leaves out a block that is only tags not the user’s, and a line left with nothing', () => {
    expect(claudeUserText(userLine('<system-reminder>a</system-reminder><system-reminder>b</system-reminder><side-sessions-event>c</side-sessions-event>'))).toBeNull();
    expect(withoutTags('<local-command-stdout>x</local-command-stdout>\n\n')).toBe('');
  });
});

describe('a compaction’s summary', () => {
  const summaryLine = (text: string) => userLine(text, { isCompactSummary: true, is_meta: true, uuid: 's1' });

  it('is read from the line that carries it, with the system tags taken out and other angle brackets kept', () => {
    const text = 'This session is being continued from a previous conversation.\n\n1. **Prices** in `menu.md`\n\n```html\n<ul><li>Bread</li></ul>\n```\n<system-reminder>be brief</system-reminder>\n<tools-used-before-summary>Read, Edit</tools-used-before-summary>';
    expect(claudeCompactSummary(summaryLine(text))).toEqual({ summary: 'This session is being continued from a previous conversation.\n\n1. **Prices** in `menu.md`\n\n```html\n<ul><li>Bread</li></ul>\n```', cut: false });
    expect(claudeCompactSummary(userLine('not a summary'))).toBeNull();
    // It is never the user’s message.
    expect(claudeUserText(summaryLine(text))).toBeNull();
  });

  it('is cut past the most Kestrel keeps, and says so', () => {
    const long = claudeCompactSummary(summaryLine('x'.repeat(COMPACT_SUMMARY_MAX + 10)))!;
    expect(long.cut).toBe(true);
    expect(long.summary).toHaveLength(COMPACT_SUMMARY_MAX + 1);
  });

  it('becomes a marker card carrying the summary for the import to keep as a file, and a Markdown file titled by the session', () => {
    expect(compactedAction('s1', 'claude', { summary: 'What came before.', cut: false })).toEqual({ type: 'card', id: 'compacted-s1', compacted: { agent: 'claude' }, summaryText: 'What came before.' });
    expect(compactedAction('s1', 'claude', { summary: 'x', cut: true })).toMatchObject({ compacted: { agent: 'claude', cut: true } });
    expect(summaryMarkdown('Price list\nfor the menu', '\n- one\n- two\n')).toBe('# Summary before compaction: Price list for the menu\n\n- one\n- two\n');
  });
});

describe('codexUserText', () => {
  it('keeps the text inputs and leaves pictures, skills and mentions out', () => {
    const content = [{ type: 'text', text: 'Fix the footer.', text_elements: [] }, { type: 'localImage', path: '/work/shot.png' }, { type: 'skill', name: 'tests', path: '/work/skill' }];
    expect(codexUserText(content)).toBe('Fix the footer.');
    expect(codexUserText([{ type: 'image', url: 'data:image/png;base64,AA' }])).toBeNull();
    expect(codexUserText('not a list')).toBeNull();
  });
});

describe('opencodeUserText', () => {
  it('keeps text parts the user wrote, not ones OpenCode added', () => {
    const parts = [{ type: 'text', text: 'Rename the module.' }, { type: 'text', text: 'Called the read tool.', synthetic: true }, { type: 'file', url: 'file:///work/a.txt' }];
    expect(opencodeUserText(parts)).toBe('Rename the module.');
    expect(opencodeUserText([{ type: 'text', text: 'x', ignored: true }])).toBeNull();
  });
});

describe('importedEvents', () => {
  it('keeps the conversation and drops progress, thinking, sub-agent output and fork points', () => {
    const events: AgentEvent[] = [
      { type: 'status', text: 'Thinking…' },
      { type: 'message', id: 'm1', text: 'Hello', delta: 'Hello', done: false },
      { type: 'tool', id: 't1', name: 'Bash', summary: 'Run ls', status: 'finished', detail: 'a.txt' },
      { type: 'subagent-output', id: 't2', text: 'looking' },
      { type: 'files-changed', paths: [] },
      { type: 'turn-point', point: 'u1' },
      { type: 'image', id: 't1-0', mediaType: 'image/png', data: 'AA' },
      { type: 'todos', items: [{ text: 'One', status: 'pending' }] },
    ];
    expect(importedEvents(events).map((e) => e.type)).toEqual(['message', 'tool', 'image', 'todos']);
    expect(importedEvents(events)[0]).toMatchObject({ done: true });
  });
});

describe('userAction', () => {
  it('is nothing when nothing was typed', () => {
    expect(userAction('u1', null)).toBeNull();
    expect(userAction('u1', '  ')).toBeNull();
    expect(userAction('u1', ' Hi ')).toEqual({ type: 'user', id: 'u1', text: 'Hi' });
  });
});
