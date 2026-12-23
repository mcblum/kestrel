import { offeredModels } from '@kestrel/agent-contract';
import { useState } from 'react';
import { AGENT_LABEL, type Agent } from '@kestrel/agent-contract/core';
import { ROLE_ROWS, ROW_LABEL, type WhoDoesWhat } from '@kestrel/agent-contract';
import type { AgentCapabilities } from '@kestrel/agent-contract';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { AGENTS_PATH } from '../components/useAgents.ts';
import { call, useApp } from '../store.ts';
import { tabActions } from '../tabsStore.ts';
import { WHO_DOES_WHAT_PATH, saveWhoDoesWhat } from '../whoDoesWhat.ts';
import type { StartComputerAnswer } from '@kestrel/agent-contract/delegation';
import { startChoicesPath } from '../startComputers.ts';
import { applyPlan, readPlan, type Catalog } from './roles.ts';

function modelIds(models: readonly { id: string }[]) {
  const ids = models.map(m => m.id).filter(Boolean);
  return ids.length ? ids : [''];
}

async function currentCatalog(holder?: string): Promise<Catalog> {
  if (holder) {
    const answer = await call<StartComputerAnswer>(startChoicesPath(holder));
    if (!answer.ok) throw new Error(answer.reason);
    return Object.fromEntries(answer.choices.providers.map(p => [p.agent, modelIds(p.models)]));
  }
  const { available } = await call<{ available: Agent[] }>(AGENTS_PATH);
  return Object.fromEntries(await Promise.all(available.map(async agent => {
    const caps = await call<AgentCapabilities>(`/api/agents/${agent}/capabilities`);
    return [agent, modelIds(caps.fromSdk ? offeredModels(caps.models) : [])];
  })));
}

export function RoleProposal({ text, sessionId, messageId, streaming }: { text: string; sessionId: string; messageId?: string; streaming?: boolean }) {
  const session = useApp(s => s.sessionsById.get(sessionId));
  const guide = session?.purpose === 'onboarding-live';
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const match = guide && /(?:^|\n)```kestrel-roles\s*([\s\S]*?)(?:```\s*$|$)/.exec(text);
  if (!match) return <Markdown text={text} sessionId={sessionId} messageId={messageId} />;
  const plan = streaming ? null : readPlan(match[1]!);
  const apply = async () => {
    if (!plan || busy) return;
    setBusy(true);
    setError('');
    try {
      const catalog = await currentCatalog(session?.runsOn);
      const current = await call<WhoDoesWhat>(WHO_DOES_WHAT_PATH);
      setSaved(await saveWhoDoesWhat(applyPlan(current, plan, catalog)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the roles.');
    } finally { setBusy(false); }
  };
  return <>
    <Markdown text={text.slice(0, match.index)} sessionId={sessionId} messageId={messageId} linksBeside />
    {!streaming && <InteractionCard title="Suggested models and roles" label="Your call" footer={<div className="interaction-card-actions">
      <button className="secondary-button" onClick={() => tabActions.openBeside('#/settings/presets', true)}>Open Models &amp; roles</button>
      {plan && <button className="primary-button" disabled={busy || saved} onClick={apply}>{saved ? 'Roles applied' : busy ? 'Applying…' : 'Apply roles'}</button>}
    </div>}>
      {plan ? <>
        {ROLE_ROWS.map(role => <p key={role}><strong>{ROW_LABEL[role]}</strong> {plan[role].map(([agent, model]) => AGENT_LABEL[agent] + ' · ' + (model || 'Default')).join(' → ')}</p>)}
        <p>Applying replaces the four role lists in your account. Existing presets and approval settings stay unchanged.</p>
      </> : <p>Couldn’t read the suggested roles. Ask the agent to try again.</p>}
      {error && <p role="alert">{error}</p>}
    </InteractionCard>}
  </>;
}
