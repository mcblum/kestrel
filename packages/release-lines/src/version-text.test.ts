import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compareVersionText, nextNumbered, numbersOfLine, versionFormatOf, versionTextProblem } from './version-text.ts';

const today = { year: 2027, month: 3, day: 5 };

describe('versionFormatOf', () => {
  it('reads semver, dates, dotted numbers and counters, and nothing else', () => {
    const formats = { '1.4.0': 'semver', '1.4.0-rc.1': 'semver', '2026.04.09': 'calendar', '2026.12.9': 'calendar', '2026-04-09': 'calendar', '20260409': 'calendar', '24.04': 'calendar', '2026.04': 'calendar', '2026.04.09.2': 'calendar', '1.4': 'dotted', '1.4.2.7': 'dotted', '2026.1': 'dotted', '24.10': 'calendar', '24.12': 'calendar', '24.13': 'dotted', '24.9': 'dotted', '1.10': 'dotted', '57': 'counter', '20261340': 'counter' };
    for (const [text, format] of Object.entries(formats)) assert.equal(versionFormatOf(text), format, text);
    for (const text of ['four', 'v1.4.0', '1.4-beta', '1.', '', '1..2', '1.4 ']) assert.equal(versionFormatOf(text), null, text);
  });
});

describe('compareVersionText', () => {
  it('orders numbers of any length and size, leading zeros and missing parts included', () => {
    for (const [a, b, order] of [['1.10', '1.9', 1], ['1.4', '1.4.0', 0], ['2026.04.09', '2026.4.10', -1], ['058', '57', 1], [`${'9'.repeat(40)}`, `1${'0'.repeat(40)}`, -1], ['2026-04-09', '2026-04-08', 1], ['1.4.2.7', '1.4.3', -1]] as const) assert.equal(compareVersionText(a, b), order, `${a} ${b}`);
  });

  it('claims no order for text it does not understand, or for two that count differently', () => {
    for (const [a, b] of [['aurora', 'borealis'], ['1.4', '1.4-rc'], ['1.0.0-rc.1', '1.1'], ['57', '1.4'], ['2026-04-09', '2026.4.8']] as const) assert.equal(compareVersionText(a, b), null, `${a} ${b}`);
  });
});

describe('nextNumbered', () => {
  it('counts the last number, keeping its width', () => {
    for (const [now, next] of [['57', '58'], ['0099', '0100'], ['1.4', '1.5'], ['1.4.2.9', '1.4.2.10'], ['1.09', '1.10'], ['2026.1', '2026.2']] as const) assert.equal(nextNumbered(now, today), next, now);
  });

  it('writes today the way the last date was written, and nothing when that is not newer', () => {
    for (const [now, next] of [['2026.04.09', '2027.03.05'], ['2026.12.9', '2027.3.5'], ['2026.12.23', '2027.3.5'], ['2026-04-09', '2027-03-05'], ['20260409', '20270305'], ['26.04', '27.03'], ['2026.12', '2027.03'], ['2027.03.05.2', '2027.03.05.3'], ['2026.04.09.7', '2027.03.05.1'], ['2027.03.05', null], ['2027.04.01', null]] as const) assert.equal(nextNumbered(now, today), next, now);
  });

  it('goes from month to month of a short year, over the turn to two digits and the year\'s end', () => {
    const months = [[2026, 9, '26.09'], [2026, 10, '26.10'], [2026, 11, '26.11'], [2026, 12, '26.12'], [2027, 1, '27.01']] as const;
    let now = '26.08';
    for (const [year, month, next] of months) {
      assert.equal(nextNumbered(now, { year, month, day: 1 }), next, now);
      assert.equal(nextNumbered(next, { year, month, day: 20 }), null, `${next} is this month's already`);
      now = next;
    }
  });

  it('has nothing after a name', () => assert.equal(nextNumbered('aurora', today), null));
});

describe('numbersOfLine', () => {
  it('goes by the first two numbers, and says nothing of a counter or a name', () => {
    assert.equal(numbersOfLine('1.4.2.7', { major: 1, minor: 4 }), true);
    assert.equal(numbersOfLine('1.5', { major: 1, minor: 4 }), false);
    assert.equal(numbersOfLine('57', { major: 1, minor: 4 }), null);
    assert.equal(numbersOfLine('aurora', { major: 1, minor: 4 }), null);
  });
});

describe('versionTextProblem', () => {
  it('takes any one line of text and refuses the rest', () => {
    for (const ok of ['1.4.0', 'Spring Boot 3', '$(rm -rf ~)', 'é"\'']) assert.equal(versionTextProblem(ok), null, ok);
    for (const bad of ['', ' 1', '1 ', 'a\nb', 'a\u2028b', 'a'.repeat(257)]) assert.ok(versionTextProblem(bad), JSON.stringify(bad));
  });
});
