// The model with its effort beside it ("Opus 5.5  Medium", the effort muted). Opens the model menu
// (shared/model-choice.ts): the current models numbered 1 to 9, Effort and More models submenus,
// and the fast-mode switch, each only when the agent says the model has it.
import { useRef } from 'react';
import type { ModelList, ModelOption } from '@kestrel/agent-contract';
import type { Agent } from '@kestrel/agent-contract/core';
import { knownName, modelLabel, notOfferedText, optionFor, pickFromMenu, shownEffort, type ModelSettings } from '@kestrel/agent-contract';
import { shownModelMenu } from '@kestrel/settings';
import type { MenuItem } from '@kestrel/agent-contract/core';
import { contextMenu } from '../../menuState.ts';
import { AGENT_LABEL } from '../../labels.ts';
import { menuOpenFrom, openFrom } from './anchor.ts';

interface Props {
  modelOnly?: boolean;
  agent: Agent;
  /** The agent's models where the choice is held (useModelChoice.ts), and whether the agent itself listed them. */
  list: ModelList;
  value: ModelSettings;
  /** A running session: a change applies from the next message. */
  running: boolean;
  onChange: (next: ModelSettings) => void;
  /** Shown in place of the model while none has been chosen: the menu then ticks nothing, and any pick counts. */
  placeholder?: string;
}

/** The menu with no row ticked: nothing has been chosen yet, so the default must not look chosen. */
const unticked = (items: readonly MenuItem[]): MenuItem[] => items.map((item) => ({ ...item, ...(item.toggle ? {} : { checked: false }), ...(item.children ? { children: unticked(item.children) } : {}) }));

function tooltip(models: readonly ModelOption[], fromSdk: boolean, value: ModelSettings, running: boolean, notice: string | null): string {
  const option = optionFor(models, value.model);
  const label = modelLabel(models, value.model, fromSdk);
  // The one place the saved id is said: for whoever has to find the setting that holds it.
  if (notice) return `${notice} Saved as “${value.model}”`;
  const parts = [`Model: ${option?.description && option.description !== label ? `${label}. ${option.description}` : label}`];
  if (option?.efforts?.length) parts.push('Effort: how much it thinks before answering');
  if (option?.fast && value.fast) parts.push('Fast mode is on');
  if (running) parts.push('Changes apply from your next message');
  return parts.join('. ');
}

export function ModelControl({ agent, list, value, running, onChange, placeholder, modelOnly }: Props) {
  const { models, fromSdk } = list;
  const options = modelOnly ? models.map(model => ({ ...model, efforts: [], fast: false })) : models;
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const effort = shownEffort(options, value);
  const notice = notOfferedText(options, fromSdk, value.model, AGENT_LABEL[agent]);
  const fast = optionFor(options, value.model)?.fast && value.fast;

  const open = () => {
    let latest = value;
    openFrom(button.current!, placeholder ? unticked(shownModelMenu(options, latest)) : shownModelMenu(options, latest), (item) => {
      const next = pickFromMenu(options, latest, item.id);
      // With nothing chosen yet, picking the row the default resolves to is still a choice.
      if (next === latest && !placeholder) return;
      latest = next;
      onChange(next);
      // The switch leaves the menu open: show it flipped.
      if (item.toggle) contextMenu.replace(shownModelMenu(options, next));
    });
  };

  return (
    <span className="ctl ctl-model">
      <button
        ref={button}
        type="button"
        className="ctl-button"
        aria-haspopup="menu"
        title={placeholder ? 'Choose the model this preset uses' : tooltip(options, fromSdk, value, running, notice)}
        onPointerDown={() => void (wasOpen.current = menuOpenFrom(button.current))}
        onClick={() => (wasOpen.current ? void (wasOpen.current = false) : open())}
      >
        {placeholder ? (
          <span className="ctl-effort">{placeholder}</span>
        ) : (
          <>
            <span className="ctl-model-name">{modelLabel(options, value.model, fromSdk)}</span>
            {/* A model with no known name already says this as its name. */}
            {notice && knownName(options, value.model) && <span className="ctl-effort ctl-not-offered">No longer offered</span>}
            {effort && <span className="ctl-effort">{effort}</span>}
            {fast && <span className="ctl-effort">Fast</span>}
          </>
        )}
      </button>
    </span>
  );
}
