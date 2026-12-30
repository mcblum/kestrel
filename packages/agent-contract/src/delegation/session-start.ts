// A session started on this computer by another device of the account, from a blank page (A8 in
// account-sessions.md, section 11; stage 6, its phone part): what it may pick from, and what its pick
// becomes. The machine checks it as its own New session box's start is checked; the only differences are
// the machine's switch (prefs.ts) and that the mode is never Bypass. Pure.
import type { ModelOption } from '../agents/types.ts';
import type { Agent } from '../core/model.ts';
import { AGENT_LABEL, SELECTABLE_AGENTS } from '../core/model.ts';
import { effortLabel, fitToModel, menuRows, modelLabel, modelToSend, offeredModels, optionFor, rowIdFor } from '../agents/model-choice.ts';
import { Refused } from '../core/refused.ts';
import { remoteStartPermission, type PermissionLevel } from '../core/permissions.ts';
import { choicesFor, startControls, storedRemembered, remembered } from '../agents/sticky-controls.ts';
import type { ModelPreset } from '../agents/who-does-what.ts';
import { MAX_OFFERED_FORMER, type RemoteFormerModel, type RemoteStartChoices, type RemoteStartModel, type RemoteStartProject, type RemoteStartProvider } from '../computers/machine-offers.ts';

/** The modes another device may start a session in: Manual and Auto. Bypass is chosen at the machine. */
export const REMOTE_START_MODES = ['ask', 'auto'] as const satisfies readonly PermissionLevel[];
export type RemoteStartMode = (typeof REMOTE_START_MODES)[number];

/** What a start asked from another device picks. Neither `presetId` nor `agent`: what this computer's New session box would start with. */
export interface RemoteStartPick {
  presetId?: string;
  agent?: Agent;
  /** A model of `agent`, one of its `models` in `providers` (Matt, 2026-11-25). Only with `agent`. */
  model?: string;
  /** The user picked `model`, so an empty id is Default. Absent: `''` may be the preselected row of a client from before `saved`. */
  modelPicked?: boolean;
  /** The effort and fast mode picked with `model`. Absent: what this computer remembers for the agent. */
  effort?: string;
  fast?: boolean;
  /** Absent: the mode this computer's New session box would start in, never Bypass. */
  mode?: RemoteStartMode;
}

/** What `session.start` hands the runtime, beside the project, the message and its photos. */
export interface RemoteStartRun {
  agent: Agent;
  model?: string;
  effort?: string;
  fast?: boolean;
  permission: PermissionLevel;
  /** A preset or an agent was picked on the phone: the session keeps that when it leads, as a pick at the desk does. */
  modelChosen?: true;
}

export type { RemoteStartChoices, RemoteStartMissing, RemoteStartModel, RemoteStartProject, RemoteStartProvider } from '../computers/machine-offers.ts';

/** What the desk knows of one agent: whether it can start now (and why not), and the one model list it keeps for it. */
export interface AgentModels {
  agent: Agent;
  available: boolean;
  reason?: string;
  /** With the ids it no longer lists (`former`), so a choice saved under one is still placed. */
  models: readonly ModelOption[];
  /** The agent itself gave the list. */
  fromSdk?: boolean;
}

const DEFAULT_ROW: RemoteStartModel = { id: '', name: 'Default' };

/** An agent that cannot start here, in words naming this computer when it gave none. */
const cannotStart = (a: AgentModels, here: string): string => a.reason?.trim() || `${AGENT_LABEL[a.agent]} cannot start a session on ${here} now.`;

const startModel = (option: ModelOption, more = false): RemoteStartModel => ({ id: option.id, name: option.label, ...(more ? { more: true as const } : {}), ...(option.efforts?.length ? { efforts: [...option.efforts] } : {}), ...(option.fast ? { fast: true as const } : {}), ...(option.resolves && option.resolves !== option.id ? { resolves: option.resolves } : {}) });

function providerOf(a: AgentModels, r: ReturnType<typeof storedRemembered>): RemoteStartProvider {
  const rows = menuRows(a.models).map(({ option, more }) => startModel(option, more));
  const models = rows.length > 0 ? rows : [DEFAULT_ROW];
  const saved = choicesFor(r, a.agent).model;
  // What is cut reads as gone, so the model saved here goes first, then Default, then what stands for a model still offered.
  const offered = offeredModels(a.models);
  const rank = (m: ModelOption): number => (m.id === saved ? 0 : m.id === '' ? 1 : !m.former || rowIdFor(a.models, m.id) !== undefined ? 2 : 3);
  const named = (list: readonly ModelOption[]) => list.map((m) => ({ m, at: rank(m) })).sort((x, y) => x.at - y.at).slice(0, MAX_OFFERED_FORMER).map(({ m }) => m);
  const also = named(offered.filter((m) => !models.some((row) => row.id === m.id))).map((m) => startModel(m));
  const former = named(a.models.filter((m) => m.former)).map((m): RemoteFormerModel => ({ id: m.id, name: m.label, ...(m.resolves ? { resolves: m.resolves } : {}) }));
  const ticked = rowIdFor(a.models, saved) ?? rowIdFor(a.models, '');
  const row = models.some((m) => m.id === ticked) ? ticked! : models[0]!.id;
  return { agent: a.agent, name: AGENT_LABEL[a.agent], models, default: row, ...(saved !== row && (saved !== '' || offered.some((m) => m.id === '')) ? { saved } : {}), ...(former.length > 0 ? { former } : {}), ...(also.length > 0 ? { also } : {}), ...(a.fromSdk ? { listed: true as const } : {}) };
}

