import { expect, test } from 'vitest';
import type { Project } from '@kestrel/agent-contract/core';
import { settingsHere } from './plan-places.ts';

const projects = [
  { id: 'shop-here', name: 'Shop', alsoOn: [{ id: 'm2', name: 'Mini', projectId: 'shop-there' }] },
  { id: 'site-here', name: 'Site', elsewhere: { machines: [{ id: 'm2', name: 'Mini', projectId: 'site-there' }], repos: [], folders: [] } },
] as unknown as Project[];

test('a project chosen in another computer’s window is this computer’s own copy of it', () => {
  expect(settingsHere({ project: 'shop-there', name: 'Notes' }, projects)).toEqual({ project: 'shop-here', name: 'Notes' });
  expect(settingsHere({ project: 'site-there' }, projects)).toEqual({ project: 'site-here' });
});

test('a project of this computer, none and an unknown one are left as they were given', () => {
  for (const project of ['shop-here', null, 'gone']) expect(settingsHere({ project }, projects)).toEqual({ project });
  expect(settingsHere({ name: 'Notes' }, projects)).toEqual({ name: 'Notes' });
});
