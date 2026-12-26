// Which operation of the closed list each session route carries to the computer a session runs on, through the
// funnel, and how its answer comes back in the route's own shape (remote-actions.ts). The two-computer tests are in
// connect/link/remote-actions.test.ts; here the funnel is a stand-in that records what it was asked to perform.
import { describe, expect, it } from 'vitest';
import { NotAnswered } from '@kestrel/held';
import { Refused } from '@kestrel/agent-contract/core';
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import { DRAFT_SUMMARY_TIMEOUT_MS, failedRemoteAction, mapRoute, remoteActionRoute, type RemoteActionDeps } from './remote-actions.ts';
import { BYPASS_FROM_ELSEWHERE } from '@kestrel/agent-contract/connect';
import { notCarriedRefusal } from '@kestrel/agent-contract/computers';
import { placeElsewhere } from '../arrange-elsewhere.ts';
import { sessionField } from '../shared/account-arrangement.ts';

const MINI = { id: 'mini', name: 'Mac mini' };

function computer(answer: RemoteAnswer) {
  const asked: { op: string; args: Record<string, unknown> }[] = [];
  // The funnel's perform: its answer, its holder's refusal (Refused), or no answer (NotAnswered).
  const perform = (async (op: string, args: Record<string, unknown>) => {
    asked.push({ op, args });
    if (answer.ok) return answer.result;
    if (answer.reached) throw new Refused(answer.reason);
    throw new NotAnswered(answer.reason, answer.late === true);
  }) as RemoteActionDeps['perform'];
  const deps: RemoteActionDeps = { perform, drafts: null };
  const route = (path: string, body: Record<string, unknown> = {}, method = 'POST') => {
    const url = new URL(`http://kestrel/api/sessions/s1/${path}`);
    return remoteActionRoute(url.pathname.split('/').filter(Boolean), method, async () => body, 's1', MINI, deps, url);
  };
  return { asked, route };
}

