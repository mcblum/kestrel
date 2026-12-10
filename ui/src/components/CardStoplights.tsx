import { Expand, Minus, Shrink, X, type LucideIcon } from 'lucide-react';
import '../styles/card-stoplights.css';

interface StoplightAction {
  label: string;
  onClick?: () => void;
  /** The green light's glyph when it does something other than resize (a card that opens in the sidebar). */
  icon?: LucideIcon;
}

interface Props {
  label: string;
  close?: StoplightAction;
  minimize?: StoplightAction;
  resize?: StoplightAction;
  expanded?: boolean;
}

function Stoplight({ color, icon: Icon, action }: {
  color: 'red' | 'yellow' | 'green'; icon: LucideIcon; action: StoplightAction;
}) {
  return <button type="button" title={action.label} aria-label={action.label} disabled={!action.onClick} onClick={action.onClick}>
    <span className="card-stoplight-bubble" data-color={color} aria-hidden="true"><Icon size={8} strokeWidth={3} /></span>
  </button>;
}

export function CardStoplights({ label, close, minimize, resize, expanded }: Props) {
  return <div className="card-stoplights" role="group" aria-label={label}>
    {close && <Stoplight color="red" icon={X} action={close} />}
    {minimize && <Stoplight color="yellow" icon={Minus} action={minimize} />}
    {resize && <Stoplight color="green" icon={resize.icon ?? (expanded ? Shrink : Expand)} action={resize} />}
  </div>;
}
