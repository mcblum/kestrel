// Whether a session another session started may run commands outside its sandbox without asking (Matt,
// 2026-11-27, issue 74: "If the user wants, we should be able to just always allow the child session / workstream
// delegate to inherit the permissions of the parent"). One switch, beside the always-allowed list, on by default.
//
// Auto and Bypass are eligible to skip the extra Kestrel prompt for leaving the sandbox or session folder.
// With the switch on, a child in Auto inherits that eligibility through its whole chain of starters.
// Claude still makes its normal Auto permission decisions. A child of a Manual session keeps the Kestrel prompt.
// Inheritance never makes a child Bypass
// (`childPermission` is unchanged), and it is only about the sandbox ask for commands: a child's file edits by path
// stay in its own worktree, and one writer per worktree still holds (shared/project-edits.ts, worktree-guests.ts).
// The user can turn it off in Settings and turn it back on there or from a sandbox card. Shared with the UI.
import type { PermissionLevel } from '@kestrel/agent-contract/shared/permissions';

/** The modes in which a session the user started takes what it asks outside its sandbox without a card. */
const UNASKED: readonly PermissionLevel[] = ['auto', 'bypass'];

/**
 * Whether a session's commands that leave its sandbox run without asking. `chain`: the session's own mode first, then
 * the mode of the session that started it, and so on up to the session the user started (one entry for that one).
 * `inherit`: the switch. Empty: nothing is known of it, so it asks.
 */
export function leavesSandboxUnasked(chain: readonly PermissionLevel[], inherit: boolean): boolean {
  const [own, ...above] = chain;
  if (own === undefined || !UNASKED.includes(own)) return false;
  if (above.length === 0) return true;
  return inherit && leavesSandboxUnasked(above, inherit);
}

/** Whether a session another session started (a chain of two or more) is let out of its sandbox's ask by the switch. */
export const inheritsOutside = (chain: readonly PermissionLevel[], inherit: boolean): boolean => chain.length > 1 && leavesSandboxUnasked(chain, inherit);

/**
 * Whether a session another session started leaves its sandbox without Kestrel asking: the user turned the sandbox
 * off (Settings → Permissions, `SANDBOX_OFF_LABEL`; Matt, 2026-12-18: "allow the user to let any sandboxes be bypassed
 * when they want"), whatever the modes above it, or the inheritance switch lets it out. Its own mode still applies:
 * the agent's own approvals in Manual are not Kestrel's sandbox.
 */
export const childLeavesUnasked = (chain: readonly PermissionLevel[], { inherit, off }: { inherit: boolean; off: boolean }): boolean =>
  chain.length > 1 && (off || leavesSandboxUnasked(chain, inherit));

/** Whether the sandbox card offers to turn inheritance on: never while the sandbox is off, since nothing then asks. */
export const childOffered = (chain: readonly PermissionLevel[], { inherit, off }: { inherit: boolean; off: boolean }): boolean => !off && offersInherit(chain, inherit);

/** The switch that turns Kestrel's sandbox off for every session, as Settings words it. Off by default. */
export const SANDBOX_OFF_LABEL = 'Turn off the sandbox for sessions started by another session';

/** What Settings says under it. */
export const SANDBOX_OFF_HINT = 'Their commands may then reach outside their folder without Kestrel asking, whatever mode the sessions above them are in. Their own mode still applies, and edits to another project or another session’s worktree are still refused.';

/**
 * Whether the sandbox card of such a session offers to turn the switch on: it is off, and turning it on would let this
 * session's commands through (its starter would not be asked), so the choice keeps its promise.
 */
export const offersInherit = (chain: readonly PermissionLevel[], inherit: boolean): boolean => !inherit && inheritsOutside(chain, true);

/** The card's choice that turns the switch on (after the confirmation) and allows this command. */
export const ALWAYS_CHILDREN = 'always-children';
export const ALWAYS_CHILDREN_LABEL = 'Always allow for sessions started by another session';

/** The switch, as Settings words it. */
export const INHERIT_LABEL = 'Child sessions inherit their starter’s command permissions';

/** What the card's choice asks before it turns the switch on. */
export const INHERIT_CONFIRM =
  'Turn on "' +
  INHERIT_LABEL +
  '"?\n\nA child in Auto skips Kestrel’s extra shell approval when each session that started it is in Auto or Bypass. Claude still makes its usual Auto permission decisions. You can turn inheritance off in Settings → Permissions.';

/**
 * Why the card's choice was refused: the answer did not say the person confirmed it. The window asks; a device that
 * cannot ask (a phone app that does not know the choice yet) is refused, and the switch stays off.
 */
export const INHERIT_UNCONFIRMED = 'Turning this on for every session started by another session needs your confirmation, which this device did not ask for. Answer the card on your computer, or turn it on in Settings → Permissions.';
