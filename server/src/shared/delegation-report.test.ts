import { describe, expect, it } from 'vitest';
import { legacyReport, REPORT_BODY_PREFIX, REPORT_CUT, REPORT_MAX, reportCard } from '@kestrel/agent-contract/shared/delegation-report';
import { asElsewhereRecord, REPORT_TEXT_MAX } from '@kestrel/agent-contract/shared/delegate-elsewhere';
import { checkRequestFrom } from '@kestrel/agent-contract/shared/connect-ops';

const header = '[Kestrel] Your delegated session "Build" (child-1) in Repo finished.';
const title = 'Build';
const sessionId = 'child-1';
const notice = (text: string) => ({ text, author: 'agent' as const, notice: 'info' as const });

describe('delegation report cards', () => {
  it('recognizes a legacy delegate completion and keeps branch metadata outside the Markdown', () => {
    const branch = 'Its commits are on `build` at abc1234 on `origin`: fetch that branch and merge it to take them.';
    const text = header + REPORT_BODY_PREFIX + '**Done.**\n' + branch;
    expect(legacyReport(notice(text))).toEqual({
      report: { sessionId, title, markdown: '**Done.**' },
      metadata: header + '\n' + branch,
    });
    expect(legacyReport({ ...notice(text), notice: undefined })).toBeUndefined();
    expect(legacyReport({ ...notice(text), author: 'you' })).toBeUndefined();
    expect(legacyReport(notice(text + '\n[Kestrel] Another notice.'))).toBeUndefined();
  });

  it('marks the existing legacy report cutoff', () => {
    const markdown = 'x'.repeat(REPORT_MAX);
    expect(legacyReport(notice(header + REPORT_BODY_PREFIX + markdown + REPORT_CUT))).toEqual({
      report: { sessionId, title, markdown, truncated: true },
      metadata: header,
    });
  });

  it.each([false, true])('keeps a report span through the held outbox and protocol when the transport clips its body (workflow=%s)', workflow => {
    const preamble = header.padEnd(REPORT_TEXT_MAX - 40, 'x');
    const text = preamble + REPORT_BODY_PREFIX + 'y'.repeat(100);
    const reportBody = { title, start: preamble.length + REPORT_BODY_PREFIX.length, length: 100, ...(workflow ? { workflow: true } : {}) };
    const [held] = asElsewhereRecord({
      outbox: [{ id: 'report-1', fromId: sessionId, toId: 'parent', machine: { id: 'desk', name: 'Desk' }, as: 'parent', text, reportBody }],
    }).outbox;
    expect(held?.text).toHaveLength(REPORT_TEXT_MAX);
    expect(held?.reportBody).toEqual({ ...reportBody, truncated: true });
    const checked = checkRequestFrom({
      op: 'session.report',
      args: { reportId: held!.id, fromId: held!.fromId, toId: held!.toId, as: held!.as, text: held!.text, reportBody: held!.reportBody },
    }, true);
    expect(checked.ok).toBe(true);
    expect(reportCard(sessionId, held!.text, held!.reportBody!)).toEqual({
      report: { sessionId, title, markdown: text.slice(reportBody.start, REPORT_TEXT_MAX), truncated: true },
      metadata: preamble,
    });
  });
});
