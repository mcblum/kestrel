// Model presets and the "Who does what" table (shared/who-does-what.ts, who-does-what/*).
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONTROLS } from '@kestrel/agent-contract/sidebar';
import { isOwnModelList, waitsForModels, staysSuggested, hasStarterModel, starterModel, applyPreset, cannotRunNow, cleanWhoDoesWhat, nextRunner, noReviewerReason, pickReviewer, reviewAuthors, reviewersOf, startsReviewAlone, type WhoDoesWhat, orchestrateMove, orchestratorsOf, ROLE_ROWS, rowList, withoutPreset, withRowList, UNREAD_MODEL, runnersOf, whenUnavailable, matchingPreset, missingStarters, modeOfRole, NOBODY, offersReview, presetDetail, presetForRole, STARTER_PRESETS, presetFrom, presetSummary, sanitizeWhoDoesWhat, whoDoesWhatProblem, type ModelPreset } from '@kestrel/agent-contract';
import { whoDoesWhatRoute } from './who-does-what/api.ts';
import { WhoDoesWhatPrefs } from './who-does-what/prefs.ts';

const astra: ModelPreset = { id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false };
const daily: ModelPreset = { id: 'daily', name: 'Everyday', agent: 'claude', model: '', effort: '', fast: true };
const record = { presets: [astra, daily], roles: { design: 'astra', build: 'daily', review: null }, reviewers: [], modes: { design: 'auto', build: 'ask', review: 'auto' }, fallbacks: { design: [], build: [] }, whenUnavailable: 'ask' as const, orchestrate: null, orchestrators: [], reviewOffer: true, instruction: 'Astra does anything visual.' };

describe('presets', () => {
  it('apply their agent, model, effort and fast mode to the controls, and nothing else', () => {
    const controls = { ...DEFAULT_CONTROLS, projectId: 'p', permission: 'auto' as const };
    expect(applyPreset(controls, astra)).toEqual({ ...controls, agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false });
  });

  it('are the chosen one only while the controls match exactly', () => {
    const controls = applyPreset(DEFAULT_CONTROLS, astra);
    expect(matchingPreset([daily, astra], controls)).toBe(astra);
    expect(matchingPreset([daily, astra], { ...controls, effort: 'low' })).toBeUndefined();
    expect(matchingPreset([daily], { agent: 'claude', model: '', fast: true })).toBe(daily);
    // Two presets that differ only in name: the one picked last, else the first.
    const twin = { ...astra, id: 'twin', name: 'Reviewer' };
    expect(matchingPreset([astra, twin], controls)).toBe(astra);
    expect(matchingPreset([astra, twin], controls, 'twin')).toBe(twin);
    expect(matchingPreset([astra, twin], controls, 'gone')).toBe(astra);
    expect(matchingPreset([daily, astra], controls, daily.id)).toBe(astra);
  });

  it('are made from the controls, and say what they are', () => {
    expect(presetFrom('Deep', { agent: 'claude', model: 'opus' })).toEqual({ name: 'Deep', agent: 'claude', model: 'opus', effort: '', fast: false });
    expect(presetSummary(astra, () => 'GPT-6.2-Astra')).toBe('Codex · GPT-6.2-Astra · High');
    expect(presetSummary({ ...daily, model: 'sonnet' }, () => 'Sonnet 5.5')).toBe('Claude · Sonnet 5.5 · Fast');
    // What these sentences are kept in outlives the moment the agent had not answered yet.
    expect(presetSummary(astra, () => UNREAD_MODEL)).toBe('Codex · High');
    expect(presetSummary({ agent: 'opencode', model: '', effort: '', fast: false }, () => 'never asked')).toBe('OpenCode · Default model');
  });
});

describe('a preset in full, and the ones to start from', () => {
  it('names the agent, the model as its agent calls it, and the effort even when it is the default', () => {
    expect(presetDetail(astra, 'GPT-6.2 Astra')).toBe('Codex · GPT-6.2 Astra · High effort');
    expect(presetDetail(daily, 'Sonnet 5.5')).toBe('Claude · Sonnet 5.5 · Default effort · Fast');
  });

  it('offers the common presets that are not there yet, whatever their case', () => {
    expect(missingStarters([])).toEqual(['Everyday coding', 'Complex multi-step coding', 'Orchestration and deep logic', 'Design and visual work', 'Adversarial review']);
    expect(missingStarters(['everyday coding ', 'Adversarial review', 'Mine'])).toEqual(['Complex multi-step coding', 'Orchestration and deep logic', 'Design and visual work']);
    expect(STARTER_PRESETS.every((name) => name.length <= 30)).toBe(true);
  });
});

