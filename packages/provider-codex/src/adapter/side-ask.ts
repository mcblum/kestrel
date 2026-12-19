// Codex's side ask (agents/side-ask.ts): it refuses, through the same interface, and asks nothing (Matt,
// 2026-11-30; docs/designs/bearings.md, section 6). `codex exec --sandbox read-only` keeps a shell that reads files,
// and no switch removes it, while an ask reads conversation text that may carry hostile instructions. Never call
// `codex exec` for a Bearings ask. Sessions that ran on Codex are still read, by Claude or OpenCode.
import { CODEX_LEFT_OUT, SideAskFailed, type SideAsk } from '@kestrel/agent-host/agents/side-ask';

export function codexSideAsk(): SideAsk {
  return {
    agent: 'codex',
    async ask() {
      throw new SideAskFailed(CODEX_LEFT_OUT, null, true);
    },
  };
}
