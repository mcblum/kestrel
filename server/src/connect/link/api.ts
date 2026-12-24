// HTTP routes for Settings → Connections → Kestrel Connect. Behind the same token, Origin and Host
// checks as every route; no Kestrel tool and no paired device reaches them (they are not in
// CONNECT_OPS), so only the user at the desk signs in, out, or turns Connect on.
//
//   GET    /api/connect                       200 ConnectView
//   PATCH  /api/connect           { enabled }  200 ConnectView | 400 | 409 { error }
//   POST   /api/connect/sign-in                200 { url }: open it in the browser | 409 { error }
//   DELETE /api/connect/sign-in                204: the sign-in under way is cancelled
//   POST   /api/connect/sign-out               200 ConnectView
//   POST   /api/connect/join                   200 ConnectView: this computer asks again to be let in | 409
//   POST   /api/connect/join/confirm  { code }  200 ConnectView: the second code, shown on the device that let this one in (step 8a) | 400 | 409
//   POST   /api/connect/join/cancel            200 ConnectView: the key offered is not kept | 409
//   POST   /api/connect/requests/:id/open      200 ConnectView: start letting that device in (its code is typed next) | 409
//   POST   /api/connect/requests/:id/code { code }  200 ConnectView: the code shown on the device; right lets it in | 400 | 409
//   POST   /api/connect/requests/:id/refuse    200 ConnectView: Not me | 409
//   POST   /api/connect/requests/:id/dismiss   200 ConnectView: the second code was typed; stop showing it | 409
//   PATCH  /api/connect/name  { name }    200 ConnectView: this computer's name ('' is its host name); kept here, sent to the service when it can be | 400 | 409
//   PATCH  /api/connect/devices/:id { name }  200 ConnectView: renames a device of the account (a label only) | 400 | 409
//   POST   /api/connect/devices/:id/update     200 UpdateNowAnswer: Update now on a worker node (`node.update`, worker-nodes.md 4.2) | 409 | 503
//   POST   /api/connect/devices/:id/settings { key, value }  200 NodePublished: one setting of a worker node (`node.settings.set`, section 10) | 400 | 409 | 503
//   POST   /api/connect/devices/:id/restart    200 NodeRestartAnswer: Restart a worker node (`node.restart`, section 10) | 409 | 503
//   DELETE /api/connect/devices/:id            200 ConnectView: that device's access ends at once, it leaves the account, the key rotates | 409
//   PATCH  /api/connect/held  { keptOff?, attachments? }  200 ConnectView: what is no longer held is deleted | 400 | 409
//   GET    /api/connect/recovery               200 { words }: from this computer, which holds the key | 409
//   POST   /api/connect/recovery  { words }    200 ConnectView: this computer is let in with the words | 409
//   POST   /api/connect/recovery/put-away      200 ConnectView: the new words were written down
//   GET    /api/connect/setup                  200 SetupList: Set up this computer, built from every computer's set-up record | 409
//   POST   /api/connect/setup/record           204: Connections was opened; this computer's set-up record is written again if it changed
//   POST   /api/connect/setup/dismiss { ids, dismissed }  200 SetupList: lines dismissed or restored on this computer | 400 | 409
//   GET    /api/connect/setup/runs             200 SetupRuns: how each line run since the page opened stands
//   POST   /api/connect/setup/run { line, input? } | { section }  200 RunReport: carried out by the server from its own list | 409 { error }
//   POST   /api/connect/setup/undo { token }   204: what that run did is put back, where Kestrel can | 409
//   DELETE /api/connect/setup/runs             204: the page was left; results from before go
//   POST   /api/connect/setup/copy { line, from }  200 CopyReport: a line's missing values copied from that computer, on Allow there; names only | 400 | 409
//   GET    /api/connect/setup/value-requests   200 ValueRequestView[]: other computers' requests waiting on the person here; names only
//   POST   /api/connect/setup/value-requests/:id { allow }  200 { sent: SentReport | null }: Allow reads and sends the values; Deny sends nothing | 400 | 409
//   GET    /api/connect/setup/sent             200 SentEntry[]: what this computer sent, by name (onboarding.md 19.14)
//   DELETE /api/connect/setup/sent             200 { undo }: the record is emptied; the token puts it back
//   POST   /api/connect/setup/sent/restore { token }  200 SentEntry[]: Undo of the above | 409
import { Refused } from '@kestrel/agent-contract/core';
import { failedRemoteAction, type ActionAnswer } from '../../sessions/remote-actions.ts';
import type { NodeSettingsOps } from '../../node-settings/service.ts';
import type { KestrelConnect } from './connect.ts';
import type { AccountOffers } from '../../account-offers.ts';
import { unknownThere, type ConnectOp } from '@kestrel/agent-contract/connect';
import { isComputerKind, type ConnectDevice } from '@kestrel/agent-contract/connect';
import { asNodePublished } from '@kestrel/agent-contract/computers';
import { asComputerPublished, asDesktopUpdateSettings, computerSettingRefusal, isComputerSettingKey, isNodeSettingKey, UPDATE_SETTING } from '@kestrel/agent-contract/computers';
import { SETUP_GROUPS, type SetupGroup } from '@kestrel/setup';
import type { SetupSteps } from '../../setup-actions/steps.ts';
import { computerMcpRoute } from '../../mcp-servers/computer-route.ts';
import { vaultId, vaultCreate, vaultChange, vaultRevision } from '@kestrel/agent-contract/connect';