describe('the record', () => {
  it('is refused with the reason when it cannot be used', () => {
    expect(whoDoesWhatProblem(record)).toBeNull();
    expect(whoDoesWhatProblem({ ...record, presets: 'x' })).toBe('Send the presets as a list.');
    expect(whoDoesWhatProblem({ ...record, presets: [{ ...astra, name: '' }] })).toBe('Give every preset a name.');
    expect(whoDoesWhatProblem({ ...record, presets: [{ ...astra, agent: 'gemini' }] })).toBe('Astra: pick the agent it runs on.');
    expect(whoDoesWhatProblem({ ...record, presets: [astra, { ...daily, name: 'astra' }] })).toBe('Two presets are called "astra". Give each its own name.');
    expect(whoDoesWhatProblem({ ...record, instruction: 'x'.repeat(2001) })).toBe('The instruction can be at most 2000 characters.');
    expect(whoDoesWhatProblem({ ...record, presets: Array.from({ length: 13 }, (_, i) => ({ ...astra, id: `p${i}`, name: `P${i}` })) })).toBe('There can be at most 12 presets.');
  });

  it('gives a new preset an id, and points a role at nothing when its preset is gone', () => {
    let n = 0;
    const cleaned = cleanWhoDoesWhat({ presets: [astra, { name: ' New ', agent: 'claude', model: '', effort: '' }], roles: { design: 'astra', build: 'gone', review: 7 }, instruction: '  Keep it short.  ' }, () => `new${++n}`);
    expect(cleaned.presets[1]).toEqual({ id: 'new1', name: 'New', agent: 'claude', model: '', effort: '', fast: false });
    expect(cleaned.roles).toEqual({ design: 'astra', build: null, review: null });
    expect(cleaned.instruction).toBe('Keep it short.');
    expect(presetForRole(cleaned, 'design')).toEqual(astra);
    expect(presetForRole(cleaned, 'review')).toBeNull();
  });

  it('leaves a role that is switched off to the session’s own agent, and offers a review only when someone reviews', () => {
    const base = cleanWhoDoesWhat({ presets: [astra], roles: { design: 'astra', review: 'astra' }, instruction: '' }, () => 'x');
    expect(modeOfRole(base, 'design')).toBe('auto');
    expect(offersReview(base)).toBe(true);
    const off = { ...base, modes: { design: 'off' as const, build: 'auto' as const, review: 'off' as const } };
    expect(presetForRole(off, 'design')).toBeNull();
    expect(offersReview(off)).toBe(false);
    expect(offersReview({ ...base, reviewOffer: false })).toBe(false);
    expect(offersReview(NOBODY)).toBe(false);
  });

  it('reads back anything unreadable as nothing, and drops presets it cannot read', () => {
    expect(sanitizeWhoDoesWhat(null)).toEqual(NOBODY);
    expect(sanitizeWhoDoesWhat({ presets: [astra, { name: 'no id', agent: 'claude', model: '', effort: '' }, 'junk'], roles: { design: 'astra' }, modes: { design: 'off', build: 'sideways' }, reviewOffer: false })).toEqual({ presets: [astra], roles: { design: 'astra', build: null, review: null }, reviewers: [], modes: { design: 'off', build: 'auto', review: 'auto' }, fallbacks: { design: [], build: [] }, whenUnavailable: 'ask', orchestrate: null, orchestrators: [], reviewOffer: false, instruction: '' });
  });

  it('is served and stored over HTTP', async () => {
    const prefs = new WhoDoesWhatPrefs();
    const route = (method: string, body: Record<string, unknown> = {}) => whoDoesWhatRoute(['api', 'who-does-what'], method, async () => body, prefs);
    expect(await route('GET')).toEqual({ status: 200, body: NOBODY });
    expect(await route('PUT', { presets: [] })).toEqual({ status: 400, body: { error: 'Send the instruction as text; empty for none.' } });
    expect(await route('PUT', record)).toEqual({ status: 200, body: record });
    expect(await prefs.current()).toEqual(record);
    expect(await whoDoesWhatRoute(['api', 'other'], 'GET', async () => ({}), prefs)).toBeNull();
  });
});

