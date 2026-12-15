import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement as h } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

test('Change factory respects incoming versions and shares the workflow page’s raw and visual drafts', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { ChangeFactory } = await vite.ssrLoadModule('/src/factories/ChangeFactory.tsx');
    const { drafts, setApp } = await vite.ssrLoadModule('/src/store.ts');
    const factory = { id: 'f', name: 'Desk', version: 1, projects: [], settings: { foremanAsks: 'always' }, foreman: { instructions: 'Initial' } };
    const draw = (section: string, f = factory) => act(() => root.render(h(ChangeFactory, { f, section })));
    const value = () => document.querySelector('textarea')!.defaultValue;
    drafts.set('change-factory:f:foreman', JSON.stringify({ base: 1, value: { instructions: 'Local', asks: 'always' } }));
    await draw('foreman');
    assert.equal(value(), 'Local');
    await draw('foreman', { ...factory, version: 2, foreman: { instructions: 'Newer' } });
    assert.equal(value(), 'Newer');
    assert.ok(document.querySelector('.save-bar .primary-button')?.hasAttribute('disabled'));

    const { JobScheduleFields } = await vite.ssrLoadModule('/src/pages/JobScheduleFields.tsx');
    const modeKey = 'factory.f.i.schedule-mode';
    const schedule = { rule: 'FREQ=DAILY', zone: 'UTC', from: '2026-01-01T09:00' };
    localStorage.setItem(modeKey, 'Describe it');
    const showSchedule = (base: string) => act(() => root.render(h(JobScheduleFields, {
      key: base, modeKey, descriptionBase: base, value: schedule, pending() {}, change() {},
    })));
    drafts.set(modeKey, JSON.stringify({ base: 'first', text: 'Every Friday', zone: 'UTC' }));
    await showSchedule('first');
    assert.equal(value(), 'Every Friday');
    await showSchedule('updated');
    assert.equal(value(), '');

    const workflow = { id: 'w', factory: 'f', version: 1, def: { name: 'Check', limits: { stages: 6, minutes: 20 }, start: 'read', stages: { read: { does: { role: 'build' }, prompt: 'Read', to: [{ stage: 'end' }] } } } };
    const push = (version: number) => setApp({ workflows: { workflows: [{ ...workflow, version }], runs: [] } });
    push(1);
    drafts.set('workflow:w:1', 'runfinished');
    await draw('workflows');
    assert.equal(value(), 'unfinished');
    const visual = JSON.stringify({ ...workflow.def, name: 'Visual edits' });
    await act(() => drafts.set('workflow:w:1', 'v' + visual));
    assert.equal(value(), visual);
    await act(() => push(2));
    assert.match(value(), /Check/);
    assert.doesNotMatch(value(), /Visual edits/);
  });
});