/** What of the UI state the New session box's choices come from, as text: the same for a write that only moved tabs. */
export const rememberedSignature = (uiState: string | null): string => JSON.stringify(remembered(uiState));

const filled = (model: string, effort: string, fast: boolean) => ({ ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(fast ? { fast: true } : {}) });

/** The New session box's choices here, as a phone is shown them; the mode never Bypass. */
export function deskStart(uiState: string | null): RemoteStartChoices['start'] {
  const c = startControls(remembered(uiState));
  return { agent: c.agent, model: c.model ?? '', effort: c.effort ?? '', fast: c.fast === true, permission: remoteStartPermission(c.permission) };
}

export function remoteStartChoices(here: string, allowed: boolean, refusal: string, presets: ModelPreset[], uiState: string | null, agents: readonly AgentModels[], projects: RemoteStartProject[] = []): RemoteStartChoices {
  const r = remembered(uiState);
  return {
    here,
    allowed,
    ...(allowed ? {} : { refusal }),
    agents: [...SELECTABLE_AGENTS],
    presets,
    start: deskStart(uiState),
    providers: agents.filter((a) => a.available).map((a) => providerOf(a, r)),
    missing: agents.filter((a) => !a.available).map((a) => ({ agent: a.agent, name: AGENT_LABEL[a.agent], reason: cannotStart(a, here) })),
    projects,
  };
}

/** A model that is not one of the agent's here, in words naming this computer. */
export const notAModel = (agent: Agent, here: string): string => `That model is not one of the models ${AGENT_LABEL[agent]} offers on ${here}. Pick another.`;
export const MODEL_WITHOUT_AGENT = 'Say which agent the model is for.';

/** No such preset here, in words naming this computer. */
export const noSuchPreset = (here: string): string => `That preset is not on ${here} any more. Pick another.`;

/**
 * The id a start asked from another device runs on, as the same choice made here would: a listed id as it is, though the
 * menu shows it as another row; an id from an older menu as the same model is listed now, or as it was picked when only
 * Default stands for that model. Undefined for a model that is not offered.
 */
function startId(models: readonly ModelOption[], picked: string): string | undefined {
  const offered = offeredModels(models);
  if (offered.some((m) => m.id === picked) || (picked === '' && offered.length === 0)) return picked;
  return picked !== '' && rowIdFor(models, picked) !== undefined ? modelToSend(models, picked) : undefined;
}

/** The model and the effort an agent named for a session because the user asked for them (`delegate`, `spawn`, `handoff`): each alone, or both. */
export interface AskedRun { model?: string; effort?: string }

/** What a tool call asks for, blanks left out; null when it names neither. */
export function askedRun(given: AskedRun | undefined): AskedRun | null {
  const [model, effort] = [given?.model?.trim(), given?.effort?.trim()];
  return model || effort ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : null;
}

/** The effort level meant by an id or by the name the user sees, in any case. */
export const effortNamed = (levels: readonly string[], given: string): string | undefined =>
  levels.find((level) => [level, effortLabel(level)].some((name) => name.toLowerCase() === given.toLowerCase()));

/** The id of the model meant: an id as a start names one, else an id, then the name the provider gave it, in any case. Undefined when two are meant. */
export function modelNamed(models: readonly ModelOption[], given: string): string | undefined {
  const exact = startId(models, given);
  if (exact !== undefined) return exact;
  const meant = (nameOf: (m: ModelOption) => string | undefined): ModelOption[] => offeredModels(models).filter((m) => m.id !== '' && nameOf(m)?.toLowerCase() === given.toLowerCase());
  const byId = meant((m) => m.id);
  const found = byId.length > 0 ? byId : meant((m) => m.label);
  return found.length === 1 ? found[0]!.id : undefined;
}

const named = (id: string, label: string): string => (label === id ? id : `${label} (${id})`);

/**
 * What a session runs on when its caller named a model, an effort or both: those, and for what was not named the `usual`,
 * less what the model cannot take. What cannot be run is refused with what can be named; never another in its place.
 */