describe('a role’s fallbacks and the Orchestrate role', () => {
  const sonnet: ModelPreset = { id: 'sonnet', name: 'Sonnet', agent: 'claude', model: 'sonnet', effort: '', fast: false };
  const clean = (extra: Record<string, unknown>) => cleanWhoDoesWhat({ presets: [astra, daily, sonnet], roles: { design: 'astra', build: null }, instruction: '', ...extra }, () => 'x');

  it('keeps each fallback once, never the first choice, none for a role left to the session, and asks by default', () => {
    const who = clean({ fallbacks: { design: ['sonnet', 'astra', 'sonnet', 'gone', 'daily'], build: ['sonnet'] } });
    expect(who.fallbacks).toEqual({ design: ['sonnet', 'daily'], build: [] });
    expect(runnersOf(who, 'design').map((p) => p.id)).toEqual(['astra', 'sonnet', 'daily']);
    expect(runnersOf(who, 'build')).toEqual([]);
    expect(whenUnavailable(who)).toBe('ask');
    expect(whenUnavailable(clean({ whenUnavailable: 'auto' }))).toBe('auto');
    expect(whenUnavailable(clean({ whenUnavailable: 'whatever' }))).toBe('ask');
    // A role switched off has nobody, fallbacks included.
    expect(runnersOf({ ...who, modes: { design: 'off', build: 'auto', review: 'auto' } }, 'design')).toEqual([]);
  });

  it('gives the work to the first not tried whose agent is connected', () => {
    const runners = [astra, sonnet, daily];
    expect(nextRunner(runners, [], ['claude', 'codex'])).toBe(astra);
    expect(nextRunner(runners, [], ['claude'])).toBe(sonnet);
    expect(nextRunner(runners, ['astra', 'sonnet'], ['claude', 'codex'])).toBe(daily);
    expect(nextRunner(runners, ['astra', 'sonnet', 'daily'], ['claude', 'codex'])).toBeNull();
    expect(nextRunner(runners, [], ['opencode'])).toBeNull();
  });

  it('passes work on only for a failure that says the model cannot run now', () => {
    for (const reason of ['Rate limit reached', 'OpenCode: Rate limited', 'quota gone', 'You have hit your usage limit', 'Claude is not signed in', 'HTTP 429', 'Insufficient credits']) expect(cannotRunNow(reason), reason).toBe(true);
    // A model the agent refuses by name: the preset cannot run on this sign-in, and the next may.
    for (const reason of ["The 'openai.gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account.", 'The model `x` does not exist or you do not have access to it.', 'Unknown model: opus-9', 'model_not_found']) expect(cannotRunNow(reason), reason).toBe(true);
    for (const reason of ['TypeError: x is undefined', 'The agent could not be started: spawn ENOENT', 'context window exceeded']) expect(cannotRunNow(reason), reason).toBe(false);
  });

  it('knows who orchestrates, and what leading means for a session', () => {
    // An older record's single choice is read as a list of one; a list keeps the user's order, each once.
    expect(orchestratorsOf(clean({ orchestrate: 'sonnet' }))).toEqual([sonnet]);
    expect(orchestratorsOf(clean({ orchestrate: 'gone' }))).toEqual([]);
    const both = clean({ orchestrators: ['astra', 'sonnet', 'astra', 'gone'] });
    expect(both.orchestrators).toEqual(['astra', 'sonnet']);
    expect(both.orchestrate).toBe('astra');
    expect(orchestrateMove([], { agent: 'claude', model: '' })).toEqual({ move: 'none', preset: null });
    expect(orchestrateMove([sonnet], { agent: 'claude', model: 'sonnet' })).toEqual({ move: 'already', preset: sonnet });
    expect(orchestrateMove([sonnet], { agent: 'claude', model: 'opus', effort: 'high' })).toEqual({ move: 'move', preset: sonnet });
    // A session keeps its agent: it takes the first on its own, and with none is told the first choice.
    expect(orchestrateMove([astra, sonnet], { agent: 'claude', model: '' })).toEqual({ move: 'move', preset: sonnet });
    expect(orchestrateMove([sonnet], { agent: 'codex', model: 'sonnet' })).toEqual({ move: 'other-agent', preset: sonnet });
  });

  it('reads and writes every row of the table as one ordered list', () => {
    const who = clean({ fallbacks: { design: ['sonnet'] }, reviewers: ['daily'], orchestrators: ['sonnet', 'astra'] });
    expect(ROLE_ROWS.map((row) => rowList(who, row))).toEqual([['sonnet', 'astra'], ['astra', 'sonnet'], [], ['daily']]);
    const next = withRowList(withRowList(who, 'design', ['daily', 'astra', 'daily']), 'build', ['sonnet']);
    expect(next.roles).toEqual({ design: 'daily', build: 'sonnet', review: 'daily' });
    expect(next.fallbacks).toEqual({ design: ['astra'], build: [] });
    expect(withRowList(who, 'orchestrate', []).orchestrate).toBeNull();
    expect(withRowList(who, 'review', ['astra', 'daily']).roles.review).toBe('astra');
    // What the server stores is what the table wrote.
    expect(ROLE_ROWS.map((row) => rowList(cleanWhoDoesWhat(next, () => 'x'), row))).toEqual(ROLE_ROWS.map((row) => rowList(next, row)));
    expect(ROLE_ROWS.map((row) => rowList(withoutPreset(who, 'sonnet'), row))).toEqual([['astra'], ['astra'], [], ['daily']]);
  });
});

