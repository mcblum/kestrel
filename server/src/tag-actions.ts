// A tag renamed or removed everywhere (Matt, 2026-11-29: "double click a tag in the sidebar to rename it", "right
// click and, essentially, discard the tag, removing it from all sessions on which it was tagged"; "tags are
// account-based, all the views see the same thing"). One action each, never one request per session:
//   - this computer's sessions are changed in one write (`Workspace.retagSessions`), archived ones too;
//   - a session another computer runs is the account's arrangement: its tags field is stamped here
//     (`ArrangementStore.setElsewhere`, as arrange-elsewhere.ts does for one tag), nothing asked of that computer;
//   - the tag's colour (Settings → Colours) and its place in the tag order go with it.
// A session another computer keeps off Kestrel Connect never reaches this computer's view, so it is left as it is.
//
//   PATCH  /api/tags/:tag   { name }                         renames it; 200 { tag, sessionIds }
//   DELETE /api/tags/:tag                                    takes it off every session; 200 TagRemoval
//   POST   /api/tags/:tag   { sessionIds, colour?, place? }  puts it back on those sessions (Undo); 200 { sessionIds }
import type { ColourPrefs } from './colours/prefs.ts';
import { Refused, subtreeIds } from '@kestrel/agent-contract/core';
import { decodedSegment } from './request-fields.ts';
import { arrangedElsewhere, sessionField } from './shared/account-arrangement.ts';
import type { FieldValue } from '@kestrel/agent-contract/sidebar';
import { isPaletteColour } from '@kestrel/navigation';
import { addTag, hasTag, orderWithTag, parseTag, removeTag, renamedOrder, renameTag, tagKey, type TagRemoval } from '@kestrel/session-tags';
import type { Workspace } from './workspace.ts';

export interface TagDeps {
  workspace: Workspace;
  /** Settings → Colours; absent where nothing keeps colours (a tag then has none to carry). */
  colours?: ColourPrefs | null;
}


const parsed = (raw: unknown): string => {
  const p = parseTag(raw);
  if ('reason' in p) throw new Refused(p.reason);
  return p.tag;
};

/**
 * Every session in the view that another computer runs, with its tags changed by `change`, stamped as the account's in
 * one write; returns their ids. `ids` limits it to those sessions.
 */
async function retagElsewhere(workspace: Workspace, change: (tags: readonly string[]) => readonly string[], ids?: ReadonlySet<string>): Promise<string[]> {
  const view = await workspace.view();
  const fields: Record<string, FieldValue> = {};
  const out: string[] = [];
  for (const s of view.sessions) {
    if (!s.runsOn || (ids && !ids.has(s.id))) continue;
    const after = change(s.tags);
    if (after === s.tags) continue;
    fields[sessionField(s.id, 'tags')] = after.length > 0 ? [...after] : null;
    out.push(s.id);
  }
  if (out.length > 0) await workspace.arrangement.setElsewhere(fields);
  return out;
}

/** The text a tag is written in on the sessions that have it (the case it was first typed in), or null when none has it. */
async function tagAsWritten(workspace: Workspace, tag: string): Promise<string | null> {
  const view = await workspace.view();
  for (const s of [...view.sessions, ...view.archived.sessions]) {
    const found = s.tags.find((t) => tagKey(t) === tagKey(tag));
    if (found) return found;
  }
  return null;
}

/**
 * Renames `from` to `to` on every session that has it. Renaming to a tag another one already is merges the two: each
 * session ends with that tag once. Its colour and its place in the tag order follow it (the other tag's own win).
 */
export async function renameTagEverywhere(deps: TagDeps, rawFrom: unknown, rawTo: unknown): Promise<{ tag: string; sessionIds: string[] }> {
  const from = parsed(rawFrom);
  const to = parsed(rawTo);
  if (from === to) return { tag: to, sessionIds: [] };
  const { workspace } = deps;
  const here = await workspace.retagSessions((_id, tags) => renameTag(tags, from, to));
  const there = await retagElsewhere(workspace, (tags) => renameTag(tags, from, to));
  if (tagKey(from) !== tagKey(to)) {
    await deps.colours?.update((current) => {
      const colour = current.tags[tagKey(from)];
      if (!colour) return current;
      const { [tagKey(from)]: _gone, ...rest } = current.tags;
      return { ...current, tags: { ...rest, [tagKey(to)]: rest[tagKey(to)] ?? colour } };
    });
    await workspace.arrangement.setOrders((orders) => (orders.tagOrder?.includes(tagKey(from)) ? { tagOrder: renamedOrder(orders.tagOrder, from, to) } : {}));
  }
  return { tag: to, sessionIds: [...here, ...there] };
}