export type ConnectAnswer = { status: number; body?: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;

const SECTIONS: readonly string[] = SETUP_GROUPS.map((g) => g.id);

/** Local settings only. Inventory and writes return metadata. Reveal reads this computer's granted copy. */
async function vaultRoute(parts: readonly string[], method: string, readBody: ReadBody, vault: NonNullable<KestrelConnect['secretSync']>): Promise<ConnectAnswer | null> {
  if (parts.length === 3 && method === 'GET') return { status: 200, body: await vault.view() };
  if (parts.length === 3 && method === 'POST') {
    const { local, ...body } = await readBody();
    if (!local || local !== vault.local()) throw new Refused('The Vault account changed. Open Vault again.');
    const request = vaultCreate.safeParse(body);
    if (!request.success) return { status: 400, body: { error: 'Enter a valid name, scope, and value up to 16,384 characters.' } };
    return { status: 201, body: await vault.create(request.data) };
  }
  const id = vaultId.safeParse(parts[3]);
  if (id.success && parts.length === 4 && method === 'DELETE') {
    const { local, revision } = await readBody();
    if (!local || local !== vault.local()) throw new Refused('The Vault account changed. Open Vault again.');
    const request = vaultRevision.safeParse(revision);
    if (!request.success) return { status: 400, body: { error: 'Refresh the secret’s revision.' } };
    await vault.remove(id.data, request.data);
    return { status: 204 };
  }
  if (id.success && parts.length === 5 && parts[4] === 'reveal' && method === 'POST') {
    const { local, revision } = await readBody();
    if (!local || local !== vault.local()) throw new Refused('The Vault account changed. Open Vault again.');
    const request = vaultRevision.safeParse(revision);
    if (!request.success) return { status: 400, body: { error: 'Refresh the secret’s revision.' } };
    return { status: 200, body: vault.reveal(id.data, request.data) };
  }
  if (id.success && parts.length === 4 && method === 'PUT') {
    const { local, ...body } = await readBody();
    if (!local || local !== vault.local()) throw new Refused('The Vault account changed. Open Vault again.');
    const request = vaultChange.safeParse(body);
    if (!request.success) return { status: 400, body: { error: 'Use a valid name, access selection, and replacement value up to 16,384 characters.' } };
    const item = await vault.change(id.data, request.data);
    if ('edit' in request.data) return { status: 200, body: item };
    return { status: 204 };
  }
  return null;
}

/** Set up this computer's own routes: dismiss, run, undo. Only from the window; a phone has no operation for them. */
async function setupStepRoute(part: string, method: string, readBody: ReadBody, steps: SetupSteps): Promise<ConnectAnswer | null> {
  if (part === 'runs' && method === 'GET') return { status: 200, body: steps.runs() };
  if (part === 'runs' && method === 'DELETE') {
    steps.forget();
    return { status: 204 };
  }
  if (method !== 'POST') return null;
  const body = await readBody();
  if (part === 'dismiss') {
    if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== 'string') || typeof body.dismissed !== 'boolean') return { status: 400, body: { error: 'ids must list lines and dismissed must be true or false.' } };
    return { status: 200, body: await steps.dismiss(body.ids as string[], body.dismissed) };
  }
  if (part === 'cancel-section') {
    if (typeof body.section !== 'string' || !SECTIONS.includes(body.section)) return { status: 400, body: { error: 'section must be one of the list’s sections.' } };
    steps.cancelSection(body.section as SetupGroup);
    return { status: 204 };
  }
  if (part === 'run') {
    if (typeof body.section === 'string') {
      if (!SECTIONS.includes(body.section)) return { status: 400, body: { error: 'section must be one of the list\'s sections.' } };
      if (body.line !== undefined && typeof body.line !== 'string') return { status: 400, body: { error: 'line must name a line in the section.' } };
      return { status: 200, body: await steps.runSection(body.section as SetupGroup, body.line) };
    }
    if (typeof body.line !== 'string') return { status: 400, body: { error: 'line must name a line, or section a section.' } };
    const input = typeof body.input === 'object' && body.input !== null && !Array.isArray(body.input) ? Object.fromEntries(Object.entries(body.input).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].length <= 4000)) : {};
    return { status: 200, body: await steps.runLine(body.line, input) };
  }
  if (part === 'undo') {
    if (typeof body.token !== 'string') return { status: 400, body: { error: 'token must be the one the run answered.' } };
    await steps.undo(body.token);
    return { status: 204 };
  }
  return null;
}

