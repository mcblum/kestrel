// Why an action taken inside a full-screen dialog was refused. The window's own error line (ToastHost.tsx) is drawn on the
// page, which a modal dialog covers, so the dialog says it where the action was. Only a refusal since the dialog opened:
// an older one on the page is not about anything done here. `given`: one the page kept for the dialog it opens again.
import { useRef } from 'react';
import { useApp } from '../store.ts';

export function DialogRefusal({ given }: { given?: string }) {
  const error = useApp((s) => s.error);
  const before = useRef(error);
  // A refusal dismissed and met again is news, though it reads the same.
  if (error === null) before.current = null;
  const reason = error !== before.current ? error : given;
  return reason ? <p className="dialog-refusal" role="alert">{reason}</p> : null;
}
