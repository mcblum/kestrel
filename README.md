<p align="center">
  <img src="Brand/exports/icon-128.png" alt="Kestrel" width="80" height="80" />
</p>

<h1 align="center">Kestrel</h1>

<p align="center"><strong>One workspace for your coding agents.</strong></p>

<p align="center">
  Run Claude Code, Codex, and OpenCode on <strong>macOS, Windows, and Linux</strong>.<br />
  Give agents a task, follow their work across repositories, and review changes in one place.
</p>

<p align="center">
  <a href="#download-kestrel"><strong>Download Kestrel</strong></a>
  · <a href="#get-started">Get started</a>
  · <a href="https://kestrelapp.ai/docs/">Docs</a>
  · <a href="DEVELOPMENT.md">Build from source</a>
  · <a href="https://kestrelapp.ai">Website</a>
</p>

![Kestrel showing a checkout fix across App, API, and Docs, with two code reviews in the sidebar and a decision waiting for your input.](Brand/screenshots/workspace.jpg)

## One task across three repositories

> “Checkout takes four seconds. Find out why and fix it. I don’t know which repo it’s in.”

Start in the app project. The agent traces the delay to a pricing request, asks an agent in the API project to fix it, and brings in a Docs session to update the reference. Each session uses its own project’s instructions, tools, and environment.

Kestrel links the three sessions in a **workstream**. You can see what’s running, answer a question that’s holding up the fix, and review each change in context.

## Download Kestrel

Choose the latest stable build for your computer.

| Platform | Download | Installation |
| --- | --- | --- |
| macOS · Apple Silicon | [Disk image (.dmg)][mac] | Open the disk image and drag Kestrel to Applications. The app is signed and notarized. |
| Windows · x64 | [Installer (.exe)][windows] | Run the installer. Windows SmartScreen may show a warning because the installer is unsigned. |
| Linux · x64 (Ubuntu or Debian) | [Debian package (.deb)][deb] | Open the package with your software installer. Install a newer package to update. |
| Linux · x64 (portable) | [AppImage][appimage] | Make the file executable and run it. Requires FUSE 2 and unprivileged user namespaces. |

[mac]: https://starfish.nationalmachine.io/kestrel/releases/-/releases/permalink/latest/downloads/Kestrel.dmg
[windows]: https://starfish.nationalmachine.io/kestrel/releases/-/releases/permalink/latest/downloads/Kestrel-Setup.exe
[deb]: https://starfish.nationalmachine.io/kestrel/releases/-/releases/permalink/latest/downloads/Kestrel-amd64.deb
[appimage]: https://starfish.nationalmachine.io/kestrel/releases/-/releases/permalink/latest/downloads/Kestrel.AppImage

## Get started

1. **Choose an agent.** Kestrel includes Claude Code and can sign you in during setup. If you prefer Codex CLI or OpenCode, install it separately. Kestrel detects installed agents and can also sign you in to Codex.
2. **Add a project.** Choose a local repository and start a session. Kestrel gives each Git session its own branch and worktree so you can run tasks in parallel.
3. **Describe the outcome.** Try “Trace the checkout request and show me where it spends the most time.” Review the agent’s findings, ask for a fix, and inspect the diff alongside the conversation.

To work with pull requests, sign in with `gh` for GitHub or `glab` for GitLab. The [Kestrel docs](https://kestrelapp.ai/docs/) cover setup and workflows.

## From ticket to merge

- **Start with a ticket.** Open assigned issues from GitHub, GitLab, Jira Cloud, or Linear, or pick up an earlier conversation imported from Claude Code, Claude Desktop, Codex, OpenCode, or a claude.ai export.
- **Answer everything from one page.** **Feed** collects what your sessions need from you, longest waiting first, then what they finished. Read each post and approve, answer, reply or review a design right there, whichever agent asked and whichever of your computers it runs on. Hide a post to come back to it later: it stays hidden on every computer until something new needs you.
- **Keep track of parallel work.** View two sessions side by side or see how they connect in **Overview → Visualizer**. When you return, **Bearings** summarizes what changed and what needs your attention.
- **Review and ship.** Check diffs, run commands in the terminal, or test the app in a browser beside the conversation. Review findings before posting them. Autopilot can monitor CI and merge a pull request under the rules you approve.
- **Work across devices.** With optional Kestrel Connect, follow sessions and answer prompts from another computer or your phone. A Linux worker can keep tasks running while your laptop is closed.

## Build, contribute, or get help

Found a bug or have an idea? Open an issue in this repository. For bugs, describe what you expected and what happened. Include your Kestrel version, your operating system and its version, and the agent you used.

Want to work on Kestrel? The **[development guide](DEVELOPMENT.md)** covers running from source, the demo workspace, configuration, tests, and the project layout. **[Release documentation](RELEASING.md)** explains packaging, signing, and updates.

Development happens on GitLab, and this GitHub mirror follows merges. Issues and pull requests are welcome here. Accepted changes are applied upstream and arrive in the next sync.

## License

Kestrel is open source under the **[GNU AGPL v3](LICENSE)**.