/** Copying set-up values (onboarding.md section 19): the button here, and the request card for another computer's ask. */
async function valuesRoute(parts: readonly string[], method: string, readBody: ReadBody, connect: KestrelConnect, perform?: PerformAt): Promise<ConnectAnswer | null> {
  const values = connect.values;
  if (parts[3] === 'copy' && parts.length === 4 && method === 'POST') {
    const body = await readBody();
    if (typeof body.line !== 'string' || typeof body.from !== 'string') return { status: 400, body: { error: 'line must name a line and from the computer to copy from.' } };
    if (!perform) return { status: 409, body: { error: 'Copying set-up values is unavailable in this copy of Kestrel.' } };
    return { status: 200, body: await connect.copyValues(body.line, body.from, perform) };
  }
  if (!values) return null;
  if (parts[3] === 'value-requests' && parts.length === 4 && method === 'GET') return { status: 200, body: values.view() };
  if (parts[3] === 'value-requests' && parts.length === 5 && method === 'POST') {
    const body = await readBody();
    if (typeof body.allow !== 'boolean') return { status: 400, body: { error: 'allow must be true or false.' } };
    return { status: 200, body: { sent: await values.answer(parts[4]!, body.allow) } };
  }
  if (parts[3] === 'sent' && parts.length === 4 && method === 'GET') return { status: 200, body: await values.sent() };
  if (parts[3] === 'sent' && parts.length === 4 && method === 'DELETE') return { status: 200, body: { undo: await values.clearSent() } };
  if (parts[3] === 'sent' && parts.length === 5 && parts[4] === 'restore' && method === 'POST') {
    const body = await readBody();
    if (typeof body.token !== 'string') return { status: 400, body: { error: 'token must be the one Clear answered.' } };
    return { status: 200, body: await values.restoreSent(body.token) };
  }
  return null;
}

/** `offers`: this computer's copy of the account's offers records, where a node's answer to a change of its settings is held. */
export async function connectRoute(parts: readonly string[], method: string, readBody: ReadBody, connect: KestrelConnect, offers?: NodeAnswers, perform?: PerformAt, local?: Pick<NodeSettingsOps, 'desktopUpdate' | 'published'>): Promise<ConnectAnswer | null> {
  // The longest are a computer's own things: `devices/<id>/worktrees/remove` and `devices/<id>/mcp-servers/<name>/test`.
  if (parts[1] !== 'connect' || parts.length > (parts[2] === 'devices' ? 7 : 5)) return null;
  try {
    const identityChange = parts[2] === 'sign-in' || parts[2] === 'sign-out' || parts[2] === 'accounts';
    if (identityChange || (parts.length === 2 && method === 'GET')) return await connectRouteInner(parts, method, readBody, connect, offers, perform, local);
    return await connect.accountRequest(() => connectRouteInner(parts, method, readBody, connect, offers, perform, local));
  } catch (error) {
    if (error instanceof Refused) return { status: 409, body: { error: error.message } };
    throw error;
  }
}

