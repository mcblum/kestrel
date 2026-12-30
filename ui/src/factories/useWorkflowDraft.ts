import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { computerLabel, computersById, type AccountComputers } from '@kestrel/agent-contract/computers';
import { draftOf, parseWorkflow, startsOf, STORED, workflowText, type Workflow } from '@kestrel/agent-contract/workflows';
import type { WorkflowSummary } from '@kestrel/factories';
import { drafts, messageFor } from '../store.ts';
import { useDraft } from '../unsaved.ts';
import { jumpToStage } from './FlowTab.tsx';
import { useAgents, useNotifyChannels, useRoles } from './agentsData.ts';
import { useFactories } from './factoryData.ts';
import { useAccountComputers, useWorkflows } from './workflowsData.ts';
import { useWhoDoesWhatResource } from '../whoDoesWhat.ts';
import { writeWorkflowVersion } from './workflowPageData.ts';

/**
 * A definition's text with its computers by name, as it is shown and typed; the draft keeps their ids. Only `on` changes:
 * a visual draft can have fields that are not finished.
 */
function shownText(text: string, account: AccountComputers): string {
  const def = JSON.parse(text) as Partial<Workflow>;
  const on = def.on?.map((ref) => computerLabel(ref, account));
  return !on || on.every((label, n) => label === def.on![n]) ? text : JSON.stringify({ ...def, on }, null, 2);
}

/** What it said back, with those names read to the ids again; one that says no computer stays as it is typed. */
function readShown(text: string, account: AccountComputers, kept: readonly string[]) {
  const read = parseWorkflow(text, STORED);
  return read.ok ? { ...read, workflow: { ...read.workflow, on: computersById(read.workflow.on, account, kept) } } : read;
}

export function useWorkflowDraft(workflow: WorkflowSummary, reveal: (path?: string) => void, onSaved?: () => void) {
  const draftId = `workflow:${workflow.id}:${workflow.version}`;
  const subscribe = useCallback((listener: () => void) => drafts.subscribe(draftId, listener), [draftId]);
  const stored = useSyncExternalStore(subscribe, () => drafts.get(draftId));
  const remember = useCallback((text: string) => drafts.set(draftId, text), [draftId]);
  const roles = useRoles();
  const agents = useAgents();
  const factories = useFactories();
  const workflows = useWorkflows();
  const channels = useNotifyChannels();
  const who = useWhoDoesWhatResource();
  // A stage's Runs on is checked against the presets once they are loaded; until then it is taken as written.
  const presets = who.state === 'ready' ? who.value.presets : null;
  const computers = useAccountComputers();
  // A visual draft came from this workflow's own versions, so what it names stays though the computer is gone.
  const kept = useMemo(() => [...(workflow.def.on ?? []), ...(stored.startsWith('v') ? (JSON.parse(stored.slice(1)) as Partial<Workflow>).on ?? [] : [])], [workflow.def, stored]);
  const known = useMemo(() => ({
    computers, keptComputers: kept,
    roles,
    agents: agents.map(agent => ({ id: agent.id, name: agent.def.name, role: agent.def.role })),
    factories: factories.filter(factory => factory.id !== workflow.factory && !factory.builtIn),
    home: factories.find(factory => factory.id === workflow.factory),
    self: workflow.id,
    workflows: workflows.filter(target => target.factory === workflow.factory && !target.builtIn).map(target => ({
      id: target.id, name: target.def.name, options: target.def.options ?? [], starts: startsOf(target.def.stages),
    })),
    builtIn: (id: string) => workflows.some(target => target.id === id && target.builtIn),
    ...(presets ? { presets: presets.map(preset => ({ id: preset.id, name: preset.name })) } : {}),
    ...(channels ? { channels } : {}),
  }), [roles, agents, factories, workflows, workflow.factory, workflow.id, presets, channels, computers, kept]);
  const visual = useRef<{ text: string; def: Workflow }>(null);
  const [saving, setSaving] = useState(false);
  const [savedText, setSavedText] = useState<string>();
  const [refusal, setRefusal] = useState<{ problem: string; path?: string }>();
  const baseline = useMemo(() => workflowText(workflow.def), [workflow.def]);
  const saved = useMemo(() => shownText(savedText ?? baseline, computers), [savedText, baseline, computers]);
  const raw = useMemo(() => !stored ? saved : stored.startsWith('v') ? shownText(stored.slice(1), computers) : stored.slice(1), [stored, saved, computers]);
  const parsed = useMemo(() => !workflow.builtIn && stored ? parseWorkflow(raw, known) : readShown(raw, computers, kept), [known, raw, stored, workflow.builtIn, computers, kept]);
  const shape = useMemo(() => !parsed.ok && stored.startsWith('r') ? readShown(raw, computers, kept) : parsed, [parsed, raw, stored, computers, kept]);
  const editable = useMemo(() => {
    if (visual.current?.text === stored) return visual.current.def;
    if (shape.ok) return shape.workflow;
    if (stored.startsWith('v')) {
      // A visual draft is written by workflowText and can have unfinished references or fields.
      return draftOf(JSON.parse(stored.slice(1)));
    }
    return workflow.def;
  }, [shape, raw, stored, workflow.def]);
  const set = useCallback((next: Workflow) => {
    const text = `v${workflowText(next)}`;
    visual.current = { text, def: next };
    setRefusal(undefined);
    remember(text);
  }, [remember]);
  const setRaw = (value: string) => {
    visual.current = null;
    setRefusal(undefined);
    remember(`r${value}`);
  };
  const discard = () => {
    visual.current = null;
    setRefusal(undefined);
    remember('');
  };
  const changed = !workflow.builtIn && raw !== saved;
  const error = parsed.ok ? refusal : parsed;
  const anchor = useDraft({
    what: workflow.def.name, changed, persistent: true, problem: null,
    discard, ...(onSaved && { saved: onSaved }),
    save: async () => {
      if (!parsed.ok) {
        reveal(error?.path);
        return false;
      }
      setSaving(true);
      try {
        const canonical = workflowText(parsed.workflow);
        await writeWorkflowVersion(workflow.id, canonical);
        setSavedText(canonical);
        discard();
        return true;
      } catch (error) {
        const path = (error as { field?: string }).field;
        setRefusal({ problem: messageFor(error), path });
        reveal(path);
        return false;
      } finally {
        setSaving(false);
      }
    },
  });
  return { raw, setRaw, editable, set, error, anchor, saving, locked: workflow.builtIn || (!shape.ok && stored.startsWith('r')) };
}

export function focusWorkflowProblem(path?: string) {
  const stage = path?.match(/^stages\.([\w-]+)(?:\.(.*))?$/);
  requestAnimationFrame(() => {
    const id = stage?.[1];
    const card = id ? document.getElementById(`workflow-stage-${id}`) : null;
    if (id) jumpToStage(id);
    const relative = stage?.[2];
    // The exact path first (`secrets.PATH` before the section's `secrets`), then the nearest field it is under.
    const controls = [...(card?.querySelectorAll<HTMLElement>('[data-workflow-field]') ?? [])];
    const field = relative && (controls.find(control => control.dataset.workflowField === relative) ?? controls.find(control => {
      const key = control.dataset.workflowField!;
      return relative.startsWith(`${key}.`) || relative.startsWith(`${key}[`);
    }));
    if (field) {
      const details = field.closest('details');
      if (details) details.open = true;
      field.focus({ preventScroll: true });
    } else {
      (card ?? document).querySelector<HTMLElement>('.wf-error')?.focus({ preventScroll: true });
    }
  });
}
