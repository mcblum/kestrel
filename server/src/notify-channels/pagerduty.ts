// PagerDuty as a channel (shared/notify-channels.ts; Factories design, section 15, "PagerDuty"): the event its Events API
// v2 takes, the two hosts it is sent to, and what a failure says to a person. The integration key goes in the event's
// body and nowhere else: notify-send.ts adds it and posts the event through the one transport. Pure.
import type { ChannelTestResult, PagerRegion } from '@kestrel/agent-contract/factories';
import type { PagerEvent, PagerSeverity } from '@kestrel/agent-contract/workflows';

/** Where each service region takes events. Nothing a channel holds can name another host. */
export const PAGER_ADDRESS: Record<PagerRegion, string> = {
  us: 'https://events.pagerduty.com/v2/enqueue',
  eu: 'https://events.eu.pagerduty.com/v2/enqueue',
};

/** The longest summary PagerDuty takes. */
export const PAGER_SUMMARY_MAX = 1_024;

/** What a message does on PagerDuty, and to which alert. */
export interface PagerAct {
  event: PagerEvent;
  severity: PagerSeverity;
  dedupKey: string;
}

/** The alert a trigger with no dedup key of its own opens: the same for every try of that stage, or of that step after it, of that run. */
export const defaultDedupKey = (run: string, stage: string, step?: string): string => `kestrel/${run}/${stage}${step ? `/${step}` : ''}`;

/** The text cut to PagerDuty's summary, never through the middle of a character. */
function summaryOf(text: string): string {
  if (text.length <= PAGER_SUMMARY_MAX) return text;
  return `${text.slice(0, PAGER_SUMMARY_MAX - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/**
 * The event PagerDuty takes, without the integration key, which the sender adds once it has checked that nothing here
 * holds it. A resolve is the alert's key alone; a trigger carries the text, whole in its details when cut.
 */
export function pagerEvent(act: PagerAct, text: string, from: { workflow: string; run: string; stage: string }): Record<string, unknown> {
  const alert = { event_action: act.event, dedup_key: act.dedupKey };
  if (act.event === 'resolve') return alert;
  const summary = summaryOf(text);
  return {
    ...alert,
    client: 'Kestrel',
    payload: {
      summary,
      source: `Kestrel: ${from.workflow}`,
      severity: act.severity,
      custom_details: { workflow: from.workflow, run: from.run, stage: from.stage, ...(summary === text ? {} : { text }) },
    },
  };
}

/** What PagerDuty's answer (`status`, null for none) says to a person; never the key or PagerDuty's own words. */
export function pagerFailure(name: string, status: number | null, timedOut: boolean): ChannelTestResult {
  const key = 'Check the integration key and the service region on the channel’s page.';
  if (status === 400 || status === 401 || status === 403 || status === 404) return { ok: false, title: `PagerDuty rejected the event for ${name}.`, detail: key };
  if (status === 429) return { ok: false, title: `PagerDuty is limiting how many events ${name} may send.`, detail: 'Try again in a few minutes.' };
  if (status !== null && status >= 500) return { ok: false, title: 'PagerDuty had a problem and did not take the event.', detail: 'Try again in a moment.' };
  if (status !== null) return { ok: false, title: `PagerDuty did not accept the event (it answered ${status}).`, detail: key };
  if (timedOut) return { ok: false, title: 'PagerDuty did not answer in time.', detail: 'It may still have taken the event. Try again in a moment; check that this computer is online.' };
  return { ok: false, title: 'Kestrel could not reach PagerDuty.', detail: 'Check that this computer is online.' };
}
