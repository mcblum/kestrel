import { describe, expect, it } from 'vitest';
import {
  arrivingParts, boundedParts, headlineOf, scorecardHeadlineText, keptParts, newPart, PARTS_PER_AGENT, partsAsFields, partsOfFields, SCORE_ROWS, scoreBars, scoreColumns,
  scorecardOf, scorecardsOf, tokensText, travellingParts, withFact, type AgentPart,
} from './agent-parts.ts';

const part = (session: string, extra: Partial<AgentPart> = {}): AgentPart => ({ ...newPart({ session, machine: 'laptop', agent: 'a1', version: 1, project: 'p1' }, 10), ...extra });

describe('the facts', () => {
  it('counts each fact and stamps it; adds nothing for a second done or no tokens', () => {
    let p = part('s1');
    p = withFact(p, { kind: 'tokens', count: 500 }, 11);
    p = withFact(p, { kind: 'sent-back' }, 12);
    p = withFact(p, { kind: 'findings', count: 2 }, 13);
    p = withFact(p, { kind: 'rounds', count: 2 }, 14);
    p = withFact(p, { kind: 'fallback' }, 15);
    p = withFact(p, { kind: 'done' }, 16);
    expect(p).toMatchObject({ done: true, sentBack: 1, findings: 2, rounds: 2, fallback: 1, tokens: 500, at: 16 });
    expect(withFact(p, { kind: 'done' }, 99)).toBe(p);
    expect(withFact(p, { kind: 'tokens', count: 0 }, 99)).toBe(p);
    expect(withFact(p, { kind: 'findings', count: -3 }, 99)).toBe(p);
  });
});

describe('across the account', () => {
  it('round-trips through fields and leaves out what cannot be read', () => {
    const parts = [part('s1', { done: true, tokens: 7 }), part('s2', { machine: 'mini', project: null })];
    expect(partsOfFields(partsAsFields(parts))).toEqual(parts);
    expect(partsOfFields({ 'p|bad id': [1, { m: 'x', a: 'a1', v: 1 }], 'p|s3': [1, { m: 'x', a: 'a1', v: 0 }], other: [1, 'x'] })).toEqual([]);
  });

  it('sends only this computer’s own parts, named by its id, never one of a project kept off', () => {
    const fields = partsAsFields([part('mine', { machine: 'local' }), part('kept-off', { project: 'secret' }), part('theirs', { machine: 'mini' }), part('loose', { project: null })]);
    const sent = partsOfFields(travellingParts(fields, { me: 'laptop', keptOff: ['secret', 'none'] }));
    expect(sent.map((p) => [p.session, p.machine])).toEqual([['mine', 'laptop']]);
  });

  it('keeps the parts of sessions that exist, and the newest of each agent', () => {
    const fields = partsAsFields([part('s1'), part('gone')]);
    expect(Object.keys(keptParts(fields, new Set(['s1'])))).toEqual(['p|s1']);
    expect(Object.keys(keptParts(fields, null))).toEqual(['p|s1', 'p|gone']);
    const many = Array.from({ length: PARTS_PER_AGENT + 5 }, (_, i) => part(`s${i}`, { at: i }));
    const kept = boundedParts([...many, part('other', { agent: 'a2' })]);
    expect(kept.filter((p) => p.agent === 'a1')).toHaveLength(PARTS_PER_AGENT);
    expect(kept.some((p) => p.session === 's0')).toBe(false);
    expect(kept.some((p) => p.agent === 'a2')).toBe(true);
    expect(arrivingParts(fields)).toEqual(fields);
  });
});

