// Early startup failures can precede both the server and the React renderer.
import { BrowserWindow } from 'electron';

const escapeHtml = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export async function standaloneDialog({ message, detail = '', buttons }, signal) {
  const dialog = new BrowserWindow({ width: 510, height: 330, title: 'Kestrel', autoHideMenuBar: true,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <style>:root{color-scheme:light dark;font:14px/1.5 system-ui}body{margin:28px}small{opacity:.65}h1{font-size:21px}p{white-space:pre-wrap;overflow-wrap:anywhere}footer{display:flex;justify-content:flex-end;gap:8px}a{color:CanvasText;border:1px solid GrayText;border-radius:7px;padding:6px 14px;text-decoration:none}</style>
  <small>Kestrel</small><h1>${escapeHtml(message)}</h1><p>${escapeHtml(detail)}</p><footer>${buttons.map((label, i) => `<a href="https://dialog.invalid/${i}">${escapeHtml(label)}</a>`).join('')}</footer>`;
  let answer = 0;
  const closed = new Promise(resolve => dialog.once('closed', () => resolve(answer)));
  dialog.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    const index = buttons.findIndex((_, i) => url === 'https://dialog.invalid/' + i);
    if (index >= 0) { answer = index; dialog.close(); }
  });
  dialog.webContents.on('before-input-event', (_, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') dialog.close();
  });
  const dismiss = () => dialog.destroy();
  signal?.addEventListener('abort', dismiss, { once: true });
  dialog.once('closed', () => signal?.removeEventListener('abort', dismiss));
  void dialog.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => { if (!dialog.isDestroyed()) dismiss(); });
  return closed;
}
