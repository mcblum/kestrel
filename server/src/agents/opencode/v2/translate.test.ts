// OpenCode 2's frames, configuration and answers in OpenCode 1's shapes (translate.ts, config.ts, client.ts). Pure.
import { describe, expect, it } from 'vitest';
import { majorOf, serveArgs } from '../process.ts';
import { serverNames } from '../user-config.ts';
import { v1McpStatus, v1Providers, v2Model, v2Prompt } from './client.ts';
import { v2Config, v2Rules, v2SessionRules } from './config.ts';
import { appendQuery, requestUrl } from './http.ts';
import { formAnswer, v1Message, V2Translator } from './translate.ts';

const frame = (type: string, data: Record<string, unknown>) => ({ id: 'evt_1', created: 5, type, data });
const types = (events: { type: string }[]) => events.map((e) => e.type);

describe('which OpenCode a program is', () => {
  it('reads the generation from --version, whatever surrounds the number', () => {
    expect(majorOf('opencode v2.5.1\n')).toBe(2);
    expect(majorOf('2.5.1')).toBe(2);
    expect(majorOf('opencode 1.14.25')).toBe(1);
    expect(majorOf('v3.0.0-beta.1')).toBe(2);
    expect(majorOf('0.0.0-dev-202611170722')).toBe(1);
    expect(majorOf('not a version')).toBeNull();
  });

  it('leaves --pure out for OpenCode 2, which does not have it', () => {
    expect(serveArgs(true, 1)).toContain('--pure');
    expect(serveArgs(true, 2)).toEqual(['serve', '--hostname=127.0.0.1', '--port=0']);
  });
});

describe("Kestrel's configuration for OpenCode 2", () => {
  it('turns the permission object into ordered rules, with the new names', () => {
    expect(v2Rules({ '*': 'ask', read: 'allow', bash: 'ask', task: 'allow', 'kestrel_*': 'allow', edit: { 'src/*': 'allow' } })).toEqual([
      { action: '*', resource: '*', effect: 'ask' },
      { action: 'read', resource: '*', effect: 'allow' },
      { action: 'shell', resource: '*', effect: 'ask' },
      { action: 'subagent', resource: '*', effect: 'allow' },
      { action: 'kestrel_*', resource: '*', effect: 'allow' },
      { action: 'edit', resource: 'src/*', effect: 'allow' },
    ]);
    expect(v2Rules('deny')).toEqual([{ action: '*', resource: '*', effect: 'deny' }]);
    expect(v2SessionRules([{ permission: 'bash', pattern: '*', action: 'deny' }])).toEqual([{ action: 'shell', resource: '*', effect: 'deny' }]);
  });

  it('puts servers under mcp.servers as direct tools, and switches one off with a whole entry', () => {
    const out = v2Config({
      autoupdate: false,
      share: 'disabled',
      instructions: ['/tmp/i.md'],
      permission: { '*': 'ask' },
      mcp: { kestrel: { type: 'remote', url: 'http://k', enabled: true, oauth: false, timeout: 1000 }, theirs: { enabled: false } },
      agent: { ask: { mode: 'primary', prompt: 'Answer.', permission: 'deny' } },
    });
    expect(out).toEqual({
      share: 'disabled',
      instructions: ['/tmp/i.md'],
      update: 'disable',
      permissions: [{ action: '*', resource: '*', effect: 'ask' }],
      mcp: { servers: { kestrel: { type: 'remote', url: 'http://k', oauth: false, timeout: { execution: 1000 }, codemode: false, protocol: 'legacy' }, theirs: { type: 'local', command: ['true'], disabled: true } } },
      agents: { ask: { mode: 'primary', system: 'Answer.', permissions: [{ action: '*', resource: '*', effect: 'deny' }] } },
    });
  });

  it("reads server names from a user's file in either format", () => {
    expect(serverNames('{"mcp":{"a":{"type":"local"},"b":{"type":"remote"}}}')).toEqual(['a', 'b']);
    expect(serverNames('{"mcp":{"timeout":{"startup":5},"servers":{"a":{"type":"local"}}}}')).toEqual(['a']);
  });
});

