import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { parseWorkflow, startsOf, STORED, workflowText, type Workflow } from '@kestrel/agent-contract/workflows';
import type { WorkflowSummary } from '@kestrel/factories';
import { drafts, messageFor } from '../store.ts';
import { useDraft } from '../unsaved.ts';
import { jumpToStage } from './FlowTab.tsx';
import { useAgents, useNotifyChannels, useRoles } from './agentsData.ts';
import { useFactories } from './factoryData.ts';
import { useWorkflows } from './workflowsData.ts';
import { useWhoDoesWhatResource } from '../whoDoesWhat.ts';
import { writeWorkflowVersion } from './workflowPageData.ts';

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
  const known = useMemo(() => ({
    roles,
    agents: agents.map(agent => ({ id: agent.id, name: agent.def.name })),
    factories: factories.filter(factory => factory.id !== workflow.factory && !factory.builtIn),
    home: factories.find(factory => factory.id === workflow.factory),
    self: workflow.id,
    workflows: workflows.filter(target => target.factory === workflow.factory && !target.builtIn).map(target => ({
      id: target.id, name: target.def.name, options: target.def.options ?? [], starts: startsOf(target.def.stages),
    })),
    builtIn: (id: string) => workflows.some(target => target.id === id && target.builtIn),
    ...(presets ? { presets: presets.map(preset => ({ id: preset.id, name: preset.name })) } : {}),
    ...(channels ? { channels } : {}),
  }), [roles, agents, factories, workflows, workflow.factory, workflow.id, presets, channels]);
  const visual = useRef<{ text: string; def: Workflow }>(null);
  const [saving, setSaving] = useState(false);
  const [savedText, setSavedText] = useState<string>();
  const [refusal, setRefusal] = useState<{ problem: string; path?: string }>();
  const baseline = useMemo(() => workflowText(workflow.def), [workflow.def]);
  const saved = savedText ?? baseline;
  const raw = stored ? stored.slice(1) : saved;
  const parsed = useMemo(() => parseWorkflow(raw, !workflow.builtIn && stored ? known : STORED), [known, raw, stored, workflow.builtIn]);
  const shape = useMemo(() => !parsed.ok && stored.startsWith('r') ? parseWorkflow(raw, STORED) : parsed, [parsed, raw, stored]);
  const editable = useMemo(() => {
    if (visual.current?.text === stored) return visual.current.def;
    if (shape.ok) return shape.workflow;
    if (stored.startsWith('v')) {
      // A visual draft is written by workflowText and can have unfinished references or fields.
      return JSON.parse(raw) as Workflow;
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
