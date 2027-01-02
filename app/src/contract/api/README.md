# Data API (`#api`)

The data API contract used by built-in domain UI and mods, and intended for
future MCP/cloud clients. Operations are data: a name, an input schema, and an
output schema. There is no transport here. The desktop implements validated
IPC; MCP/HTTP and cloud sync are not implemented.

This module lives in `app/src/contract/api` and is imported as `#api` by app code. Like `#schema`, it is TypeScript source consumed by the app's bundler, with no separate package build step.

## Calls

`tasks.delete({ id })` archives the task and returns it with `deletedAt` set.
It disappears from `tasks.list`, and `tasks.get` returns `not_found` for its ID.
Its history and files are kept.

Native task execution permissions add four operations:

- `tasks.execution({ id })` returns native modes, selected/effective/pending
  state, the local live run ID, sandbox acknowledgement, and pending requests.
- `tasks.setPermissionMode({ id, mode })` validates the native ID and saves or
  requests a mode change. It never starts an inactive task.
- `tasks.resolveApproval({ id, requestId, decision, note? })` resolves one exact
  local request with `allow` or `deny`. Notes are bounded follow-up messages;
  a request with `canAllow: false` cannot be approved. Stale/cross-task IDs reject.
  Denying a `question` request skips it.
- `tasks.answerQuestion({ id, requestId, answers })` answers one pending
  `question` request. `answers` maps every question ID in the request's
  `questions` to one value (or several for `multiSelect`). A value must be an
  option label unless the question `allowsOther` free text, up to 100,000
  characters per value. Answers are
  recorded as a `user.answer` event, with `secret` answers hidden; they are not
  follow-up replies. A plan approval records only its "Plan approved" reply.

A non-secret question can outlive its run: `tasks.execution` then returns it
while the top-level `runId` is null. Answering or denying it queues a
`user.message` reply that resumes the session. To pause a live question, send
`tasks.update` with `status: "needs_input"` and `needsInputReason: "question"`.

All four return the same execution state, defined in `execution.ts`. Each
request carries `questions`, empty except for native questions Bottleneck can
answer.
Selected mode is a preference; effective mode requires native acknowledgement.

Task worktrees add two operations. Both return the state in
`workspace.ts`:

- `tasks.workspace({ id })` reports whether the task uses a worktree, its branch
  and target, its phase, unmerged work, and the last error. It returns no paths.
- `tasks.merge({ id })` starts merging a task in Pending approval, or a Done task
  with unmerged work. It returns once the merge starts. The task keeps
  its status when its changes land, so they can be verified before it is marked
  done. With nothing to merge, it becomes Done. Conflicts and failed checks queue a reply instead.
  To choose where the task goes once its changes land, use `tasks.move` with `action: "merge"`.

`tasks.diff({ id, compare? })` returns a bounded preview of Git changes. Without
`compare`, they are the changes counted by `tasks.changes`. `compare` can instead
choose another branch, the latest turn, or one commit, from those
`tasks.diffOptions({ id })` lists, or uncommitted changes: all of them, or only the
`staged` or `unstaged` ones. `{ kind: "branches", base, compare }` shows what one listed
branch has committed since it split from another. It needs only the repository, so it
works without pending changes or a worktree. Each file has a repository-relative `path`, nullable
`previousPath` for renames or copies, and nullable `patch` with unified hunks
or change metadata. `truncated` indicates the preview reached its limits.

`tasks.diff`, `tasks.diffFile`, `tasks.diffOptions`, `tasks.branches`,
`tasks.branchConflicts`, and `tasks.setBranch` take an optional `directory`:
the folder name of an extra directory with its own worktree.
Without it they use the project folder. `tasks.workspace` and `tasks.changes` list
the task's worktrees in `directories`, where a null `directory` is the project folder.

`tasks.diffFile({ id, path, compare? })` returns one file of that diff with every
unchanged line in its `patch`, which is null over 2 MiB. `file` is null for a path
that is not in the diff, so this can't read unchanged or ignored files.

`projects.diff`, `projects.diffFile`, and `projects.diffOptions`
do the same for a project's folder without a task. Their optional `directory` picks one of
the project's extra directories, by a name from `projects.directories({ id })`. That lists the
project's Git checkouts on this device as `{ directory, name }`, where a null `directory` is the
project folder. It leaves out folders outside Git and ones in a checkout already listed, and
never returns a path. The diff operations return
`projectId`, show uncommitted changes without `compare`, and reject `turn`.
For a `commit` comparison, the full ID can name any commit reachable from a
local ref or HEAD. `projects.diffOptions` still lists the latest commits on
the checked-out branch for the Code Diff picker.

