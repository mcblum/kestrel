// The asks of one OpenCode session: a confined child's command reaching outside its folder is one card, even when
// OpenCode asks about it twice (outside, then the command), and the switch lets it through.
import { describe, expect, it } from 'vitest';
import type { AgentEvent, StartOptions } from '@kestrel/agent-contract';
import { AskDesk } from '@kestrel/provider-opencode/adapter/asks';
import type { OpencodeClient } from '@kestrel/provider-opencode/adapter/client';
import type { OpencodeMapper } from '@kestrel/provider-opencode/adapter/map';

const DIR = '/var/kcheck/work';
const LINE = "echo x > '/var/kcheck/outside/o.txt'";

function desk(extra: Partial<StartOptions> = {}) {
  const replies: { requestID: string; reply: string }[] = [];
  const events: AgentEvent[] = [];
  const client = { permission: { reply: async (body: { requestID: string; reply: string }) => (replies.push(body), { data: true }) } } as unknown as OpencodeClient;
  const mapper = { root: DIR, calls: new Map([['call_1', { tool: 'bash', input: { command: LINE }, sessionID: 'ses_1' }]]), refuse: () => [] } as unknown as OpencodeMapper;
  const opts = { directory: DIR, permission: 'auto', confineShell: true, instruction: '', tools: {}, ...extra } as unknown as StartOptions;
  const d = new AskDesk({ client: () => client, opts: () => opts, mapper: () => mapper, emit: (e) => events.push(e), log: () => undefined });
  const asked = (id: string, permission: string, patterns: string[]) => d.onPermission({ id, sessionID: 'ses_1', permission, patterns, metadata: {}, tool: { messageID: 'm', callID: 'call_1' } });
  const cards = () => events.flatMap((e) => (e.type === 'needs-input' ? [e.request] : []));
  const settle = () => new Promise((ok) => setTimeout(ok, 0));
  return { d, replies, cards, asked, settle };
}

describe('AskDesk, a confined child in Auto', () => {
  it("OpenCode 2's command ask (no outside ask) is a card, and Deny refuses it", async () => {
    const t = desk();
    await t.asked('per_1', 'bash', [LINE]);
    expect(t.cards()).toHaveLength(1);
    t.d.answer(t.cards()[0]!.id, { optionId: 'deny' });
    await t.settle();
    expect(t.replies).toEqual([{ requestID: 'per_1', reply: 'reject', message: 'The user declined this.' }]);
  });

  it("OpenCode 1's outside ask, then its command ask for the same call: one card, and Allow lets both through", async () => {
    const t = desk();
    await t.asked('per_1', 'external_directory', ['/var/kcheck/outside/*']);
    expect(t.cards()).toHaveLength(1);
    t.d.answer(t.cards()[0]!.id, { optionId: 'allow' });
    await t.settle();
    await t.asked('per_2', 'bash', [LINE]);
    expect(t.cards()).toHaveLength(1);
    expect(t.replies).toEqual([{ requestID: 'per_1', reply: 'once' }, { requestID: 'per_2', reply: 'once' }]);
  });

  it('the other order: the command ask first, then the outside ask, is one card too', async () => {
    const t = desk();
    await t.asked('per_1', 'bash', [LINE]);
    t.d.answer(t.cards()[0]!.id, { optionId: 'allow' });
    await t.settle();
    await t.asked('per_2', 'external_directory', ['/var/kcheck/outside/*']);
    expect(t.cards()).toHaveLength(1);
    expect(t.replies.map((r) => r.reply)).toEqual(['once', 'once']);
  });

  it('the switch (outsideInherit.allows) lets it run with no card, read at each ask', async () => {
    let on = true;
    const t = desk({ outsideInherit: { allows: () => on, offerable: () => false } } as Partial<StartOptions>);
    await t.asked('per_1', 'bash', [LINE]);
    expect(t.cards()).toHaveLength(0);
    on = false;
    await t.asked('per_2', 'bash', [LINE]);
    expect(t.cards()).toHaveLength(1);
  });
});
