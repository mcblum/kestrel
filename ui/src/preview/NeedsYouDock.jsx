// Render the proposed dock in the seeded checkout conversation.
import '../main.tsx';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight } from 'lucide-react';
import { appStore } from '../store.ts';
import { openSession } from '../route.ts';
import { InteractionCard } from '../components/InteractionCard.tsx';
import './NeedsYouDock.css';

const question = 'Debounce by 250 ms, or recalculate only when the field loses focus?';
function ProposedCard({child}) {
  return <InteractionCard className="attention-proposal" attention title="Needs you"
    minimizedContent={'Needs you · ' + child.title} exitLabel="Dismiss Needs you"
    headerAction={
    <button className="attention-destination" onClick={() => openSession(child.id)}>
      <span>{child.title}</span><ArrowUpRight size={14} aria-hidden />
    </button>}>
    <p>{question}</p>
  </InteractionCard>;
}

const theme = new URLSearchParams(location.search).get('theme') === 'dark' ? 'dark' : 'light';
document.documentElement.style.setProperty('color-scheme', theme, 'important');
let opened = false;
const ready = setInterval(() => {
  const child = [...appStore.get().sessionsById.values()].find(s => s.title === 'Debounce cart recalculation');
  if (!child) return;
  if (!opened) { opened = true; openSession('checkout'); }
  const original = document.querySelector('.composer-dock .needs-you-card')?.closest('.interaction-card');
  if (!original) return;
  clearInterval(ready);
  original.hidden = true;
  const mount = document.createElement('div');
  original.after(mount);
  createRoot(mount).render(<ProposedCard child={child}/>);
  document.documentElement.style.setProperty('color-scheme', theme, 'important');
}, 80);
