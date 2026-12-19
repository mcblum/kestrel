// The preset picker in the controls under the message box (server: shared/who-does-what.ts): one
// click sets the agent, model, effort and fast mode a saved preset names. Also offers named project agents in a new draft.
// Its menu gives each preset two lines: its name, then what it is in full (the agent, the
// model by its real name, the effort). In a running session the agent cannot change, so a preset of
// another agent is greyed, and its second line says why. The menu looks and closes like the app's
// others: Escape or a press outside closes it, arrows move, Enter chooses.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Settings2 } from 'lucide-react';
import { AGENT_LABEL } from '@kestrel/agent-contract/model';
import type { Controls } from '@kestrel/agent-contract/shared/tabs';
import { applyPreset, matchingPreset, type ModelPreset } from '@kestrel/agent-contract/shared/who-does-what';
import { openView } from '../../route.ts';
import { pickedPreset, tabActions, useTabs } from '../../tabsStore.ts';
import { useWhoDoesWhat } from '../../whoDoesWhat.ts';
import type { ProjectPickerOptions } from '../ComposerControls.tsx';
import { Popup } from '../Popup.tsx';
import { usePresetText } from './usePresetText.ts';
import '../../styles/preset-menu.css';

export function PresetControl({ projectAgents, value, running, presetId, onChange }: { projectAgents?: ProjectPickerOptions; value: Controls; running: boolean; presetId?: string | null; onChange: (next: Controls, presetId: string) => void }) {
  const { presets } = useWhoDoesWhat();
  const describe = usePresetText();
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState(0);
  const host = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  // Two presets may be the same but for their names: the one picked last is the one shown.
  const preferred = useTabs(pickedPreset);
  const starts = projectAgents?.sessionPresets;
  const startList = starts?.list ?? [];
  const activeStart = starts?.active ?? null;
  const selected = projectAgents?.selected;
  const choices = projectAgents?.choices ?? [];
  // A running session keeps its agent: it is named and ticked, the others are listed and cannot be chosen.
  const kept = projectAgents?.fixed === true;
  const assigned = !kept && (selected || projectAgents?.missing || activeStart);
  // Session presets come first, then the project's agents, then Use session defaults, then the model presets.
  const first = startList.length;
  const offset = first + choices.length + (assigned ? 1 : 0);
  // Its model may have been changed since: then the preset it is on now is ticked too, a fallback of its own included.
  const onRunner = kept && selected?.runner !== undefined && matchingPreset([selected.runner], value) !== undefined;
  const current = activeStart || assigned || onRunner ? undefined : presetId === undefined ? matchingPreset(presets, value, projectAgents?.preferredPreset ?? preferred) : presets.find(preset => preset.id === presetId);
  const count = offset + presets.length + 1; // every preset, then Edit presets
  /** A running session keeps its agent, so another agent's preset cannot be applied to it. */
  const locked = (preset: ModelPreset): boolean => running && preset.agent !== value.agent;

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    rows.current[focus]?.focus();
    const away = (e: MouseEvent) => !host.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open, focus]);

  if (presets.length === 0 && !offset) return null;
  const choose = (preset: ModelPreset) => {
    if (locked(preset)) return;
    close(true);
    if ((!projectAgents || kept) && preset.id === current?.id) return;
    if (presetId === undefined) tabActions.choosePreset(preset.id);
    onChange(applyPreset(value, preset), preset.id);
  };
  const edit = () => {
    close(false);
    openView({ kind: 'settings', section: 'presets' });
  };
  const onKeys = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step) setFocus((f) => (f + step + count) % count);
    else if (e.key === 'Escape') close(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <span className="ctl ctl-preset" ref={host}>
      <button
        ref={button}
        type="button"
        className="ctl-button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={activeStart ? `Session preset: ${activeStart.name} (${starts!.describe(activeStart)})` : selected ? [selected.name, ...(current ?? selected.runner ? [describe((current ?? selected.runner)!)] : [])].join(' · ') : current ? `Preset: ${current.name} (${describe(current)})` : 'Preset: pick a saved agent, model and effort'}
        onClick={() => (open ? close(true) : (setFocus(activeStart ? startList.indexOf(activeStart) : selected ? first + choices.indexOf(selected) : current ? offset + presets.indexOf(current) : 0), setOpen(true)))}
      >
        <span className="ctl-label">{activeStart?.name ?? (projectAgents?.missing ? 'Agent unavailable' : selected?.name ?? current?.name ?? presetId ?? 'Preset')}</span>
      </button>
      {open && (
        <Popup anchor={button} align="end" className="context-menu preset-menu" role="menu" aria-label="Model presets" onKeyDown={onKeys}>
          {startList.map((start, i) => (
            <button key={'start:' + start.id} ref={el => void (rows.current[i] = el)} type="button"
              role="menuitemradio" aria-checked={start.id === activeStart?.id} className="preset-row-item"
              tabIndex={focus === i ? 0 : -1} onMouseEnter={() => setFocus(i)}
              onClick={() => { close(true); starts?.apply(start.id === activeStart?.id ? null : start.id); }}>
              <span className="preset-tick">{start.id === activeStart?.id && <Check aria-hidden />}</span>
              <span className="preset-text">
                <span className="preset-name">{start.name}</span>
                <span className="preset-detail">{starts?.describe(start)}</span>
              </span>
            </button>
          ))}
          {first > 0 && (choices.length > 0 || presets.length > 0) && <div className="menu-sep" role="separator" />}
          {choices.map((choice, index) => { const i = first + index; return (
            <button key={'agent:' + choice.id} ref={el => void (rows.current[i] = el)} type="button"
              role="menuitemradio" aria-checked={!activeStart && choice.id === selected?.id} aria-disabled={kept && choice.id !== selected?.id}
              className={`preset-row-item${kept && choice.id !== selected?.id ? ' locked' : ''}`}
              tabIndex={focus === i ? 0 : -1} onMouseEnter={() => setFocus(i)}
              onClick={() => { if (kept && choice.id !== selected?.id) return; close(true); projectAgents?.choose(choice.id); }}>
              <span className="preset-tick">{!activeStart && choice.id === selected?.id && <Check aria-hidden />}</span>
              <span className="preset-text">
                <span className="preset-name">{choice.name}</span>
                {(choice.role || choice.runner) && <span className="preset-detail">{[choice.role?.name, choice.runner && describe(choice.runner)].filter(Boolean).join(' · ')}</span>}
                {kept && choice.id !== selected?.id && <span className="preset-detail">This session runs as {selected?.name}, and a session keeps its agent.</span>}
              </span>
            </button>
          ); })}
          {assigned && <button ref={el => void (rows.current[offset - 1] = el)} type="button" role="menuitem"
            className="preset-row-item" tabIndex={focus === offset - 1 ? 0 : -1} onMouseEnter={() => setFocus(offset - 1)}
            onClick={() => { close(true); if (activeStart) starts?.apply(null); else projectAgents?.choose(null); }}>
            <span /><span className="preset-name">Use session defaults</span>
          </button>}
          {choices.length > 0 && presets.length > 0 && <div className="menu-sep" role="separator" />}
          {presets.map((preset, index) => {
            const i = index + offset;
            return (
              <button
                key={preset.id}
                ref={(el) => void (rows.current[i] = el)}
                type="button"
                role="menuitemradio"
                aria-checked={preset.id === current?.id}
                aria-disabled={locked(preset)}
                className={`preset-row-item${locked(preset) ? ' locked' : ''}`}
                tabIndex={focus === i ? 0 : -1}
                onMouseEnter={() => setFocus(i)}
                onClick={() => choose(preset)}
              >
                <span className="preset-tick">{preset.id === current?.id && <Check aria-hidden />}</span>
                <span className="preset-text">
                  <span className="preset-name">{preset.name}</span>
                  <span className="preset-detail">{describe(preset)}</span>
                  {locked(preset) && <span className="preset-detail">This session runs on {AGENT_LABEL[value.agent]}, and a session keeps its agent.</span>}
                </span>
              </button>
            );
          })}
          <div className="menu-sep" role="separator" />
          <button ref={(el) => void (rows.current[count - 1] = el)} type="button" role="menuitem" className="preset-row-item" tabIndex={focus === count - 1 ? 0 : -1} onMouseEnter={() => setFocus(count - 1)} onClick={edit}>
            <span className="preset-tick"><Settings2 aria-hidden /></span>
            <span className="preset-text"><span className="preset-name">Edit presets…</span></span>
          </button>
        </Popup>
      )}
    </span>
  );
}