describe('a session route as an operation of the list', () => {
  it('stops the specified remote review and requires a reviewer ID', async () => {
    const c = computer({ ok: true, result: {} });
    expect(await c.route('review/stop', { reviewerId: 'critic' })).toEqual({ status: 204 });
    expect((await c.route('review/stop'))?.status).toBe(400);
    expect(c.asked).toEqual([{ op: 'session.stopReview', args: { sessionId: 's1', reviewerId: 'critic' } }]);
  });

  it.each([
    ['review-autopilot', { on: true }, 'review.watch', { sessionId: 's1', on: true }],
    ['autopilot', { on: true, merge: true }, 'autopilot.set', { sessionId: 's1', on: true, merge: true }],
    ['autopilot', { on: true, watch: true }, 'autopilot.set', { sessionId: 's1', on: true, watch: true }],
    ['findings', { cardId: 'c1', findingId: 'f1', action: 'dismiss' }, 'findings.act', { sessionId: 's1', cardId: 'c1', findingId: 'f1', action: 'dismiss' }],
    ['findings', { cardId: 'c1', findingIds: ['f1', 'f3'], action: 'fix' }, 'findings.act', { sessionId: 's1', cardId: 'c1', findingIds: ['f1', 'f3'], action: 'fix' }],
    ['review-end', { cardId: 'c1', action: 'fix', findingIds: ['f1'] }, 'reviewEnd.act', { sessionId: 's1', cardId: 'c1', action: 'fix', findingIds: ['f1'] }],
    ['review-reply', { cardId: 'c1', verdict: 'approve' }, 'review.post', { sessionId: 's1', cardId: 'c1', verdict: 'approve' }],
    ['suggestions/g1/dismiss', {}, 'suggestion.dismiss', { sessionId: 's1', suggestionId: 'g1' }],
    ['suggestions/g1/undo', {}, 'suggestion.undo', { sessionId: 's1', suggestionId: 'g1' }],
    ['answer', { requestId: 'r1', cancelled: true }, 'session.answer', { sessionId: 's1', requestId: 'r1', cancelled: true }],
    ['answer', { requestId: 'r1', optionId: 'allow' }, 'session.answer', { sessionId: 's1', requestId: 'r1', optionId: 'allow' }],
    ['stop', {}, 'session.stop', { sessionId: 's1' }],
    ['compact', {}, 'session.compact', { sessionId: 's1' }],
    ['role', { role: 'build', brief: 'Wire it in.' }, 'session.role', { sessionId: 's1', role: 'build', brief: 'Wire it in.' }],
    ['review', { comment: true }, 'session.review', { sessionId: 's1', comment: true }],
    ['fork', { turn: 'm3' }, 'session.fork', { sessionId: 's1', turn: 'm3' }],
    ['asides', { at: 'm3', key: 'finding:c1:f1', subject: { name: 'Finding #1', summary: 'A thing.' }, agent: 'codex' }, 'session.aside', { sessionId: 's1', at: 'm3', key: 'finding:c1:f1', subject: { name: 'Finding #1', summary: 'A thing.' }, agent: 'codex' }],
    ['followup/t%3A3', {}, 'session.followup', { sessionId: 's1', turn: 't:3' }],
    ['queue/send', {}, 'queue.send', { sessionId: 's1' }],
    ['background-tasks/t1/stop', {}, 'background.stop', { sessionId: 's1', taskId: 't1' }],
    ['commands/c%3A1/retry', {}, 'command.retry', { sessionId: 's1', commandId: 'c:1' }],
    ['commands/c1/stop', {}, 'command.stop', { sessionId: 's1', commandId: 'c1' }],
    ['pr-workflow', { action: 'cancel', workflowId: 'w1' }, 'pr.cancelWorkflow', { sessionId: 's1', workflowId: 'w1' }],
    ['pr-workflow', { action: 'skipCheck', workflowId: 'w1', check: 'c1', commit: 'abc' }, 'pr.skipCheck', { sessionId: 's1', workflowId: 'w1', check: 'c1', commit: 'abc' }],
    ['pr-workflow', { action: 'resume', index: 2, number: 12, workflowId: 'w1' }, 'pr.resumeWorkflow', { sessionId: 's1', index: 2, number: 12, workflowId: 'w1' }],
    ['pr-workflow', { skip: true, number: 12, workflowId: 'w1' }, 'pr.skipWorkflow', { sessionId: 's1', skip: true, number: 12, workflowId: 'w1' }],
    ['pr-workflow', { skip: false, workflowId: 'w1' }, 'pr.skipWorkflow', { sessionId: 's1', skip: false, workflowId: 'w1' }],
    ['pr-workflow', { number: 12, workflow: { order: 'skip', ci: false, merge: false, pipeline: false, complete: true }, remember: { route: true }, workflowId: 'w1' }, 'pr.startWorkflow', { sessionId: 's1', number: 12, workflow: { order: 'skip', ci: false, merge: false, pipeline: false, complete: true }, remember: { route: true }, workflowId: 'w1' }],
    ['pr-prepare', { generated: true }, 'pr.prepare', { sessionId: 's1', generated: true }],
    ['pr-create', { title: 'Fix', body: '', base: 'main', draft: false, autopilot: 'merge' }, 'pr.create', { sessionId: 's1', title: 'Fix', body: '', base: 'main', draft: false, autopilot: 'merge' }],
    ['pr-merge-preview', { number: 12 }, 'pr.mergePreview', { sessionId: 's1', number: 12 }],
    ['pr-merge', { number: 12, sha: 'a'.repeat(40), base: 'main', method: 'squash' }, 'pr.merge', { sessionId: 's1', number: 12, sha: 'a'.repeat(40), base: 'main', method: 'squash' }],
  ])('POST %s asks %s', async (path, body, op, args) => {
    const c = computer({ ok: true, result: {} });
    await c.route(path, body);
    expect(c.asked).toEqual([{ op, args }]);
  });

  it.each([
    ['git', 'session.details', { sessionId: 's1', section: 'git' }],
    ['change-counts', 'session.details', { sessionId: 's1', section: 'change-counts' }],
    ['repository', 'session.details', { sessionId: 's1', section: 'repository' }],
    ['usage', 'session.details', { sessionId: 's1', section: 'usage' }],
    ['pull-requests?refresh=1', 'session.details', { sessionId: 's1', section: 'pull-requests', refresh: true }],
    ['context', 'session.context', { sessionId: 's1' }],
    ['files?path=src&folder=f1', 'session.files', { sessionId: 's1', path: 'src', folder: 'f1' }],
    ['file?path=src%2Fa.ts', 'session.file', { sessionId: 's1', path: 'src/a.ts' }],
    ['document?path=README.md', 'session.document', { sessionId: 's1', path: 'README.md' }],
    ['document-place?path=README.md', 'session.documentPlace', { sessionId: 's1', path: 'README.md' }],
    ['raw?path=shot.png', 'session.raw', { sessionId: 's1', path: 'shot.png' }],
    ['file-copy?path=data%2Fusage.csv', 'session.fileCopy', { sessionId: 's1', path: 'data/usage.csv' }],
    ['attachments/a1', 'attachment.read', { sessionId: 's1', attachmentId: 'a1' }],
    ['media/shot-1.png', 'media.read', { sessionId: 's1', name: 'shot-1.png' }],
    ['diff?path=src%2Fbig.json', 'session.diff', { sessionId: 's1', path: 'src/big.json' }],
    ['review', 'session.reviewOf', { sessionId: 's1' }],
    ['commands/c1/output', 'command.output', { sessionId: 's1', commandId: 'c1' }],
  ])('GET %s asks %s', async (path, op, args) => {
    const c = computer({ ok: true, result: { type: 'text/markdown', data: '' } });
    await c.route(path, {}, 'GET');
    expect(c.asked).toEqual([{ op, args }]);
  });

  it.each([
    ['', {}, 'DELETE', 'session.delete', { sessionId: 's1' }, {}],
    ['queue/q1', {}, 'DELETE', 'queue.remove', { sessionId: 's1', messageId: 'q1' }, {}],
  ])('%s %s asks %s', async (path, _none, method, op, args, body) => {
    const c = computer({ ok: true, result: {} });
    await c.route(path, body, method);
    expect(c.asked).toEqual([{ op, args }]);
  });

  it('a file comes back as its bytes, and one too large to bring over says where it is', async () => {
    expect(await computer({ ok: true, result: { type: 'text/markdown', data: Buffer.from('# Hi').toString('base64') } }).route('document?path=a.md', {}, 'GET')).toEqual({ status: 200, type: 'text/markdown', bytes: Buffer.from('# Hi') });
    expect(await computer({ ok: true, result: { type: 'application/pdf', tooLarge: 50_000_000 } }).route('document?path=a.pdf', {}, 'GET')).toEqual({ status: 413, body: { error: 'That file is too large to bring over from Mac mini. It is on Mac mini.' } });
  });

  it('a reply carries the model, effort, fast mode and mode; Bypass is refused before anything is asked', async () => {
    const c = computer({ ok: true, result: { outcome: 'sent' } });
    expect(await c.route('reply', { text: 'go on', model: 'm2', effort: 'high', fast: true, permission: 'auto' })).toEqual({ status: 200, body: { outcome: 'sent' } });
    expect(c.asked).toEqual([{ op: 'session.reply', args: { sessionId: 's1', text: 'go on', model: 'm2', effort: 'high', fast: true, permission: 'auto' } }]);
    const bypass = computer({ ok: true, result: {} });
    expect(await bypass.route('reply', { text: 'go on', permission: 'bypass' })).toEqual({ status: 400, body: { error: BYPASS_FROM_ELSEWHERE } });
    expect(bypass.asked).toEqual([]);
  });

  it('moves it to a project of that computer: the summary drafted there, waited for as a turn, then the move, by its id there', async () => {
    const asked: { op: string; args: Record<string, unknown>; opts?: unknown }[] = [];
    const perform = (async (op: string, args: Record<string, unknown>, opts?: unknown) => {
      asked.push({ op, args, opts });
      return op === 'session.draftSummary' ? { summary: 'Carry on with checkout.' } : { id: 'new-1' };
    }) as RemoteActionDeps['perform'];
    const deps: RemoteActionDeps = { perform, drafts: null, projectThere: async (id, machine) => (id === 'view-p' && machine === 'mini' ? { id: 'mini-p', name: 'Shop' } : null) };
    const route = (path: string, body: Record<string, unknown>) => remoteActionRoute(['api', 'sessions', 's1', path], 'POST', async () => body, 's1', MINI, deps);
    expect(await route('draft-summary', { projectId: 'view-p' })).toEqual({ status: 200, body: { summary: 'Carry on with checkout.' } });
    expect(await route('move-to-project', { projectId: 'view-p', summary: 'Carry on with checkout.' })).toEqual({ status: 201, body: { id: 'new-1' } });
    expect(asked).toEqual([
      { op: 'session.draftSummary', args: { sessionId: 's1', projectName: 'Shop' }, opts: { timeoutMs: DRAFT_SUMMARY_TIMEOUT_MS } },
      { op: 'session.moveToProject', args: { sessionId: 's1', projectId: 'mini-p', summary: 'Carry on with checkout.' }, opts: undefined },
    ]);
    expect(await route('move-to-project', { projectId: 'only-here', summary: 'x' })).toEqual({ status: 400, body: { error: 'projectId must be a project Mac mini has.' } });
    expect(asked).toHaveLength(2);
  });

  it('puts the moved session in the group chosen in the window, as the account arranges it, and never sends the group there', async () => {
    const asked: { op: string; args: Record<string, unknown> }[] = [];
    const perform = (async (op: string, args: Record<string, unknown>) => (asked.push({ op, args }), { id: 'new-1' })) as RemoteActionDeps['perform'];
    const set: Record<string, unknown>[] = [];
    const groups = [{ id: 'g-shop', name: 'Checkout', projectId: 'view-p' }, { id: 'g-other', name: 'Docs', projectId: 'view-q' }, { id: 'g-list', name: 'Inbox', projectId: null }];
    const workspace = { view: async () => ({ groups }), arrangement: { setElsewhere: async (fields: Record<string, unknown>) => void set.push(fields) } } as unknown as Parameters<typeof placeElsewhere>[0];
    const deps: RemoteActionDeps = { perform, drafts: null, placed: placeElsewhere(workspace), projectThere: async (id) => (id === 'view-p' ? { id: 'mini-p', name: 'Shop' } : null) };
    const route = (body: Record<string, unknown>) => remoteActionRoute(['api', 'sessions', 's1', 'move-to-project'], 'POST', async () => body, 's1', MINI, deps);

    expect(await route({ projectId: 'view-p', summary: 'Go', groupId: 'g-shop' })).toEqual({ status: 201, body: { id: 'new-1' } });
    expect(asked).toEqual([{ op: 'session.moveToProject', args: { sessionId: 's1', projectId: 'mini-p', summary: 'Go' } }]);
    expect(set).toEqual([{ [sessionField('new-1', 'group')]: 'g-shop' }]);

    // The Sessions list (null) is set too, so the rule there (its parent's group) does not decide it.
    expect((await route({ projectId: 'view-p', summary: 'Go', groupId: null })).status).toBe(201);
    expect(set.at(-1)).toEqual({ [sessionField('new-1', 'group')]: null });
    expect((await route({ projectId: 'view-p', summary: 'Go', groupId: 'g-list' })).status).toBe(201);

    // Refused before anything is asked: another project's group, a group no longer there.
    const before = asked.length;
    expect(await route({ projectId: 'view-p', summary: 'Go', groupId: 'g-other' })).toEqual({ status: 409, body: { error: '“Docs” is a group in another project than the one the session moves to.' } });
    expect(await route({ projectId: 'view-p', summary: 'Go', groupId: 'gone' })).toEqual({ status: 409, body: { error: 'That group is no longer in the sidebar. Choose another group, or none.' } });
    expect(asked).toHaveLength(before);
  });

  it('answers in the route’s own shape', async () => {
    expect(await computer({ ok: true, result: { answered: true } }).route('answer', { requestId: 'r1', optionId: 'a' })).toEqual({ status: 204 });
    expect(await computer({ ok: true, result: { review: { posted: true } } }).route('review-reply', { cardId: 'c1' })).toEqual({ status: 200, body: { posted: true } });
    expect(await computer({ ok: true, result: { autopilot: null } }).route('autopilot', { on: false })).toEqual({ status: 200, body: { autopilot: null } });
  });

  it('checks a request as the other computer will, before asking it', async () => {
    const c = computer({ ok: true, result: {} });
    expect(await c.route('autopilot', { on: 'yes' })).toEqual({ status: 400, body: { error: 'on must be true or false.' } });
    expect(await c.route('findings', { cardId: 'c1', findingId: 'f1', action: 'explode' })).toMatchObject({ status: 400 });
    expect(c.asked).toEqual([]);
  });

  it('a refusal there is the window’s here; not reaching it names it; no answer in time is unknown, never not done', async () => {
    expect(await computer({ ok: false, reached: true, reason: 'There is nothing to undo there.' }).route('suggestions/g1/undo')).toEqual({ status: 409, body: { error: 'There is nothing to undo there.' } });
    expect(await computer({ ok: false, reached: false, reason: 'Kestrel Connect is not connected.' }).route('stop')).toEqual({ status: 503, body: { error: 'Mac mini cannot be reached, so nothing was done there. Kestrel Connect is not connected. Try again when it is back.' } });
    const late = 'Mac mini did not answer in time; it may have done it.';
    expect(await computer({ ok: false, reached: false, late: true, reason: late }).route('stop')).toEqual({ status: 504, body: { error: late } });
  });



  it('a route with no operation is refused saying it is not carried yet, asking nothing', async () => {
    for (const [path, method] of [['open-file', 'POST'], ['reveal-file', 'POST'], ['move', 'POST'], ['stop', 'DELETE'], ['context', 'POST'], ['suggestions/g1/explode', 'POST'], ['media/a.png/x', 'GET']] as const) {
      const c = computer({ ok: true, result: {} });
      expect(await c.route(path, {}, method)).toEqual({ status: 409, body: { error: notCarriedRefusal('Mac mini') } });
      expect(c.asked).toEqual([]);
    }
  });
});