describe('requests to OpenCode 2', () => {
  it('names the folder as location[directory] and joins a path to the base', () => {
    expect(requestUrl('http://127.0.0.1:5', '/api/model', { location: { directory: '/a b' } }).href).toBe('http://127.0.0.1:5/api/model?location%5Bdirectory%5D=%2Fa+b');
    const params = new URLSearchParams();
    appendQuery(params, 'types', ['a', 'b']);
    expect(params.toString()).toBe('types=a&types=b');
  });

  it('sends a prompt as text and files, and a model as a reference', () => {
    expect(v2Prompt([{ type: 'text', text: 'hi' }, { type: 'file', mime: 'image/png', filename: 'a.png', url: 'file:///a.png' }])).toEqual({ text: 'hi', files: [{ uri: 'file:///a.png', name: 'a.png' }] });
    expect(v2Model({ providerID: 'p', modelID: 'm/x' }, 'high')).toEqual({ id: 'm/x', providerID: 'p', variant: 'high' });
    expect(v2Model('p/m')).toEqual({ id: 'm', providerID: 'p' });
    expect(v2Model(undefined, 'high')).toBeNull();
  });

  it('reads models and MCP servers as the 1.x answers', () => {
    const listed = v1Providers([{ id: 'm', providerID: 'p', name: 'M', status: 'active', capabilities: { tools: false }, variants: [{ id: 'low' }], limit: { context: 9 } }], [{ id: 'p', name: 'P' }]);
    expect(listed).toEqual({ all: [{ id: 'p', name: 'P', models: { m: { id: 'm', name: 'M', status: 'active', capabilities: { toolcall: false }, variants: { low: {} }, limit: { context: 9 } } } }], connected: ['p'] });
    expect(v1Providers([], [])).toEqual({ all: [], connected: [] });
    expect(v1McpStatus([{ name: 'kestrel', status: { status: 'failed', error: 'no' } }])).toEqual({ kestrel: { status: 'failed', error: 'no' } });
  });
});

