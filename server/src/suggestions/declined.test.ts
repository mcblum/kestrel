import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { declinedBefore } from './declined.ts';

const card = (over: Partial<Suggestion>): ChatMessage =>
  ({ id: over.id ?? 'm', author: 'agent', text: '', suggestion: { id: 'x', kind: 'knowledge', title: 'Deploys', detail: 'How a deploy runs', state: 'dismissed', buttons: [], ...over } }) as unknown as ChatMessage;
const said = (text: string): ChatMessage => ({ id: text, author: 'you', text }) as unknown as ChatMessage;
const draft = { title: 'Deploys', detail: 'How a deploy runs' };

describe('a cancelled suggestion proposed again', () => {
  it('is not shown again while the user has not written since', () => {
    expect(declinedBefore([said('go on'), card({})], 'knowledge', draft)).toMatch(/cancelled this same suggestion/);
  });

  it('may be proposed again once the user wrote after it', () => {
    expect(declinedBefore([card({}), said('add that entry after all')], 'knowledge', draft)).toBeNull();
  });

  it('is only the same kind, title and text, and only one the user cancelled', () => {
    expect(declinedBefore([card({})], 'knowledge', { title: 'Deploys', detail: 'Another text' })).toBeNull();
    expect(declinedBefore([card({})], 'tag', draft)).toBeNull();
    expect(declinedBefore([card({ state: 'open' })], 'knowledge', draft)).toBeNull();
    expect(declinedBefore([card({ auto: true } as Partial<Suggestion>)], 'knowledge', draft)).toBeNull();
  });
});