async function connectRouteInner(parts: readonly string[], method: string, readBody: ReadBody, connect: KestrelConnect, offers?: NodeAnswers, perform?: PerformAt, local?: Pick<NodeSettingsOps, 'desktopUpdate' | 'published'>): Promise<ConnectAnswer | null> {
  const unavailable: ConnectAnswer = { status: 409, body: { error: 'Computer settings are unavailable here.' } };
  try {
    if (parts[2] === 'vault' && connect.secretSync) return await vaultRoute(parts, method, readBody, connect.secretSync);
    if (parts.length === 2) {
      if (method === 'GET') return { status: 200, body: connect.view() };
      if (method !== 'PATCH') return null;
      const body = await readBody();
      if (typeof body.enabled !== 'boolean') return { status: 400, body: { error: 'enabled must be true or false.' } };
      if (body.accountId !== undefined && body.accountId !== (connect.view().accounts?.find((account) => account.active)?.id ?? null)) {
        throw new Refused('The Connect account changed. Set its machine link again.');
      }
      return { status: 200, body: await connect.setEnabled(body.enabled) };
    }
    // The computer is going to sleep (the app's shell says so): the records a phone reads while it is away go now.
    if (parts[2] === 'sleeping' && parts.length === 3 && method === 'POST') {
      await connect.held?.flushPhone();
      return { status: 204 };
    }
    if (parts[2] === 'desktop-summary' && parts.length === 3 && method === 'GET') {
      const { accounts, account, accountSignIn, accountError } = connect.view();
      return { status: 200, body: { accounts, account: { state: account.state }, accountSignIn, accountError } };
    }
    if (parts[2] === 'accounts' && parts[3] === 'nickname' && method === 'PATCH' && parts.length === 4) {
      const body = await readBody();
      if (typeof body.id !== 'string' || typeof body.nickname !== 'string') return { status: 400, body: { error: 'An account id and nickname are required.' } };
      return { status: 200, body: await connect.setAccountNickname(body.id, body.nickname) };
    }
    const finishingSetup = parts[2] === 'setup-finished' && method === 'POST';
    if (parts.length === 3 && (finishingSetup || (parts[2] === 'setup-permissions' && method === 'PATCH'))) {
      const { adoptProjects, syncSettings, allowJobs } = await readBody();
      const choices = { adoptProjects, syncSettings, allowJobs };
      for (const [key, value] of Object.entries(choices)) {
        if (value !== undefined && typeof value !== 'boolean') return { status: 400, body: { error: `${key} must be true or false.` } };
      }
      const permissions = {
        adoptProjects: typeof adoptProjects === 'boolean' ? adoptProjects : undefined,
        syncSettings: typeof syncSettings === 'boolean' ? syncSettings : undefined,
        allowJobs: typeof allowJobs === 'boolean' ? allowJobs : undefined,
      };
      return { status: 200, body: await (finishingSetup ? connect.finishSetup(permissions) : connect.setSetupPermissions(permissions)) };
    }
    if (parts[2] === 'recovery' && parts.length === 4 && parts[3] === 'put-away' && method === 'POST') return { status: 200, body: await connect.recoveryPutAway() };
    if (parts[2] === 'join' && method === 'POST') {
      if (parts.length === 3) return { status: 200, body: await connect.askToJoin() };
      if (parts.length === 4 && parts[3] === 'cancel') return { status: 200, body: await connect.cancelJoin() };
      if (parts.length !== 4 || parts[3] !== 'confirm') return null;
      const body = await readBody();
      if (typeof body.code !== 'string') return { status: 400, body: { error: 'code must be the six digits shown on the device that let this one in.' } };
      return { status: 200, body: await connect.confirmJoin(body.code) };
    }
    if (parts[2] === 'requests' && parts.length === 5 && method === 'POST') {
      const id = parts[3] as string;
      if (parts[4] === 'open') return { status: 200, body: await connect.openRequest(id) };
      if (parts[4] === 'refuse') return { status: 200, body: await connect.refuseRequest(id) };
      if (parts[4] === 'dismiss') return { status: 200, body: connect.dismissRequest(id) };
      if (parts[4] !== 'code') return null;
      const body = await readBody();
      if (typeof body.code !== 'string') return { status: 400, body: { error: 'code must be the six digits shown on the other device.' } };
      return { status: 200, body: await connect.typeCode(id, body.code) };
    }
    if (parts[2] === 'setup') {
      const steps = connect.steps;
      if (parts.length === 3 && method === 'GET') return { status: 200, body: steps ? await steps.list() : await connect.setupList() };
      const copying = await valuesRoute(parts, method, readBody, connect, perform);
      if (copying) return copying;
      if (parts.length === 4 && steps) {
        const step = await setupStepRoute(parts[3]!, method, readBody, steps);
        if (step) return step;
      }
      if (parts.length === 4 && parts[3] === 'record' && method === 'POST') {
        connect.setupRefresh();
        return { status: 204 };
      }
      return null;
    }
    if (parts[2] === 'devices' && parts[4] === 'mcp-servers') {
      if (!perform) return unavailable;
      const computerOf = (id: string) => connect.view().devices.find((d) => d.id === id && d.inAccount && isComputerKind(d.kind)) ?? null;
      return await computerMcpRoute(parts, method, readBody, computerOf, perform);
    }
    if (parts[2] === 'devices' && parts.length === 5 && parts[4] === 'update' && method === 'POST') return perform ? await updateNodeRoute(connect, perform, parts[3] as string) : unavailable;
    if (parts[2] === 'devices' && parts.length === 5 && parts[4] === 'settings') {
      const id = parts[3] as string;
      if (method === 'POST') return perform ? await computerSettingRoute(connect, perform, offers ?? null, id, await readBody()) : unavailable;
      if (method === 'GET' && local && connect.view().devices.some((d) => d.id === id && d.here && d.inAccount && isComputerKind(d.kind))) {
        return { status: 200, body: (await local.desktopUpdate()) ?? await local.published() };
      }
    }
    if (parts[2] === 'devices' && parts.length === 6 && parts[4] === 'worktrees' && parts[5] === 'remove' && method === 'POST') return perform ? await computerWorktreesRoute(connect, perform, parts[3] as string, await readBody()) : unavailable;
    if (parts[2] === 'devices' && parts.length === 5 && parts[4] === 'restart' && method === 'POST') return perform ? await restartNodeRoute(connect, perform, parts[3] as string) : unavailable;
    if (parts[2] === 'sign-in' && method === 'POST') {
      if (parts.length === 3) return { status: 200, body: await connect.signIn() };
      if (parts[3] !== 'add' || parts.length !== 4) return null;
      const body = await readBody();
      return { status: 200, body: await connect.signIn(true, typeof body.email === 'string' ? body.email : undefined) };
    }
    if (parts[2] === 'sign-in' && method === 'DELETE' && parts.length === 3) {
      connect.cancelSignIn();
      return { status: 204 };
    }
    if (parts.length > 4) return null;
    if (parts.length !== 3 && parts[2] !== 'devices') return null;
    if (parts[2] === 'held' && method === 'PATCH') {
      const body = await readBody();
      if (body.keptOff !== undefined && (!Array.isArray(body.keptOff) || body.keptOff.some((p) => typeof p !== 'string'))) return { status: 400, body: { error: 'keptOff must be a list of project ids.' } };
      if (body.attachments !== undefined && typeof body.attachments !== 'boolean') return { status: 400, body: { error: 'attachments must be true or false.' } };
      const choices = body.projectSharing;
      if (choices !== undefined && (choices === null || typeof choices !== 'object' || Array.isArray(choices) || Object.values(choices).some((on) => typeof on !== 'boolean'))) {
        return { status: 400, body: { error: 'projectSharing must map project ids to booleans.' } };
      }
      if (body.accountId !== undefined && body.accountId !== (connect.view().accounts?.find((account) => account.active)?.id ?? null)) {
        throw new Refused('The Connect account changed. Choose its sharing settings again.');
      }
      return { status: 200, body: await connect.setHeld({
        ...(body.keptOff !== undefined ? { keptOff: body.keptOff as string[] } : {}),
        ...(body.attachments !== undefined ? { attachments: body.attachments as boolean } : {}),
        ...(choices !== undefined ? { projectSharing: choices as Record<string, boolean> } : {}),
      }) };
    }
    if (parts[2] === 'recovery' && method === 'GET') return { status: 200, body: connect.recoveryWords() };
    if (parts[2] === 'recovery' && method === 'POST') {
      const body = await readBody();
      if (typeof body.words !== 'string') return { status: 400, body: { error: 'words must be the 24 recovery words.' } };
      return { status: 200, body: await connect.recover(body.words) };
    }
    if (parts[2] === 'sign-out' && method === 'POST' && parts.length === 3) return { status: 200, body: await connect.signOut() };
    if ((parts[2] === 'name' && parts.length === 3) || (parts[2] === 'devices' && parts.length === 4)) {
      if (method === 'PATCH') {
        const body = await readBody();
        if (typeof body.name !== 'string') return { status: 400, body: { error: 'name must be text.' } };
        return { status: 200, body: parts[2] === 'name' ? await connect.setComputerName(body.name) : await connect.renameDevice(parts[3] as string, body.name) };
      }
    }
    if (parts[2] === 'devices' && parts.length === 4 && method === 'DELETE') return { status: 200, body: await connect.removeDevice(parts[3] as string) };
    return null;
  } catch (error) {
    if (error instanceof Refused) return { status: 409, body: { error: error.message } };
    throw error;
  }
}

