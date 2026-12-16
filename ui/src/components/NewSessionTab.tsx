// A tab that is not a session yet. Nothing exists on the server until Start session; then this
// tab becomes that session in place. The message box sits at the bottom, where it stays once
// the session is running, with the same row of controls.
import { useChosenFolder } from './FolderPicker.tsx';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CornerDownLeft } from 'lucide-react';
import { fitsGroup } from '@kestrel/server/project-groups';
import type { Controls, Tab } from '@kestrel/server/tabs';
import { actions, drafts, messageFor, reportRefusal, setSentThere, useApp } from '../store.ts';
import { SentThereMessage } from './SentThere.tsx';
import { startThere } from '../startThere.ts';
import { routedNow } from '../smartRouting.ts';
import { tabActions, tabsView } from '../tabsStore.ts';
import { useSessionAgent } from './useSessionAgent.ts';
import { ComposerControls } from './ComposerControls.tsx';
import { PinButton } from './PinButton.tsx';
import { useStartBase } from './StartBaseDialog.tsx';
import { useAttachments } from './attachments/useAttachments.tsx';
import { MessageInput, type MessageInputHandle } from './MessageInput.tsx';
import { useSlashMenu } from './useSlashMenu.tsx';
import { useResource } from '../data/resources.ts';
import { ready, type Sourced } from '@kestrel/server/sourced';
import { remoteMode } from '@kestrel/server/start-computer';
import { useOtherComputers } from '../startComputers.ts';
import type { SlashCommand } from '@kestrel/server/slash-commands';

/** What "/" offers for the agent and project chosen in the box: asked of the agent without starting anything. */
const asCommands = (raw: unknown): Sourced<SlashCommand[]> => {
  const commands = (raw as { commands?: unknown })?.commands;
  return ready(Array.isArray(commands) ? (commands as SlashCommand[]) : []);
};
/** A list that came back is kept; an empty one (the agent could not say yet) is asked for again. */
const hasCommands = (commands: SlashCommand[]) => commands.length > 0;

export function NewSessionTab({ tab }: { tab: Extract<Tab, { kind: 'new' }> }) {
  const onChange = useCallback((next: Controls) => tabActions.setControls(tab.id, next), [tab.id]);
  const sentKey = `tab:${tab.id}`;
  const there = useApp((s) => s.sentThere.get(sentKey));
  const controls = tab.controls;
  return <NewSessionComposer controls={controls} onChange={onChange} draftKey={sentKey} tabId={tab.id} heading={
    <div className={`new-session-space${there ? ' has-sent' : ''}`}>
      {there ? <SentThereMessage sent={there} /> : <h1>What are we working on?</h1>}
      {controls.pinned && <p className="new-session-note muted">This session will be pinned.</p>}
      {controls.teaches && <p className="new-session-note muted">This session teaches an agent: it ends with new instructions on a card, which you save or not.</p>}
      {controls.purpose && controls.projectId === null && <p className="new-session-note muted">From Set up this computer: it may offer to run a step, and you answer each on a card.</p>}
    </div>
  } onCreated={(id) => {
    const { modelChosen: _chosen, purpose: _purpose, teaches: _teaches, ...sent } = controls;
    tabActions.becomeSession(tab.id, id, sent);
  }} />;
}

interface ComposerProps {
  controls: Controls;
  onChange: (value: Controls) => void;
  draftKey: string;
  tabId?: string;
  heading?: ReactNode;
  initialText?: string;
  placeholder?: string;
  label?: string;
  submitLabel?: string;
  beforeCreate?: () => Promise<void>;
  onCreated: (id: string) => void | Promise<void>;
  onBusy?: (busy: boolean) => void;
  onError?: (reason: string) => void;
}

