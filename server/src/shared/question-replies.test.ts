import { describe, expect, it } from 'vitest';
import { questionLead, questionReplies } from './question-replies.ts';
import { answersLabel } from '../runtime/record.ts';
import type { CardQuestion } from '@kestrel/agent-contract/model';

const who: CardQuestion = { question: 'Who should we write for?', options: [{ label: 'People' }, { label: 'Developers' }] };
const which: CardQuestion = { question: 'Which example opens?', multi: true, options: [{ label: 'Returning' }, { label: 'Folding' }] };

describe('questionReplies', () => {
  it('pairs each question with its saved answer, choices and typed text alike', () => {
    const answers = { [who.question]: 'People', [which.question]: 'Returning, a typed one' };
    expect(questionReplies({ questions: [who, which], resolved: answersLabel(answers), answers })).toEqual([
      { question: who, reply: 'People' },
      { question: which, reply: 'Returning, a typed one' },
    ]);
  });

  it('leaves a question with no saved answer empty rather than guessing', () => {
    const answers = { [which.question]: 'Folding' };
    expect(questionReplies({ questions: [who, which], resolved: 'x', answers })).toEqual([
      { question: who, reply: null },
      { question: which, reply: 'Folding' },
    ]);
  });

  it('reads an older card from its saved line, by its own questions', () => {
    const resolved = answersLabel({ [who.question]: 'People; and → more', [which.question]: 'Folding' });
    expect(questionReplies({ questions: [who, which], resolved })).toEqual([
      { question: who, reply: 'People; and → more' },
      { question: which, reply: 'Folding' },
    ]);
  });

  it('keeps an older line cut short as saved, and nothing past the cut', () => {
    const long = 'a'.repeat(500);
    const resolved = answersLabel({ [who.question]: long, [which.question]: 'Folding' });
    const replies = questionReplies({ questions: [who, which], resolved })!;
    expect(replies[0]!.reply!.endsWith('…')).toBe(true);
    expect(replies[1]!.reply).toBeNull();
  });

  it('ends a reply where a cut line falls inside the next question, and leaves that question empty', () => {
    const resolved = `${who.question} → People; Which ex…`;
    expect(questionReplies({ questions: [who, which], resolved })).toEqual([
      { question: who, reply: 'People' },
      { question: which, reply: null },
    ]);
  });

  it('is not an answered question card when cancelled, closed unanswered, open, a plan or without questions', () => {
    expect(questionReplies({ questions: [who], resolved: 'Cancelled' })).toBeNull();
    expect(questionReplies({ questions: [who], resolved: 'Not answered (the turn ended)' })).toBeNull();
    expect(questionReplies({ questions: [who] })).toBeNull();
    expect(questionReplies({ questions: [who], resolved: 'Approve', markdown: true })).toBeNull();
    expect(questionReplies({ resolved: 'Allow' })).toBeNull();
  });
});

describe('questionLead', () => {
  it('splits a question at its first blank line', () => {
    expect(questionLead('Who?\n\nBecause of this.\n\nAnd that.')).toEqual({ lead: 'Who?', rest: 'Because of this.\n\nAnd that.' });
    expect(questionLead('Only one line\nwith a break')).toEqual({ lead: 'Only one line\nwith a break', rest: '' });
  });
});
