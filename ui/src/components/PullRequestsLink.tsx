// The Pull requests row of the sidebar's top menu (and its button on the folded rail). One standard with
// the other rows of the menu (Matt, 2026-12-04): a filled bubble is what asks for the user, yellow for
// waiting on them: here the sessions whose request needs them, by the rule the row marks, the Overview and
// the notifier use (`attentionBySession`, Settings → Git → Pull requests that need you). After it, how many
// requests are open, as plain numbers in each status's own colour (`pullRequestStatus`): the state of the
// requests, not something asked of the user, so never a filled bubble: they sit together in one outlined
// pill, the request symbol at its front.
import { FitLabel } from './FitLabel.tsx';
import { useMemo } from 'react';
import { GitPullRequest } from 'lucide-react';
import { openRequestTonesText, OPEN_REQUEST_TONE_MEANS } from '@kestrel/server/pull-request-list';
import { attentionBySession } from '@kestrel/agent-contract/shared/request-attention';
import { useAttentionPrefs } from '../attentionPrefs.ts';
import { useOpenRequestTones } from '../pages/useWorkspaceRequests.ts';
import { openView, opener } from '../route.ts';
import { useApp } from '../store.ts';

const open = opener((newTab) => openView({ kind: 'pull-requests' }, newTab));
const NO_SESSIONS: readonly never[] = [];

/** How many sessions have a request that needs the user. */
function useRequestsNeedingYou(): number {
  const sessions = useApp((s) => s.workspace?.sessions ?? NO_SESSIONS);
  const pullRequests = useApp((s) => s.pullRequests);
  const prefs = useAttentionPrefs();
  return useMemo(() => attentionBySession(sessions, (id) => pullRequests.get(id), prefs).size, [sessions, pullRequests, prefs]);
}

const needsYouText = (count: number): string => `${count} need${count === 1 ? 's' : ''} you: checks failed, conflicts or changes requested`;

export function PullRequestsLink({ active }: { active: boolean }) {
  const needsYou = useRequestsNeedingYou();
  const counts = useOpenRequestTones();
  return (
    <button className={`side-link${active ? ' active' : ''}`} {...open}>
      <GitPullRequest aria-hidden />
      <FitLabel long="Pull requests" short="PRs" />
      {needsYou > 0 && (
        <span className="pr-count pr-tone-amber" aria-label={needsYouText(needsYou)} title={needsYouText(needsYou)}>
          <span aria-hidden>{needsYou}</span>
        </span>
      )}
      {counts.length > 0 && (
        <span className="pr-nums">
          <GitPullRequest aria-hidden />
          {counts.map(({ tone, count }) => (
            <span key={tone} className={`pr-tone-${tone}`} aria-label={`${count} ${OPEN_REQUEST_TONE_MEANS[tone]}`} title={`${count} open, ${OPEN_REQUEST_TONE_MEANS[tone]}`}>
              {count}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

export function PullRequestsRailButton({ active }: { active: boolean }) {
  const needsYou = useRequestsNeedingYou();
  const text = [needsYou > 0 ? needsYouText(needsYou) : '', openRequestTonesText(useOpenRequestTones())].filter(Boolean).join('; ');
  return (
    <button className={`rail-button${active ? ' active' : ''}`} aria-label={text ? `Pull requests, ${text}` : 'Pull requests'} title={text ? `Pull requests · ${text}` : 'Pull requests'} aria-current={active ? 'page' : undefined} {...open}>
      <GitPullRequest aria-hidden />
      {needsYou > 0 && <span className="status-dot rail-dot amber" aria-hidden />}
    </button>
  );
}
