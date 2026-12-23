// Release lines' agent tools (release-lines-plan.md, B.7), one definition for Claude, Codex and OpenCode (the Kestrel
// tool server). `release_lines` reads the session's project's lines. `backport` and `cut_release` never act: each raises
// a card in the session's conversation, and the user's press is the action, carried out through the same operations as
// every other trigger (held-ops.ts `releaseOps`), on whichever computer holds the project.
import type { ToolResult } from '@kestrel/agent-contract';
import type { HostKind } from '@kestrel/agent-contract/core';
import { hostTerms, requestNumber } from '@kestrel/agent-contract/core';
import { checkBackportStart, checkCutStart, checkTagPush, type ReleaseLineConfig, type TagPushed, type TagPushRequest, type BackportRequest, type BackportStarted, type CutRequest, type CutStarted, type ReleaseLineView } from '@kestrel/agent-contract/projects';
import { tagForText } from '@kestrel/release-lines';
import type { Suggestion } from '@kestrel/agent-contract/core';
import type { Pressed, Proposal, SuggestionKind } from '../suggestions/registry.ts';

export const BACKPORT_CARD = 'backport';
export const CUT_CARD = 'release-cut';
/** Raised for a project released by a tag; it names the tag and the whole commit id the press confirms. */
export const TAG_CARD = 'release-tag';

export interface ReleaseOps {
  views(projectId: string): Promise<ReleaseLineView[]>;
  backport(req: BackportRequest): Promise<BackportStarted>;
  cut(req: CutRequest): Promise<CutStarted>;
  tag(req: TagPushRequest): Promise<TagPushed>;
}

export interface ReleaseToolDeps {
  /** The session's project; null when it has none. */
  projectOf(sessionId: string): Promise<string | null>;
  configOf(projectId: string): Promise<ReleaseLineConfig | null>;
  /** The host of the project's origin; null when it has none Kestrel works with. */
  hostOf(projectId: string): Promise<HostKind | null>;
  ops: ReleaseOps;
  /** Raises a Kestrel card in the session's conversation. */
  raise(args: Record<string, unknown>): Promise<void>;
}