describe('who reviews the work these authors wrote (issue 139)', () => {
  const p = (id: string, agent: ModelPreset['agent'], model: string): ModelPreset => ({ id, name: id, agent, model, effort: '', fast: false });
  const codexX = p('Codex X', 'codex', 'x');
  const claudeOpus = p('Claude Opus', 'claude', 'opus');
  const claudeSonnet = p('Claude Sonnet', 'claude', 'sonnet');
  const far = p('Far', 'opencode', 'big');
  const by = (preset: ModelPreset) => ({ agent: preset.agent, model: preset.model });

  it('takes the second reviewer when the first wrote the work', () => {
    expect(pickReviewer([codexX, claudeOpus], [by(codexX)])).toBe(claudeOpus);
    expect(pickReviewer([claudeOpus, claudeSonnet], [by(claudeOpus)])).toBe(claudeSonnet);
  });

  it('prefers a reviewer on another agent than every author, then one on another model than every author', () => {
    expect(pickReviewer([claudeSonnet, codexX, far], [by(codexX), by(claudeOpus)])).toBe(far);
    expect(pickReviewer([codexX, claudeSonnet], [by(codexX), by(claudeOpus)])).toBe(claudeSonnet);
  });

  it('when every reviewer wrote some of it, the first that differs from the most recent writer', () => {
    // Codex wrote last, Claude Opus before it: the latest code is what most needs other eyes.
    expect(pickReviewer([codexX, claudeOpus], [by(codexX), by(claudeOpus)])).toBe(claudeOpus);
    expect(pickReviewer([claudeOpus, codexX], [by(codexX), by(claudeOpus)])).toBe(claudeOpus);
    // The other way round.
    expect(pickReviewer([claudeOpus, codexX], [by(claudeOpus), by(codexX)])).toBe(codexX);
  });

  it('goes down the authors by recency, and is never refused while a reviewer differs from some author', () => {
    expect(pickReviewer([codexX], [by(codexX), by(claudeOpus)])).toBe(codexX);
    expect(pickReviewer([codexX], [by(codexX), by(codexX), by(far)])).toBe(codexX);
  });

  it('works for every provider as author and as reviewer', () => {
    const all = [claudeOpus, codexX, far];
    for (const author of all) {
      const others = all.filter((r) => r !== author);
      expect(pickReviewer([author, ...others], [by(author)])).toBe(others[0]);
      expect(pickReviewer([author], [by(author)])).toBeNull();
    }
  });

  it('refuses only when nobody is set, or every reviewer is the sole author’s agent and model, and says what to do', () => {
    expect(pickReviewer([], [by(codexX)])).toBeNull();
    expect(pickReviewer([codexX, { ...codexX, id: 'again', name: 'Again' }], [by(codexX), by(codexX)])).toBeNull();
    expect(noReviewerReason([], [by(codexX)], () => 'Model X')).toBe('No agent is set to review. Choose one in Settings → Models & roles → Who does what.');
    expect(noReviewerReason([codexX], [by(codexX)], () => 'Model X')).toBe('This work was written by Codex (Model X), and the only reviewer set, "Codex X", is the same agent and model. Whoever wrote the code does not review it: add a reviewer on a different agent or model in Settings → Models & roles → Who does what.');
    expect(noReviewerReason([codexX, { ...codexX, id: 'again', name: 'Again' }], [by(codexX)], () => 'Model X')).toBe('This work was written by Codex (Model X), and every reviewer set is the same agent and model. Whoever wrote the code does not review it: add a reviewer on a different agent or model in Settings → Models & roles → Who does what.');
    expect(noReviewerReason([p('Plain', 'claude', '')], [{ agent: 'claude', model: '' }], () => 'Model X')).toContain('This work was written by Claude (default model)');
  });

  it('counts as authors those seen editing files in the worktree, most recent first; the worktree’s own session when nobody was', () => {
    const own = { agent: 'claude' as const, model: 'opus', wroteAt: null };
    const guest = { agent: 'codex' as const, model: 'x', wroteAt: 20 };
    expect(reviewAuthors(own, [])).toEqual([by(claudeOpus)]);
    expect(reviewAuthors(own, [{ ...guest, wroteAt: null }])).toEqual([by(claudeOpus)]);
    // The host changed no file there: it is not an author.
    expect(reviewAuthors(own, [guest])).toEqual([by(codexX)]);
    expect(reviewAuthors({ ...own, wroteAt: 10 }, [guest])).toEqual([by(codexX), by(claudeOpus)]);
    expect(reviewAuthors({ ...own, wroteAt: 30 }, [guest])).toEqual([by(claudeOpus), by(codexX)]);
  });

  it('says someone is set to review by the same reading the reviewer is picked from', () => {
    const listed: WhoDoesWhat = { ...NOBODY, presets: [codexX], reviewers: [codexX.id], roles: { design: null, build: null, review: null } };
    expect(reviewersOf(listed)).toEqual([codexX]);
    expect(offersReview(listed)).toBe(true);
    expect(startsReviewAlone({ ...listed, reviewAuto: true })).toBe(true);
    const emptied: WhoDoesWhat = { ...listed, reviewers: [], roles: { design: null, build: null, review: codexX.id } };
    expect(offersReview(emptied)).toBe(reviewersOf(emptied).length > 0);
  });
});

