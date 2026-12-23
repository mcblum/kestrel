// New agent (`#/factories/agents/new`): its name, the factory it belongs to, the role it fills, which of that factory's
// projects it serves and what it runs on; the rest is set
// on its own page, which opens once it is made. Drawn as Add a role's form (design/workflows). Or it is described to an
// agent: a New session screen filled with a first message that ends in agent_propose for a new agent, nothing sent.
import { useState } from 'react';
import type { AgentDraft } from '@kestrel/agent-contract/factories';
import { openView } from '../route.ts';
import { tabActions } from '../tabsStore.ts';
import { DESCRIBE_AGENT_PROMPT } from '@kestrel/factories';
import { useModelNames } from '../components/controls/useModelChoice.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';
import { scopeName } from '@kestrel/factories';
import { createAgent, useRoles, useScopes } from './agentsData.ts';
import { useFactories } from './factoryData.ts';
import { Floor } from './Floor.tsx';
import { runnerChoices, startingRunner } from './runners.ts';

export function NewAgentPage() {
  const roles = useRoles();
  const scopes = useScopes();
  const who = useWhoDoesWhat();
  const nameOf = useModelNames();
  const factories = useFactories().filter((f) => !f.builtIn);
  const [factoryId, setFactory] = useState('');
  const factory = factories.find((f) => f.id === factoryId) ?? factories[0];
  const [name, setName] = useState('');
  const [roleId, setRole] = useState('design');
  const [chosenScope, setScope] = useState('all');
  const scope = chosenScope === 'all' || factory?.projects.includes(chosenScope) ? chosenScope : 'all';
  const role = roles.find((r) => r.id === roleId);
  const [runner, setRunner] = useState<string | null>(null);
  const choices = runnerChoices(who, null, nameOf);
  const chosen = choices.find((c) => c.value === runner)?.runner ?? startingRunner(who, role);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy || !chosen || !factory) return;
    const def: AgentDraft = { name: name.trim(), role: roleId, factory: factory.id, scope, runner: chosen, fallbacks: [], servers: [], done: '', run: role?.kind === 'verify' ? { command: '', ready: '', url: '' } : null };
    setBusy(true);
    const made = await createAgent(def);
    setBusy(false);
    if (made) openView({ kind: 'factories', agent: made.id });
  }
  return <Floor factory={null} crumb="New agent" title="New agent" line="An agent belongs to one factory and serves every project of it, or one.">
    {factories.length === 0 ? <p className="note">Make a factory first: every agent belongs to one.</p> : <section className="reading form">
      <form onSubmit={(e) => void submit(e)}>
        <label>Agent name<input required value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Factory<select value={factory?.id ?? ''} onChange={(e) => setFactory(e.target.value)}>{factories.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
        <label>Role<select value={roleId} onChange={(e) => setRole(e.target.value)}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label>Serves<select value={scope} onChange={(e) => setScope(e.target.value)}><option value="all">Every project of {factory?.name}</option>{factory?.projects.map((k) => <option key={k} value={k}>{scopeName(k, scopes)}</option>)}</select></label>
        <label>Primary preset{choices.length > 0
          ? <select value={runner ?? (chosen && 'preset' in chosen ? (chosen.id ?? chosen.preset) : '')} onChange={(e) => setRunner(e.target.value)}>{choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select>
          : <span className="note">Add a model preset in Settings → Model presets first.</span>}</label>
        <div className="team-actions"><button type="submit" className="primary-button small" disabled={busy || !chosen}>Create agent</button>
          <button type="button" className="secondary-button small" onClick={() => tabActions.openTeach(DESCRIBE_AGENT_PROMPT, null, null)}>Describe it to an agent</button></div>
      </form>
    </section>}
  </Floor>;
}
