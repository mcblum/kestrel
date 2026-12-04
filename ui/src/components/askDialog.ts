// Store actions can request confirmation without loading the browser renderer at import time.
export async function askDialog(detail: string, action: string): Promise<boolean> {
  const { showMessageDialog } = await import('./MessageDialog.tsx');
  const answer = await showMessageDialog({ message: action + '?', detail, buttons: ['Cancel', action], type: 'warning' });
  return answer === 1;
}