export function NewSessionComposer({
  controls: draft, onChange, draftKey: sentKey, tabId, heading, initialText, placeholder = 'Describe your task…', label = 'Describe your task',
  submitLabel = 'Start the session (Enter). Shift Enter adds a new line', beforeCreate, onCreated, onBusy, onError,
}: ComposerProps) {
  const { controls, readOnly, sessionRole, projectAgents, onChange: editControls } = useSessionAgent(draft, onChange);
  const chosen = useChosenFolder(controls);
  const allGroups = useApp((s) => s.workspace?.groups) ?? [];
  // Only groups the new session may join: a project's group takes only that project's sessions.
  const groups = allGroups.filter((g) => fitsGroup(g, { startedIn: controls.projectId, landedIn: null }));
  // A group picked before the project changed no longer fits: the session starts in no group.
  const groupId = groups.some((g) => g.id === controls.groupId) ? controls.groupId : null;
  const there = useApp((s) => s.sentThere.get(sentKey));
  const [text, setText] = useState(() => initialText ?? drafts.get(sentKey));
  const [busy, setBusy] = useState(false);
  const input = useRef<MessageInputHandle>(null);
  const files = useAttachments(sentKey, busy);
  const startBase = useStartBase();
  useEffect(() => {
    if (!tabId) queueMicrotask(() => input.current?.focus());
    else if (tabsView().state.activeId === tabId) input.current?.focus();
  }, [tabId]);

  const update = (value: string) => {
    setText(value);
    if (tabId) drafts.set(sentKey, value);
  };
  // Another computer of the account chosen in the pill (issue 52): sent there, with Manual or Auto only.
  const others = useOtherComputers();
  const machine = tabId && controls.machine && others?.some((m) => m.id === controls.machine) ? controls.machine : null;
  const machineName = machine ? others!.find((m) => m.id === machine)!.name : null;
  const sentMode = machineName ? remoteMode(controls.permission, machineName) : null;
  // What "/" offers is asked of this computer's agent; another computer's is not asked from here.
  const slashPath = machine ? null : `/api/agents/${controls.agent}/slash-commands?projectId=${encodeURIComponent(controls.projectId ?? '')}&folderId=${encodeURIComponent(chosen.folder?.id ?? '')}`;
  const offered = useResource(slashPath, asCommands, '', hasCommands).value;
  const slash = useSlashMenu(text, offered.state === 'ready' ? offered.value : undefined, busy, (next) => {
    update(next);
    input.current?.focus();
  });
  const start = async () => {
    const prompt = text.trim() ? text : '';
    const refs = files.refs();
    if ((!prompt && !refs) || busy || files.blocked) return;
    if (draft.projectAgent && projectAgents && !projectAgents.selected) {
      (onError ?? reportRefusal)('The selected agent is unavailable. Choose another agent or preset before starting.');
      return;
    }
    if (tabId && machine && machineName && sentMode) {
      void startThere({ tabId, controls, machine: { id: machine, name: machineName }, prompt, refs, mode: sentMode.mode,
        ...(there?.startId && there.startKey ? { retry: { startId: there.startId, startKey: there.startKey } } : {}) });
      return;
    }
    setBusy(true);
    onBusy?.(true);
    try {
      const where = await startBase.ask(controls.projectId, chosen.folder?.id ?? null);
      if (!where) return input.current?.focus();
      await beforeCreate?.();
      // Smart routing is asked again now: a plan may have reset, or its figures changed, since the draft was last drawn or while the dialog was up.
      const sent = routedNow(controls);
      const permission = sent.permission;
      const created = await actions.createSession({ prompt, agent: sent.agent, projectAgent: projectAgents?.selected?.id, projectRole: sessionRole, projectId: controls.projectId, groupId, ...(chosen.folder ? { folderId: chosen.folder.id } : {}), model: sent.model || undefined, ...(controls.modelChosen ? { modelChosen: true } : {}), ...(sent.effort ? { effort: sent.effort } : {}), ...(sent.fast !== undefined ? { fast: sent.fast } : {}), ...(controls.purpose && controls.projectId === null ? { purpose: controls.purpose } : {}), ...(controls.teaches ? { teaches: controls.teaches } : {}), permission, ...where, ...refs }, onError);
      if (!created) return;
      setSentThere(sentKey, null);
      update('');
      files.sent();
      if (tabId && controls.pinned) void actions.setPinned('session', created.id, true);
      await onCreated(created.id);
    } catch (error) {
      (onError ?? reportRefusal)(messageFor(error));
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  };

  return (
    <section className="new-session" aria-label="New session">
      {heading}
      <div className="composer-wrap" ref={files.anchor}>
        <div className={`composer-box${files.hasFiles ? ' has-attachments' : ''}`}>
          {slash.menu}
          {files.tiles}
          <MessageInput
            ref={input}
            onPaste={files.onPaste}
            label={label}
            placeholder={placeholder}
            disabled={!tabId && busy}
            value={text}
            onChange={(value) => {
              update(value);
              slash.onText();
            }}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && slash.onKey(e)) return void e.preventDefault();
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void start();
              }
            }}
          />
          <div className="composer-actions">
            {tabId && <PinButton pinned={Boolean(controls.pinned)} starting onToggle={() => onChange({ ...draft, pinned: !controls.pinned, pinEdited: true })} />}
            {files.button}
            <button className="send-icon" aria-label={busy ? 'Starting…' : submitLabel} title={files.blocked ?? undefined} disabled={(!text.trim() && !files.hasFiles) || busy || files.blocked !== null} onClick={() => void start()}>
              <CornerDownLeft aria-hidden />
            </button>
          </div>
        </div>
        <div className="composer-under" inert={!tabId && busy}>
          <ComposerControls value={controls} mode="new" projectAgents={projectAgents} readOnly={readOnly} onChange={editControls} computers={Boolean(tabId)} showContext />
          {!machine && groups.length > 0 && (
            <span className="ctl ctl-group" title={`Group: ${groups.find((g) => g.id === groupId)?.name ?? 'none'}. Add the session to a group`}>
              <select aria-label="Group" value={groupId ?? ''} onChange={(e) => onChange({ ...draft, groupId: e.target.value || null })}>
                <option value="">No group</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </span>
          )}
        </div>
        {files.dropZone}
      </div>
      {startBase.dialog}
    </section>
  );
}
