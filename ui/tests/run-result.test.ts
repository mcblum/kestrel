import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportLabel, resultParts, resultSentences } from '../src/factories/resultParts.ts';

test('saved inline findings retain the limits, evidence and actions in order', () => {
  const intro = 'Partial coverage. Findings:';
  const items = ['P2: Disk may fill within 4 days. Free space now.', 'No other alerts.', 'No data for 24h.', 'Sampled 50 of 393. Exposure unknown.'];
  const closing = 'Three new incidents were opened: A, B, C. No changes made.';
  const text = [intro, ...items.map((item, i) => '(' + (i + 1) + ') ' + item), closing].join(' ');
  assert.deepEqual(resultParts(text), { intro, items, closing });
});

test('preserves versions and addresses and supports other workflows', () => {
  const text = '(1) Check 192.0.2.42. (2) Ship v3.4.2. Next steps: Update docs.';
  assert.deepEqual(resultParts(text), { intro: '', items: ['Check 192.0.2.42.', 'Ship v3.4.2.'], closing: 'Next steps: Update docs.' });
  assert.deepEqual(resultSentences('Ship v3.4.2. Check 192.0.2.42.'), ['Ship v3.4.2.', 'Check 192.0.2.42.']);
});

test('ordinary text and isolated or ambiguous numbers stay intact', () => {
  for (const intro of ['All done.\nNothing pending.', 'See (1) below.', '(1) A (3) C', 'sum(1) + sum(2)']) {
    assert.deepEqual(resultParts(intro), { intro, items: [], closing: '' });
  }
});

test('emphasis uses only words from the report', () => {
  assert.equal(reportLabel('Coverage is still partial.'), 'Coverage');
  assert.equal(reportLabel('Three records were created.'), 'Three records were created');
  assert.equal(reportLabel('We need to retry the import.'), 'We need to retry the import.');
  assert.equal(reportLabel('Last run at 15:45.'), undefined);
});
