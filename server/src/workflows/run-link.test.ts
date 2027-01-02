import { describe, expect, it } from 'vitest';
import { isAppPage } from '@kestrel/navigation';
import { runLink, runLinkLine } from './run-link.ts';

describe('the link an agent is given for a run', () => {
  const run = { id: 'cfae4d7f-1111-4111-8111-111111111111', workflow: { id: 'w1', name: 'Fix [all] of it' } };

  it('opens the run\'s page in the app', () => {
    const address = /\]\((.+)\)$/.exec(runLink(run))?.[1];
    expect(address).toBe('#/factories/w/w1/runs/cfae4d7f-1111-4111-8111-111111111111');
    expect(isAppPage(address!)).toBe(true);
  });

  it('says its title, else its workflow\'s name, with brackets that do not end the link', () => {
    expect(runLink(run)).toMatch(/^\[Fix \\\[all\\\] of it\]\(/);
    expect(runLinkLine({ ...run, input: { title: 'Check the disks' } })).toMatch(/^ Name it to the user as \[Check the disks\]\(#.+\), never by its id\.$/);
  });
});
