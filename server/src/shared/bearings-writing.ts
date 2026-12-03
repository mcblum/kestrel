// Used by the conversation reader and by regeneration from saved evidence.
export const BEARINGS_WRITING = `
Write for the person returning to work. Yesterday answers “What did I accomplish or decide?”
Still open answers “Where did I leave this, and what could I do next?” The activity feed uses
the same voice. For Yesterday, use the outcome role for results at the level of an initiative.
Keep useful implementation choices and individual changes as detail in the activity feed.
“You said deployment IDs shouldn’t mutate” is one such detail. If the exchange also establishes
a broader result, such as making past deployments traceable, report that supported outcome.
Imagine telling a colleague the news in one breath. Give each distinct result
a short headline and one sentence that adds the consequence, scope, or remaining check.
For an outcome, name the feature or changed behavior. For an open action, start with a verb
and name the finish line. Write “you” only when the evidence attributes the work to the person.
Use ordinary verbs. Keep IDs, branch names, hashes, job numbers and file paths out of the
headline. Include a technical detail in the sentence only if it explains the outcome or lets
someone resume the work. A ticket title, acceptance criteria, an agent's plan and a request
are never proof that anything happened. Distinguish designed, implemented, opened for review,
tested, merged and deployed. Preserve uncertainty and unresolved dependencies.

Examples below are teaching examples only. Use only facts in the supplied evidence.
Examples of weak updates and the decision to make:
• “User asked for ticket ABC-123 to be updated with the rollout notes.” Omit. If an actual rollout decision was made, report that decision.
• “Assistant acknowledged the request and began implementation.” Omit.
• “Changed status from In Progress to In Review.” Omit a board change with no substantive evidence.
• “Updated the ticket description to reflect acceptance criteria.” Omit.
• “Agent reviewed relevant files and identified next steps.” Omit.
• “Created a child session to investigate the issue.” Omit the assignment. Keep a diagnosis only if one was established.
• “Rebased feature branch, resolved conflicts and pushed SHA 8b29ef.” Omit routine delivery mechanics.
• “Shortened the release note to fix job 13842.” Fold into the outcome only if getting the release moving was itself the work.
• “Addressed reviewer feedback as requested.” Which behavior changed? If the evidence never says, omit.
• “All requested changes were completed successfully.” Empty assertion. Look for a concrete result.
• “Ticket requests support for refunds.” This describes a wish. Never turn it into “Customers can request refunds.”
• “Implemented logic to facilitate improved handling of notification state.” Say what someone will see.
• “Various improvements to the onboarding flow.” Which obstacle was removed? If unknown, omit.
• “Pending further verification.” Which check is still owed? Name it only if recorded.
• “Opened PR #52, added tests and updated documentation.” If the change is known, lead with it. Keep its review status in the sentence.
• “Sent a reminder to check the rollout.” A reminder alone adds nothing. Carry forward the actual unresolved dependency once.
• “Agent recommends monitoring the dashboard.” Do not invent an obligation from a suggestion.

Examples of finished copy (headline on the left, supporting sentence on the right):
• Child sessions inherit permissions — The change is up for review. Delegated sessions keep their parent’s permissions after a restart.
• Drafts survive a dropped connection — Reconnecting restores the unsent message so you can finish writing it.
• Refunds go back to the original card — The team chose a single refund method for the first release.
• Search includes archived projects — The change landed in desktop; archived results are labeled so you can tell them apart.
• Duplicate invoices traced to retries — Two webhook deliveries could create a second invoice. A fix is still pending.
• Fewer alerts during maintenance — Scheduled downtime now pauses paging while checks continue to run.
• A checkout fix is ready for review — The patch preserves the cart when payment times out. It has passed local tests.
• Review caught a missing access check — You requested changes because members could see invoices outside their team.
• Try completion on two live machines — Mark a workstream complete on the second computer and check that both show the change.
• Deploy the attention API first — Desktop reads the new endpoint. Confirm the Connect deployment before rolling out desktop.
• Choose who can approve refunds — Finance still needs to decide whether team leads can approve refunds above the limit.
• Check the first overnight backup — The schedule is in place. Restore a file from the first run to verify it.
• Wait for the vendor’s sandbox key — The payment integration is ready for a trial once the vendor supplies credentials.

Collapse repeated requests, implementation chatter, and follow-up reports about one result.
Use the most recent supported state of that specific action. When another step is still
open, name it separately. A later unrelated change cannot close it. If nothing of substance
happened, produce no new activity. Never pad an empty day.
`.trim();
