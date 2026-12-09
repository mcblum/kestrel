import { useLayoutEffect, useRef } from 'react';

export function SelectAll({ selection, disabled, label, onChange }: {
  selection: { keys: readonly string[]; state: 'all' | 'some' | 'none' };
  disabled?: boolean;
  label?: string;
  onChange: (keys: readonly string[], checked: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { keys, state } = selection;
  useLayoutEffect(() => {
    if (input.current) input.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <input className="listing-check" ref={input} type="checkbox" aria-label={label} disabled={disabled || keys.length === 0} checked={state === 'all'} onChange={(e) => onChange(keys, e.target.checked)} />
  );
}
