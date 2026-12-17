// Whether what the user typed asks to start a waiting pull request workflow (`offer_pr_workflow` with `start`;
// runtime.ts `startOfferedByWords`). Only words that reached the agent after that very card was offered count, the
// latest message decides (a later "wait" takes an earlier "start" back), and that message must be, as a whole, one
// command from a closed list: "Start the PR workflow", "Please kick off the pull request workflow now". Words that only
// contain such a phrase ("Run the PR workflow tests", "The PR workflow will start automatically") never start it.
// Pure and browser-safe.

/** The whole message, as one command: an optional yes or please, a verb, the workflow named, an optional now or please. */
const COMMAND = new RegExp(
  '^(?:(?:ok|okay|yes|sure),?\\s+)?(?:please\\s+)?' +
  '(?:start|begin|kick\\s+off|launch|run|go\\s+ahead\\s+with)\\s+' +
  '(?:the\\s+)?(?:(?:pr|pull\\s+request|merge\\s+request|mr)(?:\\s+workflow)?|workflow)' +
  '(?:\\s+now)?(?:,?\\s+please)?$',
  'i',
);

/** One message of the user's is, as a whole, the command to start the pull request workflow. */
export function asksToStart(text: string): boolean {
  const command = text.trim().replace(/\s+/g, ' ').replace(/[.!]+$/, '');
  return COMMAND.test(command);
}

/**
 * The user's latest words ask to start `card`: the last message decides, and it must have been sent while that card was
 * waiting (`startable`, stamped when the message was accepted), so a command typed before the card, queued and
 * delivered after it, never counts.
 */
export function startAskedIn(words: readonly { text: string; startable?: string | undefined }[], card: string): boolean {
  const last = words.at(-1);
  return last !== undefined && last.startable === card && asksToStart(last.text);
}
