# Bottleneck

**[bottleneck.sh](https://bottleneck.sh)** · See what your coding agents need from you, across every project and tool.

Bottleneck tracks the work your coding agents do as tasks in a project, and shows which ones are waiting on you. The [CLI](cli/README.md) is a terminal board that tracks Claude Code and Codex sessions. The desktop app adds more control over running, checking, and merging work.

The desktop app runs local Codex, Claude, Grok, Antigravity, and OpenCode CLIs against your repos in parallel. Each task can run in its own Git worktree. Custom-command execution is planned.

See [app/README.md](app/README.md) to run the app and [data architecture](docs/app-v1/data-architecture.md) for persistence and execution boundaries.

## Current development status

As of 2026-10-18, this is a pre-release local app. The board, project creation,
recoverable task composer, task detail, saved agent preferences, and activity
use the real validated API and SQLite store. Codex and Claude CLI adapters run
queued tasks under global/per-project limits, with cancellation, interruption
recovery, replies, and recorded-session continuation. Personal page mods support
hot reload, copy/paste installation, editing, and sharing.

Native permission-mode controls, task-local Shift+Tab cycling, and live tool
approval cards are implemented with a required provider sandbox in every mode
except Full Access and OpenCode’s per-task unsandboxed mode. See
[agent limits](docs/app-v1/agent-limits.md) for provider and verification limits.
Tasks can run in [their own Git worktrees](docs/app-v1/worktrees.md) and merge
when approved. Structured interactive questions, live steering within a turn,
enforced budgets, a terminal attached to each task, pipelines/automations,
MCP/headless access, cloud sync/execution, and release packaging remain future
work.
The bundled Terminal mod opens a local shell in the task's project folder inside
a task workspace. Elsewhere it uses the folder set in Settings → General, which
defaults to your home folder. Terminal is enabled by default; you can
turn it off in Settings → Mods.
The bundled Code Diff mod shows pending file changes, or compares any two branches. Click the line counts in
Task Detail to open it alongside the task.
The bundled [Git Visualizer](docs/app-v1/mods.md#git-visualizer) shows a project’s
commit history as a graph of branches and merges. Enable it in Settings → Mods.
The bundled [Performance](docs/app-v1/mods.md#performance) mod shows CPU, memory, and other metrics, and
which tasks, apps, and processes are using them.
The built-in Files pane browses the task’s checkout, opens linked Markdown and code
beside the conversation, and edits text files inside the checkout.
The desktop app displays task references as short labels such as **Task 123455**.
Task Detail copies the full `bottleneck-task#<uuid>` reference. Paste it into a
prompt or reply to link to the task, or pass it to `bottleneck tasks` to read it
from the terminal.
An [epic](docs/app-v1/epics.md) groups a project's tasks under a shared goal. Its page shows
its notes, progress, and every task, and copies a `bottleneck-epic#<uuid>` reference that
links the same way. Read one from the terminal with `bottleneck epics`. Reply `/delegate` to a task
to have its agent [split a plan into draft tasks](docs/app-v1/epics.md#splitting-a-plan-into-tasks),
each with a suggested model you can change before starting it.
The bundled Notes mod is a pane for Markdown notes with a preview. In a task's workspace
it opens that task's notes and saves them as you type. In a workspace tab, closing the
pane discards the note.
The experimental journal is off by default. Turn it on in Settings → Experimental, then
press ⌘J on any page to add a thought or to-do to a Markdown file that agents in General
can review with you. Press ⌘J again to open and edit the journal, and Esc to close it.
Press ⌘B (Ctrl+B on Windows/Linux) to open or close Bot beside the current view.
The **Inbox** beside Settings shows pending approvals, failures, and completed runs,
including work finished while the app was closed. It follows the project filter:
select a project or group to see only its items, or **All projects** to see
everything. It opens on **Unread**. Opening a task from the board or inbox marks its current items read.
Choose **All** to see read items and run history.
Toasts tell you when an agent finishes or needs you. Click a single-task toast to
open the task, or ⌘-click (Ctrl-click on Windows/Linux) to open it in a new
workspace tab named after the task.
In **Settings → Notifications**, choose which actions show an in-app toast, set
how long toasts stay on screen, and optionally turn on system alerts while the app
is in the background.
After a long break, Bot continues a large conversation in a fresh session with its recent
messages, which uses less than resending everything. Choose Keep full context to resend it, or
New topic to start fresh at any time.
The scope below includes goals that are not implemented yet.

## Principles

- **Tracking comes first.** Bottleneck keeps each task's status right and shows what needs you. The desktop app is for when you also want to run, check, and merge the work.
- **Use any agent tool.** Sessions started outside Bottleneck can be tracked, but not fully controlled.
- **Local-first, ready to sync.** Domain records and persisted preferences live in local SQLite, with device-local paths kept separate for future sync. Mod source and provider session files stay on disk.
- **Every page is a frontend.** Built-in pages and user-made pages use the same public API. There are no special internal paths.
- **A small core.** Anything that isn't part of the core loop is cut, or left for users to build as a mod.

## Repository layout

| Directory | What it is |
|---|---|
| `app/` | Electron desktop app |
| `cli/` | [Terminal board and agent hooks](cli/README.md), written in Go |
| `docs/` | Architecture and mod documentation |

Each part owns its tooling. The Electron app's JavaScript code, Zod contracts, and pnpm tooling live inside `app/`, with no root JavaScript workspace.

The CLI is a Go program that builds and tests alone. It uses the same local database as the app, and neither depends on the other. Installing the CLI from the app is planned.

## Desktop app scope

- Projects: a repo, plus optional extra directories
- Tasks on a board, with a clear status lifecycle. Columns, Task Detail actions, and what happens when a card moves are yours to change. Named workflows let a project or group of projects have its own columns, rules, and buttons, and all of them still show on one board. Workspace shows several tasks and mods side by side in split panes, and offers a Task List pane ordered by most recent activity.
- A dispatcher that runs agents in parallel, with global and per-project limits
- An agent adapter layer: Codex, Claude, Grok, Antigravity, and OpenCode are implemented; custom CLI templates follow
- An optional git worktree for each task
- Session resume, steering, and answering an agent's questions
- A live terminal for each task
- Effort budgets, with turn, cost, and token caps
- Basic cost and usage display
- Pipelines, automations, and filters, in a simplified form
- Theming and the mod system (see below)

## Architecture

### Data model

- One local SQLite store, accessed through built-in `node:sqlite`, for domain records and persisted UI preferences (no `localStorage`). Mod source and provider-owned session files remain on disk; live process handles remain in memory.
- Every syncable domain record has a UUIDv7 id, `createdAt` and `updatedAt` timestamps, a `deletedAt` soft-delete marker, and an origin `deviceId`. Device-local and bookkeeping rows have their own shapes.
- Timestamps are UTC Unix epoch milliseconds, so last-write-wins is a number compare and matches the time inside a UUIDv7.
- Names are camelCase in TypeScript, JSON, and the API, and snake_case for SQLite columns (`createdAt` is stored as `created_at`).
- Migrations are numbered and versioned. No ad-hoc `ALTER` checks.
- The data is normalized:
  - `task` holds the intent: project, title, prompt (`body`), status, tags, and provider/model/effort preferences. Draft nulls inherit task → project → app defaults at first queue entry; assigned null model/effort values leave the choice to the CLI. The project stays fixed after the first run starts; provider, model, and effort can change between turns.
  - `run` holds one agent attempt: provider, model preference, session, cost, tokens, timing, and exit reason. `cli-default` records an unspecified model, not a measured model identity.
  - `event` holds the activity timeline.
  - `artifact` holds branches, worktrees, diffs, and attachments.
- The planned sync boundary includes projects, tasks, runs, events, artifacts, and settings, including namespaced mod preferences. Repo, worktree, and CLI paths stay in device-local records. Mod code distribution and provider-session files need separate decisions; storing settings does not sync those files.
- A transactional change log/outbox prepares for future sync; no sync engine is implemented. Field-level last-write-wins is the starting direction, with merge and transport details still open.
- A built-in **General** project holds tasks outside repositories, so `task.projectId` stays required. Any existing folder can be a project; Git is not required.

### App internals

- Task services and the execution store coordinate status changes and transactional events. Board moves use `tasks.move`, which does what the [column or button](docs/app-v1/data-architecture.md#board-columns) is set to do; the dispatcher starts each run. Pipelines and automations are not implemented yet.
- Task/run status and recovery metadata persist in the database; in-memory maps hold live process handles. Cancellation holds a slot until process close, and crash recovery does not silently resume work.
- The public domain API uses typed, validated IPC with sender checks. Narrow desktop capabilities and mod-frame messages have their own reviewed contracts. Main-process code is split into domain services.
- The renderer currently uses small navigation/data hooks and API polling. Subscription schemas exist, but database change push, router libraries, and query-cache libraries are not implemented.
- Native agent permission policy is a per-task setting. Codex app-server, Claude host controls, and ACP for Grok, Antigravity, and OpenCode handle live approvals. Full Access and OpenCode run without a sandbox. The footer distinguishes selected, pending, and effective modes. See [agent limits](docs/app-v1/agent-limits.md) for remaining containment and verification limits.
- Electron uses `sandbox: true`, context isolation, sender-validated IPC, external links limited to `http`/`https` without embedded credentials, file links from agent output that reveal code and app launchers instead of opening them, and navigation blocking. Fuses, signing, and notarization remain release work.
- Vitest covers contracts, persistence, services, execution, mods, and selected renderer behavior. Electron end-to-end coverage remains planned.

## Mods

Mods are **frontend-only, personal customization**, closer to VS Code settings plus user CSS than to a mod marketplace. There is no public marketplace.

### Implemented capabilities

- **Pages and navigation:** Bundled and personal mods run in sandboxed frames with the same manifest, SDK, and public domain API. The board, task detail, composer, settings, and the [Browser pane](docs/app-v1/browser.md) remain in the shell for now.
- **Themes:** the shell passes CSS design tokens and appearance flags into each frame. A mod styles its own page; global user CSS and mod-contributed theme editing are not implemented.
- **Actions through core:** declared task operations can trigger agent work through the dispatcher. Main checks enabled state, declared operations, versions, and inputs. Frames have no network, Node, Electron, parent-document, or direct shell/filesystem/SQL access.
- **Terminal sessions:** a mod that declares terminal access and is enabled can send commands to a local shell and read its output through the SDK. Bottleneck starts the shell in a project's folder, or the folder set in Settings → General, with your account's permissions. The bundled Terminal uses this same interface.
- **Namespaced storage:** SDK storage uses existing SQLite settings under a namespace derived by main. A mod cannot access core/project settings or choose another mod's namespace.

### How mods work

- A personal mod is a folder in `~/.bottleneck/app/mods/` containing a manifest, self-contained browser JavaScript, and optional CSS. `BOTTLENECK_MODS_DIR` overrides the folder. File edits hot-reload.
- **Settings → Mods** installs one pasted JSON package, edits personal code, copies mods for sharing, enables/disables pages, and chooses which mods new panes list. Settings and app data are excluded from copied packages. Framework code must be compiled before sharing.
- **Delete mod** permanently removes a personal mod's whole source folder and saved mod data after confirmation. Bundled mods can be disabled; other mods and application projects/tasks stay intact.
- The [mod format and SDK](docs/app-v1/mods.md) and [mod authoring instructions](app/src/renderer/mods/AGENTS.md) describe the current boundary. Bundled mods are independent of the board.
- Disabling or reloading a mod keeps persisted settings but unloads unsent in-memory input. Mod-source sync, version-management UI, and compatibility testing are deferred; existing manifest version checks remain.

Other extension points—card fields, toolbar buttons, and filters—remain future
work. Mods can't add board columns; you change those in Settings → Board. Pipelines/automations need their own reviewed
entities and operations before mods can invoke them. The goal is a shared
public domain API; desktop-only operations such as folder picking and mod
installation are trusted-shell capabilities.

## API and versioning

Clients can run mixed versions, so the API must never break older clients without warning. The same rules apply to the local mod API, because user pages are clients too.

These compatibility guarantees apply from the first release. Before release, intentional breaking contract changes are allowed after review, with snapshots updated when a change is intended.

- **Additive by default:** add fields and endpoints freely, and never rename or remove anything in place. Clients ignore fields they don't recognize.
- **Explicit versions:** every request sends its client version and API version as headers (`x-bottleneck-client-version` and `x-bottleneck-api-version`), so versioning works the same over IPC, mod frames, and HTTP. A breaking change goes in a new API version that runs alongside the old one for a deprecation window.
- **Update control, planned:** `meta.versions` currently returns the running app's version as both `minSupportedVersion` and `latestVersion`. Remote version policy, update nudges/blocks, and update delivery are not implemented.
- **Contract tests:** current operation shapes are snapshotted as JSON Schema. Released-client compatibility baselines will be kept once releases exist; intentional pre-release changes require review and snapshot updates.
- **Tolerant sync:** schemas define a version and preserve unknown domain fields, including SQL round trips. Sync payload exchange is future work.
- **One source of truth:** the schema and API contract live in `app/src/contract/` as Zod schemas.

## License

[MIT](LICENSE)
