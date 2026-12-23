import { describe, expect, it } from 'vitest';
import { COMPLETED_PAGE, completedListed } from './completed-workstreams.ts';

const done = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`);
const none = () => false;

describe('the completed workstreams listed a page at a time', () => {
  it('lists the first page, most recent first as given, and says how many are left', () => {
    expect(COMPLETED_PAGE).toBe(10);
    expect(completedListed(done(25), 1, none)).toEqual({ shown: done(10), left: 15 });
  });

  it('each page more brings in the next, until none are left', () => {
    expect(completedListed(done(25), 2, none)).toEqual({ shown: done(20), left: 5 });
    expect(completedListed(done(25), 3, none)).toEqual({ shown: done(25), left: 0 });
    expect(completedListed(done(3), 1, none)).toEqual({ shown: done(3), left: 0 });
  });

  it('lists the one holding the session in front wherever it falls, in its place, without taking a slot', () => {
    const listed = completedListed(done(25), 1, (w) => w === 'w19');
    expect(listed.shown).toEqual([...done(10), 'w19']);
    expect(listed.left).toBe(14);
  });

  it('takes a page count below one, or not whole, as the pages it means', () => {
    expect(completedListed(done(25), 0, none).shown).toEqual(done(10));
    expect(completedListed(done(25), 1.7, none).shown).toEqual(done(10));
  });
});
