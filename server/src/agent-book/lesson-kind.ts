// A lesson an agent recorded with `agent_learn` (docs/designs/factories.md section 4), as a card in the conversation.
// In Ask first it asks, and never blocks: Keep, Not now, Don't ask again for this agent. In Keep, and prune Kestrel
// presses Keep at once and leaves a line with Undo, which removes the lesson by the same action the page's Remove uses.
// The lesson is already in the book (proposed, or kept and new) before the card is shown; the card only answers it.
import { LESSON_FROM_LABEL, lessonWhereText, type AccountAgent, type AgentLesson } from '@kestrel/agent-contract/shared/account-agents';
import { Refused } from '@kestrel/agent-contract/refused';
import type { Pressed, Proposal, SuggestionKind } from '../suggestions/registry.ts';

export const LESSON_KIND = 'lesson';

/** What the card does its work with: the agents' book (agent-book/service.ts). */
export interface LessonKindDeps {
  agent(id: string): Promise<AccountAgent>;
  keep(agentId: string, key: string): Promise<unknown>;
  remove(agentId: string, keys: readonly string[]): Promise<{ removed: AgentLesson[] }>;
  quiet(agentId: string): Promise<unknown>;
}


const BUTTONS = [
  { id: 'keep', label: 'Keep', primary: true },
  { id: 'deny', label: 'Not now' },
  { id: 'never', label: 'Don’t ask again for this agent' },
];

const quote = (text: string): string => `“${text}”`;

/** The card's text: the sentence, where it goes (design section 16), then what taught it, the user's words kept as they wrote them. */
function detailOf(lesson: AgentLesson, agentName: string): string {
  return [`**${lesson.text}**`, '', lessonWhereText(lesson.where, agentName), '', `${LESSON_FROM_LABEL[lesson.from.kind]}${lesson.from.note ? ':' : '.'}`, ...(lesson.from.note ? ['', ...lesson.from.note.split('\n').map((l) => `> ${l}`)] : [])].join('\n');
}

export function lessonKind(deps: LessonKindDeps): SuggestionKind {
  const lessonOf = async (agentId: string, key: string) => {
    const agent = await deps.agent(agentId);
    const lesson = agent.lessons.find((l) => l.key === key);
    if (!lesson) throw new Refused('That lesson is not there any more.');
    return { agent, lesson };
  };
  return {
    kind: LESSON_KIND,
    kestrelOnly: true,
    dismiss: 'deny',
    async propose(_ctx, payload): Promise<Proposal> {
      const { agent, lesson } = await lessonOf(String(payload.agentId), String(payload.key));
      const kept = lesson.state === 'kept';
      return {
        type: 'show',
        draft: { title: `Keep this lesson for ${agent.def.name}?`, detail: detailOf(lesson, agent.def.name), payload: { agentId: agent.id, key: lesson.key, agent: agent.def.name, text: lesson.text, from: lesson.from, whereText: lessonWhereText(lesson.where, agent.def.name) }, buttons: BUTTONS },
        ...(kept ? { apply: 'keep' } : {}),
      };
    },
    async press(_ctx, suggestion, button): Promise<Pressed> {
      const { agentId, key, agent, text, whereText } = suggestion.payload as { agentId: string; key: string; agent: string; text: string; whereText?: string };
      if (button === 'keep') {
        const lesson = (await deps.agent(agentId)).lessons.find((l) => l.key === key);
        if (!lesson) return { state: 'dismissed', line: `That lesson for ${agent} was removed meanwhile` };
        if (lesson.state === 'proposed') await deps.keep(agentId, key);
        return { state: 'answered', line: `Kept a lesson for ${agent}: ${quote(text)}${whereText ? ` ${whereText}` : ''}`, undo: { agentId, key } };
      }
      if (button === 'deny' || button === 'never') {
        await deps.remove(agentId, [key]).catch((error: unknown) => {
          if (!(error instanceof Refused)) throw error;
        });
        if (button === 'deny') return { state: 'dismissed', line: `Did not keep ${quote(text)}` };
        await deps.quiet(agentId);
        return { state: 'dismissed', line: `Did not keep ${quote(text)}, and won’t ask about lessons for ${agent} again (its page’s Lessons setting asks again)` };
      }
      throw new Error(`A lesson suggestion has no button "${button}".`);
    },
    async undo(_ctx, suggestion): Promise<string> {
      const { agentId, key, text } = suggestion.undo as { agentId: string; key: string } & { text?: string };
      await deps.remove(agentId, [key]);
      return `Removed the lesson ${quote(String(suggestion.payload.text ?? text ?? ''))}`;
    },
  };
}