/** Takes `tag` off every session that has it, with its colour and its place in the tag order; what it took is the answer, for Undo. */
export async function removeTagEverywhere(deps: TagDeps, rawTag: unknown): Promise<TagRemoval> {
  const given = parsed(rawTag);
  const { workspace } = deps;
  const tag = (await tagAsWritten(workspace, given)) ?? given;
  const here = await workspace.retagSessions((_id, tags) => removeTag(tags, tag));
  const there = await retagElsewhere(workspace, (tags) => removeTag(tags, tag));
  const colour = (await deps.colours?.current())?.tags[tagKey(tag)] ?? null;
  if (colour) await deps.colours?.update((current) => ({ ...current, tags: Object.fromEntries(Object.entries(current.tags).filter(([k]) => k !== tagKey(tag))) }));
  let place: number | null = null;
  await workspace.arrangement.setOrders((orders) => {
    const at = orders.tagOrder?.indexOf(tagKey(tag)) ?? -1;
    if (at === -1) return {};
    place = at;
    return { tagOrder: orders.tagOrder!.filter((k) => k !== tagKey(tag)) };
  });
  return { tag, sessionIds: [...here, ...there], colour, place };
}

/** Undo of Remove tag: the same action the other way. Puts `tag` back on exactly `sessionIds`, with its colour and place. */
export async function putTagBack(deps: TagDeps, back: { tag: unknown; sessionIds: unknown; colour?: unknown; place?: unknown }): Promise<{ sessionIds: string[] }> {
  const tag = parsed(back.tag);
  if (!Array.isArray(back.sessionIds) || !back.sessionIds.every((id) => typeof id === 'string')) throw new Refused('sessionIds must be a list of session ids.');
  const ids = back.sessionIds as string[];
  const { workspace } = deps;
  const here = await workspace.retagSessions((_id, tags) => (hasTag(tags, tag) ? tags : addTag(tags, tag)), ids);
  const there = await retagElsewhere(workspace, (tags) => addTag(tags, tag), new Set(ids));
  if (isPaletteColour(back.colour)) {
    const colour = back.colour;
    await deps.colours?.update((current) => (current.tags[tagKey(tag)] ? current : { ...current, tags: { ...current.tags, [tagKey(tag)]: colour } }));
  }
  const place = typeof back.place === 'number' && Number.isInteger(back.place) ? back.place : null;
  if (place !== null) await workspace.arrangement.setOrders((orders) => ({ tagOrder: orderWithTag(orders.tagOrder ?? [], tag, place) }));
  return { sessionIds: [...here, ...there] };
}

/**
 * A yes to a tag card covers the sessions under it too (suggestions/tag-kind.ts): puts `tag` on every session below `id`
 * in its delegate tree that lacks it, on whichever computer each runs. Returns the ones it was put on, for Undo.
 */
export async function tagSessionsUnder(workspace: Workspace, id: string, tag: string): Promise<string[]> {
  const below = subtreeIds(id, (await workspace.view()).links).filter((each) => each !== id);
  if (below.length === 0) return [];
  const here = await workspace.retagSessions((_id, tags) => addTag(tags, tag), below);
  const there = await retagElsewhere(workspace, (tags) => addTag(tags, tag), new Set(below));
  return [...here, ...there];
}

/**
 * Undo of `tagSessionsUnder`: takes `tag` off exactly `ids`. One another computer runs is read from the account's book,
 * where its tag was put, not from the view: it may have been archived since, itself or with its project.
 */
export async function untagSessions(workspace: Workspace, ids: readonly string[], tag: string): Promise<void> {
  await workspace.retagSessions((_id, tags) => removeTag(tags, tag), ids);
  const state = await workspace.state();
  const own = new Set([...state.sessions, ...state.archived.sessions].map((s) => s.id));
  await workspace.arrangement.fieldTransaction(async (_tx, book, fields) => {
    for (const id of ids) {
      const tags = own.has(id) ? undefined : arrangedElsewhere(book, id).tags;
      if (!tags || !hasTag(tags, tag)) continue;
      const after = removeTag(tags, tag);
      fields[sessionField(id, 'tags')] = after.length > 0 ? [...after] : null;
    }
  });
}

type ReadBody = () => Promise<Record<string, unknown>>;

/** The tag routes, or null when the request is not one. */
export async function tagRoute(parts: readonly string[], method: string, read: ReadBody, deps: TagDeps): Promise<{ status: number; body: unknown } | null> {
  if (parts[1] !== 'tags' || parts.length !== 3) return null;
  const tag = decodedSegment(parts[2]!);
  if (method === 'PATCH') return { status: 200, body: await renameTagEverywhere(deps, tag, (await read()).name) };
  if (method === 'DELETE') return { status: 200, body: await removeTagEverywhere(deps, tag) };
  if (method === 'POST') {
    const body = await read();
    return { status: 200, body: await putTagBack(deps, { tag, sessionIds: body.sessionIds, colour: body.colour, place: body.place }) };
  }
  return null;
}
