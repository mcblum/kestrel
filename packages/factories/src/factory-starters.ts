// The starting descriptions on Describe your factory (design/new-factory, "Starting descriptions and inline revisions";
// Matt, 2026-12-12: "we should ship some pre-defined factories, I think, that the user can select in a dropdown and they
// populate the description box."). Each is what a person could send to the drafting agent as is, once they put their
// own names where the [brackets] are; choosing one fills an empty box, and different text already there is replaced
// only on the person's explicit choice (`starterFill`). Pure and browser-safe: the page and the tests read this one list.

export interface FactoryStarter {
  id: string;
  name: string;
  /** What it is for, in a line: the dropdown's second line. */
  line: string;
  /** The full description, with [bracketed] parts for the person to replace. */
  text: string;
}

export const FACTORY_STARTERS: readonly FactoryStarter[] = [
  {
    id: 'product-factory',
    name: 'Product factory',
    line: 'Everything for one product: features, bugs from production, and scheduled smoke tests.',
    text: "This factory covers everything for [product], in the projects [projects].\n\nIt has three workflows.\n\nFeature. It starts from something I type, a ticket assigned to me in the tracker, or a ticket in a milestone I name. First a planner reads the request and the code and writes a short plan with what will change and how it will be tried; ask me to approve the plan before any code is written, and let me answer with changes. If the work changes how anything looks, a designer draws it and waits for my \"Looks right\". Then a builder implements it with tests. Then a QA agent actually runs the app, clicks through the feature and reports each thing it tried; anything that fails goes back to the builder, at most three times. Then a reviewer reads the change. Ask me before the pull request is opened. After it is opened, wait for the checks, fix what fails, and tell me when it is ready to merge. If it came from a ticket, move the ticket to In review.\n\nProduction bug. It starts from an error report sent to an incoming address (our error tracker posts there) or from a bug ticket. First reproduce it: find the failing code, write down the steps, and write a test that fails for the same reason. If it cannot be reproduced, ask me for what is missing and stop until I answer. Then a builder fixes it so the new test passes. A reviewer reads the fix. Ask me before the pull request is opened. After it merges, run our deploy command [deploy command], wait for it to finish, then have the QA agent repeat the original steps against [production address] and say plainly whether it is fixed. If it is not fixed, tell me and start again from reproduce.\n\nSmoke test. It runs every [weekday morning at 7:00]. A QA agent opens [address], signs in with the test account described in the repository's notes, and tries the main flows: [flows]. It reports each one as works or fails with a screenshot. If everything works, finish quietly. If anything fails, tell me and start a Production bug run with what it found.\n\nThe foreman sends error reports and bug tickets to Production bug, everything else that describes new behaviour to Feature, and asks me when it cannot tell which project something belongs to. Use one builder, one reviewer, one designer and one QA agent for the whole factory.",
  },
  {
    id: 'feature-factory',
    name: 'Feature factory',
    line: 'Turns a prompt, a ticket or a milestone into a working, tried feature.',
    text: "This factory builds features for [projects].\n\nWork starts from something I type, a ticket assigned to me in the tracker, or the tickets of a milestone I name, one run per ticket.\n\nOne workflow, Feature. A planner writes a short plan: what will change, in which files, and how it will be tried. Ask me to approve the plan, and let me send it back with a note. If the change is visual, a designer draws it and waits for my \"Looks right\" before anything is built. A builder implements it with tests. A QA agent runs the app and tries the feature as a user would, reporting each claim as works or fails; failures go back to the builder, at most three times. A reviewer reads the change. Ask me before the pull request is opened, then wait for the checks and fix what fails. Move the ticket to In review when the pull request is open.\n\nThe foreman asks me when a request is too vague to plan, rather than guessing.",
  },
  {
    id: 'bug-desk',
    name: 'Bug desk',
    line: 'Takes error reports and bug tickets all the way to a deployed, re-checked fix.',
    text: "This factory fixes bugs in [projects].\n\nBugs arrive at an incoming address (our error tracker posts each new error there) and as bug tickets in the tracker. I can also type one in.\n\nOne workflow, Bug fix. Reproduce first: find the failing code, write the steps, and add a test that fails for the same reason. If it cannot be reproduced, ask me for what is missing and wait. A builder fixes it until the test passes. A reviewer reads the fix. Ask me before the pull request is opened. Wait for the checks and fix what fails. After the merge, run [deploy command] and wait for it. Then a QA agent repeats the original steps against [production address] and reports whether it is really fixed; if not, tell me and go back to reproduce.\n\nThe foreman ignores reports that are plainly duplicates of a run already under way and says so, and asks me which project a report belongs to when it cannot tell.",
  },
  {
    id: 'tickets-to-pull-requests',
    name: 'Tickets to pull requests',
    line: 'Each ticket assigned to you becomes a tried pull request.',
    text: "This factory works the tickets assigned to me for [projects].\n\nEvery ticket assigned to me in the tracker starts a run in the project it belongs to.\n\nOne workflow, Ticket. Move the ticket to In progress. A builder implements it with tests. A QA agent tries it and reports what works; failures go back to the builder, at most twice. A reviewer reads it. Open a pull request, wait for the checks and fix what fails, then move the ticket to In review and comment with a summary and how it was tried. Ask me only when the ticket is unclear or the change is larger than the ticket suggests.",
  },
  {
    id: 'ticket-triage',
    name: 'Ticket triage',
    line: 'Collects tickets, groups duplicates, and revisits blocked work each week.',
    text: "The tracker files many tickets for [projects]. Some are duplicates, and some are not actionable yet. Collect new and updated tickets into a tickets collection as they arrive.\n\nRun a quiet triage workflow each morning. Read unseen tickets, group the ones that need the same work, mark them seen, and record which groups are blocked and when to check them again. Start one run per actionable group and record its run ID. If a later ticket belongs with work still in progress, send that run a note while it can still include the ticket. Start separate work when it is too late to add it.\n\nEvery week, check the blocked tickets again and start groups that are ready. When a group is ready for review, propose a comment and a move to In review on its tickets.",
  },
  {
    id: 'design-studio',
    name: 'Design studio',
    line: 'Design requests are drawn, approved by you, then built and tried.',
    text: "This factory handles design work for [projects].\n\nRequests are typed by me or come from tickets labelled design.\n\nOne workflow, Design. A designer draws the change, light and dark, and shows me the drawings; wait for my \"Looks right\", and redraw from my words when I send it back. A builder then builds exactly what was approved. A QA agent opens it in a browser, compares it with the drawings, and reports differences. Ask me to look at the built result before the pull request is opened.\n\nUse one designer for the whole factory; each repository's own design notes file says what is specific to it.",
  },
  {
    id: 'smoke-tests',
    name: 'Smoke tests',
    line: 'A QA agent tries your product\'s main flows on a schedule and reports what broke.',
    text: "This factory checks that [product] still works.\n\nIt runs every [weekday at 7:00] and whenever I start it by hand.\n\nOne workflow, Smoke test. A QA agent opens [address], signs in with the test account described in the repository's notes, and tries: [flows]. Each is reported as works or fails, with a screenshot. If everything works, finish quietly. If anything fails, tell me with what was seen, and write a bug ticket draft I can approve.",
  },
  {
    id: 'maintenance',
    name: 'Maintenance',
    line: 'Dependency updates, security patches and flaky tests, one small pull request each.',
    text: "This factory keeps [projects] healthy.\n\nIt runs every [Monday at 6:00].\n\nThree workflows. Dependencies: check for outdated packages, update one group at a time, run the tests, and open one small pull request per group; skip major versions and list them for me instead. Security: check for known vulnerabilities in dependencies, patch them, run the tests, and open a pull request marked security; tell me at once about anything critical. Flaky tests: look at recent failed pipelines, find tests that failed and then passed on retry, fix the cause rather than adding a retry, and open a pull request.\n\nEvery pull request is reviewed by a reviewer before it is opened. Ask me only for major upgrades.",
  },
  {
    id: 'release',
    name: 'Release',
    line: 'Changelog, version bump, full checks, your approval, publish.',
    text: "This factory releases [product] from [project].\n\nIt starts when I ask, or every [second Thursday].\n\nOne workflow, Release. Write the changelog from what merged since the last release, in plain words a user would understand. Bump the version. Run the full checks with [check command]. A QA agent installs the build and tries the main flows. Show me the changelog and the results and ask me to approve. On approval run [publish command], wait for it, and confirm the published version is the new one. If any step fails, stop and tell me; never publish without my approval.",
  },
  {
    id: 'code-review-desk',
    name: 'Code review desk',
    line: 'Reviews pull requests you were asked to review and hands you the review to post.',
    text: "This factory reviews pull requests for [projects].\n\nA run starts for each pull request I am asked to review by name.\n\nOne workflow, Review. A reviewer reads the change and the discussion, without building or running tests, and writes findings: what is wrong, why, a fix, and whether it blocks. Hand me the review to edit and post. When the author pushes changes, check the earlier findings again and say which are fixed.",
  },
  {
    id: 'apps-on-one-platform',
    name: 'Apps on one platform',
    line: 'Several similar repositories sharing the same specialists.',
    text: "This factory is for my [iOS] apps: [projects].\n\nWork is typed by me, or comes from tickets for any of these projects.\n\nTwo workflows. Feature: design when visual (wait for my \"Looks right\"), build, try it in the simulator, review, ask me before the pull request. Bug fix: reproduce with a failing test, fix, try it, review, pull request.\n\nUse one designer, one builder, one QA agent and one reviewer for all of these projects. What is specific to one app lives in that repository's own notes file for each role, and lessons about one app go there, not to the shared agent.\n\nThe foreman works out which app a request is about from its words, and asks me when it cannot tell.",
  },
];

export const starterById = (id: string): FactoryStarter | null => FACTORY_STARTERS.find((s) => s.id === id) ?? null;

/**
 * What choosing a starter does to the description box: an empty box (or one holding exactly that starter) is filled at
 * once; any other text waits for the person to choose between theirs and the starter's.
 */
export function starterFill(current: string, starter: FactoryStarter): { kind: 'fill'; text: string } | { kind: 'ask'; text: string } {
  const now = current.trim();
  return !now || now === starter.text.trim() ? { kind: 'fill', text: starter.text } : { kind: 'ask', text: starter.text };
}
