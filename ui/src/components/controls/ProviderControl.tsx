// The agent a session runs on (Claude, Codex), first in the row, in that provider's own colour
// (styles/composer-controls.css, --provider-*): the one place brand colour is used. In a new
// session it opens a menu of the agents; in a running session it cannot change, so it is plain text.
// An agent that cannot start (not installed, signed out) is in the menu dimmed and says nothing more
// (Matt, 2026-11-26: "just dim the provider if not available"); the reason, with what to run, is in
// Settings' connections. A new session that remembered such an agent moves to the first one that can start.
// Smart routing, first in the menu of a new session (Matt, 2026-12-09): the agent then follows the one with the most
// of its plan left (`smartRoute`, from the store's one copy of plan usage) until an agent is picked by hand; the
// control says "Smart · Claude" in that agent's colour, and its tooltip says why.
import { useEffect, useRef } from 'react';
import type { MenuItem } from '@kestrel/agent-contract/shared/menu';
import type { Agent } from '@kestrel/agent-contract/model';
import { AGENT_LABEL, AGENTS, type AgentStatus } from '../../labels.ts';
import { draftRoute, routeText, SMART_HELP, SMART_LABEL } from '@kestrel/server/smart-routing';
import { tabsView } from '../../tabsStore.ts';
import { useApp } from '../../store.ts';
import { useWhoDoesWhat } from '../../whoDoesWhat.ts';
import { useAgentStatus } from '../useAgents.ts';
import { menuOpenFrom, openFrom } from './anchor.ts';

/** Until the server answers, only Claude is offered. */
const ASSUMED: AgentStatus = { available: ['claude'], notes: {}, signIn: [] };

const SMART_ID = 'smart';

/** `smart`: whether Smart routing is on; undefined where it is not offered. */
export function agentMenu(value: Agent, status: AgentStatus, smart?: boolean): MenuItem[] {
  const agents = AGENTS.map((a, i): MenuItem => ({
    id: a,
    label: AGENT_LABEL[a],
    checked: !smart && a === value,
    ...(status.available.includes(a) ? {} : { disabled: true }),
    ...(smart !== undefined && i === 0 ? { separatorBefore: true } : {}),
  }));
  return smart === undefined ? agents : [{ id: SMART_ID, label: SMART_LABEL, checked: smart }, ...agents];
}

/** The agent a new session should move to: its own cannot start now and another can. Null: stay. */
export function fallbackAgent(value: Agent, status: AgentStatus | null): Agent | null {
  if (!status || status.available.includes(value) || status.notes[value] === undefined) return null;
  return status.available[0] ?? null;
}

interface Props {
  value: Agent;
  fixed: boolean;
  /** An agent picked by hand. */
  onChange: (agent: Agent) => void;
  /** The draft's model on `value`, so Smart routing judges that agent by the windows that count for it. */
  model?: string;
  /** Smart routing is on; undefined where it is not offered (a running session, another computer). */
  smart?: boolean;
  /** Smart routing was picked. */
  onSmart?: () => void;
  /** Smart routing moved the draft to this agent. */
  onRoute?: (agent: Agent) => void;
  /** False where the agent shown is a saved choice and must not move by itself when it cannot start (a scheduled job's editor). */
  autoFallback?: boolean;
}

export function ProviderControl({ value, fixed, onChange, model = '', smart, onSmart, onRoute, autoFallback = true }: Props) {
  const known = useAgentStatus(!fixed);
  const status = known ?? ASSUMED;
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const usage = useApp((s) => s.planUsage);
  const who = useWhoDoesWhat();
  // Decided only once the server said which agents can start; the same answer for the same figures, so it settles.
  const route = smart && known && !fixed ? draftRoute({ agent: value, model }, known.available, usage, Date.now(), who, tabsView().remembered) : null;
  const routed = route && route.agent !== value ? route.agent : null;
  useEffect(() => void (routed && onRoute?.(routed)), [routed]); // eslint-disable-line react-hooks/exhaustive-deps
  const fallback = fixed || route || !autoFallback ? null : fallbackAgent(value, known);
  useEffect(() => void (fallback && onChange(fallback)), [fallback]); // eslint-disable-line react-hooks/exhaustive-deps
  const className = `ctl-provider provider-${value}`;
  if (fixed) {
    return (
      <span className={`ctl ${className} ctl-fixed`} title={`Agent: ${AGENT_LABEL[value]}. A session keeps the agent it started with.`}>
        <span className="ctl-label">{AGENT_LABEL[value]}</span>
      </span>
    );
  }
  return (
    <span className={`ctl ${className}`}>
      <button
        ref={button}
        type="button"
        className="ctl-button"
        aria-haspopup="menu"
        title={smart ? (route ? routeText(route) : `${SMART_LABEL}: ${SMART_HELP}`) : `Agent: ${AGENT_LABEL[value]}. Who works on this session`}
        onPointerDown={() => void (wasOpen.current = menuOpenFrom(button.current))}
        onClick={() => {
          if (wasOpen.current) return void (wasOpen.current = false);
          openFrom(button.current!, agentMenu(value, status, smart), (item) => {
            if (item.id === SMART_ID) return void (!smart && onSmart?.());
            // Picking the agent Smart routing is on now keeps it and ends the routing.
            if (smart || item.id !== value) onChange(item.id as Agent);
          });
        }}
      >
        <span className="ctl-label">{smart ? `Smart · ${AGENT_LABEL[value]}` : AGENT_LABEL[value]}</span>
      </button>
    </span>
  );
}