/**
 * How these routes carry out an operation asked of a computer of the account (`by: AT`): only through the funnel
 * (@kestrel/held), which runs it here when `at` is this computer and asks that computer otherwise. A refusal, or a
 * computer that cannot be reached, throws `Refused` with the reason.
 */
export type PerformAt = (op: ConnectOp, args: Record<string, unknown>, at: string, timeoutMs?: number) => Promise<unknown>;

type Asked = { ok: true; result: unknown } | { ok: false; reason: string };

async function asked(perform: PerformAt, op: ConnectOp, args: Record<string, unknown>, at: string): Promise<Asked> {
  try {
    return { ok: true, result: await perform(op, args, at) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.message };
    throw error;
  }
}

const refusedBy = (answer: { reason: string }): ActionAnswer => ({ status: 409, body: { error: answer.reason } });

/**
 * Update now on a worker node of the account (worker-nodes.md 4.2): `node.update` asked of that node, whose answer
 * (`UpdateNowAnswer`) says whether it started or which running turns it waits for. Only a node of the account; the
 * node's own reason when it refuses, or that it could not be reached.
 */
export async function updateNodeRoute(connect: Pick<KestrelConnect, 'view'>, perform: PerformAt, id: string): Promise<ActionAnswer> {
  const device = nodeOf(connect, id, 'it is updated as an app');
  if ('status' in device) return device;
  const answer = await asked(perform, 'node.update', {}, id);
  return answer.ok ? { status: 200, body: answer.result } : refusedBy(answer);
}

