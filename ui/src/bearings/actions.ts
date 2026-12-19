// Bearings' routes, called from the page and Settings → Bearings (server: bearings/routes.ts). Every answer is the
// view, written into the store's one `bearings` slice (`applyBearings`); a refusal's reason shows in the toast stack
// (`act`). A switch or a select shows at once and is put back from the server's view when the server refuses it.
import { useEffect } from 'react';
import type { BackfillCount, BearingsView } from '@kestrel/server/bearings-status';
import type { BackfillChoice, BearingsModel } from '@kestrel/server/bearings-settings';
import type { BearingsLimits } from '@kestrel/server/bearings-limits';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { act, appStore, applyBearings, call, useApp } from '../store.ts';
import { withOn } from './liveView.ts';

const PATH = '/api/bearings';

let asking: Promise<void> | null = null;

/** Ask for the view (the first time a page needs it before the push arrived, or after a refusal). */
function fetchView(): Promise<void> {
  asking ??= call<unknown>(PATH)
    .then(applyBearings, () => undefined)
    .finally(() => {
      asking = null;
    });
  return asking;
}

/** The view from the store, asked for once when nothing is held yet. */
export function useBearings(): BearingsView | null {
  const view = useApp((s) => s.bearings);
  const missing = view === null;
  useEffect(() => {
    if (missing) void fetchView();
  }, [missing]);
  return view;
}

async function send(path: string, init: RequestInit): Promise<boolean> {
  const view = await act(() => call<unknown>(`${PATH}${path}`, init));
  if (view === undefined) {
    // Refused: what was shown at the click goes back to what the server holds.
    void fetchView();
    return false;
  }
  applyBearings(view);
  return true;
}

const json = (method: string, body?: unknown): RequestInit => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** Show a change to the held view at once, before the server answers. */
function shown(change: (view: BearingsView) => BearingsView): void {
  const view = appStore.get().bearings;
  if (view) applyBearings(change(view));
}

export interface BackfillAsk {
  days: BackfillChoice;
  includeImported?: boolean;
}

export const bearingsActions = {
  dismissFollowUp: (id: string, dismissed: boolean): Promise<boolean> => send('/dismissed', json('PUT', { id, dismissed })),
  setHidden: (id: string, hidden: boolean): Promise<boolean> => send('/hidden', json('PUT', { id, hidden })),
  /** The switch; switching on may read earlier sessions too. */
  setOn(on: boolean, backfill?: BackfillAsk): Promise<boolean> {
    shown((view) => withOn(view, on));
    return send('/on', json('PUT', { on, ...(on && backfill ? { backfill } : {}) }));
  },
  /** Which computer of the account reads Bearings (docs/designs/bearings.md, section 4). */
  setLead(id: string): Promise<boolean> {
    shown(view => ({ ...view, status: { ...view.status, lead: view.status.lead && { ...view.status.lead, id }, leadNote: null } }));
    return send('/settings', json('PATCH', { lead: id }));
  },
  setSummaryModel(change: { customModel: BearingsModel } | { reading: string | null }): Promise<boolean> {
    shown(view => {
      const choice = 'customModel' in change ? { reading: null, customModel: change.customModel } : { reading: change.reading, customModel: undefined };
      return { ...view, status: { ...view.status, settings: { ...view.status.settings, ...choice } } };
    });
    return send('/settings', json('PATCH', change));
  },
  /** The numbers, saved from the Save bar. */
  setLimits: (limits: Partial<BearingsLimits>): Promise<boolean> => send('/settings', json('PATCH', { limits })),
  regenerateDay: (start: number, end: number) => send('/regenerate-day', json('POST', { start, end })),
  regenerateCount: () => act(() => call<{ sessions: number; moments: number; asks: number }>(PATH + '/regenerate')),
  regenerate: (): Promise<boolean> => send('/regenerate', json('POST')),
  /** Everything owed, now. */
  refresh: (): Promise<boolean> => send('/refresh', json('POST')),
  /** Read earlier sessions. */
  backfill: (ask: BackfillAsk): Promise<boolean> => send('/backfill', json('POST', ask)),
  /** Stop reading earlier sessions. */
  stop: (): Promise<boolean> => send('/stop', json('POST')),
};

const asCount = (raw: unknown): Sourced<BackfillCount> => ready(raw as BackfillCount);

/** What "Read earlier sessions" would read, asked once per choice through `useResource`; null until it is known. */
export function useBackfillCount(days: BackfillChoice | null, includeImported = false): BackfillCount | null {
  const path = days === null ? null : `${PATH}/backfill?days=${days}${includeImported ? '&includeImported=1' : ''}`;
  const held = useResource(path, asCount).value;
  return held.state === 'ready' ? held.value : null;
}
