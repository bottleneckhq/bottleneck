# Bottleneck

**[bottleneck.sh](https://bottleneck.sh)** · See what your coding agents need from you, across every project and tool.

Bottleneck puts coding-agent work on one board. Use the terminal board to track Claude Code and Codex sessions or start new ones. Use the desktop app to queue work, review changes, and merge tasks from Git worktrees.

Bottleneck is a **source-first preview**. The CLI and desktop app run independently and can share a local SQLite database. If you use them together, build both from the same checkout and restart both after updating. The desktop app [updates an installed CLI](cli/README.md#stay-up-to-date) for you when it starts. The [database upgrade](docs/app-v1/data-architecture.md#contracts-and-storage) for agent switching prevents older clients from writing to the shared database.

## Try the CLI

Install Git, Go 1.26 or later, and Make. Add `$HOME/.local/bin` to your `PATH`. Install tmux if you want agents to keep running when you leave their sessions. Install and authenticate Claude Code or Codex before starting an agent task.

```sh
git clone https://github.com/bottleneckhq/bottleneck.git
cd bottleneck/cli
make install
bottleneck
```

Press **n** to write a task, type **#** to choose an agent, and press **Ctrl+R** to start it. The board shows when the agent is working, needs you, or has changes to review.

To track interactive Claude Code and Codex sessions you start in other terminals, run `bottleneck install`. This adds hooks to supported agent settings and backs up the settings it changes. Run `bottleneck uninstall` to remove the hooks and keep your tasks. In the desktop app, **Settings → General → Track terminal sessions** does both, and installs the CLI first if you have Go. See the [CLI guide](cli/README.md) for setup and troubleshooting.

## Try the desktop app

Install Git, the Node version in [`app/.nvmrc`](app/.nvmrc), and the pnpm version in [`app/package.json`](app/package.json). From the checkout root:

```sh
cd app
pnpm install --frozen-lockfile
pnpm dev
```

Install and authenticate a supported agent CLI. Open the project filter and select **+ Create project**. Choose a folder, open **New task**, write a prompt, and select the agent. Click **Queue** and open the card to follow its activity.

The desktop app can run Codex, Claude, Grok, Antigravity, and OpenCode through local CLIs. Antigravity requires macOS. [OpenCode](app/README.md#running-an-opencode-task) requires an explicit per-task choice to run without a sandbox. **Full Access** also runs without a sandbox.

The [desktop guide](app/README.md) covers setup and troubleshooting. You can [customize the board](app/README.md#customize-the-board), group tasks in an [epic](docs/app-v1/epics.md), and use [worktrees](docs/app-v1/worktrees.md) to keep changes separate. Named workflows let a project or group have its own columns and rules. Open **Inbox** to catch up on requests and completed runs, and reply [`/delegate`](docs/app-v1/epics.md#splitting-a-plan-into-tasks) to a task to split its plan into draft tasks.

## Browser and workspace tools

Open [Browser](docs/app-v1/browser.md) or Files beside a task to review a page or edit files. The bundled [mods](docs/app-v1/mods.md) include Terminal, Code Diff, Git Visualizer, Notes, and Performance.

## Local data and agent access

Bottleneck stores tasks, prompts, activity, and attachments under `~/.bottleneck/data` by default. Agent CLIs handle authentication and can send prompts and context to their providers. Their CLI settings and your selected permission mode govern what each agent can access. See [agent limits](docs/app-v1/agent-limits.md) for provider-specific behavior and [data architecture](docs/app-v1/data-architecture.md) for storage boundaries.

## Contribute and get help

- [Contributing guide](CONTRIBUTING.md) for setup, checks, and how to propose changes.
- [GitHub Issues](https://github.com/bottleneckhq/bottleneck/issues) for usage questions, bugs, and proposals.
- [Security policy](SECURITY.md) for private vulnerability reports.
- [Architecture overview](docs/app-v1/overview.md) and [mod authoring guide](docs/app-v1/mod-authoring.md) for working on or extending the project.

## License

[MIT](LICENSE). See the [desktop icon credits](app/README.md#icon-credits) for third-party artwork.
