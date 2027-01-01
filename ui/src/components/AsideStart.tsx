// The control that starts a sidebar (shared/asides.ts) from a point of the conversation, or opens the
// one there is with the same key. Every caller draws this one control: a message's foot gives the
// point alone; a finding gives its key and its subject. It shows only on the session page, where the
// pane column can hold the sidebar; a finding's (`anywhere`) shows wherever the finding is acted on, and for a finding of
// another session (one under it, in its PR workflows card) it opens that session with the sidebar beside it. It works
// alike on a session any computer of the account runs (Matt, 2026-12-20): the server carries it to that computer.
import { useState } from 'react';
import { MessagesSquare } from 'lucide-react';
import { OPEN_ASIDE, START_ASIDE_HERE, type AsideSubject } from '@kestrel/agent-contract/sessions';
import { newestAside, openAside, pointKey, useAsideHost } from '../asides.ts';
import { useApp } from '../store.ts';
import { presetAside } from '../paneState.ts';
import { openSession } from '../route.ts';
import { tabsView, workspaceViews } from '../tabsStore.ts';

/** Opens `sessionId`, the sidebar's own session, with the sidebar `asideId` in its pane. */
export function showAsideIn(sessionId: string, asideId: string, newTab = false, asideKey: string | null = null): void {
  openSession(sessionId, newTab);
  presetAside(workspaceViews.owner(tabsView().state, sessionId), sessionId, asideId, asideKey);
}

interface Props {
  sessionId: string;
  /** The message or card it starts from. */
  at: string;
  /** Which sidebar it is (`key` is React's own name). Default: one per point. */
  asideKey?: string;
  subject?: AsideSubject;
  /** The words of a control drawn as a link; absent: an icon button beside Copy and Fork. */
  label?: string;
  /** With a label: drawn as a secondary button among a card's actions (the paged finding card) instead of a link. */
  button?: boolean;
  /** Drawn wherever it is, not only on `sessionId`'s own page: elsewhere it opens that session with the sidebar. */
  anywhere?: boolean;
}

export function AsideStart({ sessionId, at, asideKey, subject, label, button = false, anywhere = false }: Props) {
  const host = useAsideHost();
  const which = asideKey ?? pointKey(at);
  const existing = useApp((s) => newestAside(s.workspace?.sessions ?? [], sessionId, which));
  const [opening, setOpening] = useState(false);
  const here = host?.sessionId === sessionId ? host : null;
  if (!here && !anywhere) return null;
  const shown = existing !== null && here?.openId === existing;
  const show = (asideId: string) => here ? here.show(asideId, which) : showAsideIn(sessionId, asideId, false, which);
  const start = async () => {
    if (existing) return show(existing);
    setOpening(true);
    const made = await openAside(sessionId, { at, ...(asideKey ? { key: asideKey } : {}), ...(subject ? { subject } : {}) });
    setOpening(false);
    if (made) show(made.id);
  };
  const words = opening ? 'Starting…' : existing ? OPEN_ASIDE : (label ?? START_ASIDE_HERE);
  if (label === undefined)
    return (
      <button type="button" className="copy-button" aria-label={words} title={words} disabled={opening || shown} aria-pressed={shown} onClick={() => void start()}>
        <MessagesSquare aria-hidden />
      </button>
    );
  if (button)
    return (
      <button type="button" className="secondary-button finding-aside-button" disabled={opening || shown} aria-pressed={shown} onClick={() => void start()}>
        {words}
      </button>
    );
  return <AsideLink label={words} disabled={opening} shown={shown} onClick={() => void start()} />;
}

/** The control drawn as a link, for a caller that opens its sidebar in its own way. `about`: what it is about, for a page that has several. */
export function AsideLink({ label, about, disabled, shown, onClick }: { label: string; about?: string; disabled: boolean; shown: boolean; onClick: (link: HTMLElement) => void }) {
  return (
    <button type="button" className="link-button finding-aside" aria-label={about ? `${label}: ${about}` : undefined} disabled={disabled || shown} aria-pressed={shown} onClick={(event) => onClick(event.currentTarget)}>
      <MessagesSquare aria-hidden />
      {label}
    </button>
  );
}
