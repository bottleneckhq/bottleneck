# Bottleneck desktop architecture

The [desktop app](../../app/README.md) and [CLI](../../cli/README.md) can run independently. They share a database, so a change to one can affect the other even when only one is running. An app run from source can also [install the CLI to track terminal sessions](../../cli/README.md#track-sessions-from-other-terminals) and [keep it up to date](../../cli/README.md#stay-up-to-date).

## Follow a task through the app

1. The React renderer sends a request through the Electron preload bridge. The main process checks the sender and validates domain operations against the [API contract](../../app/src/contract/api/README.md).
2. [Services](../../app/src/main/services/) save the task and its timeline in SQLite. A task records the user's intent. A run records one attempt, and events record messages, commands, and changes over time.
3. When the task first enters the queue, agent preferences resolve from the task, then the project, then app defaults. The [dispatcher](../../app/src/main/execution/dispatcher.ts) starts work when global and project limits allow. Moving a card to the queue doesn't guarantee an immediate start.
4. A [provider adapter](../../app/src/main/agents/) runs a local CLI in the project folder or a [task worktree](worktrees.md). The app can show approval requests and questions. Support varies by provider and [permission mode](agent-limits.md).
5. The renderer polls for updates. Opening a task shows its saved activity. A follow-up can resume a recorded session or use saved messages when a session is unavailable.

Live process handles stay in memory. On restart the app checks for interrupted runs. It doesn't automatically resume an abandoned session.

## Board actions and agent changes

The desktop board calls `tasks.move`. A column has an arrival action, and a Task Detail button can perform its own action. The [board rules](data-architecture.md#board-columns) apply across projects. The CLI keeps its own five columns.

After a task starts, its project stays fixed. [Switching agents or models](data-architecture.md#switching-model-or-agent) can resume a session or start a new one with context from earlier turns. Switching the same agent into or out of Full Access during a supported run stops the process and queues a continuation. See [agent limits](agent-limits.md) for session requirements and provider exceptions.

## Shared data

The app uses Node's built-in `node:sqlite`. The [Go store](../../cli/internal/store/) has its own queries and a copy of the app's migrations. Either client can write while the other is open. Test storage changes [against both clients](../../CONTRIBUTING.md#make-and-verify-a-change).

The [data architecture](data-architecture.md) describes record shapes, task assignment, replies, and migration history. Project paths, worktree paths, and CLI locations are device-local. Provider sessions and personal mod source stay on disk. The transactional outbox records changes for possible future sync. There is no sync service.

## Mods and the desktop shell

The shell owns the board, task detail, composer, settings, and [Browser pane](browser.md). Bundled and personal mods run in sandboxed frames. Both use the public SDK, receive theme variables, and can persist namespaced settings in SQLite.

Review a mod's code and declared operations before enabling it. A mod can request agent work through task operations. Terminal access lets a mod send commands to a shell running with your account's permissions and read the output.

See [mod implementation](mods.md) for the host boundary and [mod authoring](mod-authoring.md) to build a personal mod.

## API and versioning

The [Zod schemas](../../app/src/contract/schema/) and [operations](../../app/src/contract/api/) define the domain contract. The desktop implements IPC. HTTP and cloud clients are future work.

Before release, breaking changes require owner review and intentional snapshot updates. After release, changes within an API version must be additive. Keep existing fields and operations, their types, and optional inputs compatible. Breaking changes need a new version alongside the old one during a deprecation window. These rules also cover mod clients.

Contract tests snapshot operation inputs and outputs as JSON Schema. Check the diff before committing a snapshot update. `meta.versions` currently reports the running app's version as both the minimum supported and latest version.