describe("OpenCode 2's events as OpenCode 1's", () => {
  it('makes a turn of an execution: user message, assistant message, text, usage, idle', () => {
    const t = new V2Translator();
    const s = { sessionID: 's1' };
    const a = { ...s, assistantMessageID: 'm2' };
    expect(types(t.translate(frame('session.execution.started', s)))).toEqual(['session.status']);
    expect(t.translate(frame('session.inbox.enqueued', { ...s, inboxID: 'm1', item: { type: 'user' } }))).toEqual([]);
    expect(t.translate(frame('session.inbox.delivered', { ...s, inboxID: 'm1' }))).toEqual([{ type: 'message.updated', properties: { sessionID: 's1', info: { id: 'm1', role: 'user', sessionID: 's1' } } }]);
    expect(t.translate(frame('session.step.started', { ...a, agent: 'build', model: { id: 'm', providerID: 'p' } }))[0]!.properties.info).toMatchObject({ id: 'm2', role: 'assistant', parentID: 'm1', providerID: 'p', modelID: 'm' });
    expect(t.translate(frame('session.text.delta', { ...a, ordinal: 0, delta: 'he' }))).toEqual([{ type: 'message.part.delta', properties: { sessionID: 's1', messageID: 'm2', partID: 'm2-t0', field: 'text', delta: 'he' } }]);
    expect(t.translate(frame('session.text.ended', { ...a, ordinal: 0, text: 'hello' }))[0]!.properties.part).toMatchObject({ id: 'm2-t0', type: 'text', text: 'hello', time: { end: 5 } });
    expect(t.translate(frame('session.step.ended', { ...a, cost: 0.1, tokens: { input: 1 } }))[0]!.properties.part).toMatchObject({ type: 'step-finish', cost: 0.1, tokens: { input: 1 } });
    expect(t.isBusy('s1')).toBe(true);
    expect(types(t.translate(frame('session.execution.succeeded', s)))).toEqual(['session.status', 'session.idle']);
    expect(t.isBusy('s1')).toBe(false);
  });

  it('does not take a compaction in the inbox for a user message', () => {
    const t = new V2Translator();
    t.translate(frame('session.inbox.enqueued', { sessionID: 's1', inboxID: 'c1', item: { type: 'compaction' } }));
    expect(t.translate(frame('session.inbox.delivered', { sessionID: 's1', inboxID: 'c1' }))).toEqual([]);
  });

  it('names tool calls and their inputs as OpenCode 1 did, and keeps the input for the end', () => {
    const t = new V2Translator();
    const base = { sessionID: 's1', assistantMessageID: 'm2', id: 'c1' };
    expect(t.translate(frame('session.tool.input.started', { ...base, name: 'shell' }))).toEqual([]);
    expect(t.translate(frame('session.tool.called', { ...base, input: { command: 'ls' }, executed: false }))[0]!.properties.part).toMatchObject({ id: 'c1', callID: 'c1', type: 'tool', tool: 'bash', state: { status: 'running', input: { command: 'ls' } } });
    expect(t.translate(frame('session.tool.success', { ...base, content: [{ type: 'text', text: 'a' }, { type: 'file', uri: 'data:image/png;base64,AA', mime: 'image/png' }] }))[0]!.properties.part).toMatchObject({ tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'a', attachments: [{ url: 'data:image/png;base64,AA' }] } });
    t.translate(frame('session.tool.called', { ...base, id: 'c2', name: 'write', input: { path: 'a.txt', content: 'x' } }));
    expect(t.translate(frame('session.tool.failed', { ...base, id: 'c2', error: { type: 'tool.execution', message: 'no' } }))[0]!.properties.part).toMatchObject({ tool: 'write', state: { status: 'error', error: 'no', input: { filePath: 'a.txt' } } });
  });

  it('ends a failed or interrupted execution with its error first', () => {
    const t = new V2Translator();
    const failed = t.translate(frame('session.execution.failed', { sessionID: 's1', error: { type: 'provider.quota', message: 'Out of credit' } }));
    expect(failed[0]).toEqual({ type: 'session.error', properties: { sessionID: 's1', error: { name: 'provider.quota', data: { message: 'Out of credit (provider.quota)' } } } });
    expect(types(failed)).toEqual(['session.error', 'session.status', 'session.idle']);
    expect(t.translate(frame('session.execution.interrupted', { sessionID: 's1', reason: 'user' }))[0]!.properties.error).toMatchObject({ name: 'MessageAbortedError' });
    expect(t.translate(frame('session.execution.interrupted', { sessionID: 's1', reason: 'shutdown' }))).toEqual([]);
    expect(t.translate(frame('session.retry.scheduled', { sessionID: 's1', attempt: 2, at: 99, error: { message: 'Busy' } }))[0]!.properties).toEqual({ sessionID: 's1', status: { type: 'retry', attempt: 2, message: 'Busy', next: 99 } });
  });

  it('holds a session back as idle while a sub-agent it started still works', () => {
    const t = new V2Translator();
    t.translate(frame('session.execution.started', { sessionID: 'parent' }));
    expect(t.translate(frame('session.created', { sessionID: 'child', parentID: 'parent' }))[0]).toMatchObject({ type: 'session.created', properties: { info: { id: 'child', parentID: 'parent' } } });
    t.translate(frame('session.execution.started', { sessionID: 'child' }));
    expect(t.translate(frame('session.execution.succeeded', { sessionID: 'parent' }))).toEqual([]);
    expect(t.overdue()).toEqual([]);
    expect(types(t.translate(frame('session.execution.succeeded', { sessionID: 'child' })))).toEqual(['session.status', 'session.idle']);
    expect(t.overdue()).toEqual(['parent']);
    // The child's result starts the parent again: it is idle when that execution ends.
    t.translate(frame('session.execution.started', { sessionID: 'parent' }));
    expect(t.overdue()).toEqual([]);
    expect(types(t.translate(frame('session.execution.succeeded', { sessionID: 'parent' })))).toEqual(['session.status', 'session.idle']);
    // And when it starts nothing, the held session is released.
    t.translate(frame('session.execution.started', { sessionID: 'parent' }));
    t.translate(frame('session.execution.started', { sessionID: 'child' }));
    t.translate(frame('session.execution.succeeded', { sessionID: 'parent' }));
    t.translate(frame('session.execution.succeeded', { sessionID: 'child' }));
    expect(types(t.release('parent'))).toEqual(['session.status', 'session.idle']);
    expect(t.release('parent')).toEqual([]);
  });

  it('reads a permission ask in the 1.x names and remembers whose it is', () => {
    const t = new V2Translator();
    const asked = t.translate(frame('permission.asked', { id: 'per_1', sessionID: 'child', action: 'shell', resources: ['git status'], source: { type: 'tool', messageID: 'm2', id: 'c1' } }));
    expect(asked).toEqual([{ type: 'permission.asked', properties: { id: 'per_1', sessionID: 'child', permission: 'bash', patterns: ['git status'], metadata: {}, tool: { messageID: 'm2', callID: 'c1' } } }]);
    expect(t.askSession('per_1')).toBe('child');
    const patch = t.translate(frame('permission.asked', { id: 'per_2', sessionID: 's1', action: 'edit', resources: ['a', 'b'], metadata: { filepath: 'a, b', files: [{ patch: '+x' }] } }));
    expect(patch[0]!.properties.metadata).toEqual({ files: [{ patch: '+x' }], diff: '+x' });
    const one = t.translate(frame('permission.asked', { id: 'per_3', sessionID: 's1', action: 'edit', resources: ['a.txt'] }));
    expect(one[0]!.properties.metadata).toEqual({ filepath: 'a.txt' });
    t.translate(frame('permission.replied', { sessionID: 'child', requestID: 'per_1', reply: 'once' }));
    expect(t.askSession('per_1')).toBeNull();
  });

  it('reads a question form as questions and writes the answer back by field', () => {
    const t = new V2Translator();
    const fields = [
      { key: 'q0', title: 'Colour', description: 'Which colour?', type: 'string', options: [{ value: 'Red', label: 'Red', description: 'warm' }], custom: true },
      { key: 'q1', title: 'Sizes', description: 'Which sizes?', type: 'multiselect', options: [{ value: 'S', label: 'S' }] },
    ];
    const asked = t.translate(frame('form.created', { form: { id: 'frm_1', sessionID: 's1', title: 'Questions', metadata: { kind: 'question' }, fields } }));
    expect(asked[0]).toEqual({ type: 'question.asked', properties: { id: 'frm_1', sessionID: 's1', questions: [{ question: 'Which colour?', header: 'Colour', multiple: false, options: [{ label: 'Red', description: 'warm' }] }, { question: 'Which sizes?', header: 'Sizes', multiple: true, options: [{ label: 'S', description: '' }] }] } });
    const form = t.form('frm_1')!;
    expect(form.sessionID).toBe('s1');
    expect(formAnswer(form.fields, [['Red'], ['S', 'M']])).toEqual({ q0: 'Red', q1: ['S', 'M'] });
    expect(formAnswer(form.fields, [[], ['S']])).toEqual({ q1: ['S'] });
    expect(t.translate(frame('form.created', { form: { id: 'frm_2', sessionID: 'global', title: 'Sign in', fields } }))).toEqual([]);
  });

  it('a stop names every working sub-agent to interrupt, frees a session held for one, and no longer holds it', () => {
    const t = new V2Translator();
    t.translate(frame('session.execution.started', { sessionID: 'parent' }));
    t.translate(frame('session.created', { sessionID: 'child', parentID: 'parent' }));
    t.translate(frame('session.created', { sessionID: 'grandchild', parentID: 'child' }));
    t.translate(frame('session.execution.started', { sessionID: 'child' }));
    t.translate(frame('session.execution.started', { sessionID: 'grandchild' }));
    // Working: it and its sub-agents are interrupted, and its end is not held for them.
    expect(t.stop('parent')).toEqual({ interrupt: ['parent', 'child', 'grandchild'], events: [] });
    expect(types(t.translate(frame('session.execution.interrupted', { sessionID: 'parent', reason: 'user' })))).toEqual(['session.error', 'session.status', 'session.idle']);
    expect(t.wasStopped('parent')).toBe(true);
    t.resumed('parent');
    expect(t.wasStopped('parent')).toBe(false);
    // Finished and held for a sub-agent: the stop says it is idle at once and interrupts only the sub-agents.
    t.translate(frame('session.execution.started', { sessionID: 'parent' }));
    expect(t.translate(frame('session.execution.succeeded', { sessionID: 'parent' }))).toEqual([]);
    const stop = t.stop('parent');
    expect(stop.interrupt).toEqual(['child', 'grandchild']);
    expect(types(stop.events)).toEqual(['session.error', 'session.status', 'session.idle']);
    expect(stop.events[0]!.properties.error).toMatchObject({ name: 'MessageAbortedError' });
    expect(t.overdue()).toEqual([]);
  });

  it('says every working or held session failed when the stream is lost', () => {
    const t = new V2Translator();
    t.translate(frame('session.execution.started', { sessionID: 's1' }));
    const lost = t.lost('gone');
    expect(lost[0]).toEqual({ type: 'session.error', properties: { sessionID: 's1', error: { name: 'EventStreamLost', data: { message: 'gone' } } } });
    expect(types(lost)).toEqual(['session.error', 'session.status', 'session.idle']);
    expect(t.working()).toEqual([]);
    expect(t.lost('gone')).toEqual([]);
  });

  it('hands back a form that is not a question, to be cancelled', () => {
    const t = new V2Translator();
    expect(t.translate(frame('form.created', { form: { id: 'frm_9', sessionID: 's1', title: 'Sign in', metadata: { kind: 'mcp-elicitation' }, fields: [] } }))).toEqual([]);
    expect(t.takeUnshown()).toEqual([{ sessionID: 's1', id: 'frm_9' }]);
    expect(t.takeUnshown()).toEqual([]);
  });

  it('reads a stored message as 1.x info and parts', () => {
    expect(v1Message('s1', { id: 'm1', type: 'user', text: 'hi' })).toEqual({ info: { id: 'm1', role: 'user', sessionID: 's1' }, parts: [{ id: 'm1-t0', type: 'text', text: 'hi', messageID: 'm1', sessionID: 's1' }] });
    const assistant = v1Message('s1', { id: 'm2', type: 'assistant', model: { id: 'm', providerID: 'p' }, content: [{ type: 'reasoning', text: 'hm' }, { type: 'text', text: 'done' }, { type: 'tool', id: 'c1', name: 'shell', state: { status: 'completed', input: { command: 'ls' }, content: [{ type: 'text', text: 'a' }] } }] })!;
    expect(assistant.info).toMatchObject({ role: 'assistant', providerID: 'p', modelID: 'm' });
    expect(assistant.parts).toMatchObject([{ type: 'text', text: 'done' }, { type: 'tool', tool: 'bash', callID: 'c1', state: { status: 'completed', output: 'a' } }]);
    expect(v1Message('s1', { id: 'm3', type: 'idle', outcome: 'succeeded' })).toBeNull();
  });
});
