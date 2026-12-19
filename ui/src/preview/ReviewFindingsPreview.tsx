import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import type { ReviewReply } from '@kestrel/agent-contract/shared/review-reply';
import { ReviewReplyDock, ReviewReplyLine } from '../components/ReviewReplyCard';
import { ReviewLightbox } from '../components/ReviewLightbox';
import { useApp } from '../store';
import { ReviewLightboxContext } from '../reviewLightbox';
import '../styles/prototype.css';
import '../styles/tokens.css';
import '../styles/app.css';
import '../styles/suggestions.css';
import '../styles/review-requests.css';

const sessionId = 'preview-review';
const cardId = 'preview-findings';
const review: ReviewReply = {
  sha: 'ac537ef', verdict: 'approve', summary: 'The cache invalidation fix looks good.',
  findings: [{
    id: 'expiry', priority: 'low', blocking: false, refs: [], brief: 'Document the cache lifetime',
    fix: 'Mention the five-minute expiry in the method documentation.', userComment: 'A short note about expiry would help.',
  }],
};
const messages: ChatMessage[] = [{ id: cardId, author: 'agent', text: '', time: '', review }];
const draftKey = 'kestrel.reply-draft.' + JSON.stringify([sessionId, cardId]);
if (!sessionStorage.getItem(draftKey)) sessionStorage.setItem(draftKey, JSON.stringify({ page: 'expiry', findingEditor: 'edit' }));
document.documentElement.style.colorScheme = 'dark';

function Preview() {
  const exited = useApp(s => s.putAway.has(JSON.stringify(['review-reply', sessionId, cardId]) + '.exited'));
  const [active, open] = useState<string | null>(null);
  useEffect(() => { document.querySelector<HTMLButtonElement>('.card-stoplights button')?.focus(); }, []);
  return <main className="kestrel" style={{ minHeight: '100vh', background: 'var(--s-bg)', padding: 24 }}>
    <section style={{ width: 'min(680px, 100%)', margin: '0 auto' }}>
      <ReviewLightboxContext.Provider value={{ active, open }}>
        <div className="composer-dock" style={{ position: 'relative' }}><ReviewReplyDock sessionId={sessionId} messages={messages} /></div>
        {exited && !active && <ReviewReplyLine sessionId={sessionId} cardId={cardId} review={review} />}
        {active && <ReviewLightbox canDock reply={review} sessionId={sessionId} cardId={cardId} close={() => open(null)} />}
      </ReviewLightboxContext.Provider>
    </section>
  </main>;
}

createRoot(document.getElementById('root')!).render(<Preview />);
