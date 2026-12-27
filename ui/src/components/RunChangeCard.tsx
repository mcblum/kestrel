// The change of its run an orchestrator proposes because the user asked for it in the conversation (`run-change`, server
// followups/change-kind.ts): a parallel track, an item, or one taken out. Nothing changes until it is accepted here, and
// what is to be added can be edited first. Accepting adds and starts it in one.
import { memo, useMemo } from 'react';
import { GitFork } from 'lucide-react';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { layoutOf, RUN_CHANGE_KIND, trackName, type FollowupRow } from '@kestrel/factories';
import { suggestionCancel } from '../cardCancels.ts';
import { useRemembered } from '../factories/remembered.ts';
import { draftOfChange, editProblem, editsOf, itemLines, type RunChangeDraft, type RunChangePayload } from '../followups/plan/run-change-card.ts';
import { useApp, useCardSubmission } from '../store.ts';
import { suggestionActions } from '../suggestionsApi.ts';
import { InboxPick } from './InboxList.tsx';
import { InteractionCard } from './InteractionCard.tsx';
import '../styles/run-change-card.css';

const NO_PROJECTS: never[] = [];

function savedDraft(saved: string): RunChangeDraft | null {
  try {
    const d = JSON.parse(saved) as Partial<RunChangeDraft> | null;
    return d && typeof d.name === 'string' && typeof d.project === 'string' && typeof d.items === 'string' ? { name: d.name, project: d.project, items: d.items } : null;
  } catch {
    return null;
  }
}

/** The name of a track of the run, by its id. */
const trackOf = (row: FollowupRow | undefined, id: string | null): string | null => {
  const track = row?.plan && layoutOf(row.plan, row, { now: Date.now(), sessionOf: () => null }).tracks.find((t) => t.id === id);
  return track ? trackName(track) : null;
};

interface Props { sessionId: string; suggestion: Suggestion }

export const RunChangeCard = memo(function RunChangeCard({ sessionId, suggestion, change }: Props & { change: RunChangePayload }) {
  const row = useApp((s) => s.followups?.rows.find((r) => r.id === change.followup));
  const projects = useApp((s) => s.workspace?.projects) ?? NO_PROJECTS;
  const submission = useCardSubmission(sessionId, 'suggestion', suggestion.id);
  const busy = !!submission;
  // Kept while the card is open: what was typed is there again after a reload.
  const [saved, save] = useRemembered(`run-change.${suggestion.id}`, '');
  const adds = change.kind === 'remove' ? null : change;
  const proposed = useMemo(() => (adds ? draftOfChange(adds, row?.projectId ?? null) : null), [adds, row?.projectId]);
  const typed = savedDraft(saved);
  const draft = typed ?? proposed;
  const edits = draft && proposed ? editsOf(proposed, draft) : {};
  const problem = adds && draft ? editProblem(adds.kind, draft, edits) : null;
  const set = (next: Partial<RunChangeDraft>) => draft && save(JSON.stringify({ ...draft, ...next }));
  const accept = suggestion.buttons.find((b) => b.primary) ?? suggestion.buttons[0];

  const press = async (button: string) => {
    if (await suggestionActions.answer(sessionId, suggestion.id, button, undefined, undefined, undefined, Object.keys(edits).length ? { answers: edits } : undefined)) save('');
  };

  const project = projects.find((p) => p.id === draft?.project)?.name;
  const where = project ? ` in ${project}` : '';
  const track = change.kind === 'item' ? trackOf(row, change.track) : null;
  const label = change.kind === 'track' ? 'New parallel track' : change.kind === 'item' ? 'New item' : 'Remove from run';
  const context = change.kind === 'track' ? `One session${where} will work through these items in order while the other tracks continue.`
    : change.kind === 'item' ? `A session${where} will do this${track ? ` in “${track}”` : ''}. It starts once you accept it.` : suggestion.reason;
  const title = change.kind === 'track' ? draft?.name.trim() || 'New track' : change.kind === 'item' ? 'Add an item and start it' : suggestion.title;
  const removed = change.kind === 'remove' ? row?.items.find((i) => i.key === change.item)?.text ?? suggestion.detail?.replace(/^- /, '') : null;

  return <InteractionCard compact="wrap" title={title} foldKey={suggestion.id} icon={<GitFork />} label={<span className="interaction-card-label-icon"><GitFork aria-hidden /> {label}</span>} context={typed ? undefined : context}
    status={{ text: busy ? (submission.sent ? 'Sent' : 'Sending…') : 'Awaiting confirmation', waiting: !busy }} busy={busy}
    cancel={suggestionCancel(RUN_CHANGE_KIND)} onExit={() => void suggestionActions.dismiss(sessionId, suggestion.id)}
    footer={accept && <div className="interaction-card-actions">
      {adds && (typed ? <button type="button" className="secondary-button" disabled={busy} onClick={() => save('')}>Discard changes</button>
        : <button type="button" className="secondary-button" disabled={busy} onClick={() => save(JSON.stringify(proposed))}>{adds.kind === 'track' ? 'Edit track' : 'Edit item'}</button>)}
      <button type="button" className="primary-button" disabled={busy || problem !== null} title={problem ?? undefined}
        onClick={() => void press(accept.id)}>{accept.label}</button>
    </div>}>
    <div className="run-change" role="group" aria-label={label}>
      {typed && adds ? <>
        <div className="run-change-fields">
          {adds.kind === 'track' && <label><span aria-hidden>Track name</span><input aria-label="Track name" className="form-control" value={typed.name} disabled={busy} onChange={(e) => set({ name: e.target.value })} /></label>}
          <label><span aria-hidden>Project</span><InboxPick label="Project" any="No project" value={typed.project} choices={projects.map((p) => ({ value: p.id, label: p.name }))} onChange={(v) => set({ project: v })} /></label>
        </div>
        <label><span aria-hidden>{adds.kind === 'track' ? 'Items, one on each line' : 'Item'}</span><textarea aria-label={adds.kind === 'track' ? 'Items, one on each line' : 'Item'} className="form-control" rows={Math.min(10, Math.max(adds.kind === 'track' ? 4 : 2, itemLines(typed.items).length + 1))} value={typed.items} disabled={busy} onChange={(e) => set({ items: e.target.value })} /></label>
        {problem && <p className="run-change-problem" role="status">{problem}</p>}
      </> : adds?.kind === 'track' ? <ol>{adds.items.map((item, n) => <li key={n}>{item.text}{item.context && <small>{item.context}</small>}</li>)}</ol>
        : <p>{adds ? adds.items[0]?.text : removed}{adds?.items[0]?.context && <small>{adds.items[0].context}</small>}</p>}
    </div>
  </InteractionCard>;
});
