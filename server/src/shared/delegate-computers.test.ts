import { describe, expect, it } from 'vitest';
import type { Project } from '@kestrel/agent-contract/model';
import { COMPUTERS_LISTED_MAX, projectComputers } from '@kestrel/agent-contract/shared/delegate-computers';
import type { MachineOffersView } from '@kestrel/agent-contract/shared/machine-offers';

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
