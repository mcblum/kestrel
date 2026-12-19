import { focusAtEnd } from './components/messageInputDom.ts';

/** How many frames to wait for a session just made to be drawn (about two seconds). */
const FRAMES_TO_WAIT_FOR_SESSION = 120;

/** Put the cursor in a session's message box once that session is on screen (it may arrive with the next server push). */
export function focusSessionComposer(sessionId: string, framesLeft = FRAMES_TO_WAIT_FOR_SESSION): void {
  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLElement>(`.session-workspace[data-session-id="${CSS.escape(sessionId)}"] .composer-dock .composer-input`);
    if (input) focusAtEnd(input);
    else if (framesLeft > 0) focusSessionComposer(sessionId, framesLeft - 1);
  });
}
