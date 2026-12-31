// The closed list of what a phone may ask, and the envelope its frames travel in (shared/connect-ops.ts).
import { describe, expect, it } from 'vitest';
import { checkEnvelope, checkRequest, checkRequestFrom, CONNECT_OP_NAMES, CONNECT_OPS, deskOnly, CONNECT_PROTOCOL_MIN, CONNECT_PROTOCOL_VERSION, protocolAccepted, NEVER_REMOTE, PAGE_MAX, phoneRefusal, versionRefusal, BYPASS_FROM_ELSEWHERE, unknownThere } from '@kestrel/agent-contract/connect';
import { CONTROL_REASON_MAX } from '@kestrel/agent-contract/sessions';
import { BETWEEN_SESSIONS_FROM_PHONE, DELEGATE_FROM_PHONE, REPORT_TEXT_MAX, STOP_REASON_MAX } from '@kestrel/agent-contract/delegation';
import { NOTE_MAX } from '@kestrel/agent-contract/sessions';
import { DESIGN_RESULTS_BYTES_MAX } from '@kestrel/agent-contract/reviews';

const frame = (over: Record<string, unknown> = {}) => ({ v: CONNECT_PROTOCOL_VERSION, from: 'phone-1', to: 'mac-1', kind: 'request', id: 'f1', body: 'ciphertext', ...over });

describe('the envelope', () => {
  it('takes a well-formed frame of every kind', () => {
    for (const kind of ['request', 'push', 'hello', 'bye']) expect(checkEnvelope(frame({ kind })).ok).toBe(true);
    expect(checkEnvelope(frame({ kind: 'response', replyTo: 'f0' }))).toEqual({ ok: true, value: frame({ kind: 'response', replyTo: 'f0' }) });
  });

  it.each([
    ['not an object', 'frame', /must be an object/],
    ['an array', [], /must be an object/],
    ['no version', frame({ v: undefined }), /protocol version/],
    ['a fractional version', frame({ v: 1.5 }), /protocol version/],
    ['version 0', frame({ v: 0 }), /protocol version/],
    ['no from', frame({ from: undefined }), /from/],
    ['a from that could be a path', frame({ from: '../x' }), /from/],
    ['no to', frame({ to: '' }), /to,/],
    ['an unknown kind', frame({ kind: 'command' }), /kind must be one of/],
    ['no id', frame({ id: undefined }), /needs id/],
    ['a response with no replyTo', frame({ kind: 'response' }), /replyTo/],
    ['a request with replyTo', frame({ replyTo: 'f0' }), /Only a response/],
    ['no body', (({ body: _b, ...f }) => f)(frame()), /needs a body/],
    ['a field it does not know', frame({ admin: true }), /nothing called admin/],
  ])('refuses %s, saying why', (_what, raw, reason) => {
    const checked = checkEnvelope(raw);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.reason).toMatch(reason);
  });

  it('refuses another version with a reason naming the side to update', () => {
    expect(versionRefusal(CONNECT_PROTOCOL_VERSION, 'your Mac')).toBeNull();
    expect(versionRefusal(CONNECT_PROTOCOL_VERSION + 1, 'your Mac')).toMatch(/^Update Kestrel on your Mac/);
    expect(versionRefusal(CONNECT_PROTOCOL_VERSION - 1 || 0, 'your Mac')).toMatch(/^Update Kestrel on this device/);
  });

  it('accepts every protocol from the minimum to its own, and names who to update outside that range (worker-nodes.md 4.2)', () => {
    expect(CONNECT_PROTOCOL_MIN).toBeLessThanOrEqual(CONNECT_PROTOCOL_VERSION);
    for (let v = CONNECT_PROTOCOL_MIN; v <= CONNECT_PROTOCOL_VERSION; v++) {
      expect(protocolAccepted(v)).toBe(true);
      expect(versionRefusal(v, 'Worker node 1')).toBeNull();
    }
    expect(protocolAccepted(CONNECT_PROTOCOL_MIN - 1)).toBe(false);
    expect(protocolAccepted(CONNECT_PROTOCOL_VERSION + 1)).toBe(false);
    expect(versionRefusal(CONNECT_PROTOCOL_MIN - 1, 'Worker node 1')).toBe(`Update Kestrel on this device to use Worker node 1: Worker node 1 speaks Kestrel Connect ${CONNECT_PROTOCOL_VERSION}, and this device speaks ${CONNECT_PROTOCOL_MIN - 1}.`);
    expect(versionRefusal(CONNECT_PROTOCOL_VERSION + 1, 'Worker node 1')).toBe(`Update Kestrel on Worker node 1: it speaks Kestrel Connect ${CONNECT_PROTOCOL_VERSION}, and this device speaks ${CONNECT_PROTOCOL_VERSION + 1}.`);
  });
});

