// Which side panes each scope (a session, a project page, a group page) has open, kept for the
// life of the page: a tab shows one scope after another, and coming back finds them as they were.
// Nothing is open until an icon is pressed.
import { WorkspaceViewContext } from './workspaceSide.ts';
import { useContext, useEffect, useState } from 'react';
import type { ReportCard } from '@kestrel/agent-contract/shared/delegation-report';
import { NO_PANES, togglePane, type OpenPanes, type PaneId } from '@kestrel/agent-contract/shared/pane-layout';

export interface PaneState {
  open: OpenPanes;
  /** The sub-agent whose output is shown (sessions only), when `open.agent`. */
  agentId: string | null;
  /** The command the Commands pane shows (sessions only); null: the newest. */
  commandId: string | null;
  /** The sidebar about a finding shown (sessions only), when `open.aside` (shared/asides.ts). */
  asideId: string | null;
  /**
   * Which sidebar of this session that is, by its key: kept with the choice so that, when the computer the session runs
   * on makes it again (with another agent, from another desktop) and its row is replaced, the pane follows to the new
   * one (`paneAside`). Null until known.
   */
  asideKey: string | null;
  report: ReportCard | null;
}

const NOTHING: PaneState = { open: NO_PANES, agentId: null, commandId: null, asideId: null, asideKey: null, report: null };
const memory = new Map<string, PaneState>();
const touched = new Set<(key: string) => void>();

/**
 * Show `asideId` in the sidebar pane of `sessionId` where it is drawn in the view `owner` (`workspaceViews.owner`): set
 * before navigating there, as a finding of another session asks (FindingActionRow), so the session opens with it; a
 * page already showing that session takes it at once.
 */
export function presetAside(owner: string, sessionId: string, asideId: string, asideKey: string | null = null): void {
  const key = owner + ':' + sessionId;
  const was = { ...NOTHING, ...memory.get(key) };
  memory.set(key, { ...was, open: { ...was.open, aside: true }, asideId, asideKey: asideKey ?? (was.asideId === asideId ? was.asideKey : null), report: null });
  for (const listener of touched) listener(key);
}

export interface Panes {
  state: PaneState;
  toggle(pane: PaneId): void;
  /** Turn a pane on (the agent opened a page or used the simulator). */
  show(pane: PaneId): void;
  /** Turn a pane off (its X, or the floating card dismissed). */
  hide(pane: PaneId): void;
  /** Show a sub-agent's output; the same one again closes it. */
  toggleAgent(agentId: string): void;
  closeAgent(): void;
  /** Open the Commands pane on one command (a row of the background strip), or pick one in it. */
  showCommand(commandId: string): void;
  /** Show a sidebar about a finding, with its key when known; another one takes its place. */
  showAside(asideId: string, asideKey?: string | null): void;
  closeAside(): void;
  showReport(report: ReportCard): void;
}

export function usePanes(scopeKey: string): Panes {
  const memoryKey = useContext(WorkspaceViewContext) + ':' + scopeKey;
  const [state, setState] = useState<PaneState>(() => ({ ...NOTHING, ...memory.get(memoryKey) }));
  // The page shows another scope now (the same tab moved to another session): its panes as they were left there.
  const [shownKey, setShownKey] = useState(memoryKey);
  if (shownKey !== memoryKey) {
    setShownKey(memoryKey);
    setState({ ...NOTHING, ...memory.get(memoryKey) });
  }
  useEffect(() => {
    const listener = (key: string) => { if (key === memoryKey) setState({ ...NOTHING, ...memory.get(key) }); };
    touched.add(listener);
    return () => { touched.delete(listener); };
  }, [memoryKey]);
  const set = (next: PaneState) => {
    memory.set(memoryKey, next);
    setState(next);
  };
  return {
    state,
    toggle: (pane) => set({ ...state, open: togglePane(state.open, pane) }),
    hide: (pane) => state.open[pane] && set({ ...state, open: { ...state.open, [pane]: false } }),
    show: (pane) => !state.open[pane] && set({ ...state, open: { ...state.open, [pane]: true } }),
    toggleAgent: (agentId) => set(state.open.agent && state.agentId === agentId ? { ...state, open: { ...state.open, agent: false }, agentId: null } : { ...state, open: { ...state.open, agent: true }, agentId }),
    closeAgent: () => set({ ...state, open: { ...state.open, agent: false }, agentId: null }),
    showCommand: (commandId) => set({ ...state, open: { ...state.open, commands: true }, commandId }),
    showAside: (asideId, asideKey = null) => set({ ...state, open: { ...state.open, aside: true }, asideId, asideKey: asideKey ?? (state.asideId === asideId ? state.asideKey : null), report: null }),
    showReport: (report) => set({ ...state, open: { ...state.open, aside: true }, report }),
    // The pane closes; which sidebar it showed is kept, so nothing else forgets it.
    closeAside: () => set({ ...state, open: { ...state.open, aside: false }, report: null }),
  };
}
