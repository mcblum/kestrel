// A sidebar, in the tools column beside the conversation it started from (server: shared/asides.ts).
// That conversation stays in sight and carries on unchanged: nothing here answers or changes it.
// Until something is asked, the pane says what to ask, in Matt's words, with what it is about in a
// line. Until then its box offers what a New session box does (provider, preset, model): another provider makes the
// sidebar again with that agent when the first message goes (server: asides.ts). When the session has more than one sidebar, the head lists them to switch between. "Use in the conversation" puts the sidebar's last answer into the main message
// box, after what is there, and never sends it. Closing the pane keeps the sidebar: the finding's
// control opens it again.
import { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, MessagesSquare, X } from 'lucide-react';
import { ASIDE_NAME, ASIDE_WORD, asideConclusion, asidePlaceholder, asideTitle, ownedByFollowup } from '@kestrel/agent-contract/sessions';
import type { Agent, ChatMessage, Session, SessionSettings } from '@kestrel/agent-contract/core';
import type { Controls } from '@kestrel/agent-contract/sidebar';
import { openAside, paneAside } from '../asides.ts';
import { asideSlot, draftKeys, switchRefusal } from '../aside-draft.ts';
import { toasts } from '../toasts.ts';
import { draftFiles } from './attachments/draftStore.ts';
import { actions, drafts, useApp, type AttachmentRefs } from '../store.ts';
import { ComposerControls } from './ComposerControls.tsx';
import { Composer, Message } from './Conversation.tsx';
import { PendingReplies } from './SentThere.tsx';
import { ThinkingMark } from './ThinkingMark.tsx';

const NO_MESSAGES: readonly ChatMessage[] = [];
const draftKeyOf = draftKeys(drafts);
const ignore = () => {};

/** What the agent said last, when it is done saying it: what can go back to the conversation. */
function lastAnswer(messages: readonly ChatMessage[]): string {
  const last = messages.findLast((m) => m.author === 'agent' && !m.notice && m.text.trim());
  return last && !last.streaming ? last.text : '';
}

const NO_SESSIONS: readonly Session[] = [];

/** What the box has picked and not sent yet: another agent (only before anything is asked), a model, effort or fast mode. */
type Picked = Partial<Pick<SessionSettings, 'model' | 'effort' | 'fast'>> & { agent?: Agent };

interface AsidePaneProps {
  /** The session whose page this is: the parent of every sidebar the pane shows. */
  sessionId: string;
  /** The sidebar chosen for the pane, and its key when known (`PaneState.asideKey`). */
  asideId: string | null;
  asideKey: string | null;
  /** Puts text in the message box of the conversation beside it; absent where there is none, and then it is not offered. */
  onUse?: (text: string) => void;
  /** Shows another sidebar of the same session, with its key. */
  onShow: (id: string, key?: string | null) => void;
  /** Closes the pane; the sidebar is kept. */
  onClose: () => void;
}

