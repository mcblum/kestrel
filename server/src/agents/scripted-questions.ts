// SCRIPTED: the stand-in's "/questions" (scripted.ts): two questions on one card, the first long enough to fold
// after its first paragraph, the second with several answers, so answering and the Questions & answers receipt can
// be tried by hand. "/question" asks only the first, on a card of its own.
import type { InputRequest } from '@kestrel/agent-contract';

const WHO = 'Who should we write the release notes for? The changes affect both people reading a conversation and developers building custom cards.\n\nFor someone reading a conversation, I would show how to return to an earlier decision and find the original reply. For a developer, I would explain how the shared shell keeps the same header when a form is folded.';
const WHICH = 'Which examples should open the notes?';

export function scriptedQuestionsCard(id: string, one: boolean): InputRequest {
  const who = { question: WHO, header: 'Audience', options: [{ label: 'People using Kestrel', description: 'Keep the implementation details in the developer guide.' }, { label: 'Developers', description: 'Explain the shared shell.' }] };
  const which = { question: WHICH, header: 'Examples', multi: true, options: [{ label: 'Returning to a conversation' }, { label: 'Folding a form' }, { label: 'Reading a plan' }] };
  return { id, kind: 'question', title: one ? 'Audience' : 'Two questions', detail: '', tool: 'AskUserQuestion', options: [], questions: one ? [who] : [who, which] };
}
