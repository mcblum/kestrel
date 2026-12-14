// The one helper the Factories tests turn Factories on with in their set-up (shared/factories-switch.ts): the account's
// switch, set through the same path Settings → Experimental takes, read back before the test goes on.
import type { AgentsService } from './agent-book/service.ts';

export async function turnFactoriesOn(target: AgentsService | { agentBook: AgentsService }): Promise<void> {
  const service = 'agentBook' in target ? target.agentBook : target;
  await service.setFactories(true);
  await service.switch.whenRead();
}