describe('how a failed remote action is worded (item 81: never an empty toast)', () => {
  it('keeps the other computer’s words, and says it refused when it gave none', () => {
    expect(failedRemoteAction({ ok: false, reached: true, reason: 'Starts are off.' }, 'Mac mini')).toEqual({ status: 409, body: { error: 'Starts are off.' } });
    for (const reason of ['', '   ', '\n']) {
      expect(failedRemoteAction({ ok: false, reached: true, reason }, 'Mac mini')).toEqual({ status: 409, body: { error: 'Mac mini refused that without saying why. Look at Kestrel there.' } });
    }
  });

  it('names a computer that could not be reached, with or without the link’s reason', () => {
    expect(failedRemoteAction({ ok: false, reached: false, reason: '' }, 'Mac mini')).toEqual({ status: 503, body: { error: 'Mac mini cannot be reached, so nothing was done there. Try again when it is back.' } });
    expect((failedRemoteAction({ ok: false, reached: false, reason: 'That computer did not answer.' }, 'Mac mini').body as { error: string }).error).toBe('Mac mini cannot be reached, so nothing was done there. That computer did not answer. Try again when it is back.');
  });
});

describe("a Factory Card's answer for a session on another computer", () => {
  it('carries the form answers apart from the note, as the route here takes them', () => {
    const answers = { why: 'Because.', watch: 'Disk usage.' };
    const mapped = mapRoute({ parts: ['api', 'sessions', 'remote-1', 'suggestions', 'g1', 'answer'], method: 'POST', body: { button: 'to:execute', revision: 'sha256:x', text: 'Looks right.', answers }, sessionId: 'remote-1' } as never);
    expect(mapped).toMatchObject({ op: 'suggestion.answer', args: { sessionId: 'remote-1', suggestionId: 'g1', button: 'to:execute', revision: 'sha256:x', text: 'Looks right.', answers } });
  });
});
