// The computer a new session runs on (issue 52): "This Mac" by default, or another computer of the account by
// name. Shown only when the account has another computer. Its menu lists this computer and each other one; a
// computer that cannot take a session now, or has not answered yet, is greyed with the reason beside it. Each
// opening asks the others again, since whether they can be reached changes, and the open menu follows their
// answers as they arrive. The rules are shared/start-computer.ts. `ComputersControl` is the same pill for work that may
// use several computers: its rows are switches, so the menu stays open while they are chosen.
import { useEffect, useRef, useState } from 'react';
import type { Machine } from '@kestrel/agent-contract/computers';
import type { MenuItem } from '@kestrel/agent-contract/core';
import { computerOptions, type ComputerOption } from '@kestrel/agent-contract/delegation';
import { contextMenu } from '../../menuState.ts';
import { thisComputer } from '../../platform.ts';
import { useComputerOffers } from '../../startComputers.ts';
import { menuOpenFrom, openFrom } from './anchor.ts';

/** "This Mac" or "This computer", as the pill names it. */
export const thisComputerName = (): string => {
  const words = thisComputer();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * The menu's rows: each computer, ticked where it is the chosen one, greyed with why where it cannot be chosen, and a
 * worker node behind its desktops with its update line beside it.
 */
const menuItems = (options: readonly ComputerOption[], value: string | null): MenuItem[] =>
  options.map((o) => ({ id: o.id ?? '', label: o.name, checked: o.id === value, ...(o.disabled ? { disabled: true, hint: o.disabled } : o.note ? { hint: o.note } : {}) }));

interface Props {
  /** The chosen computer's id; null: this one. */
  value: string | null;
  others: readonly Machine[];
  onChange: (machine: string | null) => void;
  /** Drawn as a field of a form instead of a pill. */
  field?: boolean;
}

export function ComputerControl({ value, others, onChange, field }: Props) {
  const [asked, setAsked] = useState(0);
  const status = useComputerOffers(others.map((m) => m.id), String(asked));
  const name = value === null ? thisComputerName() : (others.find((m) => m.id === value)?.name ?? 'Another computer');
  return <Pill name={name} label={`Runs on ${name}`} title={`Computer: ${name}. Where the session runs`} items={menuItems(computerOptions(thisComputerName(), others, status), value)} field={field}
    onOpen={() => setAsked((n) => n + 1)} onPick={(item) => {
      const next = item.id === '' ? null : item.id;
      if (next !== value) onChange(next);
    }} />;
}

/** One computer to choose, by its id on the account; this computer has one too. */
export interface ComputerChoice {
  id: string;
  name: string;
  /** This computer: it is not asked what it offers. */
  here?: true;
  /** Why it cannot be chosen, whether or not it is awake. One that only cannot take work now can be: the work waits for it. */
  never?: string;
}

interface SetProps {
  /** The chosen computers' ids, one at least. */
  value: readonly string[];
  choices: readonly ComputerChoice[];
  /** Resolves once the choice is kept or refused: until then the menu shows what was pressed. */
  onChange: (ids: string[] | null) => Promise<unknown>;
  /** Given, the choice can also be left to something wider, whose computers are `value`. `following` says that it is; turning it on answers null. */
  follow?: { label: string; following: boolean; value: readonly string[] };
  /** Drawn as a field of a form instead of a pill. */
  field?: boolean;
}

const FOLLOW = '+follow';
const listed = (names: readonly string[]): string => (names.length > 2 ? `${names.length} computers` : names.join(', '));

export function ComputersControl({ value, choices, onChange, follow, field }: SetProps) {
  const [asked, setAsked] = useState(0);
  const others = choices.filter((c) => !c.here).map((c) => ({ id: c.id, name: c.name }));
  const status = useComputerOffers(others.map((m) => m.id), String(asked));
  const reasons = new Map(computerOptions(thisComputerName(), others, status).map((o) => [o.id, o.disabled ?? o.note]));
  // What was pressed and is not answered yet: null follows, absent is nothing pressed.
  const [pressed, setPressed] = useState<{ ids: string[] | null } | null>(null);
  const following = follow !== undefined && (pressed ? pressed.ids === null : follow.following);
  const chosen = pressed?.ids ?? (following ? follow!.value : value);
  const latest = useRef(chosen);
  latest.current = chosen;
  const nameOf = (id: string) => choices.find((c) => c.id === id)?.name ?? 'A computer that is gone';
  const names = chosen.map(nameOf);
  const rows = [...choices, ...chosen.filter((id) => !choices.some((c) => c.id === id)).map((id): ComputerChoice => ({ id, name: nameOf(id) }))];
  const items: MenuItem[] = [
    ...(follow ? [{ id: FOLLOW, label: follow.label, toggle: true, checked: following }] : []),
    ...rows.map((c, i): MenuItem => {
      const on = chosen.includes(c.id);
      const only = on && chosen.length === 1 ? 'At least one is needed' : undefined;
      const hint = only ?? c.never ?? reasons.get(c.id);
      return { id: c.id, label: c.name, toggle: true, checked: on, ...(only || (c.never && !on) ? { disabled: true } : {}), ...(hint ? { hint } : {}), ...(follow && i === 0 ? { separatorBefore: true } : {}) };
    }),
  ];
  const choose = (ids: string[] | null) => {
    const next = { ids };
    if (ids) latest.current = ids;
    setPressed(next);
    void onChange(ids).finally(() => setPressed((p) => (p === next ? null : p)));
  };
  const words = `${following ? `${follow!.label} · ` : ''}${listed(names)}`;
  return <Pill name={words} label={`Computers: ${following ? `${follow!.label}, ` : ''}${names.join(', ')}`} title={`Computers: ${names.join(', ')}`} items={items} many field={field}
    onOpen={() => setAsked((n) => n + 1)} onPick={(item) => {
      const now = latest.current;
      if (item.id === FOLLOW) return choose(item.checked ? [...now] : null);
      choose(now.includes(item.id) ? now.filter((id) => id !== item.id) : [...now, item.id]);
    }} />;
}

interface PillProps {
  name: string;
  label: string;
  title: string;
  items: MenuItem[];
  /** Several can be chosen. */
  many?: boolean;
  field?: boolean;
  onOpen: () => void;
  onPick: (item: MenuItem) => void;
}

/** The button and its menu, which follows the answers and choices made while it is open. */
function Pill({ name, label, title, items, many, field, onOpen, onPick }: PillProps) {
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const pick = useRef(onPick);
  pick.current = onPick;
  // While this pill's menu is open, it shows each answer as it arrives. Compared as text: the rows are rebuilt on
  // every draw, and only a change in what they say should touch the open menu.
  const shown = JSON.stringify(items);
  useEffect(() => {
    if (menuOpenFrom(button.current)) contextMenu.replace(JSON.parse(shown) as MenuItem[]);
  }, [shown]);
  return (
    <span className={field ? 'ctl-field' : many ? 'ctl' : 'ctl ctl-computer'}>
      <button
        ref={button}
        type="button"
        className={many && !field ? 'picker-button' : 'ctl-button'}
        aria-haspopup="menu"
        aria-label={label}
        title={title}
        onPointerDown={() => void (wasOpen.current = menuOpenFrom(button.current))}
        onClick={() => {
          if (wasOpen.current) return void (wasOpen.current = false);
          onOpen();
          openFrom(button.current!, items, (item) => pick.current(item));
        }}
      >
        <span className="ctl-label">{name}</span>
      </button>
    </span>
  );
}