/** Where a node's answer to a change of its settings is held (account-offers.ts). */
export type NodeAnswers = Pick<AccountOffers, 'takeNodeAnswer' | 'takeComputerAnswer'>;

/** A worker node of the account by id, or the refusal: never a phone, a desktop or a device not let in. */
function nodeOf(connect: Pick<KestrelConnect, 'view'>, id: string, asApp: string): ConnectDevice | ActionAnswer {
  const device = connect.view().devices.find((d) => d.id === id);
  if (!device || !device.inAccount) return { status: 409, body: { error: 'That device is not a worker node of your account.' } };
  if (device.kind !== 'node') return { status: 409, body: { error: `${device.name} is not a worker node: ${asApp}.` } };
  return device;
}

/**
 * One setting of a computer of the account, from Settings with it picked (worker-nodes.md 18.3): `computer.settings.set`
 * with one key of the closed list and one value, checked here first so a request that computer would refuse for its
 * shape or its kind is not sent, and carried by the funnel to that computer, this one included. Its answer is what it
 * publishes now, held at once in this computer's copy of its record so the page shows it; its refusal is said in its
 * own words. A computer from before section 18 is asked `node.settings.set` for the keys it had.
 */
export async function computerSettingRoute(connect: Pick<KestrelConnect, 'view'>, perform: PerformAt, offers: NodeAnswers | null, id: string, body: Record<string, unknown>): Promise<ActionAnswer> {
  const refusal = computerSettingRefusal(body.key, body.value);
  if (refusal || !isComputerSettingKey(body.key)) return { status: 400, body: { error: refusal ?? 'Unknown computer setting.' } };
  const device = connect.view().devices.find((d) => d.id === id);
  if (!device?.inAccount || !isComputerKind(device.kind)) return { status: 409, body: { error: 'That device is not a computer of your account.' } };
  const kindRefusal = computerSettingRefusal(body.key, body.value, device.kind === 'node' ? 'node' : 'desktop');
  if (kindRefusal) return { status: 409, body: { error: kindRefusal } };
  const answer = await asked(perform, 'computer.settings.set', { key: body.key, value: body.value }, id);
  if (!answer.ok) {
    if (!device.here && unknownThere('computer.settings.set', answer.reason)) return olderSetting(perform, offers, id, device, body.key, body.value);
    return refusedBy(answer);
  }
  const published = asComputerPublished(answer.result);
  if (published && !device.here) await offers?.takeComputerAnswer(id, published);
  return { status: 200, body: published ?? answer.result };
}

