// SCRIPTED: the scripted agent answers a stage's opening as a real one would, so what it hands over must fit the lines
// the opening asks with (workflow-outputs.ts `handOverText`), or no demo or flow test gets past such a stage.
import { expect, it } from 'vitest';
import { checkOutputs, handOverText, type Field } from '@kestrel/agent-contract/workflows';
import { scriptedReport } from './scripted-report.ts';

const outputs: Field[] = [
  { id: 'ready', label: 'Ready (or not)', kind: 'toggle' },
  { id: 'count', label: 'Issues', kind: 'number', min: 2, max: 9, whole: true, required: true },
  { id: 'track', label: 'Track', kind: 'choice', required: true, values: [{ id: 'beta', label: 'Beta' }, { id: 'stable', label: 'Stable' }] },
  { id: 'stores', label: 'Stores', kind: 'choices', values: [{ id: 'web', label: 'Web' }] },
  { id: 'note', label: 'Note', kind: 'text', max: 100, required: true, help: 'A line.' },
];

it('hands over a value that fits for each one asked, and names a way only when it is offered one', () => {
  const asked = handOverText({ outputs }).join('\n');
  const report = scriptedReport(asked);
  expect(report).toEqual({ values: { ready: true, count: 2, track: 'beta', stores: ['web'], note: 'sample' } });
  expect(checkOutputs(outputs, report.values).ok).toBe(true);
  expect(scriptedReport(`${asked}\n\nYour choices:\n- "ship": Go`)).toMatchObject({ to: 'ship', values: { track: 'beta' } });
  expect(scriptedReport('Your choices:\n- "ship": Go')).toEqual({ to: 'ship' });
});
