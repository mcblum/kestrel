// An agent's Configuration tab: its role assignment in its factory (design/factories-studio 38), its name, role, which
// of its factory's projects it serves and where its notes are in each repository, what runs it and what it falls back to, its MCP servers,
// and for a verify agent how the thing it tries is run. Every field is part of the page's one draft.
import { ArrowUpRight, Settings2 } from 'lucide-react';
import { defaultNotesPath } from '@kestrel/agent-contract/sessions';
import type { AgentRunner } from '@kestrel/agent-contract/factories';
import type { AgentScope } from '@kestrel/factories';
import { scopeName } from '@kestrel/factories';
import type { RoleDef } from '@kestrel/agent-contract/core';
import { MAX_FALLBACKS, type WhoDoesWhat } from '@kestrel/agent-contract';
import { useModelNames } from '../components/controls/useModelChoice.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';
import type { AgentForm } from './agentForm.ts';
import { useFactory } from './factoryData.ts';
import { Section, To } from './Floor.tsx';
import { runnerChoices, runnerValue, type RunnerChoice } from './runners.ts';

/** Fallback rows shown: as drawn, two; a third once the second is set. */
const FALLBACK_ROWS = 2;
const NONE = '';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="config-field"><b>{label}</b>{children}</label>;
}

function RunnerSelect({ label, value, choices, none, change, who }: { label: string; value: AgentRunner | null; choices: RunnerChoice[]; none?: boolean; change: (runner: AgentRunner | null) => void; who: WhoDoesWhat }) {
  return <Field label={label}><select className="form-control" value={value ? runnerValue(who, value) : NONE} onChange={(e) => change(choices.find((c) => c.value === e.target.value)?.runner ?? null)}>
    {none && <option value={NONE}>None</option>}
    {choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
  </select></Field>;
}

interface Props {
  form: AgentForm;
  change: (next: Partial<AgentForm>) => void;
  roles: readonly RoleDef[];
  scopes: readonly AgentScope[];
  verify: boolean;
  factory: { id: string; name: string };
  /** How many projects it serves now. */
  served: number;
  project?: boolean;
  saveChoice?: (changes: Partial<AgentForm>) => void;
}

export function AgentConfiguration({ form, change, roles, scopes, verify, factory, served, project, saveChoice = change }: Props) {
  const who = useWhoDoesWhat();
  const nameOf = useModelNames();
  const role = roles.find((r) => r.id === form.role);
  const projects = useFactory(factory.id)?.projects ?? [];
  const scopeListed = form.scope === 'all' || projects.includes(form.scope);
  const rows = Math.min(MAX_FALLBACKS, Math.max(FALLBACK_ROWS, form.fallbacks.length + (form.fallbacks.length >= FALLBACK_ROWS ? 1 : 0)));
  const setFallback = (i: number, runner: AgentRunner | null) => saveChoice({ fallbacks: runner ? [...form.fallbacks.slice(0, i), runner, ...form.fallbacks.slice(i + 1)] : form.fallbacks.slice(0, i) });
  const run = form.run ?? { command: '', ready: '', url: '' };
  return <section>
    {!project && <Section title="Role assignment">
      <p>{role?.name ?? form.role} · {served} {served === 1 ? 'project' : 'projects'} served</p>
      <To view={{ kind: 'factories', factory: factory.id, section: 'teams' }}>Open projects &amp; agents<ArrowUpRight size={14} aria-hidden /></To>
    </Section>}
    <div className="agent-section"><h2><Settings2 aria-hidden />Configuration</h2></div>
    <p>Runs {role?.name ?? form.role} parts delegated in Kestrel.</p>
    <Field label="Name"><input className="form-control" value={form.name} onChange={(e) => change({ name: e.target.value })} /></Field>
    <Field label="Role"><select className="form-control" value={form.role} onChange={(e) => saveChoice({ role: e.target.value })}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
    {!project && <><Field label="Projects"><select className="form-control" value={form.scope} onChange={(e) => change({ scope: e.target.value })}>
      <option value="all">Every project of {factory.name}</option>
      {!scopeListed && <option value={form.scope}>{scopeName(form.scope, scopes)}</option>}
      {projects.map((k) => <option key={k} value={k}>{scopeName(k, scopes)}</option>)}
    </select></Field>
    <Field label="Notes file in each repository"><input className="form-control" value={form.notes} placeholder={defaultNotesPath(role?.name ?? form.role)} onChange={(e) => change({ notes: e.target.value })} /></Field></>}
    <RunnerSelect who={who} label="Primary preset" value={form.runner} choices={runnerChoices(who, form.runner, nameOf)} change={(runner) => runner && saveChoice({ runner })} />
    {Array.from({ length: rows }, (_, i) => <RunnerSelect who={who} key={i} label={`Fallback ${i + 1}`} value={form.fallbacks[i] ?? null} none choices={runnerChoices(who, form.fallbacks[i] ?? null, nameOf)} change={(runner) => setFallback(i, runner)} />)}
    <Field label="MCP servers"><input className="form-control" value={form.servers} placeholder="None" onChange={(e) => change({ servers: e.target.value })} /></Field>
    {verify && <>
      <Field label="Run command"><input className="form-control" value={run.command} onChange={(e) => change({ run: { ...run, command: e.target.value } })} /></Field>
      <Field label="Ready when output contains"><input className="form-control" value={run.ready} onChange={(e) => change({ run: { ...run, ready: e.target.value } })} /></Field>
      <Field label="Project address"><input className="form-control" value={run.url} onChange={(e) => change({ run: { ...run, url: e.target.value } })} /></Field>
    </>}
  </section>;
}