export function AsidePane({ sessionId, asideId: chosen, asideKey, onUse, onShow, onClose }: AsidePaneProps) {
  // The parent's sidebars, newest first: the same workspace list every view reads.
  const all = useApp((s) => s.workspace?.sessions ?? NO_SESSIONS);
  // The one chosen, or, once its row is replaced (made again on the computer the session runs on, perhaps from another
  // desktop, after this pane opened it), the one with its key that replaced it.
  const asideId = useMemo(() => paneAside(all, sessionId, chosen, asideKey), [all, sessionId, chosen, asideKey]);
  const aside = useApp((s) => (asideId ? s.sessionsById.get(asideId) : undefined));
  const parentId = aside?.aside?.sessionId;
  const shownKey = aside?.aside?.key ?? null;
  // The pane's choice follows what it shows, and keeps its key, so a later replacement is followed too.
  useEffect(() => {
    if (asideId && (asideId !== chosen || (shownKey && shownKey !== asideKey))) onShow(asideId, shownKey ?? asideKey);
  }, [asideId, chosen, shownKey, asideKey, onShow]);
  // One that stays on this computer is not switched to one that does not.
  const stays = aside?.aside?.stays;
  const siblings = useMemo(() => (parentId ? all.filter((x) => x.aside?.sessionId === parentId && x.aside.stays === stays).sort((a, b) => b.createdAt - a.createdAt) : NO_SESSIONS), [all, parentId, stays]);
  const stored = useApp((s) => (asideId ? s.details.get(asideId) : undefined));
  const live = useApp((s) => (asideId ? s.live.get(asideId) : undefined));
  useEffect(() => {
    if (asideId && aside) actions.loadDetail(asideId);
  }, [asideId, aside]);
  useEffect(() => (asideId ? actions.watch(asideId) : undefined), [asideId]);
  const messages = live?.messages ?? stored?.messages ?? NO_MESSAGES;
  const pending = useApp(s => asideId && s.pendingReplies.get(asideId));
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [messages, pending]);
  const of = aside?.aside;
  const running = aside?.state === 'running';
  const answer = useMemo(() => lastAnswer(messages), [messages]);
  // Which sidebar this is, by its parent and key: the same when it is made again with another agent, so the box's
  // draft, attachments and picks stay put if the first message then does not go.
  const slot = of ? asideSlot(of) : asideId ?? '';
  // Before the box reads it: a draft kept under the session id by an earlier Kestrel moves to the slot (or, when
  // storage cannot take the copy, the box keeps reading it where it is).
  const draftKey = useMemo(() => (asideId ? draftKeyOf.keyOf(slot, asideId) : slot), [slot, asideId]);
  const [picked, setPicked] = useState<Picked>({});
  useEffect(() => setPicked({}), [slot]);
  // Nothing asked yet: the agent can still be chosen, as in a New session box.
  const fresh = messages.length === 0 && !running;
  const settings = live?.settings ?? stored?.settings;
  const controls: Controls | null = aside ? {
    agent: (fresh ? picked.agent : undefined) ?? aside.agent,
    model: picked.model ?? settings?.model ?? '', effort: picked.effort ?? settings?.effort ?? '', fast: picked.fast ?? settings?.fast ?? false,
    permission: 'readonly', projectId: aside.startedIn, groupId: null,
  } : null;
  // Another agent comes with what the controls chose for it (its remembered model, or a preset's), taken whole.
  const pick = (c: Controls) => setPicked(controls && c.agent !== controls.agent
    ? { agent: c.agent, model: c.model, effort: c.effort ?? '', fast: c.fast ?? false }
    // A model picked once the sidebar was asked is for its own agent: an agent picked before then is let go.
    : { ...(fresh ? picked : {}), model: c.model, effort: c.effort ?? '', fast: c.fast ?? false });
  const send = async (text: string, files: AttachmentRefs | null) => {
    if (!asideId || !of) return false;
    const { agent, ...change } = picked;
    // Another agent: the sidebar is made again with it (the same point and subject), and the message goes there.
    const switching = agent && aside && agent !== aside.agent ? agent : null;
    // Only an untouched sidebar can be made again with another agent; one asked meanwhile keeps its own.
    const made = switching && fresh ? await openAside(ownedByFollowup(of) ? aside!.id : of.sessionId, { at: of.at, key: of.key, agent: switching }) : null;
    if (switching && fresh && !made) return false;
    // Still with its own agent (a message reached it first): the picks were for another, so nothing goes.
    const refused = switching && aside ? switchRefusal(made?.agent ?? aside.agent, switching) : null;
    if (refused) {
      toasts.show(refused);
      setPicked({});
      return false;
    }
    const target = made?.id ?? asideId;
    // A draft held under the old sidebar's id (storage full) moves to the new one's, files and all, so a message that
    // does not go comes back where the box and a reload read it.
    const moved = target !== asideId ? draftKeyOf.follow(slot, asideId, target) : null;
    if (moved && moved !== asideId) draftFiles.rekey(asideId, moved);
    if (target !== asideId) onShow(target, of.key);
    const sent = await actions.reply(target, text, change, files);
    if (sent) setPicked({});
    return sent;
  };

  return (
    <div className="aside-pane">
      <div className="pane-head">
        <MessagesSquare className="aside-pane-icon" aria-hidden />
        {siblings.length > 1 && asideId ? (
          <select className="aside-pane-pick" aria-label={`Which ${ASIDE_WORD}`} value={asideId} onChange={(e) => onShow(e.target.value, all.find((x) => x.id === e.target.value)?.aside?.key ?? null)}>
            {siblings.map((x) => (
              <option key={x.id} value={x.id}>
                {x.aside ? asideTitle(x.aside) : x.title}
              </option>
            ))}
          </select>
        ) : (
          <span className="pane-head-name">{of ? asideTitle(of) : ASIDE_NAME}</span>
        )}
        <button type="button" className="copy-button pane-close" aria-label={`Close the ${ASIDE_WORD}`} title={`Close the ${ASIDE_WORD}`} onClick={onClose}>
          <X aria-hidden />
        </button>
      </div>
      {!aside || !of ? (
        <p className="muted aside-pane-gone">This {ASIDE_WORD} is no longer here.</p>
      ) : (
        <>
          <div className="aside-pane-body" ref={body}>
            {messages.length === 0 ? (
              <div className="aside-placeholder">
                <p className="aside-placeholder-ask">{asidePlaceholder(of)}</p>
                {of.summary && <p className="aside-placeholder-finding">{of.summary}</p>}
                <p className="aside-placeholder-note">
                  {ownedByFollowup(of) ? `This ${ASIDE_WORD} knows the question and its options, and changes nothing: you choose in the list.`
                    : `The conversation carries on without it. This ${ASIDE_WORD} knows the conversation up to that point, reads the code, and changes nothing.`}
                  {of.whole ? ' Its copy runs to where the conversation was when it started, because Kestrel has no record of where that turn ended.' : ''}
                </p>
              </div>
            ) : (
              messages.map((m, i) => <Message key={m.id ?? i} message={m} sessionId={asideId!} onChoice={ignore} onReply={(text) => send(text, null)} />)
            )}
            {asideId && <PendingReplies sessionId={asideId} />}
            {running && (
              <div className="aside-pane-working">
                <ThinkingMark status="Thinking…" />
              </div>
            )}
          </div>
          {onUse && answer && !running && (
            <div className="aside-pane-use">
              <button type="button" className="secondary-button small" onClick={() => onUse(asideConclusion(of, answer))}>
                <CornerDownLeft aria-hidden />
                Use in the conversation
              </button>
              <span className="muted">Puts the last answer in the message box. Nothing is sent.</span>
            </div>
          )}
          <div className="aside-pane-composer">
            <Composer
              key={slot}
              draftKey={draftKey}
              running={running}
              waiting={false}
              interrupted={aside.state === 'interrupted'}
              idlePlaceholder={asidePlaceholder(of)}
              onStop={() => void actions.stop(asideId!)}
              onSend={send}
              controls={controls && <ComposerControls value={controls} mode="running" readOnly computers={false} {...(fresh ? { choosesAgent: true } : { sessionId: asideId! })} onChange={pick} />}
            />
          </div>
        </>
      )}
    </div>
  );
}
