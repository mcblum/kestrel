<p align="center">
  <img src="Brand/exports/icon-128.png" alt="Kestrel" width="80" height="80" />
</p>

<h1 align="center">Kestrel</h1>

<p align="center"><strong>One workspace for your coding agents.</strong></p>

<p align="center">
  Claude Code, Codex, and OpenCode. Your tasks, projects, tickets, and code reviews. One place to follow the work.
</p>

<p align="center">
  <a href="https://starfish.nationalmachine.io/kestrel/releases/-/releases/permalink/latest/downloads/Kestrel.dmg"><strong>Download for Mac</strong></a>
  · <a href="https://kestrelapp.ai">Website</a>
  · <a href="https://kestrelapp.ai/docs/">Docs</a>
  · <a href="#get-started">Get started</a>
  · <a href="DEVELOPMENT.md">Build from source</a>
</p>

<p align="center"><sub>Apple Silicon · Signed &amp; notarized · Automatic updates · Open source</sub></p>

![Kestrel showing a checkout fix across App, API, and Docs, with two code reviews in the sidebar and a decision waiting for your input.](Brand/screenshots/workspace.jpg)

<p align="center"><sub>An example workspace: one checkout fix, three connected sessions, and one decision for you.</sub></p>

## Follow the task, across repositories

> “Checkout takes four seconds. Find out why and fix it. I don’t know which repo it’s in.”

Ask once. The app session investigates the frontend, delegates the pricing fix to a session in the API project, and asks a Docs session to update the reference. Each works with its own project’s instructions, tools, and environment.

A **workstream** keeps those conversations connected. Follow the whole task, see what is still running, and step in when an agent needs your judgment.

## A workspace for the whole job

- **Run your coding agents together.** Use your existing Claude Code, Codex, and OpenCode accounts. Git sessions get their own worktrees and branches, and project instructions and files travel with the work.
- **Keep active work in view.** Split the workspace into two panes, group pinned sessions, and see how sessions connect in **Overview → Visualizer**. Bearings summarizes recent outcomes and open work. Save a follow-up checklist and start individual items or run the list as linked sessions.
- **Review and ship.** Inspect diffs, open a terminal or browser beside the conversation, and manage GitHub and GitLab pull requests. See review requests assigned to you, review findings before posting them, and choose when review happens in a PR workflow. Autopilot can follow CI through merge with the workflow choices you approve.
- **Start from a ticket or shared knowledge.** See assigned tickets from GitHub, GitLab, Jira Cloud, or Linear. Give sessions a shared knowledge repository and approve proposed additions before Kestrel opens a pull request.
- **Bring your earlier conversations.** Import sessions from Claude Code, Claude Desktop, Codex, and OpenCode, plus chats and Projects from a claude.ai export. Continue a conversation or ask an agent to file it.
- **Work across devices with optional Kestrel Connect.** Follow sessions and answer prompts from another computer or your phone. Use a Linux worker node to run sessions and delegated work while your Mac is away. Switch between Connect accounts from the sidebar. Connect encrypts conversation data between your devices.

## Get started

1. **[Download Kestrel for Mac](https://starfish.nationalmachine.io/kestrel/releases/-/releases/permalink/latest/downloads/Kestrel.dmg)** and move it to Applications.
2. **Have an agent ready.** Claude needs no install: Kestrel includes Claude Code, and first-launch setup can sign you in (signing in to the Claude desktop app alone is not enough). Codex CLI and OpenCode are installed separately; Kestrel can sign Codex in too. First-launch setup checks what is available.
3. **Add a project and start a session.** Describe what you want to accomplish. Kestrel keeps the conversation and its working copy together.

For GitHub or GitLab pull requests, also sign in with `gh` or `glab`. Kestrel requires a Mac with Apple Silicon and checks for app updates automatically.

See the **[Kestrel docs](https://kestrelapp.ai/docs/)** for setup and workflow guides.

## What's new

**[Stable 0.0.36](whats-new/0.0.36.md)** adds split workspaces, follow-up checklists, grouped pins, and PR workflows with a choice of when to review.

**[0.0.37 beta](whats-new/0.0.37.md)** adds shared card controls, live review activity, a choice about approving fixes, and configurable session inactivity timeouts. Opt in under Settings → General → **Get beta versions**.

## Build, contribute, or get help

Found a bug or have an idea? Open an issue in this repository. Include what you expected, what happened, your Kestrel and macOS versions, and the agent you were using.

Want to work on Kestrel? The **[development guide](DEVELOPMENT.md)** covers running from source, the demo workspace, configuration, tests, and the project layout. **[Release documentation](RELEASING.md)** explains packaging, signing, and updates.

Development happens on GitLab, and this GitHub mirror follows merges. Issues and pull requests are welcome here; accepted changes are applied upstream and arrive in the next sync.

## License

Kestrel is open source under the **[GNU AGPL v3](LICENSE)**.
