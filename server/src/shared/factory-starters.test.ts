// The starting descriptions (shared/factory-starters.ts): ten, each named, with a line and a description that fits a
// request, and choosing one fills an empty box but waits for the person's choice over different text.
import { describe, expect, it } from 'vitest';
import { DRAFT_REQUEST_MAX } from '@kestrel/agent-contract/shared/factory-draft';
import { FACTORY_STARTERS, starterById, starterFill } from './factory-starters.ts';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';

describe('the starting descriptions', () => {
  it('are ten, each with a unique id and name, a line, and a description a request may carry', () => {
    expect(FACTORY_STARTERS).toHaveLength(11);
    expect(new Set(FACTORY_STARTERS.map((s) => s.id)).size).toBe(11);
    expect(new Set(FACTORY_STARTERS.map((s) => s.name)).size).toBe(11);
    for (const s of FACTORY_STARTERS) {
      expect(s.line.length).toBeGreaterThan(10);
      expect(s.text.length).toBeGreaterThan(s.line.length);
      expect(s.text.length).toBeLessThanOrEqual(DRAFT_REQUEST_MAX);
      expect(holdsKey(s.text)).toBe(false);
    }
    expect(FACTORY_STARTERS.map((s) => s.name)).toEqual(['Product factory', 'Feature factory', 'Bug desk', 'Tickets to pull requests', 'Ticket triage', 'Design studio', 'Smoke tests', 'Maintenance', 'Release', 'Code review desk', 'Apps on one platform']);
  });

  it('finds one by id', () => {
    expect(starterById('bug-desk')?.name).toBe('Bug desk');
    expect(starterById('nothing')).toBeNull();
  });

  it('fills an empty box, or one holding that starter, and asks before replacing other text', () => {
    const bug = starterById('bug-desk')!;
    expect(starterFill('', bug)).toEqual({ kind: 'fill', text: bug.text });
    expect(starterFill('  \n ', bug)).toEqual({ kind: 'fill', text: bug.text });
    expect(starterFill(`${bug.text}\n`, bug)).toEqual({ kind: 'fill', text: bug.text });
    expect(starterFill('My own words', bug)).toEqual({ kind: 'ask', text: bug.text });
    expect(starterFill(starterById('release')!.text, bug)).toEqual({ kind: 'ask', text: bug.text });
  });
});
