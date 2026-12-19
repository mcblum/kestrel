import { useId, useState } from 'react';
import { GitPullRequest } from 'lucide-react';
import type { ReviewRequest } from '@kestrel/agent-contract/shared/review-requests';
import { startRequestedReview } from '../review.ts';
import { DialogShell } from './DialogShell.tsx';
import { ReviewPermissionChoice, useReviewPermissionChoice } from './ReviewPermissionChoice.tsx';

export function StartReviewDialog({ request, newTab = false, close }: { request?: ReviewRequest; newTab?: boolean; close: () => void }) {
  const linkId = useId();
  const choice = useReviewPermissionChoice(request?.key ?? linkId);
  const [url, setUrl] = useState('');
  const canStart = Boolean(request || url.trim());
  function start() {
    if (!canStart) return;
    startRequestedReview(request ? { key: request.key } : { url: url.trim() }, newTab, choice.override);
    close();
  }
  return <DialogShell icon={<GitPullRequest />} eyebrow="Code reviews" title={request ? 'Start review' : 'New Code Review'} busy={false} onClose={close}
    actions={<button className="pr-merge-confirm" disabled={!canStart} onClick={start}>Start review</button>}>
    {request ? <div className="review-request-summary">
      <strong>{request.title}</strong>
      <span>{request.author ? `Opened by ${request.author}` : 'Author unknown'}</span>
      {request.url && <a href={request.url} target="_blank" rel="noreferrer">{request.url}</a>}
    </div> : <div className="form-field review-link-field">
      <label htmlFor={linkId}>Pull request link</label>
      <textarea id={linkId} className="form-control" rows={2} inputMode="url" spellCheck={false} autoCapitalize="none"
        placeholder="Paste the request URL" data-autofocus value={url}
        onChange={e => setUrl(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            start();
          }
        }} />
    </div>}
    <ReviewPermissionChoice choice={choice} />
  </DialogShell>;
}