`API_VERSION` is `1`.

Every request includes:

| Header                      | Value                                            |
| --------------------------- | ------------------------------------------------ |
| `x-bottleneck-api-version`    | Decimal `API_VERSION`                            |
| `x-bottleneck-client-version` | The caller's version (app, mod, or other client) |

`meta.versions` returns `minSupportedVersion` and `latestVersion` so a client can nudge or block without shipping a new build.

Currently both values are the running app's version. Server-controlled policy
and update nudges/blocks remain future work.

`createClient({ transport, clientVersion })` checks input and output with the operation schemas. `transport` is `(request) => Promise<unknown>`. The host implements it (IPC, HTTP, or in-process).

`eventsSubscriptionSchema` is the timeline subscription. Notifications use `eventsNotificationSchema`. It is push, not a request/response operation. `afterId` resumes after that event.

These subscription schemas do not imply an implemented push transport; current
renderers poll the list operations.

`events.list` returns live events for a live task, ordered by UUIDv7 ascending
by default. Optional `order: "desc"` reads the newest events first; `"asc"`
explicitly selects the default order. Its optional `afterId` and `beforeId`
cursors are exclusive bounds, independent of sort order. They may be combined
to read a bounded window. The default page size is 100; an explicit `limit`
must be an integer from 1 to 500. Other list operations have no contractual
ordering.

For a terminal-style timeline, read the initial page with `order: "desc"`, then
fetch older pages with `beforeId` set to the oldest loaded event and the same
order. Reverse those pages for chronological display. Fetch live output with
`afterId` set to the newest loaded event and the default ascending order so a
burst spanning several pages loses no events.

`projects.list` returns the built-in General project (`GENERAL_PROJECT_ID` in
`#schema`) first, then other projects by name.

`projects.create` accepts a local repository path and optional extra directory
paths. These are device-local inputs; they are never included in the returned
project or its syncable record. Core validates that each path is an existing
directory, which need not be a Git repository, before saving the project and
local paths atomically. The project also gets a copy of the user's defaults for new
projects (`projects.defaults`), if any are set.

`projects.update` edits a project's name, default branch, folder, or extra
directories; omitted fields stay unchanged. Paths are validated the same way
and stay input-only. General cannot be edited.

`epics.list` returns epics, oldest first, optionally for one project. An epic is its own
record, not a task: `tasks.list` never returns one, and `tasks.*` operations reject its ID.
`epics.create` and `epics.update` return the epic. `epics.addTask` and `epics.setTask` return
the task, whose `epicId` names its epic. A task's epic must be in the same project.
An epic's optional `branch` is the local Git branch its tasks start from and merge into. It is
read-only here: only the app's own window can set or rename it. `epics.setTask` moves the
task's open worktrees to that branch in the background, when they can move without conflicts.

`tasks.update` with `dependsOn` replaces the list of tasks to finish before this one. New entries must
be live tasks in the same project, and can't already depend on it. Moving a task to another
project clears the list. It doesn't stop a task from being started.

`tasks.create` takes an optional `forkedFrom: { taskId, eventId }`, which continues another task's
conversation from one response. `eventId` is that response's `run.exited` event, and its run must
have completed. The task keeps `forkedFrom`, and `body` is the next message.

`settings.get` and `settings.update` identify a setting by `scope`, `projectId`,
and `key`. App scope requires `projectId: null`; project scope requires a live
project ID. A missing setting returns `{ setting: null }`, distinct from an
existing setting whose `value` is JSON null. Updates preserve the setting's
identity and origin device, and commit the value and outbox entry together.

`board.get({})` returns the Default workflow's `layout`, the `previous` one for undoing the
last save, and a `problem` when the saved layout can't be read, in which case `layout` is the
standard board. `workflows` has the same fields for every other workflow, with its `id` and
`name`. `projectWorkflows` maps each project to the workflow it uses; projects that aren't in it
use Default. `assignments` is what the user chose for projects and groups.

These three operations return the same fields as `board.get`. None starts or stops an agent, and
mods can't call them. `settings.update` rejects the settings they write.

- `board.save({ layout, moves, workflow? })` replaces the Default workflow's layout, or that of
  `workflow: { id, name }`, which is added if its ID is new. `moves` says where the cards of each
  removed column go. It rejects a layout that would strand cards or loop agents. A column's
  name, `tone`, and `show` change in every workflow that has it.
- `board.assign({ target: { kind, id }, workflowId })` chooses the workflow of a `project` or
  `group`. Null clears the choice.
- `board.deleteWorkflow({ id })` deletes a workflow other than Default, and every choice of it.

