// A Design part on another computer of the account, between two real desks: how it is told to work, its pictures and card
// here, and what the user answers reaching the designer there.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { until } from '../test-agent.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import { NOBODY, type WhoDoesWhat } from '@kestrel/agent-contract';
import { suggestionsIn } from '@kestrel/agent-contract/core';
import { designerText, REDRAW_TEXT } from '@kestrel/factories';
import { KEY_LINE_LEFT_OUT, NOTHING_TYPED, USER_SAID_END, USER_SAID_HEADING } from '@kestrel/agent-contract/sessions';
import { acrossDesks, world, caller, childThere, quiet } from './across-test-support.ts';

acrossDesks();

describe('delegate naming another computer', () => {
  it('a Design part there is run by the agent of the account\'s book that fills Design, and records it as ranBy', async () => {
    const w = await world();
    const who: WhoDoesWhat = { ...NOBODY, presets: [{ id: 'drawing', name: 'Drawing', agent: 'claude', model: 'opus', effort: '', fast: false }], roles: { ...NOBODY.roles, design: 'drawing' } };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    await turnFactoriesOn(w.laptop.runtime);
    await turnFactoriesOn(w.mini.runtime);
    const { id: factory } = await w.mini.runtime.factories.create({ name: 'Shop', projects: ['example.test/acme/shop'] });
    const { id: agentId } = await w.mini.runtime.agentBook.create({ def: { name: 'Shop Design', role: 'design', scope: 'all', runner: { preset: 'Drawing' }, fallbacks: [], servers: [], done: '', run: null }, text: 'Draw first.' });
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean }[];
    expect(result).toMatchObject({ started: true });
    await quiet(async () => (await childThere(w.mini, result!.id))?.ranBy?.id === agentId, 'the Mac mini records the agent that ran the part');
    expect((await childThere(w.mini, result!.id))!.ranBy).toEqual({ id: agentId, version: 1, factory });
    expect(w.mini.fake.starts.at(-1)!.options.model).toBe('opus');
  });

  it('a Design part there is told how to do Design work, after where it starts and before its brief', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean }[];
    expect(result).toMatchObject({ started: true });
    await quiet(() => w.mini.fake.turns.length === 1, 'the design part starts on the Mac mini');
    const first = w.mini.fake.turns[0]!.text;
    expect(first).toMatch(/^\[Kestrel\] You start from /);
    expect(first.split(designerText()).length - 1).toBe(1);
    // The caller's first message was not typed by the user ('go', started by the test as Kestrel would): it says so.
    expect(first.endsWith(`\n\n${designerText()}\n\n${USER_SAID_HEADING}\n${NOTHING_TYPED}\n\nRedraw the checkout page.`)).toBe(true);
  });

  it('a large Design pass there (24 screenshots, past one message’s file limit) comes back with every picture on its card', async () => {
    const w = await world();
    const names = Array.from({ length: 12 }, (_, i) => [`screen-${i}-light.png`, `screen-${i}-dark.png`]).flat();
    w.mini.fake.script = async (turn) => {
      for (const name of names) {
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47, name.length]));
        await turn.options.tools.sendFile({ path: name });
      }
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const texts: string[] = [];
    w.laptop.fake.script = async (turn) => {
      texts.push(turn.text);
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw every screen.', title: 'All screens', role: 'design', machine: 'mac mini' }] });
    };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    await until(() => texts.some((t) => t.includes('Your delegated session')), 'the caller hears back');
    const card = suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).find((c) => c.kind === 'design')!;
    const shots = card.payload.shots as { name: string; kind: string; ref: string }[];
    expect(shots.map((x) => x.name)).toEqual(names);
    expect(shots.every((x) => x.kind === 'attachment' && w.laptop.runtime.attachments.file(session.id, x.ref) !== null)).toBe(true);
    expect(card.payload.shotsLeft).toBeUndefined();
  });

  it('a design card that could not be kept here leaves its report with the sender, which sends it again; the card is raised once', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
      await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const texts: string[] = [];
    w.laptop.fake.script = async (turn) => {
      texts.push(turn.text);
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout.', title: 'Checkout', role: 'design', machine: 'mac mini' }] });
    };
    const designs = w.laptop.runtime.designs;
    const real = designs.received.bind(designs);
    let diskFull = true;
    let refused = false;
    designs.received = async (...args) => {
      if (diskFull) {
        refused = true;
        throw new Error('the disk was full');
      }
      return real(...args);
    };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    await until(() => refused, 'a delivery attempt is refused');
    await until(async () => (await w.mini.workspace.elsewhere()).outbox.length === 1, 'the report is still held there');
    expect(texts.some((t) => t.includes('Your delegated session'))).toBe(false);
    diskFull = false;
    await w.mini.runtime.elsewhereReports.flush();
    await until(() => texts.some((t) => t.includes('Your delegated session')), 'the report arrives on the next try');
    expect(suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design')).toHaveLength(1);
    expect((await w.mini.workspace.elsewhere()).outbox).toHaveLength(0);
  });

  it('a design whose report could not be stored after its card was raised is told whole on the next try, pictures and all', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
      await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const desk = w.laptop.workspace;
    const update = desk.updateElsewhere.bind(desk);
    let refused = 0;
    const raised = vi.spyOn(w.laptop.runtime.designs, 'received');
    desk.updateElsewhere = async (change, session) => {
      if (refused === 0 && session) {
        refused += 1;
        throw new Error('disk full');
      }
      return update(change, session);
    };
    const session = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout.', title: 'Checkout', role: 'design', machine: 'mac mini' }] });
    });
    await until(() => refused > 0, 'the report is refused once');
    await w.mini.runtime.elsewhereReports.settled();
    await w.mini.runtime.elsewhereReports.flush();
    await w.laptop.settle();
    const told = w.laptop.fake.turns.filter((t) => t.text.includes('Your delegated session'));
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toContain('The user is being shown them on a card');
    // Its design was taken once: nothing is raised, or passed further up, a second time.
    expect(raised).toHaveBeenCalledTimes(1);
    expect(suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design')).toHaveLength(1);
  });

  it('a Design part there: its screenshots come back with its report, its card is raised here about it, and the caller looks at its copies', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      for (const name of ['checkout-light.png', 'checkout-dark.png']) {
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47, name.length]));
        await turn.options.tools.sendFile({ path: name });
      }
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const texts: string[] = [];
    let answer = '';
    w.laptop.fake.script = async (turn) => {
      texts.push(turn.text);
      if (turn.n === 1) answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    await until(() => texts.some((t) => t.includes('Your delegated session')), 'the caller hears back');
    const [started] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string }[];
    const cards = suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design');
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card).toMatchObject({ about: started!.id, state: 'open', payload: expect.objectContaining({ machine: 'Mac mini', starterId: session.id, designerId: started!.id }) });
    // The screenshots were carried here as pictures, into the caller's own attachments: the card shows them by reference.
    const shots = card.payload.shots as { name: string; kind: string; sessionId: string; ref: string }[];
    expect(shots.map((x) => [x.name, x.kind, x.sessionId])).toEqual([['checkout-light.png', 'attachment', session.id], ['checkout-dark.png', 'attachment', session.id]]);
    const light = w.laptop.runtime.attachments.file(session.id, shots[0]!.ref)!;
    expect(readFileSync(light.path)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 'checkout-light.png'.length]));
    // The caller is told to look at those copies, and where the card is.
    const report = texts.find((t) => t.includes('Your delegated session'))!;
    expect(report).toContain(`Look at what it drew before you go on: ${light.path}, `);
    expect(report).toContain(`The user is being shown them on a card in “${(await w.laptop.workspace.state()).sessions.find((x) => x.id === session.id)!.title}”.`);
    // The Mac mini raised none of its own.
    expect(suggestionsIn(w.mini.runtime.overlay(started!.id)?.messages ?? []).filter((c) => c.kind === 'design')).toHaveLength(0);
    // Its Build part waits for the user here.
    expect(await w.laptop.runtime.designs.refusal(session.id, 'build')).toContain('A design is waiting for the user');

    // Sent back here: the note reaches the designer there verbatim, after Kestrel's sentence, and its new pass comes back as a new card.
    await w.laptop.runtime.suggestions.answer(session.id, card.id, 'return', undefined, undefined, 'Calmer, like a receipt.');
    await until(() => w.mini.fake.turns.length === 2, 'the designer there redraws');
    expect(w.mini.fake.turns[1]!.text).toBe(`${REDRAW_TEXT}\n\nCalmer, like a receipt.`);
    await until(() => suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design').length === 2, 'the second pass’s card');

    const revised = suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).find((c) => c.kind === 'design' && c.state === 'open')!;
    await w.laptop.runtime.suggestions.answer(session.id, revised.id, 'approve');
    await w.laptop.runtime.suggestions.idle();
    expect(await w.laptop.runtime.designs.refusal(session.id, 'build')).toBeNull();
    await until(() => texts.some((text) => text.includes('answered “Looks right”: build on it.')), 'the starter hears the approval');
    expect(w.mini.fake.turns).toHaveLength(2);
    expect(w.mini.runtime.recordOf(started!.id)!.queue.items).toEqual([]);
  });

  it('wakes the remote orchestrator for Build when its design is approved on the laptop', async () => {
    const w = await world();
    const builds: ToolResult[] = [];
    w.mini.fake.script = async (turn) => {
      if (turn.text.endsWith('Lead the checkout')) {
        await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design' }] });
      } else if (turn.text.endsWith('Draw the checkout')) {
        const name = 'checkout-light.png';
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: name });
      } else if (turn.text.includes('answered “Looks right”: build on it.')) {
        builds.push(await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the checkout', role: 'build' }] }));
      }
    };
    const root = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Lead the checkout', machine: 'Mac mini' }] });
    });
    const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design');
    await until(() => !!card(), 'the laptop gets the design review');
    expect(card()!.payload.starterId).not.toBe(root.id);
    const refused = await w.laptop.runtime.elsewhere!.ask(w.mini.id(), 'design.approved', {
      sessionId: card()!.payload.starterId, designerId: root.id, title: 'Unrelated design', finalPass: false,
    });
    expect(refused).toMatchObject({ ok: false, reason: 'That session did not delegate this design.' });
    expect(w.mini.fake.turns.some((turn) => turn.text.includes('Unrelated design'))).toBe(false);
    // Approved with a comment: it goes with the approval to the orchestrator over there, never to the designer, beside its
    // screen's name (a designer on another computer may be a workflow stage, whose next stage reads it that way).
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'screen', undefined, undefined, JSON.stringify({ approve: 'checkout', comments: ['A bigger total.'] }));
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'approve');
    await w.laptop.runtime.suggestions.idle();
    await until(() => builds.length === 1, 'the remote orchestrator starts Build');
    expect(w.mini.fake.turns.find((turn) => turn.text.includes('answered “Looks right”: build on it.'))!.text).toContain('They approved it with these comments, in their own words, for the build (the designer was not asked to redraw for them):\n- “checkout”: A bigger total.');
    expect(w.mini.fake.turns.filter((turn) => turn.text.includes('A bigger total.'))).toHaveLength(1);
    expect(builds[0]!.text).toMatch(/^Started 1 session/);
    expect(w.mini.runtime.recordOf(card()!.about!)!.queue.items).toEqual([]);
  });

  it('tells an orchestrator on another computer what the user sent its design back with, and only the session that started it', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      if (turn.text.endsWith('Lead the checkout')) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design' }] });
      else if (turn.text.endsWith('Draw the checkout')) {
        writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      }
    };
    const root = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Lead the checkout', machine: 'Mac mini' }] });
    });
    const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design');
    await until(() => !!card(), 'the laptop gets the design review');
    expect(await w.laptop.runtime.elsewhere!.ask(w.mini.id(), 'session.report', { reportId: 'stranger', fromId: root.id, toId: card()!.payload.starterId as string, as: 'feedback', text: 'Unrelated.' }))
      .toMatchObject({ ok: false, reason: 'That session did not start the session this feedback is about.' });
    const known = async () => (await w.laptop.workspace.view()).sessions.map((x) => x.id);
    await quiet(async () => (await known()).includes(card()!.about!) && (await known()).includes(card()!.payload.starterId as string), 'the laptop reads their heads');
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'return', undefined, undefined, 'Calmer, like a receipt.');
    await until(() => w.mini.fake.turns.some((t) => t.text.includes('It is, as it was sent:\nCalmer, like a receipt.')), 'the orchestrator there hears the note');
    expect(card()!.line).toBe('Sent back with your note: the designer is redrawing it');
  });

  describe('a design sent back to a designer on another computer', () => {
    /** The laptop's design card, drawn on the Mac mini; `ask` stands between the two for the send-back alone. */
    async function drawnThere(ask: (n: number, args: Record<string, unknown>, opts: { timeoutMs?: number } | undefined, real: () => Promise<RemoteAnswer>) => Promise<RemoteAnswer>) {
      const w = await world();
      w.mini.fake.script = async (turn) => {
        if (!turn.text.endsWith('Draw the checkout')) return;
        writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      };
      const root = await caller(w, async (turn) => {
        await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design', machine: 'Mac mini' }] });
      });
      const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design')!;
      await until(() => !!card(), 'the laptop gets the design review');
      const port = w.laptop.runtime.elsewhere!;
      let n = 0;
      w.laptop.runtime.useElsewhere({ ...port, ask: (machine, op, args, opts) => (op === 'session.reply' ? ask(++n, args, opts, () => port.ask(machine, op, args, opts)) : port.ask(machine, op, args, opts)) });
      const sendBack = () => w.laptop.runtime.suggestions.answer(root.id, card().id, 'return', undefined, undefined, 'Calmer, like a receipt.');
      const redraws = () => w.mini.fake.turns.filter((t) => t.text.includes('Calmer, like a receipt.')).length;
      return { card, sendBack, redraws, asked: () => n };
    }
    const LATE: RemoteAnswer = { ok: false, reached: false, late: true, reason: 'That computer did not answer in time.' };

    it('is given longer than a call\'s own wait, and a late answer is asked again without the designer getting it twice', async () => {
      const waits: (number | undefined)[] = [];
      const d = await drawnThere(async (n, _args, opts, real) => {
        waits.push(opts?.timeoutMs);
        const answer = await real();
        return n === 1 ? LATE : answer;
      });
      await d.sendBack();
      expect(d.card()).toMatchObject({ state: 'answered', line: 'Sent back with your note: the designer is redrawing it' });
      expect(waits).toEqual([30_000, 30_000]);
      await until(() => d.redraws() > 0, 'the designer redraws');
      expect(d.redraws()).toBe(1);
    });

    it('never answered: the card stays open and says so, and sending it again reaches the designer once', async () => {
      const d = await drawnThere(async (n, _args, _opts, real) => {
        const answer = await real();
        return n <= 2 ? LATE : answer;
      });
      await expect(d.sendBack()).rejects.toThrow('Mac mini did not answer in time, so the note may or may not have arrived. Send the same note again: if it did arrive, the designer does not get it twice.');
      expect(d.card().state).toBe('open');
      await d.sendBack();
      expect(d.card().state).toBe('answered');
      await until(() => d.redraws() > 0, 'the designer redraws');
      expect(d.redraws()).toBe(1);
    });

    it('a computer that goes away before the second ask is not said to have been sent nothing', async () => {
      const d = await drawnThere(async (n, _args, _opts, real) => {
        if (n === 2) return { ok: false, reached: false, notSent: true, reason: 'That computer is not connected.' };
        const answer = await real();
        return n === 1 ? LATE : answer;
      });
      await expect(d.sendBack()).rejects.toThrow('the note may or may not have arrived. Send the same note again');
      await d.sendBack();
      await until(() => d.redraws() > 0, 'the designer redraws');
      expect(d.redraws()).toBe(1);
    });

    it('a computer that is away is not asked twice, and an older one is asked once without the id', async () => {
      const gone = await drawnThere(async () => ({ ok: false, reached: false, notSent: true, reason: 'That computer is not connected.' }));
      await expect(gone.sendBack()).rejects.toThrow('so nothing was sent.');
      expect(gone.asked()).toBe(1);
      const older = await drawnThere(async (_n, args, _opts, real) => {
        if (args.relayId) return { ok: false, reached: true, reason: 'session.reply takes no relayId.' };
        await real();
        return LATE;
      });
      await expect(older.sendBack()).rejects.toThrow('Look at the designer’s session before you send it again.');
      expect(older.asked()).toBe(2);
    });
  });

  it('an older computer that refuses the approval\'s comments still gets the approval, and the card\'s line says the comments did not go', async () => {
    const w = await world();
    const builds: ToolResult[] = [];
    w.mini.fake.script = async (turn) => {
      if (turn.text.endsWith('Lead the checkout')) {
        await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design' }] });
      } else if (turn.text.endsWith('Draw the checkout')) {
        const name = 'checkout-light.png';
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: name });
      } else if (turn.text.includes('answered “Looks right”: build on it.')) {
        builds.push(await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the checkout', role: 'build' }] }));
      }
    };
    const root = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Lead the checkout', machine: 'Mac mini' }] });
    });
    const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design');
    await until(() => !!card(), 'the laptop gets the design review');
    // The Mac mini runs a Kestrel from before approval comments: its operation list refuses the field, as an older one does.
    const port = w.laptop.runtime.elsewhere!;
    const ask = port.ask.bind(port);
    const sent: Record<string, unknown>[] = [];
    port.ask = (async (machine: string, op: string, args: Record<string, unknown>, opts?: { timeoutMs?: number }) => {
      if (op === 'design.approved') {
        sent.push(args);
        if ('comments' in args) return { ok: false, reached: true, reason: 'design.approved takes no comments.' };
      }
      return ask(machine, op as never, args as never, opts);
    }) as typeof port.ask;
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'screen', undefined, undefined, JSON.stringify({ approve: 'checkout', comments: ['A bigger total.'] }));
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'approve');
    await w.laptop.runtime.suggestions.idle();
    await until(() => builds.length === 1, 'the remote orchestrator starts Build');
    // Sent once with the comments, refused, then again without them: the approval is not lost for its comments.
    expect(sent.map((a) => 'comments' in a)).toEqual([true, false]);
    expect(w.mini.fake.turns.some((turn) => turn.text.includes('A bigger total.'))).toBe(false);
    expect(card()).toMatchObject({ state: 'answered', answer: 'approve' });
    expect(card()!.line).toContain('Your comments did not go with it: Mac mini runs an older Kestrel.');
  });

  it('a Design part there gets the user\'s own words and their picture, a line that looks like a key left out before it went', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const key = 'ghp_' + 'a1B2'.repeat(9);
    const typed = `Make checkout feel like a receipt.\ntoken ${key}\nNothing loud.`;
    w.laptop.fake.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] });
    };
    const draft = { draftId: 'said-draft', ids: [w.laptop.runtime.attachments.saveDraft('said-draft', { name: 'receipt.png' }, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])).id] };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: typed, permission: 'auto', byUser: true, draft });
    await w.laptop.settle();
    await until(() => w.mini.fake.turns.length === 1, 'the design part starts on the Mac mini');
    const first = w.mini.fake.turns[0]!;
    expect(first.text).toContain(`${USER_SAID_HEADING}\n`);
    expect(first.text).toContain(`Make checkout feel like a receipt.\n${KEY_LINE_LEFT_OUT}\nNothing loud.`);
    expect(first.text).not.toContain(key);
    expect(first.text.endsWith(`${USER_SAID_END}\n\nRedraw the checkout page.`)).toBe(true);
    // Its picture went along in the sealed frames and is attached to its first message there.
    expect(first.attachments.map((a) => [a.name, a.kind])).toEqual([['receipt.png', 'image']]);
    const childId = (await w.mini.workspace.state()).sessions.find((s) => s.id !== session.id)!.id;
    expect(first.attachments[0]!.file.startsWith(w.mini.runtime.attachments.sessionDir(childId))).toBe(true);
    // Recorded there for a part it starts in turn; on the computer it was typed on, nothing was left out.
    expect(w.mini.runtime.recordOf(childId)!.userSaid!.messages[0]!.images).toHaveLength(1);
    expect(w.laptop.runtime.recordOf(session.id)!.messages[0]!.text).toContain(key);
  });
});