/** A computer from before section 18: the keys it had, by the operation it knows. */
async function olderSetting(perform: PerformAt, offers: NodeAnswers | null, id: string, device: ConnectDevice, key: string, value: unknown): Promise<ActionAnswer> {
  const update = `Update ${device.name} to change its settings from here.`;
  if (!isNodeSettingKey(key) || (device.kind !== 'node' && key !== UPDATE_SETTING)) return { status: 409, body: { error: update } };
  const answer = await asked(perform, 'node.settings.set', { key, value }, id);
  if (!answer.ok) return unknownThere('node.settings.set', answer.reason) ? { status: 409, body: { error: update } } : refusedBy(answer);
  const published = device.kind === 'node' ? asNodePublished(answer.result) : asDesktopUpdateSettings(answer.result);
  if (published) await offers?.takeNodeAnswer(id, published);
  return { status: 200, body: published ?? answer.result };
}

/**
 * Settings → Storage's Remove with a computer picked (worker-nodes.md 18.3): `computer.worktrees.remove` there, which
 * removes only what loses nothing and says why for the rest; this computer's own the same way, through the funnel.
 */
export async function computerWorktreesRoute(connect: Pick<KestrelConnect, 'view'>, perform: PerformAt, id: string, body: Record<string, unknown>): Promise<ActionAnswer> {
  const ids = body.sessionIds;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((x) => typeof x === 'string')) return { status: 400, body: { error: 'Choose the worktrees to remove.' } };
  const device = connect.view().devices.find((d) => d.id === id);
  if (!device?.inAccount || !isComputerKind(device.kind)) return { status: 409, body: { error: 'That device is not a computer of your account.' } };
  const answer = await asked(perform, 'computer.worktrees.remove', { sessionIds: ids }, id);
  if (!answer.ok) return !device.here && unknownThere('computer.worktrees.remove', answer.reason) ? { status: 409, body: { error: `Update ${device.name} to remove its worktrees from here.` } } : refusedBy(answer);
  return { status: 200, body: answer.result };
}

/** Restart a worker node (`node.restart`): refused there while a turn runs, naming the sessions. */
export async function restartNodeRoute(connect: Pick<KestrelConnect, 'view'>, perform: PerformAt, id: string): Promise<ActionAnswer> {
  const device = nodeOf(connect, id, 'it is restarted as an app');
  if ('status' in device) return device;
  const answer = await asked(perform, 'node.restart', {}, id);
  return answer.ok ? { status: 200, body: answer.result } : refusedBy(answer);
}
