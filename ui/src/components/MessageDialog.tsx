import { createRoot } from 'react-dom/client';
import { CircleAlert, Info, LogOut } from 'lucide-react';
import { DialogShell } from './DialogShell.tsx';

export interface MessageDialog {
  message: string;
  detail?: string;
  buttons: string[];
  type?: string;
}

export function showMessageDialog({ message, detail, buttons, type }: MessageDialog, signal?: AbortSignal, onShown?: () => void): Promise<number> {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  return new Promise(resolve => {
    const finish = (index: number) => {
      signal?.removeEventListener('abort', cancel);
      root.unmount();
      host.remove();
      resolve(index);
    };
    const cancel = () => finish(0);
    signal?.addEventListener('abort', cancel, { once: true });
    const quit = buttons.includes('Quit anyway') || buttons.includes('Restart anyway');
    root.render(<DialogShell onShown={onShown} focusClose busy={false} eyebrow="Kestrel" title={message}
      icon={quit ? <LogOut size={20} /> : type === 'warning' ? <CircleAlert size={20} /> : <Info size={20} />}
      closeLabel={buttons[0]} onClose={() => finish(0)}
      actions={buttons.slice(1).map((label, index) => <button key={label} type="button"
        className="pr-merge-confirm" onClick={() => finish(index + 1)}>{label}</button>)}>
      {detail && <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{detail}</div>}
    </DialogShell>);
  });
}

export function installShellDialogs() {
  const pending = new Map<string, AbortController>();
  window.kestrelShell?.onMessageDialog?.((id, options, reply) => {
    const controller = new AbortController();
    pending.set(id, controller);
    void showMessageDialog(options, controller.signal, () => reply('shown')).then(answer => {
      pending.delete(id);
      if (!controller.signal.aborted) reply(answer);
    });
  }, id => pending.get(id)?.abort());
}
