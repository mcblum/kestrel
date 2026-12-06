// Which followup items marking sessions complete offers to check off (ui/src/followups/completion.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FollowupRow } from '@kestrel/server/followups';
import { indexNow, itemsStartedFrom } from '../src/followups/started-from.ts';

const row = (id: string, items: FollowupRow['items'], archived = false) => ({ id, title: id, turn: id, sessionId: null, sessionTitle: '', projectId: null, archived: false, replyId: null, at: 0, items, ...(archived ? { followupArchived: true } : {}) }) as FollowupRow;

test('offers only the unchecked items the completed sessions were started from, in followups still listed', () => {
  const rows = [
    row('a', [{ text: 'mine', checked: false, launchedSessionId: 's1' }, { text: 'done', checked: true, launchedSessionId: 's1' }, { text: 'other', checked: false, launchedSessionId: 's9' }]),
    row('b', [{ text: 'archived', checked: false, launchedSessionId: 's1' }], true),
  ];
  assert.deepEqual(itemsStartedFrom(rows, ['s1']).map((p) => [p.row.id, p.index, p.text]), [['a', 0, 'mine']]);
  assert.deepEqual(itemsStartedFrom(rows, ['s2']), []);
});

test('finds an item again by what it started after the list is reordered, never by its old index', () => {
  const before = row('a', [{ text: 'mine', checked: false, launchedSessionId: 's1', launchKey: 'k1' }, { text: 'other', checked: false }]);
  const [pending] = itemsStartedFrom([before], ['s1']);
  const after = row('a', [{ text: 'other', checked: false }, { text: 'mine', checked: false, launchedSessionId: 's1', launchKey: 'k1' }]);
  assert.equal(pending!.index, 0);
  assert.equal(indexNow(after, pending!), 1);
  assert.equal(indexNow(row('a', [{ text: 'other', checked: false }]), pending!), -1);
});
