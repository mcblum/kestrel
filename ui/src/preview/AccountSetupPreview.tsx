// The added-account wizard on its own, with no server: `?theme=dark` and `?join=asking|code|confirm|ended|in`
// choose what the Review page's join step shows (the page is reached by answering the three questions).
import type { ConnectJoining, ConnectView } from '@kestrel/agent-contract/shared/connect';
import { createRoot } from 'react-dom/client';
import { AccountSetupWizard } from '../onboarding/AccountSetupWizard.tsx';
import { setApp } from '../store.ts';
import '../styles/appearance.css';
import '../styles/prototype.css';
import '../styles/tokens.css';
import '../styles/app.css';
import '../styles/working-trace.css';
import '../styles/settings.css';
import '../styles/foot.css';

const q = new URLSearchParams(location.search);
document.documentElement.style.colorScheme = q.get('theme') === 'dark' ? 'dark' : 'light';
const until = Date.now() + 10 * 60_000;
const JOINING: Record<string, ConnectJoining> = {
  asking: { state: 'asking', expiresAt: until },
  code: { state: 'code', code: '418 207', by: 'MacBook Pro', expiresAt: until },
  confirm: { state: 'confirm', by: 'MacBook Pro', wrong: 0, problem: null },
  ended: { state: 'ended', reason: 'The request to join ended before anyone let this computer in.' },
  in: { state: 'in', by: 'MacBook Pro' },
};
const joining = JOINING[q.get('join') ?? 'code'] ?? null;
const email = 'matt@home.example';
const view = {
  enabled: true,
  account: { state: 'signed-in', email },
  accounts: [{ id: 'preview', email, active: true }],
  link: { state: 'connected' },
  computerName: 'Work Laptop',
  setupFinished: false,
  devices: [],
  joining,
  requests: [],
  keys: { state: joining?.state === 'in' ? 'ready' : 'locked' },
} as unknown as ConnectView;
setApp({ connect: view });

createRoot(document.getElementById('root')!).render(
  <div className="kestrel"><AccountSetupWizard complete={false} onSubmitting={() => undefined} onComplete={() => undefined} onOverview={() => undefined} /></div>,
);

// `?page=review` answers the questions the way a person would, so the Review page can be opened directly.
if (q.get('page') === 'review') {
  const settle = () => new Promise((done) => setTimeout(done, 60));
  const press = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)?.click();
  void (async () => {
    await settle();
    const field = document.querySelector<HTMLInputElement>('.account-setup-nickname input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Personal');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    press('Begin setup');
    for (let page = 0; page < 3; page += 1) {
      await settle();
      document.querySelector<HTMLInputElement>('.account-setup-choice input')?.click();
      await settle();
      press('Next');
    }
  })();
}
