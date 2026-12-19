// Where tickets come from (docs/designs/tickets.md, section 2). One interface for every tracker;
// nothing outside tickets/sources/ knows which tracker is in use, as nothing outside persistence/
// knows the database. A source lists and reads tickets, and moves one to another status when the user
// picks it (section 8), adds a comment the user allowed (the `ticket` suggestion), and creates a ticket the user
// allowed a workflow's create-ticket step to make (Factories design, section 15, "Pre-made steps").
import type { Ticket, TicketDetail, TicketMove } from '@kestrel/agent-contract/shared/tickets';
import type { Sourced } from '@kestrel/agent-contract/shared/sourced';

export interface TicketSource {
  /** `gitlab`, `jira`, `fake`: the first part of every key it gives. */
  kind: string;
  /** How the tracker is named to a person: GitLab, Jira. */
  name: string;
  /** Open tickets assigned to the signed-in user. Never throws: a tracker that cannot answer says why. */
  assignedToMe(): Promise<Sourced<Ticket[]>>;
  /**
   * Open tickets carrying a label, assigned to anyone (a workflow's ticket input; Factories design, section 7). Only the
   * trackers a workflow may be started from have it (Jira, Linear). Never throws.
   */
  labelled?(label: string): Promise<Sourced<Ticket[]>>;
  /** One ticket's description, criteria and comments. Never throws. */
  read(ticket: Ticket): Promise<Sourced<TicketDetail>>;
  /**
   * The ticket's status now, asked of the tracker for this one ticket. Used when a ticket Kestrel held
   * leaves the assigned list, to tell a closed ticket from a reassigned one. Never throws.
   */
  status(ticket: Ticket): Promise<Sourced<TicketMove>>;
  /** The statuses the tracker lets this ticket move to now, its own status left out. Never throws. A tracker with only open and closed offers what it has. */
  statuses(ticket: Ticket): Promise<Sourced<TicketMove[]>>;
  /** Move the ticket to the status named, and say the status it has now. Throws an Error carrying the tracker's own reason. */
  move(ticket: Ticket, to: string): Promise<TicketMove>;
  /** Add a comment to the ticket, as the signed-in user. Throws an Error carrying the tracker's own reason. */
  comment(ticket: Ticket, body: string): Promise<void>;
  /**
   * Create a ticket, as the signed-in user, and say it as the tracker has it now. `in` is where it goes, as the tracker
   * names it: a GitHub repository (`owner/name`), a GitLab project's path, a Jira project key, a Linear team key. Throws
   * an Error carrying the tracker's own reason. Nothing else about it is set: no assignee, status, label or priority.
   */
  create(ticket: NewTicket): Promise<Ticket>;
}

/** A ticket to create: where, its title, and its description in Markdown. */
export interface NewTicket {
  in: string;
  title: string;
  body: string;
}
