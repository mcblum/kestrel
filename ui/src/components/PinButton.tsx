// The pin beside the paperclip in a message box: pins the session in front, or, in a New session box,
// pins the session it will start (the tab's `pinned` choice). The same toggle as the Pin command's key
// (Settings → Keyboard shortcuts), whose key its tooltip names.
import { Pin, PinOff } from 'lucide-react';
import { bindingFor, formatBinding } from '@kestrel/server/shortcuts';
import { isMac, useShortcuts } from '../shortcuts.ts';

export function PinButton({ pinned, onToggle, starting = false }: { pinned: boolean; onToggle: () => void; starting?: boolean }) {
  const key = formatBinding(bindingFor(useShortcuts(), 'toggle-pin'), isMac());
  const what = starting ? (pinned ? 'Do not pin the new session' : 'Pin the new session') : pinned ? 'Unpin this session' : 'Pin this session';
  const label = key ? `${what} (${key})` : what;
  const Icon = pinned ? PinOff : Pin;
  return (
    <button type="button" className={`send-icon pin-button${pinned ? ' is-pinned' : ''}`} aria-pressed={pinned} aria-label={label} title={label} onClick={onToggle}>
      <Icon aria-hidden />
    </button>
  );
}