const error = (text: string): ToolResult => ({ isError: true, text });
const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The request a tool call names: its number, or the number at the end of its link. */
function requestNumberOf(given: unknown): number | null {
  const text = typeof given === 'number' ? String(given) : typeof given === 'string' ? given.trim() : '';
  const found = /^[#!]?(\d{1,9})$/.exec(text) ?? /^https:\/\/\S+\/(?:pull|merge_requests)\/(\d{1,9})\/?$/.exec(text);
  const n = found ? Number(found[1]) : NaN;
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

const requestName = (ref: { host: HostKind; number: number }): string => `${hostTerms(ref.host).short} ${requestNumber(hostTerms(ref.host), ref.number)}`;

export function releaseTools(sessionId: string, deps: ReleaseToolDeps) {
  const project = async (): Promise<string> => {
    const id = await deps.projectOf(sessionId);
    if (!id) throw new Error('This session has no project, so it has no release lines.');
    return id;
  };
  return {
    async releaseLines(_args: Record<string, never>): Promise<ToolResult> {
      try {
        return { text: JSON.stringify({ lines: await deps.ops.views(await project()) }) };
      } catch (e) {
        return error(reasonOf(e));
      }
    },
    async backport(args: { request: string | number; to: string; bump?: string }): Promise<ToolResult> {
      try {
        const projectId = await project();
        const number = requestNumberOf(args.request);
        if (number === null) return error('Name the merged request by its number or its link.');
        const host = await deps.hostOf(projectId);
        if (!host) return error('This project\'s origin is not on GitHub or GitLab, so it has no requests to backport.');
        const checked = checkBackportStart({ projectId, request: { host, number }, line: args.to, bump: args.bump ?? 'none', fromSession: sessionId });
        if (!checked.ok) return error(checked.reason);
        await deps.raise({ kind: BACKPORT_CARD, ...checked.value });
        return { text: 'The backport card is shown. The user ships it with a click. End your turn.' };
      } catch (e) {
        return error(reasonOf(e));
      }
    },
    async cutRelease(args: { line: string; version: string }): Promise<ToolResult> {
      try {
        const checked = checkCutStart({ projectId: await project(), line: args.line, version: args.version });
        if (!checked.ok) return error(checked.reason);
        const source = (await deps.configOf(checked.value.projectId))?.version;
        if (source?.from === 'tag') return await raiseTag(deps, checked.value, source.pattern);
        await deps.raise({ kind: CUT_CARD, ...checked.value });
        return { text: 'The release cut card is shown. The user cuts it with a click. End your turn.' };
      } catch (e) {
        return error(reasonOf(e));
      }
    },
  };
}

/** A cut that is a tag: the card names the tag and the commit the line is at now, which is what the press confirms. */
async function raiseTag(deps: ReleaseToolDeps, cut: CutRequest, pattern: string): Promise<ToolResult> {
  const tag = tagForText(pattern, cut.version);
  if (!tag.ok) return error(tag.reason);
  const line = (await deps.ops.views(cut.projectId)).find((v) => v.branch === cut.line);
  if (!line) return error(`There is no line ${cut.line} on the project's host. release_lines lists them.`);
  const checked = checkTagPush({ projectId: cut.projectId, line: cut.line, version: cut.version, tag: tag.value, sha: line.head, confirmed: { tag: tag.value, sha: line.head } });
  if (!checked.ok) return error(checked.reason);
  const { confirmed: _confirmed, ...shown } = checked.value;
  await deps.raise({ kind: TAG_CARD, ...shown });
  return { text: `The card to create and push the tag ${tag.value} at ${line.head} is shown. Only the user's click pushes it, as that may publish the release. End your turn.` };
}

/** The card's own words are what a press confirms: the tag and commit it was shown with. */
const tagOnCard = (payload: Record<string, unknown>) => checkTagPush({ ...payload, confirmed: { tag: payload.tag, sha: payload.sha } });

/** The cards: shown from the tool's checked arguments, carried out only when the user presses. */
export function releaseCardKinds(ops: ReleaseOps): SuggestionKind[] {
  const backport: SuggestionKind = {
    kind: BACKPORT_CARD,
    dismiss: 'skip',
    kestrelOnly: true,
    async propose(_ctx, payload): Promise<Proposal> {
      const checked = checkBackportStart(payload);
      if (!checked.ok) return { type: 'refuse', reason: checked.reason };
      const v = checked.value;
      return { type: 'show', draft: { title: `Ship ${requestName(v.request)} to ${v.line}`, payload: { ...v }, buttons: [{ id: 'ship', label: `Ship to ${v.line}`, primary: true }] }, apply: 'ship' };
    },
    async press(_ctx, suggestion: Suggestion, button): Promise<Pressed> {
      if (button !== 'ship') return { state: 'dismissed', line: 'Not shipped' };
      const checked = checkBackportStart(suggestion.payload);
      if (!checked.ok) return { state: 'expired', line: checked.reason };
      const started = await ops.backport(checked.value);
      return { state: 'answered', line: `Backport of ${requestName(checked.value.request)} to ${checked.value.line} started on ${started.branch}${started.request ? `: ${started.request.url}` : ''}` };
    },
  };
  const cut: SuggestionKind = {
    kind: CUT_CARD,
    dismiss: 'skip',
    kestrelOnly: true,
    async propose(_ctx, payload): Promise<Proposal> {
      const checked = checkCutStart(payload);
      if (!checked.ok) return { type: 'refuse', reason: checked.reason };
      const v = checked.value;
      return { type: 'show', draft: { title: `Cut ${v.version} on ${v.line}`, payload: { ...v }, buttons: [{ id: 'cut', label: `Cut ${v.version}`, primary: true }] }, apply: 'cut' };
    },
    async press(_ctx, suggestion: Suggestion, button): Promise<Pressed> {
      if (button !== 'cut') return { state: 'dismissed', line: 'Not cut' };
      const checked = checkCutStart(suggestion.payload);
      if (!checked.ok) return { state: 'expired', line: checked.reason };
      const started = await ops.cut(checked.value);
      return { state: 'answered', line: `Release cut ${started.version} on ${checked.value.line} committed on ${started.branch}; its request opens against ${checked.value.line}.` };
    },
  };
  const tag: SuggestionKind = {
    kind: TAG_CARD,
    dismiss: 'skip',
    kestrelOnly: true,
    async propose(_ctx, payload): Promise<Proposal> {
      const checked = tagOnCard(payload);
      if (!checked.ok) return { type: 'refuse', reason: checked.reason };
      const { confirmed: _confirmed, ...v } = checked.value;
      // No `apply`: nothing but the user's own click may push a tag, whatever the session's permission mode.
      return { type: 'show', draft: { title: `Push ${v.tag} from ${v.line}`, reason: `Commit ${v.sha}. Pushing this tag may publish immediately. There is no pull request, and deleting the tag won’t undo a publication.`, payload: { ...v }, buttons: [{ id: 'push', label: 'Create and push tag', primary: true }] } };
    },
    async press(_ctx, suggestion: Suggestion, button): Promise<Pressed> {
      if (button !== 'push') return { state: 'dismissed', line: 'Not pushed' };
      const checked = tagOnCard(suggestion.payload);
      if (!checked.ok) return { state: 'expired', line: checked.reason };
      const pushed = await ops.tag(checked.value);
      return { state: 'answered', line: `${pushed.tag} ${pushed.existed ? 'was already' : 'is'} on the host at ${pushed.sha.slice(0, 12)}.` };
    },
  };
  return [backport, cut, tag];
}