describe('the scorecard', () => {
  const design = (version: number, n: number, sentBack: number, extra: Partial<AgentPart> = {}) =>
    Array.from({ length: n }, (_, i) => part(`v${version}-${i}`, { version, done: true, sentBack: i < sentBack ? 1 : 0, tokens: 1000, ...extra }));

  it('counts per version: finished parts, designs sent back, findings, rounds, fallbacks and tokens', () => {
    const parts = [...design(1, 4, 2), ...design(2, 24, 2, { findings: 0 }), part('open', { version: 2, tokens: 500, fallback: 1 }), part('other', { agent: 'a2', done: true })];
    parts[5] = { ...parts[5]!, findings: 3, rounds: 2 };
    const card = scorecardOf({ id: 'a1', version: 2, kind: 'design' }, parts);
    expect(card.started).toBe(true);
    expect(card.versions).toEqual([
      { version: 1, parts: 4, sentBack: 2, findings: 0, rounds: 0, fallback: 0, tokens: 4000, claimsTried: 0, claimsFailed: 0 },
      { version: 2, parts: 24, sentBack: 2, findings: 3, rounds: 2, fallback: 1, tokens: 24_500, claimsTried: 0, claimsFailed: 0 },
    ]);
    expect(scorecardHeadlineText(card)).toBe('8% of designs sent back');
    expect(headlineOf('design', card.versions[1]!).behind).toBe('2 of 24');
    expect(scoreBars(card).map((b) => [b.version, b.headline.value, b.height, b.current])).toEqual([[1, '50%', 1, false], [2, '8%', (2 / 24) / 0.5, true]]);
    expect(scoreColumns(card).map((s) => s.version)).toEqual([1, 2]);
    expect(SCORE_ROWS.map((r) => r.value(card.versions[1]!))).toEqual(['24', '2', '0.1', '2', '1', '0', '25k']);
  });

  it('says findings per part for build and review, and claims that failed of claims tried for verify', () => {
    const parts = [part('a', { done: true, findings: 1 }), part('b', { done: true, findings: 0 })];
    expect(scorecardHeadlineText(scorecardOf({ id: 'a1', version: 1, kind: 'build' }, parts))).toBe('0.5 findings per part');
    expect(headlineOf('review', scorecardOf({ id: 'a1', version: 1, kind: 'review' }, parts).versions[0]!).behind).toBe('1 finding in 2 parts');
    expect(scorecardHeadlineText(scorecardOf({ id: 'a1', version: 1, kind: 'verify' }, parts))).toBe('— of claims tried failed');
    const tried = [part('c', { done: true, claimsTried: 6, claimsFailed: 1 }), part('d', { done: true, claimsTried: 2, claimsFailed: 1 })];
    const qa = scorecardOf({ id: 'a1', version: 1, kind: 'verify' }, tried);
    expect(scorecardHeadlineText(qa)).toBe('25% of claims tried failed');
    expect(headlineOf('verify', qa.versions[0]!).behind).toBe('2 of 8');
    expect(SCORE_ROWS.find((r) => r.label === 'Failed QA claims')!.value(qa.versions[0]!)).toBe('2 of 8');
  });

  it('starts empty: a new version shows beside the old ones, and with no finished part there is no headline', () => {
    const none = scorecardOf({ id: 'a1', version: 1, kind: 'design' }, [part('open')]);
    expect(none).toMatchObject({ started: false, versions: [{ version: 1, parts: 0 }] });
    expect(scorecardHeadlineText(none)).toBe('');
    const fresh = scorecardOf({ id: 'a1', version: 3, kind: 'design' }, design(2, 2, 1));
    expect(fresh.versions.map((v) => v.version)).toEqual([2, 3]);
    expect(scorecardHeadlineText(fresh)).toBe('— of designs sent back');
    expect(scorecardsOf([{ id: 'a1', version: 1, kind: 'build' }, { id: 'a9', version: 1, kind: 'build' }], [part('x', { done: true })])).toMatchObject({ a1: { started: true }, a9: { started: false } });
  });

  it('says tokens as the table does', () => {
    expect([999, 234_000, 1_250_000].map(tokensText)).toEqual(['999', '234k', '1.3M']);
  });
});
