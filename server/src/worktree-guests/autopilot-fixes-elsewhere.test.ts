// Autopilot and the review of a pull request: a fix the author gives to another session, and when the reviewer looks.
import { describe, expect, it, vi } from 'vitest';
import { shownReviewEnd } from '@kestrel/agent-contract/reviews';
import { until } from '../test-agent.ts';
import { headCommit } from '../git.ts';
import { makeRepo } from '../test-repo.ts';
import { ready } from '@kestrel/agent-contract/core';
import { guestSessions, failing, withAutopilot, oneFinding, quiet } from './guests-test-support.ts';

guestSessions();

describe('a pull request the agent opened itself', () => {
  describe('with Autopilot', () => {
    // Seen at work: the fix belonged in another project. The author is told to give it to a session there; the reviewer
    // waits for that session, then weighs the author's report instead of the same card coming back.
    it('waits for a session in another project that the author gave the fix to, then has the reviewer weigh its report', async () => {
      const { runtime, workspace, claude, codex, session, card, store, notices } = await withAutopilot();
      await runtime.registerProject(makeRepo(), 'site');
      await workspace.reviewRounds.set(1);
      const headSha = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One finding.', findings: [{ brief: 'Improve the error message.', priority: 'medium', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed upstream.', earlier: [{ id: 'f1', status: 'withdrawn', note: 'The message now comes from site, where it was fixed.' }] });
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let given = false;
      claude.script = async (turn) => {
        if (turn.text.includes('Please fix')) {
          expect(turn.text).toContain('give it to the session that owns that work');
          await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Fix the upstream wording', title: 'Upstream wording' }] });
        } else if (!given && turn.text.includes('Fix the upstream wording')) {
          given = true;
          await gate;
          turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
        } else turn.emit({ type: 'message', id: 'told', text: 'The fix was made in site by "Upstream wording", in abc1234.', delta: '', done: true });
      };
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1']);
      await until(() => notices(session.id).some((n) => n.includes('has finished the fix it was given')), 'the reviewer to wait for the other session');
      expect(codex.turns).toHaveLength(1);
      release();
      await quiet(() => runtime.delegation.reviewOf(session.id)?.round === 2 && runtime.delegation.reviewOf(session.id)?.status === 'done', 'the reviewer to weigh the report');
      expect(codex.turns).toHaveLength(2);
      expect(codex.turns[1]!.text).toContain('The fix was made in site');
      expect(codex.turns[1]!.text).toContain('made no new commit here');
      expect(runtime.delegation.reviewOf(session.id)?.verdict).toBe('clean');
      expect(end()).toBeNull();
    });

    it('has the reviewer check a fix made in another project when the author says another fix cannot be made', async () => {
      const { runtime, workspace, claude, codex, session, card, store } = await withAutopilot();
      await runtime.registerProject(makeRepo(), 'site');
      await workspace.reviewRounds.set(1);
      const headSha = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two findings.', findings: [
          { brief: 'Improve the error message.', priority: 'medium', blocking: true },
          { brief: 'Fix the upstream wording.', priority: 'low', blocking: false },
        ] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One fixed elsewhere.', earlier: [
          { id: 'f1', status: 'open', note: 'Nobody the author can reach owns the message.' },
          { id: 'f2', status: 'withdrawn', note: 'Fixed in site, where the wording comes from.' },
        ] });
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      let given = false;
      claude.script = async (turn) => {
        if (turn.text.includes('Please fix')) await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Fix the upstream wording there', title: 'Upstream wording' }] });
        else if (!given && turn.text.includes('Fix the upstream wording there')) {
          given = true;
          turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
        } else turn.emit({ type: 'message', id: 'told', text: 'Finding 2 was fixed in site by "Upstream wording", in abc1234. Finding 1 has no owner.\nFIX UNAVAILABLE', delta: '', done: true });
      };
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1', 'f2']);
      await quiet(() => end()?.end.problem !== undefined, 'the checked answer');
      // No commit here, and one fix declared unavailable: the reviewer still weighs the fix made elsewhere.
      expect(codex.turns).toHaveLength(2);
      expect(codex.turns[1]!.text).toContain('made no new commit here');
      expect(end()!.end.problem).toBe('The author said it cannot fix Finding 1. Its last message says why.');
      const round = runtime.overlay(session.id)!.messages.find((m) => m.id === end()!.end.card)!.roundFindings!;
      expect(round.findings.map((f) => f.id)).toEqual(['f1']);
    });

    // The session given the fix is done before its report has reached the author: the author's turn ending in between
    // is not its answer (the reviewer would look before the author had read the report).
    it.each(['delegate', 'ask'] as const)('keeps waiting while the report of a fix given by %s is still on its way to the author', async (how) => {
      const w = await oneFinding();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let other = '';
      w.claude.script = async (turn) => {
        if (turn.text === 'Idle') return;
        if (turn.text.includes('Please fix')) {
          if (how === 'delegate') await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Fix the upstream wording', title: 'Upstream wording' }] });
          else await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
          await gate;
        } else if (turn.text.includes('Fix the upstream wording') && !turn.text.includes('finished')) turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
        else turn.emit({ type: 'message', id: 'told', text: 'The fix was made in abc1234 by the other session.', delta: '', done: true });
      };
      if (how === 'ask') {
        other = (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Idle', permission: 'auto' })).id;
        await w.runtime.idle(other);
      }
      // The report is held in transit until the author's turn has ended and been looked at.
      const deliver = w.runtime.delegation.deliver.bind(w.runtime.delegation);
      let held = false;
      vi.spyOn(w.runtime.delegation, 'deliver').mockImplementation(async (...args) => {
        if (args[0] === w.session.id && !held) {
          held = true;
          release();
          await until(w.waits, 'the author to end its turn while the report is on its way');
          expect(w.codex.turns).toHaveLength(1);
        }
        return deliver(...args);
      });
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await w.over();
      expect(held).toBe(true);
      expect(w.codex.turns).toHaveLength(2);
      // The reviewer was given the answer the author wrote after reading the report.
      expect(w.codex.turns[1]!.text).toContain('The fix was made in abc1234 by the other session.');
    });

    // The author already had a request running in that session when it queued the fix there. That request's report is
    // not the fix's: the reviewer waits for the turn that does the fix.
    it('keeps waiting when an earlier request of the author\'s to the same session reports while the fix is still queued', async () => {
      const gates: Record<string, () => void> = {};
      const gate = (name: string) => new Promise<void>((resolve) => { gates[name] = resolve; });
      let other = '';
      const w = await oneFinding(async (w0) => {
        w0.claude.midTurn = 'absent';
        w0.claude.script = async (turn) => {
          if (turn.text === 'Idle') return;
          if (turn.text === 'Ask first') await turn.options.tools.askSession({ session: other, message: 'Earlier request' });
          else if (turn.text.includes('Earlier request') && !turn.text.includes('Earlier done')) {
            await gate('earlier');
            turn.emit({ type: 'message', id: 'earlier', text: 'Earlier done.', delta: '', done: true });
          } else if (turn.text.includes('Please fix')) await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
          else if (turn.text.includes('Fix the upstream wording') && !turn.text.includes('Fixed in abc1234')) {
            await gate('fix');
            turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
          } else turn.emit({ type: 'message', id: `told-${turn.n}`, text: turn.text.includes('Fixed in abc1234') ? 'The fix was made in abc1234 by the other session.' : 'Noted the earlier work.', delta: '', done: true });
        };
        other = (await w0.runtime.start({ agent: 'claude', projectId: w0.project.id, prompt: 'Idle', permission: 'auto' })).id;
        await w0.runtime.idle(other);
        await w0.runtime.reply(w0.session.id, 'Ask first');
        await until(() => !!gates.earlier, 'the earlier request to be running there');
        await w0.runtime.idle(w0.session.id);
      });
      const review = () => w.runtime.delegation.reviewOf(w.session.id);
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await until(w.waits, 'the reviewer to wait while the fix is queued');
      // The earlier request finishes and reports to the author as its asker; the fix only starts now.
      gates.earlier!();
      await until(() => !!gates.fix && w.claude.turns.some((t) => t.text.includes('Earlier done')), 'the earlier report to reach the author and the fix to start');
      await until(() => !!w.runtime.overlay(w.session.id)?.messages.some((m) => m.text === 'Noted the earlier work.'), 'the author to answer the earlier report');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(w.codex.turns).toHaveLength(1);
      expect(review()?.status).toBe('answering');
      gates.fix!();
      await until(() => review()?.round === 2 && review()?.status === 'done', 'the reviewer to look again once the fix reported');
      expect(w.codex.turns).toHaveLength(2);
      expect(w.codex.turns[1]!.text).toContain('The fix was made in abc1234 by the other session.');
    });

    // Two fixes asked of the same session, done there in separate turns: the first one's report settles the first only.
    it('keeps waiting until both of two fixes asked of the same session have reported', async () => {
      const w = await oneFinding();
      const gates: Record<string, () => void> = {};
      const gate = (name: string) => new Promise<void>((resolve) => { gates[name] = resolve; });
      let other = '';
      w.claude.midTurn = 'absent';
      w.claude.script = async (turn) => {
        if (turn.text === 'Idle') return;
        if (turn.text.includes('Please fix')) {
          await turn.options.tools.askSession({ session: other, message: 'Fix the wording' });
          await turn.options.tools.askSession({ session: other, message: 'Fix the test' });
        } else if (turn.text.includes('Fix the wording') && !turn.text.includes('Wording fixed')) {
          await gate('wording');
          turn.emit({ type: 'message', id: 'wording', text: 'Wording fixed in abc1234.', delta: '', done: true });
        } else if (turn.text.includes('Fix the test') && !turn.text.includes('Test fixed')) {
          await gate('test');
          turn.emit({ type: 'message', id: 'test', text: 'Test fixed in def5678.', delta: '', done: true });
        } else turn.emit({ type: 'message', id: `told-${turn.n}`, text: turn.text.includes('Test fixed') ? 'Both fixes were made by the other session.' : 'The wording is fixed; the test is still to come.', delta: '', done: true });
      };
      other = (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Idle', permission: 'auto' })).id;
      await w.runtime.idle(other);
      const review = () => w.runtime.delegation.reviewOf(w.session.id);
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await until(() => !!gates.wording && w.waits(), 'the first fix to be running and the reviewer waiting');
      // The first fix reports; the second only starts now.
      gates.wording!();
      await until(() => !!gates.test, 'the second fix to start');
      await until(() => !!w.runtime.overlay(w.session.id)?.messages.some((m) => m.text === 'The wording is fixed; the test is still to come.'), 'the author to answer the first report');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(w.codex.turns).toHaveLength(1);
      expect(review()?.status).toBe('answering');
      gates.test!();
      await until(() => review()?.round === 2 && review()?.status === 'done', 'the reviewer to look again once both reported');
      expect(w.codex.turns).toHaveLength(2);
      expect(w.codex.turns[1]!.text).toContain('Both fixes were made by the other session.');
    });

    it('keeps waiting when the author\'s turn ends while it is being told the user removed the queued fix', async () => {
      const w = await oneFinding();
      const gates: (() => void)[] = [];
      const gate = () => new Promise<void>((resolve) => { gates.push(resolve); });
      let other = '';
      w.claude.script = async (turn) => {
        if (turn.text === 'Stay busy') await gate();
        else if (turn.text.includes('Please fix')) {
          await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
          await gate();
        } else turn.emit({ type: 'message', id: 'told', text: 'The fix was not made: the user removed it.', delta: '', done: true });
      };
      w.claude.midTurn = 'absent';
      other = (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Stay busy', permission: 'auto' })).id;
      await until(() => gates.length === 1, 'the other session to be busy');
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await until(() => gates.length === 2, 'the author to have asked, still on its turn');
      // The cancellation is paused on its way; the author's turn ends meanwhile.
      const deliver = w.runtime.delegation.deliver.bind(w.runtime.delegation);
      let paused = false;
      vi.spyOn(w.runtime.delegation, 'deliver').mockImplementation(async (...args) => {
        if (args[0] === w.session.id && !paused) {
          paused = true;
          gates[1]!();
          await until(w.waits, 'the author\'s turn to end and still wait');
          expect(w.codex.turns).toHaveLength(1);
          expect(w.runtime.delegation.reviewOf(w.session.id)?.status).toBe('answering');
        }
        return deliver(...args);
      });
      const queued = w.runtime.recordOf(other)!.queue.items.find((m) => m.from?.sessionId === w.session.id)!;
      await w.runtime.removeQueued(other, queued.id);
      await until(() => w.runtime.delegation.reviewOf(w.session.id)?.round === 2 && w.runtime.delegation.reviewOf(w.session.id)?.status === 'done', 'the reviewer to look again');
      expect(paused).toBe(true);
      // The reviewer got the answer the author wrote after hearing of the removal.
      expect(w.codex.turns[1]!.text).toContain('The fix was not made: the user removed it.');
      gates[0]!();
    });

    // The other order: the report starts the author's turn, and that turn ends while the delivery is still returning.
    // Nothing is owed by then, so that end is the answer; no later turn is needed to look again.
    it.each(['delegate', 'ask'] as const)('takes the author\'s answer when its turn on the report of a fix given by %s ends before the delivery returns', async (how) => {
      const w = await oneFinding();
      let other = '';
      w.claude.script = async (turn) => {
        if (turn.text === 'Idle') return;
        if (turn.text.includes('Please fix')) {
          if (how === 'delegate') await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Fix the upstream wording', title: 'Upstream wording' }] });
          else await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
        } else if (turn.text.includes('Fix the upstream wording') && !turn.text.includes('finished')) {
          // Not before the author's own turn has ended: the report then starts a turn of its own.
          await until(w.waits, 'the author to end its turn first');
          turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
        } else turn.emit({ type: 'message', id: 'told', text: 'The fix was made in abc1234 by the other session.', delta: '', done: true });
      };
      if (how === 'ask') {
        other = (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Idle', permission: 'auto' })).id;
        await w.runtime.idle(other);
      }
      const drain = w.runtime.delegation.drainInbox.bind(w.runtime.delegation);
      let ended = false;
      vi.spyOn(w.runtime.delegation, 'drainInbox').mockImplementation(async (...args) => {
        const result = await drain(...args);
        if (args[0] === w.session.id && !ended && w.claude.turns.some((t) => t.text.includes('finished') || t.text.includes('Fixed in abc1234'))) {
          // The turn the report started has ended before the delivery that started it returns.
          await until(async () => !!w.runtime.overlay(w.session.id)?.messages.some((m) => m.text === 'The fix was made in abc1234 by the other session.')
            && (await w.workspace.state()).sessions.find((s) => s.id === w.session.id)?.state !== 'running', 'the author to answer');
          // Time for that turn's end to be looked at, without waiting on anything this delivery itself holds up.
          await new Promise((resolve) => setTimeout(resolve, 50));
          ended = true;
        }
        return result;
      });
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await w.over();
      expect(ended).toBe(true);
      expect(w.codex.turns).toHaveLength(2);
      expect(w.codex.turns[1]!.text).toContain('The fix was made in abc1234 by the other session.');
    });

    it('stops waiting, and tells the author, when the user removes the queued fix from the other session', async () => {
      const w = await oneFinding();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let other = '';
      w.claude.script = async (turn) => {
        if (turn.text === 'Stay busy') await gate;
        else if (turn.text.includes('Please fix')) await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
        else turn.emit({ type: 'message', id: 'told', text: 'The fix was not made: the user removed it.', delta: '', done: true });
      };
      w.claude.midTurn = 'absent';
      other = (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Stay busy', permission: 'auto' })).id;
      await until(() => w.claude.turns.some((t) => t.text === 'Stay busy'), 'the other session to be busy');
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await until(w.waits, 'the reviewer to wait while the work is queued');
      const queued = w.runtime.recordOf(other)!.queue.items.find((m) => m.from?.sessionId === w.session.id)!;
      await w.runtime.removeQueued(other, queued.id);
      // The other session is still on its own turn, so nothing here goes quiet: wait on the review itself.
      await until(() => w.runtime.delegation.reviewOf(w.session.id)?.round === 2 && w.runtime.delegation.reviewOf(w.session.id)?.status === 'done', 'the reviewer to look again');
      expect(w.claude.turns.some((t) => t.text.includes(`The user removed the work you asked`) && t.text.includes(other))).toBe(true);
      expect(w.codex.turns[1]!.text).toContain('The fix was not made: the user removed it.');
      release();
    });

    it('waits for a busy session the author asked for the fix until it has done that work, not the turn it was on', async () => {
      const { runtime, workspace, claude, codex, session, card, store, project, notices } = await withAutopilot();
      await workspace.reviewRounds.set(1);
      const headSha = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One finding.', findings: [{ brief: 'Improve the error message.', priority: 'medium', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed upstream.', earlier: [{ id: 'f1', status: 'withdrawn', note: 'The message was fixed where it comes from.' }] });
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      const gates: (() => void)[] = [];
      const gate = () => new Promise<void>((resolve) => { gates.push(resolve); });
      let other = '';
      claude.script = async (turn) => {
        if (turn.text === 'Stay busy') await gate();
        else if (turn.text.includes('Please fix')) await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
        else if (turn.text.includes('Fix the upstream wording') && !turn.text.includes('finished')) {
          await gate();
          turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
        } else turn.emit({ type: 'message', id: 'told', text: 'The fix was made by the other session, in abc1234.', delta: '', done: true });
      };
      other = (await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Stay busy', permission: 'auto' })).id;
      await until(() => gates.length === 1, 'the other session to be busy');
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1']);
      await until(() => notices(session.id).some((n) => n.includes('has finished the fix it was given')), 'the reviewer to wait while the work is queued');
      // The turn it was on ends: that is not the fix. The asked work starts, and the reviewer still waits.
      gates[0]!();
      await until(() => gates.length === 2, 'the asked work to start');
      expect(codex.turns).toHaveLength(1);
      expect(runtime.delegation.reviewOf(session.id)?.status).toBe('answering');
      gates[1]!();
      await quiet(() => runtime.delegation.reviewOf(session.id)?.round === 2 && runtime.delegation.reviewOf(session.id)?.status === 'done', 'the reviewer to weigh the report');
      expect(codex.turns).toHaveLength(2);
      expect(end()).toBeNull();
    });
  });
});