A column's optional `finishRules` and `needsInputRules` send cards to different columns when
their agent stops. See [board columns](../../../../docs/app-v1/data-architecture.md#board-columns).

`tasks.move({ id, columnId, discardUnmerged? })` moves a card to a column of its project's
workflow and does what
that column does when a card arrives: nothing, run the agent, finish the task, or stop
the agent. It returns the task, and the state of the merge it started or null. A card
with work to merge stays where it is. Finishing a task whose unmerged work would be
deleted fails without `discardUnmerged: true`.

`tasks.update` changes a task's status directly, and its card goes to the column for that
status; the live dispatcher treats a manual change to Working as a queue request under
concurrency limits. Defaults are
captured at first queue entry. The optional `projectId` input moves an unstarted
task to another live project, preserving its identity and timeline. The project
cannot change after a run has started, even after restart. Provider, model, and
effort can change before the first run and between runs. Working tasks and
queued follow-ups reject preference changes; queued tasks that have never
started may still change them. Project changes commit with their timeline and
outbox entries.

A started task can move to `claude`, `codex`, or `grok`. Changing `provider` clears
`model` and `effortLevel` unless they are given. `context` says what the next turn keeps:
`full` resumes a session, `summary` has the previous agent write a note first, which uses
its quota, and `new` sends recent messages. When a choice isn't possible, `new` is used.
Without `context`, a new model resumes the session and a new provider gets `new`.
`interrupt: true` allows the change while the app's agent is working: it stops that turn and
queues the task. See [switching model or
agent](../../../../docs/app-v1/data-architecture.md#switching-model-or-agent).

`tasks.respond({ id, message, attachments?, comments?, citations? })` records a
trimmed `user.message` event and queues an idle non-draft task, preserving task
intent. The message may be empty only when the reply carries images, diff
comments, or citations. `citations` (up to 20, also accepted by
`conversations.send`) are `{ excerpt, comment? }`: a passage of an earlier
response as Markdown, and what the user says about it. The agent reads each as a
quote followed by its comment.
Replies during a turn wait for success; failed turns require retry.

`attachments.create({ filename, dataUrl })` saves a PNG or JPEG data URL,
resized for agents, and returns an upload `{ id, filename, mediaType, byteSize }`.
Pass uploads as `attachments` to `tasks.create` or `tasks.respond` (up to 10;
each can be sent once) to record them as `attachment` artifacts.
`tasks.update({ id, attachments, ... })` appends uploads to the original prompt
of an existing draft that has never started. The update can also queue the
task in the same transaction. The original prompt can have up to 10 images total.
`attachments.read({ id })` returns an image as a data URL, and
`attachments.list({ taskId })` returns a task's attachment artifacts.

`agents.catalog` provides live Codex, Grok, Antigravity, and OpenCode discovery and currently bundled Claude
choices.
`agents.usage` provides account quota reports when available, with null windows
and detail otherwise. Run token/cost usage is separate.
`usage.report({ range })` totals tokens and estimated cost by period, agent, model, and task
from the Claude Code, Codex, and OpenCode session logs on this device, including
sessions started outside Bottleneck. `1y` is the past 365 days. Totals are
saved by hour, so usage stays after an agent deletes its logs. A null `cost` means the model has no known
price. `taskId` is the task whose run recorded the session. It is null for sessions
without a run, and for tasks `tasks.list` leaves out: archived tasks and Bot chats.

`system.metrics({})` reads this computer's CPU, memory, GPU, network, disk space, battery, and
processes. A metric the computer can't report is null. Processes have a name, app, and
the `taskId` of the task whose agent started them, but no path, arguments, or user. `cpuPercent` is 100 for
one full core. Nothing is sampled between calls, and calls within a second share a sample.

Mod calls additionally enforce enabled state and manifest-declared operations.
Their `settings.*` calls are restricted to app scope and rewritten by main to
the caller's namespace. [The mod contract](../../../../docs/app-v1/mods.md)
defines that boundary. Manifest/frame/package schemas and trusted desktop
preload calls are separate contracts; they are not added to this operation
snapshot. There is no `pipelines.run` operation or pipeline entity yet.

## Compatibility after release

Before the first release, reviewed breaking edits are allowed and snapshots record intentional changes. After release, inside one API version:

- Add fields and operations freely.
- Do not rename, remove, or retype an existing field or operation.
- Do not make an optional input required.
- Clients ignore fields they do not recognize.

A breaking change is a new `API_VERSION` that runs beside the old one for a deprecation window.

`contract.test.ts` snapshots each operation's input and output as JSON Schema, using Zod's `toJSONSchema`. The test fails if an existing shape changes. Update that snapshot only when the contract change is intentional.
