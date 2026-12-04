// A renderer has a short deadline to acknowledge the request. Once shown, the user
// can take as long as needed. Losing the page releases the caller to its fallback.
import { randomUUID } from 'node:crypto';

export function rendererDialog(win, options, signal, readyMs = 1500) {
  const contents = win.webContents;
  const id = randomUUID();
  return new Promise(resolve => {
    const finish = response => {
      clearTimeout(timer);
      contents.off('ipc-message', reply);
      contents.off('did-start-navigation', navigating);
      contents.off('render-process-gone', lost);
      contents.off('destroyed', lost);
      win.off('unresponsive', lost);
      signal?.removeEventListener('abort', lost);
      if (!contents.isDestroyed()) contents.send('kestrel:close-dialog', id);
      resolve(response);
    };
    const lost = () => finish(null);
    const navigating = ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) lost();
    };
    const reply = (event, channel, request, answer) => {
      if (channel !== 'kestrel:dialog-reply' || request !== id || event.senderFrame !== contents.mainFrame) return;
      if (answer === 'shown') clearTimeout(timer);
      else if (Number.isInteger(answer) && answer >= 0 && answer < options.buttons.length) finish(answer);
    };
    const timer = setTimeout(lost, readyMs);
    contents.on('ipc-message', reply);
    contents.on('did-start-navigation', navigating);
    contents.once('render-process-gone', lost);
    contents.once('destroyed', lost);
    win.once('unresponsive', lost);
    signal?.addEventListener('abort', lost);
    if (signal?.aborted) lost();
    else contents.send('kestrel:show-dialog', id, options);
  });
}