describe('the model a common preset starts on', () => {
  const claude = [{ id: '' }, { id: 'opus' }, { id: 'fable' }, { id: 'sonnet' }, { id: 'haiku' }];
  const codex = [{ id: '' }, { id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-astra' }, { id: 'gpt-6.1-sol' }, { id: 'gpt-6-astra' }];

  it('is the one suggested for its name, of those the agent lists, newest of a line first', () => {
    expect(starterModel('Everyday coding', 'claude', claude)).toBe('sonnet');
    expect(starterModel(' orchestration and deep logic', 'claude', claude)).toBe('fable');
    expect(starterModel('Everyday coding', 'codex', codex)).toBe('gpt-6.2-sol');
    expect(starterModel('Design and visual work', 'codex', codex)).toBe('gpt-6.2-astra');
    for (const name of STARTER_PRESETS) expect(starterModel(name, 'claude', claude), name).not.toBe('');
  });

  it("is the agent's default when the suggestion is not listed, the name is not a common one, or the agent has no suggestions", () => {
    // Claude Code 2.1.354 lists Fable by its full id alone: still the model suggested, never the next line's.
    expect(starterModel('Orchestration and deep logic', 'claude', [{ id: '' }, { id: 'opus' }, { id: 'claude-fable-5-2' }, { id: 'claude-fable-5-1' }])).toBe('claude-fable-5-2');
    expect(starterModel('Orchestration and deep logic', 'claude', [{ id: '' }, { id: 'opus' }])).toBe('opus');
    expect(starterModel('Everyday coding', 'claude', [{ id: '' }])).toBe('');
    expect(starterModel('Mine', 'claude', claude)).toBe('');
    expect(starterModel('Everyday coding', 'opencode', [{ id: '' }, { id: 'anthropic/sonnet' }])).toBe('');
    // Whether there is a suggestion to wait for at all, before the agent's list is known.
    expect(hasStarterModel('everyday coding', 'codex')).toBe(true);
    expect(hasStarterModel('Everyday coding', 'opencode')).toBe(false);
    expect(hasStarterModel('Mine', 'claude')).toBe(false);
  });
});

describe('whether a preset row still follows its suggestion after an edit', () => {
  const row = { name: 'Everyday coding', agent: 'claude' as const, suggested: true };

  it('keeps following through a new name while the models are not read, or the new name has a suggestion', () => {
    // Pending or failed: never settled on the default from a list that has not arrived, whatever is typed on the way.
    expect(staysSuggested(row, { name: 'Adversarial review' }, false)).toBe(true);
    expect(staysSuggested(row, { name: 'Adversarial revie' }, false)).toBe(true);
    expect(staysSuggested(row, { name: 'Mine' }, false)).toBe(true);
    // Read: another common name follows that name's suggestion; a name of one's own keeps the model shown.
    expect(staysSuggested(row, { name: 'Adversarial review' }, true)).toBe(true);
    expect(staysSuggested(row, { name: 'Mine' }, true)).toBe(false);
  });

  it("ends on the user's own model pick, whatever else", () => {
    expect(staysSuggested(row, { model: '' }, false)).toBe(false);
    expect(staysSuggested(row, { model: 'opus' }, true)).toBe(false);
    expect(staysSuggested({ ...row, suggested: false }, { name: 'Adversarial review' }, false)).toBe(false);
  });

  it('takes what an agent switch says, and is unchanged by an edit of neither', () => {
    expect(staysSuggested({ ...row, suggested: false }, { model: '', suggested: true }, false)).toBe(true);
    expect(staysSuggested(row, { model: '', suggested: false }, false)).toBe(false);
    expect(staysSuggested(row, {}, true)).toBe(true);
  });
});

describe("an agent's own list of models, and a row that waits for it", () => {
  it('is only an answer the agent itself gave: not a failure, and not a stand-in list sent as an ordinary answer', () => {
    expect(isOwnModelList({ state: 'ready', value: { fromSdk: true } })).toBe(true);
    // The Codex adapter catches a failed probe and answers Default alone with `fromSdk: false`.
    expect(isOwnModelList({ state: 'ready', value: { fromSdk: false } })).toBe(false);
    expect(isOwnModelList(undefined)).toBe(false);
    expect(isOwnModelList({ state: 'loading' })).toBe(false);
    expect(isOwnModelList({ state: 'unavailable', reason: 'The server did not answer.' })).toBe(false);
  });

  it('a suggested row waits, and holds the save, until that list is read; a pick, or no suggestion to wait for, does not', () => {
    const row = { name: 'Everyday coding', agent: 'codex' as const, suggested: true };
    expect(waitsForModels(row, false)).toBe(true);
    expect(waitsForModels(row, true)).toBe(false);
    expect(waitsForModels({ ...row, suggested: false }, false)).toBe(false);
    expect(waitsForModels({ ...row, agent: 'opencode' }, false)).toBe(false);
    expect(waitsForModels({ ...row, name: 'Mine' }, false)).toBe(false);
  });
});

describe('naming a preset (presetNamed)', () => {
  const presets: ModelPreset[] = [{ id: 'p-1', name: 'Everyday', agent: 'claude', model: 'sonnet', effort: '', fast: false }];
  it('finds a preset by its id, else by its name ignoring case, and says which there are when none matches', async () => {
    const { presetNamed, noSuchPreset } = await import('@kestrel/agent-contract');
    expect(presetNamed(presets, 'p-1')?.name).toBe('Everyday');
    expect(presetNamed(presets, ' everyday ')?.id).toBe('p-1');
    expect(presetNamed(presets, 'Deep')).toBeNull();
    expect(noSuchPreset('Deep', presets)).toBe('There is no model preset "Deep". The presets are "Everyday". Name one of them, or give an agent and model instead.');
  });
});
