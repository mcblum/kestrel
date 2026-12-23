// The agent and model of a new session that will run on another computer (issue 52): what that computer said it can
// start (`session.startChoices`: its providers, each with its own model menu by name, and the agents it cannot start
// with why). Effort and fast mode are not offered: that computer starts the agent with the ones it remembers for it,
// fitted to the model, as a phone's start does. While it has not answered, the box's own agent stands and the model
// is that computer's default. A model that computer does not offer stays the draft's, said to be so: only the user changes it.
import { useEffect, useRef } from 'react';
import type { Agent } from '@kestrel/agent-contract/core';
import type { MenuItem } from '@kestrel/agent-contract/core';
import type { ComputerStatus } from '@kestrel/agent-contract/delegation';
import { AGENT_LABEL } from '../../labels.ts';
import { modelLabel, modelNotListed, rowIdFor } from '@kestrel/agent-contract';
import { draftThere, startsOn } from '@kestrel/agent-contract/delegation';
import { useCapabilities } from './useCapabilities.ts';
import { useModelsOf } from './useModelChoice.ts';
import { menuOpenFrom, openFrom } from './anchor.ts';

interface Props {
  /** Which of the two this draws: the agent sits first in the row, the model on the right, as here. */
  part: 'agent' | 'model';
  agent: Agent;
  model: string;
  /** That computer's id. */
  machine: string;
  status: ComputerStatus;
  /** That computer's model preset picked for this draft, if any. */
  presetThere?: string;
  /** The user chose the draft's model. Until then it takes the one that computer would start itself. */
  modelPicked: boolean;
  /** `modelChosen`: whether the model it leaves the draft with is one the user chose. */
  onChange: (next: { agent: Agent; model: string; presetThere?: string; modelChosen: boolean }) => void;
}

/** A button that opens a menu built when it is pressed. */
function MenuButton({ className, label, note, title, items, onPick }: { className: string; label: string; note?: string; title: string; items: () => MenuItem[]; onPick: (item: MenuItem) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  return (
    <span className={`ctl ${className}`}>
      <button
        ref={button}
        type="button"
        className="ctl-button"
        aria-haspopup="menu"
        title={title}
        onPointerDown={() => void (wasOpen.current = menuOpenFrom(button.current))}
        onClick={() => {
          if (wasOpen.current) return void (wasOpen.current = false);
          openFrom(button.current!, items(), onPick);
        }}
      >
        <span className="ctl-label">{label}</span>
        {note && <span className="ctl-effort ctl-not-offered">{note}</span>}
      </button>
    </span>
  );
}

export function RemoteAgentControls({ part, agent, model, machine, status, presetThere, modelPicked, onChange }: Props) {
  const choices = status.state === 'ready' ? status.choices : null;
  const provider = choices?.providers.find((p) => p.agent === agent);
  // The row the draft's model is ticked as: one saved under an id that computer dropped is the same model's row there.
  const there = useModelsOf(agent, machine);
  const chosen = provider && (provider.models.some((m) => m.id === model) ? model : rowIdFor(there.models, model));
  const preset = choices?.presets.find((p) => p.id === presetThere);
  const here = useCapabilities(agent).models;
  const next = choices && !preset ? draftThere(choices, agent, model, here, modelPicked) : null;
  useEffect(() => {
    // That computer's own choice is nobody's pick; a picked model written under the id it is listed as there stays one.
    if (part === 'agent' && next) onChange({ ...next, presetThere: undefined, modelChosen: modelPicked && next.agent === agent && model !== '' });
  }, [next?.agent, next?.model]); // eslint-disable-line react-hooks/exhaustive-deps

  const where = choices?.here ?? 'that computer';
  const agentItems = (): MenuItem[] => [
    ...(choices?.providers ?? []).map((p) => ({ id: p.agent, label: p.name, checked: p.agent === agent })),
    // One that cannot start there is dimmed and says nothing more (Matt, 2026-11-26): why is in that computer's Settings.
    ...(choices?.missing ?? []).map((m) => ({ id: m.agent, label: m.name, disabled: true })),
  ];
  const modelItems = (): MenuItem[] => {
    const models = provider?.models ?? [{ id: '', name: 'Default' }];
    const row = (m: { id: string; name: string }): MenuItem => ({ id: `model:${m.id}`, label: m.name, checked: m.id === chosen });
    const more = models.filter((m) => m.more);
    // That computer's model presets, as its own New session box offers them: each brings its agent, model, effort and fast mode.
    const presets = (choices?.presets ?? []).filter((p) => choices?.providers.some((x) => x.agent === p.agent));
    const presetRows: MenuItem[] = presets.length > 0 ? [{ id: 'presets', label: 'Presets', children: presets.map((p) => ({ id: `preset:${p.id}`, label: p.name, checked: p.id === presetThere })) }] : [];
    return [...presetRows, ...models.filter((m) => !m.more).map(row), ...(more.length > 0 ? [{ id: 'more', label: 'More models', children: more.map(row) }] : [])];
  };
  const modelName = preset?.name ?? provider?.models.find((m) => m.id === chosen)?.name ?? modelLabel(there.models, model, there.fromSdk);
  const missing = !preset && provider !== undefined && modelNotListed(there.models, there.fromSdk, model);
  const title = missing
    ? `${AGENT_LABEL[agent]} on ${where} does not offer this model, so a session on it is refused. To start one, choose a model it lists. Saved as “${model}”`
    : `Model: ${modelName}, as ${where} offers them. Effort and fast mode are what ${where} remembers for this agent`;
  if (part === 'agent') {
    return (
      <MenuButton className={`ctl-provider provider-${agent}`} label={AGENT_LABEL[agent]} title={`Agent: ${AGENT_LABEL[agent]}. Who works on this session, as ${where} offers them`} items={agentItems} onPick={(item) => {
        const picked = choices?.providers.find((p) => p.agent === item.id);
        if (picked && picked.agent !== agent) onChange({ agent: picked.agent, model: startsOn(picked), presetThere: undefined, modelChosen: false });
      }} />
    );
  }
  return (
      <MenuButton className="ctl-model" label={modelName} {...(missing ? { note: 'Not offered there' } : {})} title={title} items={modelItems} onPick={(item) => {
        if (item.id.startsWith('model:')) onChange({ agent, model: item.id.slice('model:'.length), presetThere: undefined, modelChosen: true });
        const picked = item.id.startsWith('preset:') ? choices?.presets.find((p) => p.id === item.id.slice('preset:'.length)) : undefined;
        if (picked) onChange({ agent: picked.agent, model: picked.model, presetThere: picked.id, modelChosen: true });
      }} />
  );
}
