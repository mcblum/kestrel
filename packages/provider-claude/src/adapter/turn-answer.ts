// Whether a turn's `result` that is flagged as an error is really the agent's finished answer. The CLI
// sometimes sends subtype `success` with `is_error: true` and, as the error text, exactly what the agent
// just said (seen 2026-12-23, Claude Code 2.1.354). Nothing failed then: the answer is already in the
// conversation. A real failure (a spend limit, an API error) arrives as an assistant message of the
// CLI's own, marked with `error` or the synthetic model, so its text never counts as an answer.
import type { SdkLike } from './map.ts';

/** The model name the CLI puts on messages it wrote itself. */
const SYNTHETIC_MODEL = '<synthetic>';

/** What a result says went wrong, besides `is_error` itself. No message text, so it can be logged. */
export const failureMarks = (m: SdkLike) => ({ subtype: m.subtype, terminalReason: m.terminal_reason, apiErrorStatus: m.api_error_status, apiErrorCode: m.api_error_code, apiErrorType: m.api_error_type });

/** The result names a failure of its own: an API error, or an end other than `completed`. */
function namesFailure(m: SdkLike): boolean {
  const { terminalReason, apiErrorStatus, apiErrorCode, apiErrorType } = failureMarks(m);
  return (terminalReason ?? 'completed') !== 'completed' || [apiErrorStatus, apiErrorCode, apiErrorType, m.api_error].some((mark) => mark !== undefined && mark !== null);
}

export class TurnAnswer {
  /** The text the agent's latest main-thread message ended with; empty when it ended with something else. */
  private last = '';

  see(m: SdkLike): void {
    if (m.type !== 'assistant' || m.parent_tool_use_id) return;
    const block = Array.isArray(m.message?.content) ? m.message.content.at(-1) : undefined;
    const own = !m.error && m.message?.model !== SYNTHETIC_MODEL;
    this.last = own && block?.type === 'text' ? String(block.text ?? '').trim() : '';
  }

  /**
   * The turn finished: the result says so, or its "error" is only the agent's own answer again. Asked once per
   * result: it uses the answer up, so a later turn of the same run is never judged by an earlier one's.
   */
  completed(result: SdkLike): boolean {
    const answer = this.last;
    this.last = '';
    if (result.subtype !== 'success') return false;
    if (!result.is_error) return true;
    return !namesFailure(result) && answer !== '' && typeof result.result === 'string' && result.result.trim() === answer;
  }
}
