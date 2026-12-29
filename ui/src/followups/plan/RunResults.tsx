// What became of each item of a run: what was done, by which session on which branch, and the pull request it is in, or
// that it needs none (@kestrel/factories `needsOf().items`).
import { ArrowUpRight } from 'lucide-react';
import { itemStand, startedByItem, trackName, type LaidBox, type LaidItem, type LaidTrack, type PlanStand } from '@kestrel/factories';
import { Listing } from '../../components/Listing.tsx';
import { actionClick, openSession } from '../../route.ts';
import { openPullRequest } from '../../sessionView.ts';
import { StandDot } from './PlanStand.tsx';
import { StartedLinks, useStartedFrom } from './RunStarted.tsx';
import type { TermsOf } from './run-terms.ts';
import { requestOfItem, requestState } from './run-work.ts';
import { useProjectName } from './RunWork.tsx';
import type { PlanView } from './usePlan.ts';

/** Where an item's work went: a link to its request, or in a few words why there is none. */
export function ItemRequest({ view, box, item, termsOf }: { view: PlanView; box: LaidBox; item: LaidItem; termsOf: TermsOf }) {
  const at = view.needs.items[item.key];
  const terms = termsOf(box.project ?? view.row.projectId, at?.combine ?? at?.session, at?.request?.url);
  const where = requestOfItem(view.plan, box, item, at, view.needs, terms);
  if (!where) return null;
  if ('note' in where) return <small>{where.note}</small>;
  const { request, session } = where;
  return <button type="button" className="link-button run-link" {...actionClick((newTab) => {
    if (request.number !== null) openPullRequest(session, { number: request.number });
    openSession(session, newTab);
  })}><span>{requestState(request, terms)}</span><ArrowUpRight aria-hidden /></button>;
}

const OPEN: Partial<Record<PlanStand, string>> = { working: 'Work in progress.', checking: 'The orchestrator is checking in.', needs: 'It waits for you.', stopped: 'Its session stopped.', later: 'Left for later.' };

function Row({ view, track, box, item, stand, termsOf }: { view: PlanView; track: LaidTrack; box: LaidBox; item: LaidItem; stand: PlanStand; termsOf: TermsOf }) {
  const at = view.needs.items[item.key];
  const projectName = useProjectName();
  const started = startedByItem(box, item, at?.session ?? null, useStartedFrom());
  return <li className="inbox-row run-result">
    <StandDot stand={stand} />
    <div className="run-result-cells">
      <div><strong><span className="plan-number">#{item.number}</span>{item.text}</strong>
        <p>{item.checked ? at?.result ?? 'Marked complete.' : OPEN[stand] ?? 'Waiting to start.'}</p></div>
      <div className="run-result-owner"><small>{trackName(track)} · {box.by === 'you' ? 'You' : box.project ? projectName(box.project) : 'No project'}</small>
        {started.length ? <StartedLinks started={started} /> : <span>{box.name}</span>}
        {at?.branch && <code title={at.branch}>{at.branch}</code>}</div>
      <div className="run-result-request"><ItemRequest view={view} box={box} item={item} termsOf={termsOf} /></div>
    </div>
  </li>;
}

export function RunResults({ view, stands, termsOf }: { view: PlanView; stands: ReadonlyMap<string, PlanStand>; termsOf: TermsOf }) {
  return <Listing layout="list" className="run-results" aria-label="Results">
    {view.layout.tracks.flatMap((track) => track.boxes.flatMap((box) => box.items.map((item) =>
      <Row key={item.key} view={view} track={track} box={box} item={item} stand={itemStand(box, item, stands.get(box.id) ?? 'waiting')} termsOf={termsOf} />)))}
  </Listing>;
}