export function namedRun(agent: Agent, known: AgentModels | undefined, asked: AskedRun, usual: { model?: string; effort?: string; fast?: boolean }, here: string): { model: string; effort?: string; fast?: boolean } {
  if (known && !known.available) throw new Refused(cannotStart(known, here));
  const models = known?.models ?? [];
  const label = AGENT_LABEL[agent];
  const end = 'Nothing was started. Tell the user.';
  const unread = (what: string): Refused => new Refused(`${label} has not said yet which ${what} it offers on ${here}, so what was asked for cannot be checked. ${end} Try again in a moment.`);
  const model = asked.model === undefined ? (usual.model ?? '') : modelNamed(models, asked.model);
  if (model === undefined) {
    if (!known?.fromSdk) throw unread('models');
    const list = offeredModels(models).filter((m) => m.id !== '').map((m) => named(m.id, m.label)).join(', ');
    throw new Refused(`“${asked.model}” is not a model ${label} offers on ${here}. ${list ? `It offers: ${list}. ` : ''}${end}`);
  }
  if (asked.effort === undefined) return { model, ...speed(fitToModel(models, { model, effort: usual.effort ?? '', fast: usual.fast === true })) };
  const levels = optionFor(models, model)?.efforts ?? [];
  const effort = effortNamed(levels, asked.effort);
  if (effort === undefined) {
    if (!known?.fromSdk) throw unread('effort levels');
    const name = model === '' ? `${label}’s default model` : modelLabel(models, model, true);
    throw new Refused(levels.length ? `“${asked.effort}” is not an effort level ${name} takes on ${here}. It takes: ${levels.map((level) => named(level, effortLabel(level))).join(', ')}. ${end}` : `${name} takes no effort level on ${here}, so “${asked.effort}” cannot be used with it. ${end}`);
  }
  return { model, ...speed(fitToModel(models, { model, effort, fast: usual.fast === true })) };
}
const speed = ({ effort, fast }: { effort?: string; fast?: boolean }): { effort?: string; fast?: boolean } => ({ ...(effort ? { effort } : {}), ...(fast ? { fast: true } : {}) });

/**
 * What a pick becomes. A preset: its agent, model, effort and fast mode. An agent: what is remembered here
 * for it, or with `model` that model and what is remembered for the agent fitted to it, checked against the
 * agent's list (`agents`). Neither: the New session box's choices. The mode is the one picked, else the box's, never Bypass.
 */
export function remoteStartRun(pick: RemoteStartPick, presets: readonly ModelPreset[], uiState: string | null, here: string, agents: readonly AgentModels[] = []): RemoteStartRun {
  const r = remembered(uiState);
  const permissionOf = (fallback: PermissionLevel): PermissionLevel => pick.mode ?? remoteStartPermission(fallback);
  if (pick.presetId !== undefined) {
    const preset = presets.find((p) => p.id === pick.presetId);
    if (!preset) throw new Refused(noSuchPreset(here));
    return { agent: preset.agent, ...filled(preset.model, preset.effort, preset.fast), permission: permissionOf(choicesFor(r, preset.agent).permission), modelChosen: true };
  }
  if (pick.model !== undefined) {
    if (pick.agent === undefined) throw new Refused(MODEL_WITHOUT_AGENT);
    const known = agents.find((a) => a.agent === pick.agent);
    if (!known || !known.available) throw new Refused(known ? cannotStart(known, here) : notAModel(pick.agent, here));
    // The model saved here is started as saved while the agent has not said what it lists: nothing speaks against it.
    // An empty id with `modelPicked` is Default, picked by the user. Without it, it may be a client that does not know
    // `saved` sending the row it was told to preselect: while Default is how the saved model is shown, that is the saved model.
    const saved = choicesFor(r, pick.agent).model;
    const picked = pick.model === '' && !pick.modelPicked && saved !== '' && rowIdFor(known.models, saved) === '' ? saved : pick.model;
    const model = startId(known.models, picked) ?? (!known.fromSdk && picked === saved ? picked : undefined);
    if (model === undefined) throw new Refused(notAModel(pick.agent, here));
    const c = choicesFor(r, pick.agent);
    const fitted = fitToModel(known.models, { model, effort: pick.effort ?? c.effort, fast: pick.fast ?? c.fast });
    return { agent: pick.agent, ...filled(model, fitted.effort ?? '', fitted.fast === true), permission: permissionOf(c.permission), modelChosen: true };
  }
  if (pick.agent !== undefined) {
    const c = choicesFor(r, pick.agent);
    return { agent: pick.agent, ...filled(c.model, c.effort, c.fast), permission: permissionOf(c.permission), modelChosen: true };
  }
  const c = startControls(r);
  return { agent: c.agent, ...filled(c.model ?? '', c.effort ?? '', c.fast === true), permission: permissionOf(c.permission) };
}
