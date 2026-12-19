// The bounds on a question card's answers, one copy for the window's route (http.ts) and a phone's
// `session.answer` (connect-ops.ts). An answer is keyed by the agent's own question, sent back whole so
// the agent can match it, and agents write long ones (a recommendation with its pros and cons).
// QUESTION_MAX only bounds the request; it is not a limit on what an agent may ask. At 500 a long
// question could be shown but never answered, by a click or by typing.
export const QUESTION_MAX = 20_000;
/** Questions on one card. */
export const QUESTIONS_MAX = 8;
/** One answer's text. */
export const ANSWER_TEXT_MAX = 2000;
/**
 * The largest body an answer may arrive in: every question at its bound with every answer at its, each UTF-16 unit
 * at JSON's worst (six bytes, an escaped control character), and room for the other fields. The general 64 KB body
 * limit is smaller than what the bounds above accept, so the answer route reads up to this instead.
 */
export const ANSWERS_BODY_BYTES = QUESTIONS_MAX * (QUESTION_MAX + ANSWER_TEXT_MAX) * 6 + 16 * 1024;
