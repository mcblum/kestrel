import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adoptDraft, asideSlot, draftKeys, switchRefusal } from '../src/aside-draft.ts';

const store = (entries: Record<string, string>) => {
  const values = new Map(Object.entries(entries));
  return { values, get: (id: string) => values.get(id) ?? '', set: (id: string, text: string) => (text ? values.set(id, text) : values.delete(id)) };
};

test('a draft saved under the sidebar\'s session id moves to its slot; one already in the slot is kept', () => {
  const slot = asideSlot({ sessionId: 'p1', key: 'finding:c:f1' });
  const old = store({ a1: 'half a question' });
  assert.equal(adoptDraft(old, slot, 'a1'), slot);
  assert.equal(old.get(slot), 'half a question');
  assert.equal(old.values.has('a1'), false);
  const both = store({ a1: 'older', [slot]: 'newer' });
  assert.equal(adoptDraft(both, slot, 'a1'), slot);
  assert.equal(both.get(slot), 'newer');
  assert.equal(both.get('a1'), 'older');
});

test('a draft stays under the session id when storage refuses the copy (full), and the box reads and empties it there', () => {
  const slot = asideSlot({ sessionId: 'p1', key: 'k' });
  const full = store({ a1: 'keep me' });
  const refusing = { get: full.get, set: (id: string, text: string) => { if (id !== slot) full.set(id, text); } };
  const key = adoptDraft(refusing, slot, 'a1');
  assert.equal(key, 'a1');
  assert.equal(refusing.get(key), 'keep me');
  assert.equal(full.get(slot), '');
  // Sending or clearing it empties the entry the box read, so it does not come back.
  refusing.set(key, '');
  assert.equal(adoptDraft(refusing, slot, 'a1'), slot);
  assert.equal(full.get('a1'), '');
});

test('a draft storage could not move stays the box\'s through a swap to another agent, a refused first message and a reload', () => {
  const slot = asideSlot({ sessionId: 'p1', key: 'k' });
  const full = store({ a1: 'my question' });
  const refusing = { get: full.get, set: (id: string, text: string) => { if (id !== slot) full.set(id, text); } };
  const keys = draftKeys(refusing);
  const key = keys.keyOf(slot, 'a1');
  assert.equal(refusing.get(key), 'my question');
  refusing.set(key, ''); // sent: the box empties at once
  assert.equal(keys.follow(slot, 'a1', 'a2'), 'a2'); // made again with another agent: the key follows it
  assert.equal(keys.keyOf(slot, 'a2'), 'a2');
  refusing.set('a2', 'my question'); // the reply was refused: put back where the box reads now
  assert.equal(full.get('a1'), '');
  // A reload: a new resolver, the replacement's id. Storage is still full, so it reads the draft where it is.
  assert.equal(refusing.get(draftKeys(refusing).keyOf(slot, 'a2')), 'my question');
  // With room again, the move to the slot goes through.
  assert.equal(draftKeys(full).keyOf(slot, 'a2'), slot);
  assert.equal(full.get(slot), 'my question');
  assert.equal(full.get('a2'), '');
});

test('a sidebar given back with its own agent is not sent the message meant for another', () => {
  assert.equal(switchRefusal('codex', 'codex'), null);
  assert.match(switchRefusal('claude', 'codex') ?? '', /stays with Claude.*still in the box/);
});
