// An artifact's public link (docs/designs/kestrel-artifacts.md, section 15; drawn in design/artifacts/PublicLink.tsx and
// signed off by Matt). Share sits before Changes in the document's tools; a globe and Public replace it while a link is
// live. Its popover makes a link (Never, or after 1, 7 or 30 days), copies it, opens the public page in a new tab and ends
// it. Only the user does any of this, from here on a desktop. A refusal is said inline and what was there stays until the
// server confirms a change. Escape and a click outside dismiss it without publishing.
import { useEffect, useId, useRef, useState } from 'react';
import { Check, Copy, Globe, Link2 } from 'lucide-react';
import type { ArtifactShareView } from '@kestrel/agent-contract/shared/artifact-links';
import { endArtifactLink, shareArtifact } from '../artifacts/library.ts';
import '../styles/artifact-share.css';

const DAYS = [1, 7, 30] as const;
const ENDED = 'Link ended. The old address no longer works.';

const untilText = (until: number | null) =>
  until ? `Expires ${new Date(until).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'Never expires';

const errorText = (error: unknown) => (error instanceof Error && error.message ? error.message : 'The link was not changed.');

export function ArtifactShare({ artifactId, share, onChanged }: { artifactId: string; share: ArtifactShareView; onChanged: () => void }) {
  const id = `share-${useId().replace(/:/g, '')}`;
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // The server's answer to the last action here, until the view asked again says the same.
  const [answered, setAnswered] = useState<ArtifactShareView | null>(null);
  const [days, setDays] = useState(0);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = answered ?? share;
  const link = shown.link;
  useEffect(() => setAnswered(null), [share]);

  const place = () => {
    const box = trigger.current?.getBoundingClientRect();
    const el = panel.current;
    if (!box || !el) return;
    el.style.top = `${box.bottom + 6}px`;
    el.style.left = `${Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, box.right - el.offsetWidth))}px`;
    el.style.maxHeight = `${innerHeight - box.bottom - 14}px`;
  };
  useEffect(() => {
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, []);

  const focusPrimary = () => requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>('button.primary-button')?.focus());
  const run = async (work: () => Promise<ArtifactShareView>, after: string) => {
    setBusy(true);
    try {
      setAnswered(await work());
      setDays(0);
      setNotice(after);
      onChanged();
      focusPrimary();
    } catch (error) {
      setNotice(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    if (!link?.address) return;
    try {
      await navigator.clipboard.writeText(link.address);
      setNotice('Copied');
    } catch {
      setNotice('Copy the address from Open public page.');
    }
  };

  return (
    <>
      <button ref={trigger} type="button" className="secondary-button small" popoverTarget={id}>
        {link ? <><Globe aria-hidden />Public</> : <><Link2 aria-hidden />Share</>}
      </button>
      <div
        popover="auto"
        id={id}
        ref={panel}
        className="ctx-pop artifact-share"
        role="dialog"
        aria-label="Public link"
        onToggle={(e) => {
          if ((e.currentTarget as HTMLElement).matches(':popover-open')) place();
          else {
            setNotice('');
            setDays(0);
          }
        }}
      >
        <strong>{link ? 'Public link' : 'Create a public link'}</strong>
        {shown.blocked && !link ? (
          <p>{shown.blocked}</p>
        ) : (
          <>
            <p>Anyone with the link can view and download every kept version. The link always opens the current version.</p>
            <p>What someone already downloaded stays with them.</p>
            {link ? (
              <>
                {link.address
                  ? <a className="artifact-share-open" href={link.address} target="_blank" rel="noreferrer">Open public page ↗</a>
                  : shown.blocked && <p>{shown.blocked}</p>}
                <span className="artifact-share-time">{untilText(link.until)}</span>
              </>
            ) : (
              <label>
                Expires
                <select className="artifact-version-picker" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                  <option value={0}>Never</option>
                  {DAYS.map((n) => <option key={n} value={n}>After {n} {n === 1 ? 'day' : 'days'}</option>)}
                </select>
              </label>
            )}
            <div role="status">{notice !== 'Copied' && notice}</div>
            <div className="artifact-share-actions">
              {link ? (
                <>
                  <button type="button" className="secondary-button" disabled={busy} onClick={() => void run(() => endArtifactLink(artifactId), ENDED)}>End link</button>
                  {link.address && (
                    <button type="button" className="primary-button" aria-live="polite" onClick={() => void copy()}>
                      {notice === 'Copied' ? <><Check aria-hidden />Copied</> : <><Copy aria-hidden />Copy link</>}
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button type="button" className="secondary-button" popoverTarget={id} popoverTargetAction="hide">Cancel</button>
                  <button type="button" className="primary-button" disabled={busy} onClick={() => void run(() => shareArtifact(artifactId, days || null), '')}>Create link</button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
