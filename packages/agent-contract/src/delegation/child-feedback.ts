// What the user tells a session about its work (a design sent back with notes, review findings answered) goes to that
// session, and the session that started it is told too, in the user's own words: it leads the work, and could otherwise
// only say that it cannot see the feedback. A parent on another computer gets it as a held report
// (`session.report` as `feedback`), sent again until that computer has kept it. Pure.

/** The longest feedback a parent is told; what is over is cut, and the text says so. */
export const CHILD_FEEDBACK_MAX = 40_000;

const CUT_MARK = '\n\n(The rest was left out here for its length. The session it was given to has all of it.)';

/** The text as it is told, within `CHILD_FEEDBACK_MAX`. */
export const boundFeedback = (text: string): string => (text.length <= CHILD_FEEDBACK_MAX ? text : `${text.slice(0, CHILD_FEEDBACK_MAX - CUT_MARK.length)}${CUT_MARK}`);

/** What the parent is told when the user answered, commented on or asked for fixes of review findings in `child`. */
export const findingsFeedbackText = (child: { id: string; title: string }, sent: string): string =>
  `[Kestrel] The user gave feedback on review findings in “${child.title}” (${child.id}), a session you started. It already has this and acts on it: this is for you to know, so do not do it yourself or pass it on. What was sent, with the user’s answers and comments:\n${sent.trim()}`;
