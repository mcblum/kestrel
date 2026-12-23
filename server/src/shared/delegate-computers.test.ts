import { describe, expect, it } from 'vitest';
import type { Project } from '@kestrel/agent-contract/core';
import { COMPUTERS_LISTED_MAX, projectComputers } from '@kestrel/agent-contract/delegation';
import type { MachineStatus } from '@kestrel/agent-contract/connect';
import type { MachineOffersView } from '@kestrel/agent-contract/computers';

const MINI = { id: 'd-mini', name: 'Mac mini' };
const NODE = { id: 'd-node', name: 'Worker node 1' };

const project = (alsoOn: string[]): Pick<Project, 'id' | 'away' | 'alsoOn' | 'elsewhere'> => ({ id: 'p1', alsoOn: alsoOn.map((id) => ({ id, name: id, projectId: `there-${id}` })) }) as never;

describe('projectComputers: what list_projects says of other computers', () => {
  it('lists a computer that has the project, unknown until it published its offers', () => {
    expect(projectComputers(project(['d-mini']), [MINI, NODE], {} as MachineOffersView)).toEqual([{ computer: 'Mac mini', has: 'yes', takesWork: 'unknown' }]);
  });

  it('leaves out a computer that neither has it nor would clone it', () => {
    expect(projectComputers(project([]), [MINI, NODE], {} as MachineOffersView)).toEqual([]);
  });

  it('is bounded', () => {
    const many = Array.from({ length: COMPUTERS_LISTED_MAX + 5 }, (_, i) => ({ id: `d${i}`, name: `Node ${i}` }));
    expect(projectComputers(project(many.map((m) => m.id)), many, {} as MachineOffersView)).toHaveLength(COMPUTERS_LISTED_MAX);
  });
});

describe('projectComputers: each computer’s status beat', () => {
  const NOW = 1_000_000;
  const load = { v: 1 as const, cpu: 0.374, cores: 10, load1: 3.456, memTotal: 16_000, memAvailable: 4_000 };
  const both = project(['d-mini', 'd-node']);

  it('a live computer says how loaded it is, coarsely, and how long ago it was seen', () => {
    const statuses = new Map<string, MachineStatus | null>([['d-mini', { load, at: NOW - 4_400, live: true }]]);
    expect(projectComputers(both, [MINI, NODE], {} as MachineOffersView, statuses, NOW)[0]).toEqual({
      computer: 'Mac mini', has: 'yes', takesWork: 'unknown',
      live: true, load: { cpu: 37, memUsed: 75, cores: 10, load1: 3.5 }, seenSecondsAgo: 4,
    });
  });

  it('a computer that is not live keeps its row and says so', () => {
    const statuses = new Map<string, MachineStatus | null>([['d-node', { load: { ...load, load1: null }, at: NOW - 600_000, live: false }]]);
    const row = projectComputers(both, [MINI, NODE], {} as MachineOffersView, statuses, NOW)[1];
    expect(row).toMatchObject({ computer: 'Worker node 1', live: false, seenSecondsAgo: 600, load: { load1: null } });
  });

  it('a computer with no status says nothing new', () => {
    const statuses = new Map<string, MachineStatus | null>([['d-mini', null]]);
    expect(projectComputers(both, [MINI, NODE], {} as MachineOffersView, statuses, NOW)).toEqual([
      { computer: 'Mac mini', has: 'yes', takesWork: 'unknown' },
      { computer: 'Worker node 1', has: 'yes', takesWork: 'unknown' },
    ]);
  });
});
