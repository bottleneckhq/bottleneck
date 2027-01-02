# ![Bottleneck](docs/images/banner.svg)

[Bottleneck](https://bottleneck.sh) is a desktop board for coding agents. Queue tasks across projects, see which agents need an answer, and review their changes before you merge.

## Run from source

This preview runs from a local checkout. Install Git, [Node.js 22.16.0](app/.nvmrc), and [pnpm 10.33.4](app/package.json), then run these commands in a terminal.

```sh
git clone https://github.com/bottleneckhq/bottleneck.git
cd bottleneck/app
pnpm install --frozen-lockfile
pnpm dev
```

The desktop window opens on the board. To launch it again, run `pnpm dev` from `bottleneck/app`. If Electron failed to download, run `pnpm exec install-electron` there and try again.

## Run your first task

1. Install and sign in to a supported agent in your terminal. For example, if you have Codex installed, run `codex login`. Bottleneck also supports Claude Code, Grok, Antigravity (macOS), and [OpenCode](app/README.md#running-an-opencode-task).
2. On the board, press **P** to open the project picker. Choose **+ Create project** and select a local project folder.
3. Open **New task**, select your agent, and try a prompt like “Find the tests for this project and explain how to run them without changing any files.”
4. Click **Queue**. When the agent starts, open its card in **Working** to follow the commands it runs and read its replies.

![Example board with tasks in Drafts, Working, Needs input, Review, and Done. A question about the default date range is waiting for an answer.](docs/images/board.png)

## Work across projects

- **Find what needs you.** Choose **All projects** and open **Inbox → Needs attention** to see questions, failed runs, and reviews. Click **Needs attention** again to put the oldest first. Open a task to reply or request another change.
- **Run tasks in parallel.** Give each task its own [Git worktree](docs/app-v1/worktrees.md) so agents can edit the same repository independently. Inspect changes in **Code Diff**, test them in **Terminal**, and merge when ready.
- **Break down a larger change.** Ask an agent for a plan, then reply [`/delegate`](docs/app-v1/epics.md#splitting-a-plan-into-tasks) to turn it into draft tasks. Group related tasks in an [epic](docs/app-v1/epics.md).
- **Set up your workspace.** [Customize board columns and actions](app/README.md#customize-the-board) or open [Browser](docs/app-v1/browser.md), Files, or [Notes](docs/app-v1/mods.md) alongside a task.

## Local data and agent access

Bottleneck stores tasks, prompts, activity, and attachments under `~/.bottleneck/data` by default. Agents can send prompts and project context to their providers. **Full Access** runs without a sandbox. OpenCode requires you to accept unsandboxed execution for each task. See [agent permissions](docs/app-v1/agent-limits.md) and [data storage](docs/app-v1/data-architecture.md).

## Contribute and get help

- [Desktop guide](app/README.md) for setup, shortcuts, and troubleshooting.
- [Contributing guide](CONTRIBUTING.md) for setup, checks, and how to propose changes.
- [GitHub Issues](https://github.com/bottleneckhq/bottleneck/issues) for usage questions, bugs, and proposals.
- [Security policy](SECURITY.md) for private vulnerability reports.
- [Architecture overview](docs/app-v1/overview.md) and [mod authoring guide](docs/app-v1/mod-authoring.md) for working on or extending the project.

## License

[MIT](LICENSE). See the [desktop icon credits](app/README.md#icon-credits) for third-party artwork.