/** Good arguments for every operation: the list and this table must name the same ones. */
const GOOD: Record<string, Record<string, unknown>> = {
  'job.pause': { jobId: 'build', paused: true },
  'job.preflight': { jobId: 'build' },
  'job.run': { jobId: 'build', runId: 'test-1' },
  'state.read': {},
  'session.read': { sessionId: 's1', last: 20 },
  'session.watch': { sessionId: 's1' },
  'session.unwatch': { sessionId: 's1' },
  'session.attach': { draftId: 'd1', name: 'photo.png', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
  'session.reply': { sessionId: 's1', text: 'carry on' },
  'session.answer': { sessionId: 's1', requestId: 'r1', optionId: 'allow', confirmed: true },
  'session.stop': { sessionId: 's1' },
  'session.archive': { sessionId: 's1', archived: true, skipScript: false },
  'session.compact': { sessionId: 's1' },
  'reviews.read': {},
  'tickets.read': {},
  'review.watch': { sessionId: 's1', on: true },
  'autopilot.set': { sessionId: 's1', on: true, merge: false, watch: true },
  'reviews.seen': { keys: ['github.com/acme/shop#1'], seen: true },
  'reviews.dismiss': { keys: ['github.com/acme/shop#1'], dismissed: false },
  'reviews.start': { key: 'github.com/acme/shop#1' },
  'tickets.seen': { keys: ['jira:acme/PLAT-1'], seen: false },
  'tickets.dismiss': { keys: ['jira:acme/PLAT-1'], dismissed: true },
  'tickets.statuses': { key: 'jira:acme/PLAT-1' },
  'tickets.move': { key: 'jira:acme/PLAT-1', to: 'In Review' },
  'tickets.comment': { key: 'jira:acme/PLAT-1', body: 'Looked at it from my phone.' },
  'tickets.detail': { key: 'jira:acme/PLAT-1' },
  'tickets.work': { key: 'jira:acme/PLAT-1' },
  'session.seen': { sessionId: 's1' },
  'pins.set': { kind: 'review', id: 'github.com/acme/shop/412', pinned: true },
  'scope.move': { sessionId: 's1', part: 'p1', by: -1 },
  'scope.remove': { sessionId: 's1', parts: ['p1', 'p2'] },
  'scope.restore': { sessionId: 's1', parts: ['p1'] },
  'scope.outOfScope': { sessionId: 's1', lines: ['Parallel stages'], rev: 'abc123' },
  'session.start': { projectId: 'p1', text: 'go' },
  'session.report': { reportId: 'r1', fromId: 'c1', toId: 'p1', as: 'parent', text: '[Kestrel] Your delegated session finished.' },
  'factory.request': { key: 'request:k1', factory: 'f-infra', text: 'A DNS entry.', label: 'the stage "DNS"', fromFactoryName: 'Products', fromRun: 'run-1', fromWorkflow: 'Ship it', fromStage: 'dns', fromSession: 's1', waits: true, depth: 1 },
  'session.fold': { fromId: 'p1', fromTitle: 'Release', toId: 'c1', level: 1, foldId: 'f1' },
  'session.refold': { parentId: 'p1', childId: 'c1', foldId: 'f1' },
  'session.detachFold': { childId: 'c1', foldId: 'f1', side: 'child' },
  'session.ask': { fromId: 'p1', fromTitle: 'Release', toId: 'c1', message: 'Add the dark ones too.' },
  'run.stop': { run: 'run-1', reason: 'Stopped by you.', now: true },
  'run.control': { run: 'run-1', control: 'answer', stage: 'approve', to: 'execute', answers: { size: '16384' }, revision: 'rev-1', note: 'Go ahead.' },
  // Workstreams and session actions on any computer of the account (Matt, 2026-12-20).
  'workstream.stop': { workstreamId: 'w1' },
  'workstream.delete': { workstreamId: 'w1' },
  'workstream.removeSession': { workstreamId: 'w1', sessionId: 's1' },
  'workstream.addSession': { workstreamId: 'w1', sessionId: 's1', index: 1 },
  'session.discardPreview': { sessionId: 's1' },
  'session.discard': { sessionId: 's1', deleteBranch: true },
  'session.diff': { sessionId: 's1', path: 'src/big.json' },
  'session.draftSummary': { sessionId: 's1', projectName: 'Shop' },
  'session.moveToProject': { sessionId: 's1', projectId: 'p1', summary: 'Carry on with the checkout.' },
  'run.note': { run: 'run-1', factory: 'factory', id: 'note-1', fromId: 's1', fromTitle: 'Stage', note: 'Group these two.' },
  'session.note': { fromId: 'p1', fromTitle: 'Release', toId: 'c1', note: 'Use the dark theme.' },
  'session.wait': { fromId: 'p1', fromTitle: 'Release', toId: 'c1', reason: 'the screenshots' },
  'session.commands': { sessionId: 'c1', by: { sessionId: 'p1', title: 'Release' }, action: 'stop', commandId: 'k1', reason: 'port clash' },
  'session.unqueue': { fromId: 'p1', fromTitle: 'Release', toId: 'c1' },
  'session.reviewBy': { sessionId: 'c1', by: { sessionId: 'p1', title: 'Release' } },
  'session.startChoices': {},
  'project.stash': { projectId: 'p1', folderId: 'f1', revision: 'tip:state' },
  'media.read': { sessionId: 's1', name: 'shot-1.png' },
  'attachment.read': { sessionId: 's1', attachmentId: 'a1' },
  'file.read': { sessionId: 's1', messageId: 'file-1' },
  'design.shotRead': { sessionId: 's1', suggestionId: 'g1', index: 0 },
  'design.approved': { sessionId: 's1', designerId: 's2', title: 'Checkout', finalPass: true, comments: '- Bigger.' },
  'review.post': { sessionId: 's1', cardId: 'review-1', verdict: 'approve', withoutComment: true },
  'suggestion.answer': { sessionId: 's1', suggestionId: 'g1', button: 'accept', toggles: ['merge', 'watch'] },
  'suggestion.dismiss': { sessionId: 's1', suggestionId: 'g1' },
  'suggestion.undo': { sessionId: 's1', suggestionId: 'g1' },
  'pullRequests.read': {},
  'findings.act': { sessionId: 's1', cardId: 'c1', findingId: 'f1', action: 'answer', text: 'Yes, on purpose.' },
  'reviewEnd.act': { sessionId: 's1', cardId: 'c1', action: 'fix', findingIds: ['f1', 'f2'] },
  'setup.values': { requestId: 'r1', line: 'mcp:home-assistant', names: ['HOMEASSISTANT_URL', 'HOMEASSISTANT_TOKEN'] },
  'setup.values.withdraw': { requestId: 'r1' },
  'vault.poll': { inventory: true },
  'session.checkTurn': { sessionId: 's1' },
  'session.lessonFacts': { sessionId: 's1' },
  'session.statusHere': { sessionId: 's1' },
  'session.branch': { sessionId: 's1', push: true },
  'session.restoreBy': { sessionId: 's1', by: { sessionId: 'p1', title: 'Release' }, reason: 'one more fix' },
  'session.snapshot': { sessionId: 's1' },
  'session.details': { sessionId: 's1', section: 'pull-requests', refresh: true },
  'session.context': { sessionId: 's1' },
  'session.files': { sessionId: 's1', path: 'src' },
  'session.file': { sessionId: 's1', path: 'src/app.ts', folder: 'f1' },
  'session.document': { sessionId: 's1', path: 'README.md' },
  'session.documentPlace': { sessionId: 's1', path: 'README.md' },
  'session.raw': { sessionId: 's1', path: 'docs/shot.png' },
  'session.fileCopy': { sessionId: 's1', path: 'data/usage.csv' },
  'session.attachFile': { draftId: 'd1', name: 'notes.txt', mediaType: 'text/plain', data: 'aGk=' },
  'workstream.setStatus': { workstreamId: 'w1', status: 'complete' },
  'session.rename': { sessionId: 's1', title: 'Fix the login' },
  'session.delete': { sessionId: 's1' },
  'session.tag': { sessionId: 's1', tag: 'release', on: true },
  'session.group': { sessionId: 's1', groupId: 'g1' },
  'session.role': { sessionId: 's1', role: 'build', brief: 'Wire it in.' },
  'pr.cancelWorkflow': { sessionId: 's1', workflowId: 'w1' },
  'pr.startWorkflow': { sessionId: 's1', number: 12, workflow: { order: 'draft', ci: true, merge: true, pipeline: false, complete: true }, remember: { route: true, after: false }, rememberWorkflow: true, workflowId: 'w1' },
  'pr.resumeWorkflow': { sessionId: 's1', index: 2, number: 12, workflowId: 'w1' },
  'pr.skipCheck': { sessionId: 's1', workflowId: 'w1', check: `${'a'.repeat(40)}:${'b'.repeat(40)}:1`, commit: 'a'.repeat(40) },
  'pr.skipWorkflow': { sessionId: 's1', skip: true, number: 12, workflowId: 'w1' },
  'session.complete': { sessionId: 's1', complete: true },
  'session.stopReview': { sessionId: 's1', reviewerId: 'r1' },
  'session.reviewOf': { sessionId: 's1' },
  'session.review': { sessionId: 's1', comment: true },
  'session.fork': { sessionId: 's1', turn: 'm3' },
  'session.aside': { sessionId: 's1', at: 'm3', key: 'point:m3', subject: { name: 'Finding #1', summary: 'A thing.' }, agent: 'codex' },
  'session.followup': { sessionId: 's1', turn: 't3' },
  'session.followupItem': { sessionId: 's1', turn: 't1', item: 0, checked: true, outline: [['Merge it', 0]] },
  'followups.run': { id: '["s1","t1"]', machine: null },
  'followups.runOn': { id: '["s1","t1"]', instructions: 'Go.' },
  'followups.plan': { id: '["s1","t1"]', change: { do: 'pick', items: ['a'], on: true } },
  'followups.undoCompletion': { id: '["s1","t1"]', token: 'k1' },
  'queue.send': { sessionId: 's1' },
  'queue.remove': { sessionId: 's1', messageId: 'q1' },
  'background.stop': { sessionId: 's1', taskId: 't1' },
  'command.output': { sessionId: 's1', commandId: 'c1' },
  'command.retry': { sessionId: 's1', commandId: 'c1' },
  'command.stop': { sessionId: 's1', commandId: 'c1' },
  'pr.prepare': { sessionId: 's1', generated: true },
  'pr.create': { sessionId: 's1', title: 'Fix', body: '', base: 'main', draft: false },
  'pr.mergePreview': { sessionId: 's1', number: 12 },
  'pr.merge': { sessionId: 's1', number: 12, sha: 'a'.repeat(40), base: 'main', method: 'squash' },
  'node.update': {},
  'node.settings.set': { key: 'push', value: false },
  'node.restart': {},
  'computer.settings.set': { key: 'keepAwake', value: true },
  'computer.worktrees.remove': { sessionIds: ['s1', 's2'] },
  'mcp.list': {},
  'mcp.save': { name: 'monitoring', server: { name: 'monitoring', kind: 'stdio', command: 'node', env: [{ key: 'KEY', secret: true, vaultId: 'v-1' }, { key: 'TOKEN', secret: true }, { key: 'AUTH', secret: true, value: 'Bearer {{vault.API}}' }] } },
  'mcp.remove': { name: 'monitoring' },
  'mcp.test': { name: 'monitoring' },
  'mcp.status': { servers: [{ id: '0my1qoruc-6b0f', key: 'a'.repeat(32) }] },
  'mcp.values': { id: '0my1qoruc-6b0f', key: 'a'.repeat(32) },
  'mcp.value.set': { id: '0my1qoruc-6b0f', key: 'a'.repeat(32), name: 'API_TOKEN', value: null },
  'mcp.value.share': { id: '0my1qoruc-6b0f', key: 'a'.repeat(32), name: 'API_TOKEN', as: 'files-token' },
  'mcp.setup': { id: '0my1qoruc-6b0f' },
  'mcp.found': {},
  'mcp.bring': { key: '["user",null,"Home Assistant"]' },
  'mcp.cover': { id: '0my1qoruc-6b0f', pin: 'a1'.repeat(16), copies: [{ key: '["user",null,"docs"]', seen: '11111111-1111-4111-8111-111111111111' }], run: true },
  'mcp.use': { name: 'Home Assistant', on: true },
  'project.change': { projectId: 'account|example.test/acme/shop', change: 'scripts', value: { setup: '', archive: '' } },
  'project.read': { projectId: 'account|example.test/acme/shop', what: 'setup' },
  'agent.slashCommands': { agent: 'claude', projectId: 'p1', folderId: 'f1' },
  'hook.signing': { factoryId: 'f1', inputId: 'i1', signing: 'whsec-example' },
  'project.remove': { projectId: 'account|example.test/acme/shop' },
  'project.fileAdd': { projectId: 'account|example.test/acme/shop', addId: 'add-1', name: 'notes.md', mediaType: 'text/markdown', data: 'aGVsbG8=' },
  // Factories, runs and drafts held on any computer (Matt, 2026-12-20).
  'factory.draft': { session: 'draft-1', action: 'revise', note: 'Call it Store.' },
  'arrival.answer': { arrival: 'arrival-1', project: 'example.org/team/desktop', workflow: 'Feature', options: { size: '16384' } },
  'run.move': { run: 'run-1', project: 'example.org/team/ios', workflow: 'iOS release' },
  'run.start': { factory: 'factory-1', workflow: 'Desk build', project: 'example.org/team/desktop', text: 'Build it', lead: { session: '11111111-1111-4111-8111-111111111111', title: 'Fix the build', orchestrator: '00000000-0000-4000-8000-000000000000' } },
  'run.lead': { session: '11111111-1111-4111-8111-111111111111', run: 'run-1', key: 'k-1', event: 'raise', kind: 'factory-gate', payload: { runId: 'run-1', stage: 'ask', question: 'Go on?' }, again: true },
  'run.ticket': { run: 'run-1', key: 'k-2', attempt: 'make:1:1', state: 'answered', line: 'Created PLAT-900', created: 'jira:PLAT-900' },
  // Terminal and Run across computers.
  'session.terminal': { sessionId: 's1', channel: 'c1', seq: 1, messages: [{ type: 'term-new', sessionId: 's1', cols: 80, rows: 24 }], ack: 0 },
};

/** Every operation only a desktop of the keyring may ask (Matt, 2026-11-27, and onboarding.md 19.6). */
const DESK_ONLY = ['followups.runOn', 'followups.plan', 'session.branch', 'project.stash', 'job.preflight', 'job.run', 'setup.values', 'setup.values.withdraw', 'vault.poll', 'session.checkTurn', 'session.lessonFacts', 'session.statusHere', 'session.restoreBy', 'session.snapshot', 'session.details', 'session.context', 'session.files', 'session.file', 'session.document', 'session.documentPlace', 'session.raw', 'session.fileCopy', 'session.attachFile', 'session.rename', 'session.delete', 'session.role', 'session.stopReview', 'session.reviewOf', 'session.review', 'session.fork', 'session.aside', 'session.followup', 'background.stop', 'command.output', 'command.retry', 'command.stop', 'pr.prepare', 'pr.create', 'pr.mergePreview', 'pr.merge', 'node.update', 'node.settings.set', 'node.restart', 'computer.settings.set', 'computer.worktrees.remove', 'mcp.list', 'mcp.save', 'mcp.remove', 'mcp.test', 'mcp.status', 'mcp.values', 'mcp.value.set', 'mcp.value.share', 'mcp.setup', 'mcp.found', 'mcp.bring', 'mcp.cover', 'mcp.use', 'project.change', 'project.read', 'hook.signing', 'project.fileAdd', 'project.remove', 'session.report', 'session.fold', 'session.refold', 'session.detachFold', 'session.ask', 'session.note', 'session.wait', 'session.commands', 'session.unqueue', 'session.reviewBy', 'workstream.setStatus', 'design.approved', 'factory.request', 'run.note', 'run.stop', 'run.control', 'session.terminal', 'factory.draft', 'arrival.answer', 'run.move', 'run.start', 'run.lead', 'run.ticket', 'workstream.stop', 'workstream.delete', 'workstream.removeSession', 'workstream.addSession', 'session.discardPreview', 'session.discard', 'session.draftSummary', 'session.moveToProject', 'session.diff'];

describe('the operations', () => {
  it('are the ones in the spec, each saying what it maps to', () => {
    expect([...CONNECT_OP_NAMES].sort()).toEqual(Object.keys(GOOD).sort());
    for (const op of CONNECT_OP_NAMES) expect(CONNECT_OPS[op].mapsTo).not.toBe('');
  });

  it.each(Object.entries(GOOD))('%s is allowed with good arguments', (op, args) => {
    expect(checkRequest({ op, args })).toMatchObject({ ok: true, value: { op } });
  });

  it.each(Object.entries(GOOD).filter(([, args]) => Object.keys(args).length > 0))('%s refuses a field it does not take', (op, args) => {
    const checked = checkRequest({ op, args: { ...args, nonsense: 1 } });
    expect(checked).toEqual({ ok: false, reason: `${op} takes no nonsense.` });
  });

  it.each([
    ['session.read', { sessionId: 's1', last: PAGE_MAX + 1 }, /last must be a whole number/],
    ['session.read', { sessionId: 's1', last: 0 }, /last must be a whole number/],
    ['session.read', { sessionId: 's1', limit: 5 }, /limit goes with before/],
    ['session.read', { sessionId: 's1', before: 'm1', limit: 1.5 }, /limit must be a whole number/],
    ['session.read', { sessionId: '../etc' }, /sessionId must be an id/],
    ['session.attach', { draftId: 'd1', name: 'notes.txt', mediaType: 'text/plain', data: 'aGk=' }, /Only photos/],
    ['session.attach', { draftId: 'd1', name: 'p.png', mediaType: 'image/png', data: 'not base64!' }, /base64/],
    ['session.reply', { sessionId: 's1', text: '   ' }, /text must be non-empty/],
    ['session.reply', { sessionId: 's1', text: 'x'.repeat(20_001) }, /at most 20000/],
    ['scope.move', { sessionId: 's1', part: 'p1', by: 0 }, /whole number of places/],
    ['scope.move', { sessionId: 's1', part: 'p1', by: 1.5 }, /whole number of places/],
    ['scope.remove', { sessionId: 's1', parts: [] }, /at least one part/],
    ['scope.outOfScope', { sessionId: 's1', lines: ['x'.repeat(201)], rev: 'abc123' }, /at most 200 characters/],
    ['scope.outOfScope', { sessionId: 's1', lines: ['x'] }, /rev must be/],
    ['session.reply', { sessionId: 's1', text: 'hi', attachments: ['a1'] }, /draftId must name the draft/],
    ['session.reply', { sessionId: 's1', text: 'hi', draftId: 'd1' }, /draftId goes with attachments/],
    ['session.answer', { sessionId: 's1', requestId: 'r1', answers: [] }, /answers must be an object/],
    ['session.answer', { sessionId: 's1', requestId: 'r1', optionId: 'always-children', confirmed: 'yes' }, /confirmed must be true or false/],
    ['review.post', { sessionId: 's1' }, /cardId must be an id/],
    ['suggestion.answer', { sessionId: 's1', suggestionId: 'g1', button: 'on', toggles: ['no spaces allowed'] }, /toggles must be a short list/],
    ['suggestion.answer', { sessionId: 's1', suggestionId: 'g1', button: 'to:execute', revision: 'sha256:x', answers: { why: 'x'.repeat(2_001) } }, /answers must be an object/],
    ['suggestion.answer', { sessionId: 's1', suggestionId: 'g1', button: 'to:execute', revision: 'sha256:x', answers: 'packed' }, /answers must be an object/],
    ['autopilot.set', { sessionId: 's1', on: true, watch: 'yes' }, /watch must be true or false/],
    ['file.read', { sessionId: 's1', messageId: '../etc/hosts' }, /messageId must be an id/],
    // A review is read whole: any place on the card is asked for (the card refuses one it lacks), never a negative one.
    ['design.shotRead', { sessionId: 's1', suggestionId: 'g1', index: -1 }, /index must be a screenshot's place on the card, a whole number from 0/],
    // A report's design results are bounded by their size and refused whole past it, never cut.
    ['session.report', { ...GOOD['session.report']!, design: [{ designerId: 'd1', starterId: 's1', title: 'x'.repeat(DESIGN_RESULTS_BYTES_MAX) }] }, /bytes, more than the .* a report's design results may take: the report is refused whole/],
    ['design.shotRead', { sessionId: 's1', suggestionId: 'g1', index: '0' }, /index must be a screenshot's place/],
    ['reviews.seen', { keys: [], seen: true }, /keys must be a list of 1 to 200 keys/],
    ['reviews.dismiss', { keys: ['a'], dismissed: 'yes' }, /dismissed must be true or false/],
    ['tickets.seen', { keys: Array.from({ length: 201 }, (_, i) => `k${i}`), seen: true }, /keys must be a list/],
    ['tickets.move', { key: 'k1', to: '' }, /to must be non-empty/],
    ['tickets.comment', { key: 'k1', body: 'x'.repeat(20_001) }, /at most 20000/],
    ['tickets.work', { key: 'x'.repeat(301) }, /key must be a key of at most 300/],
    ['findings.act', { sessionId: 's1', cardId: 'c1', findingId: 'f1', action: 'post' }, /action must be one of: answer, fix, dismiss, restore, close/],
    ['findings.act', { sessionId: 's1', cardId: 'c1', findingId: 'f1', action: 'answer', text: 'x'.repeat(4_001) }, /at most 4000/],
    ['findings.act', { sessionId: 's1', cardId: 'c1', action: 'fix' }, /Name the finding with findingId/],
    ['findings.act', { sessionId: 's1', cardId: 'c1', findingId: 'f1', findingIds: ['f2'], action: 'fix' }, /not both/],
    ['findings.act', { sessionId: 's1', cardId: 'c1', findingIds: ['f1', 'f2'], action: 'answer', text: 'x' }, /Only a fix can name several findings/],
    ['findings.act', { sessionId: 's1', cardId: 'c1', findingIds: [], action: 'fix' }, /findingIds must name 1 to 50 findings/],
    ['findings.act', { sessionId: 's1', cardId: 'c1', findingIds: Array.from({ length: 51 }, (_, i) => `f${i}`), action: 'fix' }, /at most 50 ids/],
    ['findings.act', { sessionId: 's1', cardId: 'c1', findingIds: ['f1', 'bad id!'], action: 'fix' }, /at most 50 ids/],
    ['reviewEnd.act', { sessionId: 's1', cardId: 'c1', action: 'archive' }, /action must be one of: fix, close, cancel, reopen/],
    ['reviewEnd.act', { sessionId: 's1', cardId: 'c1', action: 'fix', findingIds: Array.from({ length: 51 }, (_, i) => `f${i}`) }, /at most 50 ids/],
    ['run.lead', { session: '11111111-1111-4111-8111-111111111111', run: 'run-1', key: 'k-1', event: 'raise' }, /carries its kind and payload/],
    ['run.lead', { session: '11111111-1111-4111-8111-111111111111', run: 'run-1', key: 'k-1', event: 'raise', kind: 'factory-gate', payload: { stage: 'ask' } }, /names its run/],
    ['run.lead', { session: '11111111-1111-4111-8111-111111111111', run: 'run-1', key: 'k-1', event: 'raise', kind: 'factory-gate', payload: { runId: 'run-1', big: 'x'.repeat(64_001) } }, /payload is at most 64000/],
    ['run.lead', { session: '11111111-1111-4111-8111-111111111111', run: 'run-1', key: 'k-1', event: 'raise', kind: 'design', payload: { runId: 'run-1' } }, /kind must be one of: factory-gate, factory-card/],
    ['run.lead', { session: '11111111-1111-4111-8111-111111111111', run: 'run-1', key: 'k-1', event: 'tell' }, /carries what it is told/],
    ['run.lead', { session: '11111111-1111-4111-8111-111111111111', run: 'run-1', key: 'k-1', event: 'close' }, /line they go with/],
    ['run.lead', { session: '11111111-1111-4111-8111-111111111111', run: 'run-1', key: 'k-1', event: 'raise', kind: 'ticket', payload: { run: 'run-1', stage: 'make' } }, /names its run/],
    ['run.lead', { session: '11111111-1111-4111-8111-111111111111', run: 'run-1', key: 'k-1', event: 'stale', live: 'make:1:2' }, /line they go with/],
    ['run.ticket', { run: 'run-1', key: 'k-2', attempt: 'make:1:1', state: 'maybe', line: 'x' }, /state must be one of: answered, denied/],
    ['session.followupItem', { sessionId: 's1', turn: 't1' }, /item must be an item's place in the list/],
    ['session.followupItem', { ...GOOD['session.followupItem']!, item: -1 }, /item must be an item's place in the list/],
    ['session.followupItem', { ...GOOD['session.followupItem']!, item: 1.5 }, /item must be an item's place in the list/],
    ['session.followupItem', { ...GOOD['session.followupItem']!, checked: 'yes' }, /checked must be true or false/],
    ['session.followupItem', { ...GOOD['session.followupItem']!, outline: undefined }, /outline must list each item's text and depth/],
    ['session.followupItem', { ...GOOD['session.followupItem']!, outline: [['Merge it']] }, /outline must list each item's text and depth/],
    ['session.followupItem', { ...GOOD['session.followupItem']!, edit: {} }, /Check an item or save an edit, not both/],
    ['session.followupItem', { sessionId: 's1', turn: 't1', original: {}, edit: 'x', itemOrigins: [] }, /edit must be/],
    ['session.followupItem', { sessionId: 's1', turn: 't1', original: {}, edit: {}, itemOrigins: ['0'] }, /itemOrigins must say/],
    ['session.followupItem', { sessionId: 's1', turn: 't1', original: {}, edit: {} }, /itemOrigins must say/],
    ['session.followupItem', { sessionId: 's1', turn: 't1', choose: { key: 'k', option: 7, rev: 'r' } }, /option must be/],
    ['session.followupItem', { sessionId: 's1', turn: 't1', choose: { key: 'k', option: 'a' } }, /rev must be/],
    ['session.followupItem', { sessionId: 's1', turn: 't1', choose: { key: 'k', option: 'a', rev: 'r', label: 'x' } }, /takes only key, option and rev/],
    ['session.followupItem', { ...GOOD['session.followupItem']!, choose: { key: 'k', option: 'a', rev: 'r' } }, /on its own/],
    // Counted in bytes, as the window's own request is: three to a character here.
    ['session.followupItem', { sessionId: 's1', turn: 't1', original: {}, edit: { title: '\u4e00'.repeat(22_000) }, itemOrigins: [] }, /at most 64 KB/],
    ['session.followupItem', { ...GOOD['session.followupItem']!, turn: '../t1' }, /turn must be an id/],
    // What only the desk's own code says of a write is never taken from outside.
    ['session.followupItem', { ...GOOD['session.followupItem']!, runSessionId: 's2' }, /takes no runSessionId/],
    ['session.followupItem', { ...GOOD['session.followupItem']!, launchedSessionId: 's2' }, /takes no launchedSessionId/],
    ['followups.run', { id: '' }, /id must be/],
    ['followups.run', { id: 'x'.repeat(1_025) }, /at most 1024/],
    ['followups.run', { id: 'f1', machine: '../m' }, /machine must be an id/],
    ['followups.run', { id: 'f1', permission: 'bypass' }, /Bypass|takes no permission/],
    ['followups.undoCompletion', { id: 'f1' }, /token must be an id/],
    ['run.start', { factory: 'f1', workflow: 'W', lead: { session: '11111111-1111-4111-8111-111111111111', host: 'x' } }, /takes only session, title and orchestrator/],
  ])('%s refuses bad arguments with a reason', (op, args, reason) => {
    const checked = checkRequest({ op, args });
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.reason).toMatch(reason);
  });

  it.each(['expand', null])('takes a choice of a followup’s question (%s)', (option) => {
    const args = { sessionId: 's1', turn: 't1', choose: { key: 'wf~memory', option, rev: 'r1' } };
    expect(checkRequest({ op: 'session.followupItem', args })).toEqual({ ok: true, value: { op: 'session.followupItem', args } });
  });

  it('accepts a comment-only findings reply and rejects malformed comment text', () => {
    const args = { sessionId: 's1', cardId: 'c1', action: 'fix', findingIds: [], comments: { f1: 'Keep the receipt wording.' } };
    expect(checkRequest({ op: 'findings.act', args })).toEqual({ ok: true, value: { op: 'findings.act', args } });
    expect(checkRequest({ op: 'findings.act', args: { ...args, comments: { f1: ' ' } } }).ok).toBe(false);
  });

  it('takes a close of a findings card by cardId alone, and a close of a review reply', () => {
    expect(checkRequest({ op: 'findings.act', args: { sessionId: 's1', cardId: 'c1', action: 'close' } }).ok).toBe(true);
    expect(checkRequest({ op: 'review.post', args: { sessionId: 's1', cardId: 'c1', close: true } }).ok).toBe(true);
    expect(checkRequest({ op: 'review.post', args: { sessionId: 's1', cardId: 'c1', close: 'yes' } }).ok).toBe(false);
  });

  it('takes findingIds for a fix of several findings, and findingId alone as before', () => {
    expect(checkRequest({ op: 'findings.act', args: { sessionId: 's1', cardId: 'c1', findingIds: ['f1', 'f3'], action: 'fix' } })).toEqual({ ok: true, value: { op: 'findings.act', args: { sessionId: 's1', cardId: 'c1', findingIds: ['f1', 'f3'], action: 'fix' } } });
    expect(checkRequest({ op: 'findings.act', args: { sessionId: 's1', cardId: 'c1', findingId: 'f1', action: 'fix' } }).ok).toBe(true);
  });

  it('lets a message with photos have no text', () => {
    expect(checkRequest({ op: 'session.reply', args: { sessionId: 's1', text: '', draftId: 'd1', attachments: ['a1'] } }).ok).toBe(true);
  });

  it('reads a page from its end by default, and N before a message', () => {
    expect(checkRequest({ op: 'session.read', args: { sessionId: 's1' } })).toMatchObject({ value: { args: { sessionId: 's1', page: { last: 50 } } } });
    expect(checkRequest({ op: 'session.read', args: { sessionId: 's1', before: 'm9' } })).toMatchObject({ value: { args: { page: { before: 'm9', limit: 50 } } } });
  });
});

describe('what a phone never does', () => {
  it('edits no session by hand (Matt, 2026-11-22)', () => {
    for (const op of ['session.rename', 'session.move', 'session.model', 'session.permission']) {
      expect(checkRequestFrom({ op, args: {} }, false)).toEqual({ ok: false, reason: NEVER_REMOTE[op] });
    }
    // Nor does a model or mode ride on a phone's message; Bypass is refused to anyone.
    expect(checkRequestFrom({ op: 'session.reply', args: { sessionId: 's1', text: 'go', model: 'opus' } }, false)).toEqual({ ok: false, reason: NEVER_REMOTE['session.model'] });
    expect(checkRequestFrom({ op: 'session.reply', args: { sessionId: 's1', text: 'go', effort: 'high' } }, false)).toEqual({ ok: false, reason: NEVER_REMOTE['session.model'] });
    expect(checkRequestFrom({ op: 'session.reply', args: { sessionId: 's1', text: 'go', permission: 'auto' } }, false)).toEqual({ ok: false, reason: NEVER_REMOTE['session.permission'] });
    expect(checkRequestFrom({ op: 'session.reply', args: { sessionId: 's1', text: 'go', permission: 'bypass' } }, true)).toEqual({ ok: false, reason: BYPASS_FROM_ELSEWHERE });
    expect(checkRequestFrom({ op: 'session.reply', args: { sessionId: 's1', text: 'go', model: 'opus', permission: 'plan', effort: 'high', fast: true } }, true)).toMatchObject({ ok: true });
  });
});

describe('followups and the queue from a phone (Matt, 2026-12-23)', () => {
  it.each(['session.followupItem', 'followups.run', 'followups.undoCompletion', 'queue.send', 'queue.remove'])('%s is asked by a phone as by a desktop', (op) => {
    for (const desktop of [false, true]) expect(checkRequestFrom({ op, args: GOOD[op] }, desktop)).toMatchObject({ ok: true, value: { op } });
  });

  it('takes an edited checklist, a new item with no place in the original', () => {
    const args = { sessionId: 's1', turn: 't1', original: { title: 'Release', items: [] }, edit: { title: 'Release', items: [] }, itemOrigins: [0, null] };
    expect(checkRequestFrom({ op: 'session.followupItem', args }, false)).toEqual({ ok: true, value: { op: 'session.followupItem', args } });
  });

  it('taking back what another session queued stays between computers', () => {
    expect(checkRequestFrom({ op: 'session.unqueue', args: GOOD['session.unqueue'] }, false)).toEqual({ ok: false, reason: phoneRefusal('session.unqueue') });
  });
});

describe('session.archive: from anywhere (Matt, 2026-11-27: "Archive should be allowed from anywhere")', () => {
  it('is no longer what a phone never does, and a phone asks it as a desktop does', () => {
    expect(NEVER_REMOTE['session.archive']).toBeUndefined();
    for (const desktop of [false, true]) {
      expect(checkRequestFrom({ op: 'session.archive', args: { sessionId: 's1', archived: true } }, desktop)).toEqual({ ok: true, value: { op: 'session.archive', args: { sessionId: 's1', archived: true } } });
      expect(checkRequestFrom({ op: 'session.archive', args: { sessionId: 's1', archived: false } }, desktop)).toMatchObject({ ok: true });
    }
  });

  it('says archived or restored in so many words', () => {
    expect(checkRequest({ op: 'session.archive', args: { sessionId: 's1' } })).toEqual({ ok: false, reason: 'archived must be true or false.' });
    expect(checkRequest({ op: 'session.archive', args: { sessionId: 's1', archived: 'yes' } })).toEqual({ ok: false, reason: 'archived must be true or false.' });
    expect(checkRequest({ op: 'session.archive', args: { sessionId: 's1', archived: true, skipScript: 1 } })).toEqual({ ok: false, reason: 'skipScript must be true or false.' });
  });
});

describe('a pull request workflow and Mark complete from a phone (2026-12-10)', () => {
  const PHONE_OPS = ['pr.cancelWorkflow', 'pr.startWorkflow', 'pr.resumeWorkflow', 'pr.skipCheck', 'pr.skipWorkflow', 'session.complete'] as const;

  it.each(PHONE_OPS)('%s is open to a phone as to a desktop', (op) => {
    for (const desktop of [false, true]) expect(checkRequestFrom({ op, args: GOOD[op] }, desktop)).toMatchObject({ ok: true, value: { op } });
  });

  it.each(['pr.merge', 'pr.mergePreview', 'pr.prepare', 'pr.create'])('%s stays at a computer', (op) => {
    expect(checkRequestFrom({ op, args: GOOD[op] }, false)).toMatchObject({ ok: false });
  });

  it('reads the workflow with the route\'s own reader, and says what is wrong with a field', () => {
    const start = (workflow: unknown) => checkRequest({ op: 'pr.startWorkflow', args: { sessionId: 's1', workflow } });
    expect(start({ order: 'skip', ci: false, merge: false, pipeline: false, complete: false })).toMatchObject({ ok: true });
    // askBeforeFixing is kept only when true, as readPRWorkflow keeps it.
    expect(start({ order: 'review', askBeforeFixing: true, ci: true, merge: false, pipeline: false, complete: false })).toMatchObject({ ok: true, value: { args: { workflow: { askBeforeFixing: true, order: 'review' } } } });
    for (const bad of [undefined, null, { order: 'later', ci: true, merge: false, pipeline: false, complete: false }, { order: 'draft', ci: false, merge: true, pipeline: false, complete: false }, { order: 'draft', ci: true }]) {
      expect(start(bad)).toMatchObject({ ok: false, reason: expect.stringMatching(/^workflow must be/) });
    }
    expect(checkRequest({ op: 'pr.startWorkflow', args: { sessionId: 's1', number: 0, workflow: GOOD['pr.startWorkflow']!.workflow } })).toEqual({ ok: false, reason: 'number must be a request\'s number.' });
    expect(checkRequest({ op: 'pr.resumeWorkflow', args: { sessionId: 's1', index: -1 } })).toMatchObject({ ok: false, reason: expect.stringMatching(/^index must be/) });
    expect(checkRequest({ op: 'pr.resumeWorkflow', args: { sessionId: 's1', index: 0 } })).toMatchObject({ ok: true });
    expect(checkRequest({ op: 'pr.skipWorkflow', args: { sessionId: 's1' } })).toEqual({ ok: false, reason: 'skip must be true or false.' });
    expect(checkRequest({ op: 'pr.skipWorkflow', args: { sessionId: 's1', skip: false, workflowId: 'w1' } })).toMatchObject({ ok: true });
    expect(checkRequest({ op: 'session.complete', args: { sessionId: 's1', complete: 'yes' } })).toEqual({ ok: false, reason: 'complete must be true or false.' });
    // Undo sends the completion's changed back as only, with a request id as the window does.
    expect(checkRequest({ op: 'session.complete', args: { sessionId: 's1', complete: false, only: ['s1', 's2'], requestId: 'r-1' } })).toMatchObject({ ok: true });
    expect(checkRequest({ op: 'session.complete', args: { sessionId: 's1', complete: false, only: 's2' } })).toMatchObject({ ok: false, reason: expect.stringMatching(/^only must be/) });
    expect(checkRequest({ op: 'session.complete', args: { sessionId: 's1', complete: true, requestId: 'a b' } })).toMatchObject({ ok: false, reason: expect.stringMatching(/^requestId must be/) });
  });
});

describe('pins.set: a phone pins and unpins (Matt, 2026-11-29: "one account, one view")', () => {
  it('is open to a phone as to a desktop', () => {
    for (const desktop of [false, true]) {
      for (const kind of ['session', 'project', 'group', 'review']) {
        expect(checkRequestFrom({ op: 'pins.set', args: { kind, id: 'x1', pinned: false } }, desktop)).toEqual({ ok: true, value: { op: 'pins.set', args: { kind, id: 'x1', pinned: false } } });
      }
    }
  });

  it('says what is wrong with a kind, an id or pinned', () => {
    expect(checkRequest({ op: 'pins.set', args: { kind: 'tag', id: 'x1', pinned: true } })).toEqual({ ok: false, reason: 'kind must be one of: session, project, group, review.' });
    expect(checkRequest({ op: 'pins.set', args: { kind: 'session', id: '', pinned: true } })).toEqual({ ok: false, reason: 'id must be the pinned item\'s id, at most 300 characters.' });
    expect(checkRequest({ op: 'pins.set', args: { kind: 'session', id: 'x'.repeat(301), pinned: true } })).toMatchObject({ ok: false });
    expect(checkRequest({ op: 'pins.set', args: { kind: 'session', id: 'x1' } })).toEqual({ ok: false, reason: 'pinned must be true or false.' });
  });
});

const SHA40 = 'a'.repeat(40);
const START = '3f2b8c1e-7d4a-4c9e-9a1b-2c3d4e5f6a7b';
const LINK = { parentId: 'p1', parentTitle: 'Run the tests', computer: 'MacBook Pro', kind: 'delegate', depth: 0 };

describe('session.start for work delegated from another computer (worker-nodes.md section 11, Matt 2026-11-29)', () => {
  it('takes a link, the branch and commit, a role and a title from a desktop', () => {
    const args = { projectId: 'p1', text: 'run the tests', startId: START, link: LINK, from: { branch: 'kestrel/run-tests', sha: SHA40 }, role: 'build', presetId: 'p', title: 'Run the suite' };
    expect(checkRequestFrom({ op: 'session.start', args }, true)).toEqual({ ok: true, value: { op: 'session.start', args } });
  });

  it('takes a role and a title without a link: a spawn there', () => {
    expect(checkRequestFrom({ op: 'session.start', args: { projectId: 'p1', text: 'go', startId: START, role: 'review', title: 'Look' } }, true)).toMatchObject({ ok: true });
  });

  it('refuses any of them from a phone, in words saying work is delegated from a desk', () => {
    for (const extra of [{ link: LINK, startId: START }, { role: 'build' }, { title: 'x' }, { from: { branch: 'b', sha: SHA40 }, link: LINK, startId: START }]) {
      expect(checkRequestFrom({ op: 'session.start', args: { text: 'go', ...extra } }, false)).toEqual({ ok: false, reason: DELEGATE_FROM_PHONE });
    }
  });

  it.each([
    [{ text: 'go', link: LINK }, 'A start that carries a link needs startId.'],
    [{ text: 'go', startId: START, from: { branch: 'b', sha: SHA40 } }, /from goes with link/],
    [{ text: 'go', startId: START, fromBase: true }, /fromBase goes with link/],
    [{ text: 'go', startId: START, role: 'build', presetId: 'p' }, 'A role with an explicit preset needs a delegation link.'],
    [{ text: 'go', startId: START, link: { ...LINK, kind: 'handoff' } }, /link/],
    [{ text: 'go', startId: START, link: { ...LINK, depth: 99 } }, /depth/],
    [{ text: 'go', startId: START, link: LINK, from: { branch: 'b', sha: 'abc' } }, /sha/],
    [{ text: 'go', startId: START, link: LINK, from: { branch: '-x', sha: SHA40 } }, /branch/],
    [{ text: 'go', startId: START, role: 'no such role!' }, /role must be an id/],
  ])('refuses %j', (args, reason) => {
    const checked = checkRequestFrom({ op: 'session.start', args }, true);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.reason).toMatch(reason);
  });
});

describe('session.report: a delegated child\'s report crossing back (worker-nodes.md section 11)', () => {
  it('is desk-only, and refused to a phone in the words for delegating', () => {
    expect(checkRequestFrom({ op: 'session.report', args: GOOD['session.report']! }, false)).toEqual({ ok: false, reason: DELEGATE_FROM_PHONE });
    expect(checkRequestFrom({ op: 'session.report', args: GOOD['session.report']! }, true)).toMatchObject({ ok: true });
  });

  it('refuses a report longer than its limit, or one missing an id', () => {
    expect(checkRequestFrom({ op: 'session.report', args: { ...GOOD['session.report']!, text: 'x'.repeat(REPORT_TEXT_MAX + 1) } }, true)).toMatchObject({ ok: false });
    // A design goes with a report in any role: the session it is for may be told as the one that asked.
    expect(checkRequestFrom({ op: 'session.report', args: { ...GOOD['session.report']!, as: 'asker', design: [{ designerId: 'd1', starterId: 'p1' }] } }, true)).toMatchObject({ ok: true });
    expect(checkRequestFrom({ op: 'session.report', args: { ...GOOD['session.report']!, as: 'waiter', waitId: 'w1' } }, true)).toMatchObject({ ok: true, value: { args: { waitId: 'w1' } } });
    expect(checkRequestFrom({ op: 'session.report', args: { childId: 'c1', parentId: 'p1', text: 'x' } }, true)).toMatchObject({ ok: false });
    expect(checkRequestFrom({ op: 'session.report', args: { ...GOOD['session.report']!, as: 'boss' } }, true)).toMatchObject({ ok: false });
  });

  it('carries a part\'s branch and head as data, and refuses one that is not a safe branch name and a commit', () => {
    const branch = { name: 'kestrel/parser', sha: 'a'.repeat(40), pushed: true };
    expect(checkRequestFrom({ op: 'session.report', args: { ...GOOD['session.report']!, branch } }, true)).toMatchObject({ ok: true, value: { args: { branch } } });
    for (const bad of [{ ...branch, name: '--upload-pack=x' }, { ...branch, name: 'a..b' }, { ...branch, sha: 'short' }, { name: 'x', sha: 'a'.repeat(40) }]) {
      expect(checkRequestFrom({ op: 'session.report', args: { ...GOOD['session.report']!, branch: bad } }, true)).toMatchObject({ ok: false });
    }
  });
});

describe('one session asking another across computers (Matt, 2026-11-29)', () => {
  it.each(['design.approved', 'session.fold', 'session.refold', 'session.detachFold', 'session.ask', 'session.note', 'session.wait', 'session.commands', 'session.unqueue', 'session.reviewBy'] as const)('%s is desk-only, and refused to a phone in plain words', (op) => {
    expect(checkRequestFrom({ op, args: GOOD[op]! }, false)).toEqual({ ok: false, reason: BETWEEN_SESSIONS_FROM_PHONE });
    expect(checkRequestFrom({ op, args: GOOD[op]! }, true)).toMatchObject({ ok: true });
  });

  it('a review asked for from another computer names who asked, and nothing else (issue 141)', () => {
    expect(checkRequestFrom({ op: 'session.reviewBy', args: { sessionId: 'c1' } }, true)).toMatchObject({ ok: false });
    expect(checkRequestFrom({ op: 'session.reviewBy', args: { ...GOOD['session.reviewBy']!, comment: true } }, true)).toEqual({ ok: false, reason: 'session.reviewBy takes no comment.' });
    expect(checkRequestFrom({ op: 'session.report', args: { ...GOOD['session.report']!, as: 'review' } }, true)).toMatchObject({ ok: true });
  });

  it('knows a computer that does not know an operation by its own words for one, and nothing else', () => {
    // What a computer without the operation answers, as 0.0.34 does: the list's check of an op it does not have.
    const said = checkRequest({ op: 'session.notYet', args: {} });
    expect(said.ok).toBe(false);
    if (!said.ok) expect(unknownThere('session.notYet', said.reason)).toBe(true);
    expect(unknownThere('session.reviewBy', '"Docs" is still working. Ask for the review when it has finished.')).toBe(false);
  });

  it('holds a note to NOTE_MAX, and a wait may be cleared without a reason', () => {
    expect(checkRequestFrom({ op: 'session.note', args: { ...GOOD['session.note']!, note: 'x'.repeat(NOTE_MAX + 1) } }, true)).toMatchObject({ ok: false });
    expect(checkRequestFrom({ op: 'session.wait', args: { fromId: 'p1', fromTitle: 'Release', toId: 'c1', clear: true, waitId: 'x1' } }, true)).toMatchObject({ ok: true });
  });

  it('a stop from another computer\'s session names who and why; a phone\'s Stop names neither', () => {
    const by = { sessionId: 's1', by: { sessionId: 'p1', title: 'Release' }, reason: 'the theme changed' };
    expect(checkRequestFrom({ op: 'session.stop', args: by }, true)).toMatchObject({ ok: true, value: { args: by } });
    expect(checkRequestFrom({ op: 'session.stop', args: by }, false)).toEqual({ ok: false, reason: BETWEEN_SESSIONS_FROM_PHONE });
    expect(checkRequestFrom({ op: 'session.stop', args: { sessionId: 's1' } }, false)).toMatchObject({ ok: true });
    expect(checkRequestFrom({ op: 'session.stop', args: { sessionId: 's1', by: by.by } }, true)).toMatchObject({ ok: false });
    expect(checkRequestFrom({ op: 'session.stop', args: { ...by, reason: 'x'.repeat(STOP_REASON_MAX + 1) } }, true)).toMatchObject({ ok: false });
    expect(checkRequestFrom({ op: 'session.stop', args: { ...by, by: { sessionId: 'p1', title: 'R', extra: 1 } } }, true)).toMatchObject({ ok: false });
  });

  it('a restore or compact from another computer\'s session names who; a phone\'s Restore and Compact name nobody', () => {
    const by = { sessionId: 'p1', title: 'Release' };
    const restore = { sessionId: 's1', by, reason: 'one more fix' };
    expect(checkRequestFrom({ op: 'session.restoreBy', args: restore }, true)).toMatchObject({ ok: true, value: { args: restore } });
    expect(checkRequestFrom({ op: 'session.archive', args: { sessionId: 's1', archived: false } }, false)).toMatchObject({ ok: true });
    // A restore names who, and the user's own Restore (session.archive) names nobody.
    expect(checkRequestFrom({ op: 'session.restoreBy', args: { sessionId: 's1' } }, true)).toMatchObject({ ok: false });
    expect(checkRequestFrom({ op: 'session.archive', args: { sessionId: 's1', archived: false, by } }, true)).toMatchObject({ ok: false });
    expect(checkRequestFrom({ op: 'session.restoreBy', args: { ...restore, reason: 'x'.repeat(CONTROL_REASON_MAX + 1) } }, true)).toMatchObject({ ok: false });
    expect(checkRequestFrom({ op: 'session.compact', args: { sessionId: 's1', by } }, true)).toMatchObject({ ok: true });
    expect(checkRequestFrom({ op: 'session.compact', args: { sessionId: 's1', by } }, false)).toEqual({ ok: false, reason: BETWEEN_SESSIONS_FROM_PHONE });
  });

  it('session.commands takes the tool\'s actions only, and a command for stop and retry', () => {
    const base = { sessionId: 'c1', by: { sessionId: 'p1', title: 'Release' } };
    expect(checkRequestFrom({ op: 'session.commands', args: { ...base, action: 'list' } }, true)).toMatchObject({ ok: true });
    expect(checkRequestFrom({ op: 'session.commands', args: { ...base, action: 'stop_background' } }, true)).toMatchObject({ ok: true });
    expect(checkRequestFrom({ op: 'session.commands', args: { ...base, action: 'kill' } }, true)).toMatchObject({ ok: false, reason: expect.stringMatching(/^Unknown action "kill"/) });
    expect(checkRequestFrom({ op: 'session.commands', args: { ...base, action: 'retry' } }, true)).toMatchObject({ ok: false, reason: expect.stringMatching(/^Name the command to retry/) });
    expect(checkRequestFrom({ op: 'session.commands', args: { sessionId: 'c1', action: 'list' } }, true)).toMatchObject({ ok: false });
  });
});

describe('session.start: a new session from a blank page (A8, Matt 2026-11-24)', () => {
  it('is no longer refused as a desk-only thing', () => {
    expect(NEVER_REMOTE['session.start']).toBeUndefined();
  });

  it('takes a project, a preset or an agent, Manual or Auto, and the message with its photos', () => {
    expect(checkRequest({ op: 'session.start', args: { projectId: 'p1', folderId: 'f1', presetId: 'fast', mode: 'auto', text: 'go' } })).toEqual({ ok: true, value: { op: 'session.start', args: { projectId: 'p1', folderId: 'f1', presetId: 'fast', mode: 'auto', text: 'go' } } });
    expect(checkRequest({ op: 'session.start', args: { agent: 'opencode', model: 'anthropic/claude-x', text: 'go' } })).toMatchObject({ ok: true, value: { args: { agent: 'opencode', model: 'anthropic/claude-x' } } });
    expect(checkRequestFrom({ op: 'session.start', args: { agent: 'claude', model: '', modelPicked: true, text: 'go' } }, false)).toMatchObject({ ok: true, value: { args: { model: '', modelPicked: true } } });
    const whole = { agent: 'claude', model: '', modelPicked: true, effort: '', fast: false, text: 'go' };
    expect(checkRequest({ op: 'session.start', args: whole })).toMatchObject({ ok: true, value: { args: whole } });
    expect(checkRequest({ op: 'session.start', args: { presetId: 'fast', effort: 'high', text: 'go' } })).toMatchObject({ ok: false, reason: expect.stringContaining('go with model') });
    expect(checkRequest({ op: 'session.start', args: { agent: 'claude', model: '', text: 'go' } })).toMatchObject({ ok: true, value: { args: { model: '' } } });
    expect(checkRequest({ op: 'session.start', args: { agent: 'codex', text: '', draftId: 'd1', attachments: ['a1'] } })).toMatchObject({ ok: true, value: { args: { agent: 'codex', text: '', draftId: 'd1', attachments: ['a1'] } } });
  });

  it.each([
    [{ text: 'go', mode: 'bypass' }, BYPASS_FROM_ELSEWHERE],
    [{ text: 'go', presetId: 'p', agent: 'claude' }, 'Give a preset or an agent, not both.'],
    [{ text: 'go', presetId: 'p', model: 'm' }, 'Give a preset or an agent, not both.'],
    [{ text: 'go', model: 'm' }, 'Say which agent the model is for.'],
    [{ text: 'go', agent: 'claude', modelPicked: true }, 'modelPicked goes with model: it says the user picked that one.'],
    [{ text: 'go', agent: 'claude', model: '', modelPicked: 'yes' }, 'modelPicked must be true or false.'],
    [{ text: 'go', agent: 'claude', model: 7 }, 'model must be a model id of at most 300 characters.'],
    [{ text: 'go', agent: 'gpt' }, 'agent must be one of: claude, codex, opencode.'],
    [{ text: 'go', mode: 'plan' }, 'mode must be one of: ask, auto.'],
    [{ text: ' ' }, 'text must be non-empty text of at most 20000 characters.'],
    [{ text: 'go', permission: 'auto' }, 'session.start takes no permission.'],
  ])('refuses %j with the reason', (args, reason) => {
    expect(checkRequest({ op: 'session.start', args })).toEqual({ ok: false, reason });
  });

  it.each(Object.keys(NEVER_REMOTE))('refuses %s with its own reason', (op) => {
    expect(checkRequestFrom({ op, args: {} }, false)).toEqual({ ok: false, reason: NEVER_REMOTE[op] });
    expect(checkRequest({ op: `${op}.anything`, args: {} })).toEqual({ ok: false, reason: NEVER_REMOTE[op] });
  });

  it.each(['session.delete', 'session.fork', 'projects.add', 'state.write', '__proto__', 'constructor', 'toString'])('refuses %s to a phone, which may not ask it', (op) => {
    const checked = checkRequestFrom({ op, args: {} }, false);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.reason).toMatch(/not something Kestrel Connect does/);
  });

  it('marks the approved operations desk-only', () => {
    expect(CONNECT_OP_NAMES.filter(deskOnly).sort()).toEqual([...DESK_ONLY].sort());
  });

  it.each(DESK_ONLY)('refuses %s to a phone, even with good arguments, as a phone was refused before', (op) => {
    expect(checkRequestFrom({ op, args: GOOD[op] }, false)).toEqual({ ok: false, reason: phoneRefusal(op as never) });
    expect(checkRequestFrom({ op, args: GOOD[op] }, true)).toMatchObject({ ok: true });
  });

  it('says what a phone was told before for each desk-only operation', () => {
    expect(phoneRefusal('setup.values')).toBe(NEVER_REMOTE.setup);
    expect(phoneRefusal('session.rename')).toBe(NEVER_REMOTE['session.rename']);
    expect(phoneRefusal('session.file')).toBe(NEVER_REMOTE.files);
    expect(phoneRefusal('session.details')).toMatch(/not something Kestrel Connect does/);
    expect(phoneRefusal('node.update')).toBe(NEVER_REMOTE['node.update']);
    expect(phoneRefusal('node.settings.set')).toBe(NEVER_REMOTE['node.settings']);
    expect(phoneRefusal('node.restart')).toBe(NEVER_REMOTE['node.restart']);
    expect(phoneRefusal('computer.settings.set')).toBe(NEVER_REMOTE['computer.settings']);
    expect(phoneRefusal('computer.worktrees.remove')).toBe(NEVER_REMOTE['computer.worktrees']);
  });

  it.each([
    ['session.details', { sessionId: 's1', section: 'secrets' }, /section must be one of/],
    ['session.file', { sessionId: 's1', path: 'a\u0000b' }, /path must be a path/],
    ['session.attachFile', { draftId: 'd1', name: 'a.txt', mediaType: 'text plain', data: 'aGk=' }, /mediaType/],
    ['pr.merge', { sessionId: 's1', number: 1, sha: 'nope', base: 'main', method: 'merge' }, /sha must be/],
    ['pr.mergePreview', { sessionId: 's1', number: 0 }, /number must be/],
    ['session.role', { sessionId: 's1', role: 'review' }, /role must be one of/],
    ['node.settings.set', { key: 'sandboxAllow', value: true }, /not a setting another computer may change/],
    ['project.change', { projectId: 'p1', change: 'rename', value: null }, /change must be one of/],
    ['node.settings.set', { key: 'mode', value: 'bypass' }, /never Bypass/],
    ['node.settings.set', { key: 'push', value: 'yes', extra: 1 }, /takes no extra/],
    ['computer.settings.set', { key: 'colour', value: true }, /not a setting another computer may change/],
    ['computer.settings.set', { key: 'sandboxAllow', value: true }, /An always-allowed change is/],
    ['computer.settings.set', { key: 'mode', value: 'bypass' }, /never Bypass/],
    ['computer.worktrees.remove', { sessionIds: [] }, /sessionIds/],
    ['mcp.save', { name: null, server: { name: 'x', kind: 'stdio', command: 'x', env: [{ key: 'TOKEN', value: 'typed-secret' }] } }, /never sent to another computer/],
    ['mcp.save', { name: null, server: { name: 'x', kind: 'http', url: 'https://x.test', headers: [{ key: 'Authorization', secret: true, value: 'Bearer typed' }] } }, /never sent to another computer/],
    ['mcp.save', { name: '../x', server: {} }, /MCP server's name/],
    ['mcp.save', { name: null, server: { name: 'x', kind: 'stdio', command: 'x', env: [{ key: 'K', secret: true, vaultId: 'v-1', value: 'typed' }] } }, /no value beside it/],
    ['mcp.save', { name: null, server: { name: 'x', kind: 'http', url: 'https://x.test', headers: [{ key: 'Authorization', secret: true, value: 'Bearer pasted {{vault.API}}' }] } }, /one reference/],
    ['mcp.remove', { name: 'a b' }, /MCP server's name/],
    ['mcp.status', { servers: [{ id: '../x', key: 'a'.repeat(32) }] }, /by id/],
    ['mcp.status', { servers: [{ id: '0my1qoruc-6b0f', key: 'a'.repeat(32), projects: 'Shop' }] }, /by id/],
    ['mcp.value.share', { id: '0my1qoruc-6b0f', key: 'a'.repeat(32), name: 'TOKEN', as: 'x'.repeat(101) }, /at most 100/],
    ['mcp.value.share', { id: '0my1qoruc-6b0f', key: 'a'.repeat(32), name: 'TOKEN', as: 'x', value: 'typed' }, /value/],
    ['mcp.bring', { key: 'k', seen: 'made-up' }, /by its entry and the word/],
    ['mcp.bring', { key: 'k', covers: [] }, /by its entry and the word/],
    ['mcp.cover', { id: '0my1qoruc-6b0f', copies: [{ key: 'k', seen: '11111111-1111-4111-8111-111111111111' }] }, /as it was shown/],
    ['mcp.cover', { id: '0my1qoruc-6b0f', pin: 'a1'.repeat(16), copies: [] }, /at most 40 copies/],
    ['mcp.cover', { id: '0my1qoruc-6b0f', pin: 'a1'.repeat(16), copies: [{ key: 'k', seen: '11111111-1111-4111-8111-111111111111' }], run: 'yes' }, /run must be true/],
    ['mcp.setup', { id: 'tool:node; rm' }, /MCP server's id/],
    ['mcp.values', { id: '0my1qoruc-6b0f', key: 'other' }, /by its id and definition/],
    ['mcp.value.set', { id: '../x', key: 'a'.repeat(32), name: 'TOKEN', value: 'x' }, /by its id and definition/],
    ['mcp.value.set', { id: '0my1qoruc-6b0f', key: 'a'.repeat(32), name: 'TOKEN', value: '' }, /1 to 8000 characters/],
    ['mcp.value.set', { id: '0my1qoruc-6b0f', key: 'a'.repeat(32), name: 'TOKEN', value: 'x'.repeat(8001) }, /1 to 8000 characters/],
  ])('%s refuses %j', (op, args, reason) => {
    const checked = checkRequest({ op, args });
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.reason).toMatch(reason);
  });

  it.each([
    [{ requestId: 'r1', line: 'agent:claude', names: ['A'] }, /line must name an MCP server's or a settings file's line/],
    [{ requestId: 'r1', line: 'mcp:x', names: [] }, /names must list 1 to 32/],
    [{ requestId: 'r1', line: 'mcp:x', names: ['A', 'A'] }, /names must list 1 to 32 different/],
    [{ requestId: 'r1', line: 'mcp:x', names: ['not a name'] }, /names must list/],
    [{ requestId: 'r1', line: 'mcp:x', names: Array.from({ length: 33 }, (_, i) => `N${i}`) }, /names must list 1 to 32/],
    [{ requestId: '../r', line: 'mcp:x', names: ['A'] }, /requestId must be an id/],
  ])('setup.values refuses %j', (args, reason) => {
    const checked = checkRequest({ op: 'setup.values', args });
    expect(checked.ok).toBe(false);
    expect(checked.ok ? '' : checked.reason).toMatch(reason);
  });

  it('refuses a body that is no request', () => {
    expect(checkRequest(null).ok).toBe(false);
    expect(checkRequest({ op: 'state.read', args: [] })).toEqual({ ok: false, reason: 'args must be an object.' });
  });
});

it('validates the arguments to the desk-only job operations', () => {
  expect(checkRequest({ op: 'job.preflight', args: { jobId: 'build' } })).toMatchObject({ ok: true });
  expect(checkRequest({ op: 'job.run', args: { jobId: 'build' } })).toMatchObject({ ok: false });
  expect(checkRequest({ op: 'job.run', args: { jobId: 'build', runId: 'test-1' } })).toMatchObject({ ok: true });
});

it('a Factory Card answer carries its form answers apart from its note, each within its own bound', () => {
  const answers = { why: `${'a'.repeat(999)}\n${'b'.repeat(1000)}`, watch: `${'c'.repeat(999)}\n${'d'.repeat(1000)}` };
  expect(checkRequest({ op: 'suggestion.answer', args: { sessionId: 's1', suggestionId: 'g1', button: 'to:execute', revision: 'sha256:x', text: 'Looks right.', answers } })).toMatchObject({ ok: true, value: { args: { answers, text: 'Looks right.' } } });
});


describe('reviews.start: a request in the list, or a link a session elsewhere was asked to review', () => {
  it('takes a key or a pull request link, with the auto switch', () => {
    expect(checkRequest({ op: 'reviews.start', args: { key: 'github.com/acme/shop#1' } })).toMatchObject({ ok: true });
    expect(checkRequest({ op: 'reviews.start', args: { pullRequest: 'https://github.com/acme/shop/pull/1', autoPermissions: true } })).toEqual({ ok: true, value: { op: 'reviews.start', args: { pullRequest: 'https://github.com/acme/shop/pull/1', autoPermissions: true } } });
  });

  it('refuses neither and both, saying to name one', () => {
    for (const args of [{}, { key: 'github.com/acme/shop#1', pullRequest: 'https://github.com/acme/shop/pull/1' }]) {
      expect(checkRequest({ op: 'reviews.start', args })).toEqual({ ok: false, reason: 'Name the review: its key, or the pull request\'s link (one of the two).' });
    }
  });
});
