# Current data architecture

Verified against the source on 2026-10-18, including the current activity
pagination changes. This records existing behavior and boundaries. See
[the API reference](../../app/src/contract/api/README.md), and
[the mod contract](mods.md).

## Contracts and storage

The source of truth is the Zod domain model in
`app/src/contract/schema/` (`#schema`) and operation definitions in
`app/src/contract/api/` (`#api`). SQL repositories translate camelCase fields
to snake_case columns. There is one SQLite database per app profile, opened
through built-in `node:sqlite`. The default is `~/.bottleneck/data/bottleneck.db`,
shared with the [CLI](../../cli/README.md); `BOTTLENECK_USER_DATA` overrides the folder
in both. `db/data-folder.ts` copies data there once from Electron's
application-data directory, where earlier builds kept it. A single-instance lock
prevents duplicate app instances, but the CLI can write at any time, so don't
assume a record is unchanged between transactions.

The CLI has its own storage code in Go. It writes the same task, run, event, and
change-log records, and runs the same migrations. Set `BOTTLENECK_CLI_REPO=../cli`
when running the app's tests to compare the two, and add `-u` to
update the CLI's migrations.
Migrations only add. If one can't work alongside older versions, it must also set
`min_migration` in `meta` to its own ID. Runs with `origin: "external"` belong to
sessions outside the app; see `services/external-runs.ts`. Either program can end the
other's run to continue its task, so
the app stops an agent whose run was ended elsewhere. A `user.message` event with a run
ID was typed in a terminal during that turn, and is never sent again as a reply.
When a Codex terminal turn reports its model, the CLI saves it on the run and task so
the next desktop reply can resume that session on the same model. At startup, the
desktop also restores missing task models from older Codex terminal runs when no
later model choice was recorded.

| Data                  | Current storage and boundary                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Projects              | Syncable identity/name/default branch; project IDs are required on tasks; General has a fixed ID                                                                                     |
| Tasks                 | Syncable intent (`title`, `body`), status/reason, assigned provider/model/effort preferences, and a list of `tags`                                                                   |
| Epics                 | Syncable title and notes (`body`) for a collection of tasks in one project; each task names its epic in `epicId`. An optional `branch` in `extra` names the Git branch they share    |
| Runs                  | Syncable attempts with provider, model preference, effort budget shape, session ID, timing, usage, and exit reason                                                                   |
| Events                | Syncable timeline: task changes, user/agent messages, commands, errors, and run markers                                                                                              |
| Artifacts             | Contract and SQL table for branch/worktree/diff/attachment metadata; image attachments and [task worktrees](worktrees.md) implemented                                                |
| Settings              | Syncable JSON values keyed by scope, nullable project ID, and key; includes persisted UI preferences and mod storage                                                                 |
| Project/device data   | Local `project_device_local` rows: repository and extra directory paths                                                                                                              |
| Other device paths    | Local `artifact_device_local` and `cli_executable_device_local` rows for absolute worktree and CLI paths                                                                             |
| Device-local metadata | Local `meta` table: persistent device ID, remembered run PIDs (`execution.process.<runId>`), CLI theme settings (`cli.themes`), and the CLI composer's unsent draft (`cli.composer`) |
| Usage history         | Local `usage_device_local` rows: tokens and estimated cost by hour, provider session, and model, copied from the session logs agents keep on this device                             |
| Change log            | Local outbox entries identifying changed entities; no uploader, merge engine, or replay protocol yet                                                                                 |
| Journal               | Local `~/.bottleneck/app/journal.md`, not in SQLite; the app adds notes at the top and saves edits from the journal pane, and the user and General's agents edit it                  |
| Mod code              | Manifest, browser JavaScript, and optional CSS files in personal mod folders; bundled assets ship with the app                                                                       |
| Provider sessions     | Provider-managed local files, referenced by run session IDs; not copied by storing the run                                                                                           |

Syncable records have UUIDv7 IDs, UTC epoch-millisecond `createdAt`/`updatedAt`,
nullable `deletedAt`, and origin `deviceId`. Origin device does not itself
assign future execution. Device-local rows use entity/device keys and no
tombstone. Local bookkeeping rows such as migration history and the change
log are not syncable domain records and do not have the common record shape.

A task's `updatedAt` orders and ages it by its conversation. It moves to the
current time when the task is created, a draft's prompt or images change, a run
is requested, starts, or ends, the agent asks something, or the user replies or
answers. Progress messages during a run don't move it. Any other change, such as a
card move, a merge, archiving, or a title, tag, or agent change, adds 1 ms: the card
keeps its place, and views still see a change. The app decides this in
`services/tasks.ts` and the CLI in `store/records.go`; change both together. The edit's timeline event and change
log entry hold its real time, so future sync must not resolve task edits by
`updatedAt` alone.

Syncable schemas preserve unknown fields, and their SQL tables have an
`extra` JSON column. Known device-path field names are rejected in syncable
records. This guards the typed record boundary; arbitrary JSON settings,
event text, and agent output are not automatically scrubbed of paths.
Their eventual cloud treatment still needs review.

Numbered migrations are transactional and checksummed. `0001-initial.ts`
creates the tables; mods, replies, and activity pagination reuse them.
`0002-task-tags.ts` adds the JSON `tags` column to tasks.
`0003-resume-cache.ts` adds the device-local resume cache.
`0004-worktree-sources.ts` adds the nullable, device-local `source_path` to worktree
paths; see [task worktrees](worktrees.md#implementation).
`0005-epics.ts` added an earlier epic design, and `0006-simple-epics.ts` drops its
table and index. Epic membership is saved in task `extra`. Both require an updated
app and CLI. Epics stayed marked task records until `0009-epics-table.ts` moved them to
their own table; it also requires an updated app and CLI. See [epics](epics.md).
`0007-task-archive.ts` raises the minimum compatible migration to 7. Earlier
clients can mistake an archived task for a deletion and remove its files.
Update and restart both programs before archiving from either one.
The agent conversation is a General task with `conversation`
in `extra`; `tasks.list` and the CLI leave it out. `ui.agentSeenAt` records the last reply seen.
`0008-usage-history.ts` adds the device-local usage history.
`0010-agent-switch.ts` changes no tables. It raises the minimum compatible migration to
10, because an earlier CLI sets a task back to its first agent when it queues it. Update
the app and CLI together.
`0011-task-forks.ts` also changes no tables. It raises the minimum to 11, because an earlier app
or CLI would start a forked task without the conversation it came from.
Do not rewrite applied migrations: add the next numbered migration when a
reviewed storage change needs one.

## Usage history

Agents delete their session logs; Claude Code does so after 30 days by default. Main
therefore saves what `usage.report` reads from them in `usage_device_local`, with one row
per hour, provider session, vendor, and model. Rows hold token counts, estimated cost, and
session IDs, never prompts or paths. They stay on the device, outside the outbox, and are not
pruned. Task links are not stored: each report finds them from the session IDs.

Every report saves the hours it read. Main also saves 30 seconds after startup and every six
hours, so history builds without opening Usage. That save reads from the hour in the
`usage.saved_through` `meta` key, or a year back the first time. The key moves forward only
when every agent's logs could be read and saved.

For each agent and hour, a report uses either the logs or the saved rows, whichever has more
tokens, and never adds them. Agents delete logs one session at a time and can copy responses
into a later session's log, so adding them could count a response twice. Cost is saved
because it depends on each prompt's size, which totals lose. While an hour's logs remain, its
cost follows current prices; after that it keeps the last one. The CLI's Usage page reads only
the logs.

## Mutation and execution ownership

Renderers use the public API through the preload; they do not access SQLite.
Main's task service owns task mutations and writes each task change, its event,
and both change-log entries atomically. No-op edits do not emit duplicate
events. `tasks.delete` and the CLI archive a task by setting its `deletedAt`
tombstone and recording `task.archived`. The task drops out of live task queries
and execution. Archiving keeps the task record, runs, history, attachments, note,
workspace layout, worktrees, and branches. Legacy deletions without the archive
event still qualify for worktree and attachment cleanup. Project creation writes identity and local
paths together, logging only the project record. Setting updates preserve ID
and origin device and commit their outbox entry in the same transaction.

Task status changes use `tasks.update`. Entering `needs_input` requires a reason;
leaving clears it. At the live handler, moving an inactive task to Working
requests Queued, and only the dispatcher starts its attempt. Dispatcher and
execution-store code coordinate status changes through the task service.
There is no separate queue/approve command API or installed state-machine
library. Moving a card on the board uses `tasks.move`; see below.

### Board columns

A card's column and its task's status are separate. The status is what the agent
is doing, and the dispatcher, merging, recovery, and the CLI depend on its six
values. Columns belong to the user. `app/src/shared/board-layout.ts` holds the rules
that main and the renderer share.

A **workflow** is a complete layout: columns, their order, rules, instructions, and
buttons. The app setting `board.layout` holds the Default workflow, and each other one has
its own `board.workflow.<id>` setting. `board.assignments` holds the workflow chosen for
projects and project groups. A project uses its own choice, then its group's, then Default;
a choice whose workflow is gone counts as none (`workflowIdFor` in
`app/src/shared/workflows.ts`). Main reads all of this through
`repositories/workflows.ts`, and every task follows the layout of its project's workflow.

Workflows share columns by ID. The board shows each column once, for the workflows of the
projects in view (`mergeLayouts`): the first workflow keeps its order, and each extra column
goes after the one it follows in its own workflow. So a column has the same name, `tone`, and
`show` in every workflow, and saving one copies those to the others in the same
transaction. Two different columns can't have the same name, even in different workflows.
Everything else about a column belongs to one workflow. A card can be dragged only to
columns in its own workflow, and `tasks.move` refuses others.

Assigning or deleting a workflow writes no task, and never starts or stops an agent. A card
whose `placement` names a column the new workflow doesn't have shows in the column for its
status, and returns if that workflow is chosen again.

In Edit board, the workflow map shows the draft's columns, arrival actions,
Task Detail actions, and the usual moves during an agent run. Solid arrows are
automatic moves, and dashed arrows involve the user. Select a column to edit
its rules and inspect its default statuses and outgoing routes. Changes in
**Board column order** move the map's columns immediately, and its arrows follow
their configured destinations. **Where cards go** sets the six default destinations.

A column's `show` is `always`, `withCards` (only while it has cards), `hidden` (a
narrow strip with a count, shown even without cards so that cards can be dropped on
it), `collapsedWhenEmpty` (that strip while it has no cards, and a full column once it
does), or `never` (nothing on the board, even with cards). A column that never shows
still follows its rules, and its cards stay in it.
The editor marks columns that won't appear on the board based on their visibility
and card counts. Select an off-board column and choose **Always show this column**
to make it visible when you save, even if it has no cards.

The order of `columns` is the workflow's order, left to right. A column with
`stacked: true` shares its neighbor's place on the board and is shown below it: the
previous column, or the next one with `stackUnder: "next"`. This lets Queued come
before Working and still sit below it. **Position on board** sets both fields.
Moving a column keeps it below the same neighbor while the two are still side by side.

`layout.landing` names the column for each status. A card in any other column has
`placement: { columnId, status }` in its task's `extra`. A placement counts only
while its `status` matches the task's, so a program that changes the status without
knowing about columns can't leave a card behind. It also has to name a column that agrees on
whether the task is done, since workflows can differ. The CLI also removes the placement
when it changes a status. The app's task service sets it in the same transaction as
the status change. While an agent works in a column that runs agents, its card stays
there, unless that column is where queued or working cards go. When it finishes, the
card goes where the first matching rule in the column's `finishRules` sends it, then to the
column's `whenFinished`, or to the landing column for `pending_approval`.

`finishRules` and `whenFinished` can name a column that finishes tasks. The task service then
marks the task done in the same transaction, but only when the turn is known to have left
nothing to merge, and the dispatcher removes its empty worktrees. Finishing a task deletes its
unmerged work, so one with changes to merge, or whose changes couldn't be read, waits in the
landing column for `pending_approval`. That column can't be one that finishes tasks. Changes in
a project folder, without a worktree, stay there and don't hold a task back.

A rule is `{ when, to }`. `when` has a `kind`, so later conditions can carry their own values.
Rules that name a missing column are skipped.

| List | `when` | Matches |
| ---- | ------ | ------- |
| `finishRules` | `{ kind: "merge", unmerged }` | Whether any of the task's worktrees has changes to merge. A task without one has none |
| `finishRules` | `{ kind: "folder", changed }` | Whether the project folder's repository has uncommitted changes, whoever made them. Only for tasks without a worktree. Matches neither value when Git can't read the folder |
| `needsInputRules` | `{ kind: "reason", reason }` | The task's `needsInputReason`. Failed turns count as `question` unless their message is about signing in or permission |

The dispatcher reads what a turn left (`workspaces.turnOutcome`) after saving its worktree, and
passes it through the execution store to the task service, which places the card in the same
transaction as the status change. It isn't part of the `tasks.update` API. If it can't be read,
or the user or another program finishes the task, `finishRules` don't apply.

`needsInputRules` count only on the column where working cards go, and also cover a queued
task that can't start. Other agent columns keep a card that needs input, so it still follows
their rules when it finishes. A reply from any column these rules name queues the task, as from
the usual one. These rules can't lead to a column that finishes tasks.

The CLI doesn't read the layout. A card whose turn ran in a terminal goes to the landing
column for its status, whatever the column's rules or `whenFinished` say.

`tasks.move` does what the column does when a card arrives, or the `action` it is given:

| Arrival  | Effect |
| -------- | ------ |
| `none`   | Moves the card. A done card, or a stopped one that needed input, is marked for review, or becomes a draft if it never ran |
| `run`    | Queues the task. If it has run before, the column's instructions are sent as a `user.message` with `data.boardColumnId` |
| `finish` | Marks the task done. Never merges, and fails if that would delete unmerged work, unless `discardUnmerged` is set |
| `stop`   | Stops the agent and returns the task to Draft |

A column's `buttons` appear in saved order above the reply box in Task Detail. A button stores a label, an
`action`, and `to`, the column the card goes to. The action is one of those above or `merge`,
and replaces what `to` does when a card arrives: a button that only moves a card to a column
that runs agents starts none, while dragging the card there does. Only `finish` and `merge`
can send unfinished cards to a column that finishes tasks.

`merge` starts the merge the user approves. The card stays where it is until its changes land,
then goes to `to` in the transaction that records the merge. It is marked done if that column
finishes tasks, and otherwise waits for review there; `to` can be the button's own column. The
destination belongs to that one merge, so a merge that stops, or sends conflicts to the agent,
leaves the card alone and the button is pressed again. `tasks.merge` has no destination.

`main: true` marks the button that is highlighted and pressed
with ⌘⇧↵; without it, that is the first. While the main button can't act, the shortcut does
nothing, except that a main Merge with nothing to merge gives way to the button that marks the
task done. `renderer/src/board/task-buttons.ts` leaves out buttons that can't
act on the task yet.

Layouts saved before buttons had an action are upgraded when read (`upgradeLayout`). Each
button takes its column's arrival action. One that led to a finishing column, which used to
merge too, becomes a Merge that leaves the card in place and a Done, if the column has room.

Arrival actions
run only when the user moves a card, or when an agent finishes successfully and its card
changes column. A finished agent can start only a column that has instructions. The
execution store asks for that after it records the end of the run. A column runs an agent
once per card this way until the user replies to the card or moves it. The limit is read from
`task.moved` events, so it survives a restart. `board.notice` events explain in the
activity why a column didn't start its agent.

Choosing a board preset preselects where to move cards from a removed column when
all of its cards share a destination in the preset. You can change that destination
before saving. Choose a destination if the cards would go to different columns.

`board.save` is the only way to write a layout, for Default or the workflow it is given. It
rejects one that has no column to run agents or finish tasks, strands cards, loops agents, or
has nowhere for finished cards with unmerged changes to wait. Unusual orders only warn in the editor. Cards in a removed column move in the
same transaction. Saving never starts or stops an agent. An unreadable layout shows
the standard board and stays saved until the user replaces it. `settings.update` refuses every
key named here, and mods can't call `board.save`, `board.assign`, or `board.deleteWorkflow`.

Native permissions add four operations: `tasks.execution` reads selected,
pending, and effective mode plus local pending requests; `tasks.setPermissionMode`
saves or requests a native change; `tasks.resolveApproval` decides one exact
request; `tasks.answerQuestion` answers one native clarifying question. Answers
are stored as `user.answer` events (secret values hidden), which the next turn
does not resend as follow-ups. They do not replace status changes through `tasks.update` or replies
through `tasks.respond`. Approval waits use task `needs_input`/`permission` and
run `needs_input` while retaining the process and concurrency slot. Follow-up
messages during a wait stay pending and do not queue a competing attempt.
Resolution commits its audit/status/note changes before releasing the callback.
Requests expire on process loss or cancellation and cannot be replayed after
restart. A non-secret question is also saved in the project-scoped
`tasks.<id>.pausedQuestion` setting while it is pending. If its process ends,
`tasks.execution` returns it with a null `runId`. Answering it atomically saves
a `user.message` event marked `data.answersPausedQuestion`, clears the setting,
and queues the task; the marker keeps the paused run's prompt from being sent
again. A new run clears the setting. See [agent limits](agent-limits.md).

Defaults resolve from task, project, then app when a task first enters Queued.
The task stores the assignment; an event with `data.agentAssigned: true`
distinguishes assigned CLI defaults from unresolved draft nulls. A started
task keeps its project. Its agent, model, and effort can change between turns; see
[Switching model or agent](#switching-model-or-agent). Claude choices are saved as exact versions; aliases from
older releases are replaced at launch. A task with no chosen model runs the newest
Opus. When Claude reports the exact model at startup, the run and task save it and
later turns stay on it. At launch, older tasks that saved only an alias take the
version from recorded activity, cache observations, or the Claude transcript.
A task whose version can't be found keeps its alias, and its finished card shows
no version. Moving to another version is an explicit model change. Before the first run, `tasks.update` may change
`projectId` to another live project; the task, timeline, and outbox commit
together. Task identity and prior timeline records remain intact. Agent, model, and
effort are editable before the first run and between runs. Working tasks and queued follow-ups
reject those changes, unless `interrupt` stops the running turn to make them. The title can change in any status. A queued task with no started run remains editable.
When no explicit
model was selected, the run records `cli-default`; that is not a measured
model identity. Unreported cost remains null, and budget caps currently stay
null rather than being enforced.

Runs and process IDs are persisted, while the dispatcher holds live process
handles in memory. Cancellation holds the slot until process close. Recovery
marks abandoned work interrupted and retains slots for remembered PIDs that
may still exist. It does not automatically resume provider sessions or signal
an unverified process.

## Conversation and activity

Replies use `tasks.respond`, rather than rewriting the original task body or
creating a separate conversation table. Each trimmed message becomes a
`user.message` event. Saving the message, queueing an idle task, and associated
outbox writes are atomic. Deleted tasks and never-started drafts reject
replies; a stopped task returns to Draft but keeps its conversation, so a reply
re-queues it like any idle task. Pending replies
on Working/Queued tasks wait; after a successful turn, waiting messages cause
another queued turn. Failed work requires an explicit retry.

Selecting text in a response offers Cite, which adds the passage to the unsent
reply with an optional comment. A selection is turned back into Markdown, so task
references and links keep their targets. The sent `user.message` event keeps them
in `data.citations`, and the agent reads them as quotes after the message.
Antigravity's responses can't be cited, since the text could reach another agent.
The CLI's task history shows only a reply's message, not its citations.

Task references use `bottleneck-task#<uuid>`, with the task's full UUIDv7. Task
Detail and the **Copy task link** context menu item copy this form. Prompts, replies, and agent messages keep the reference
as text. The copy button under an agent response copies its Markdown source, so
links and references still work when pasted. The shell turns references into links, including inline code references
and Markdown links with a task reference as the destination. The default link
label and the tooltip of Task Detail's copy button show the same six-digit number derived
from the UUID. Custom Markdown link text takes precedence. Links use the full
UUID to open the task from the local board, or report that it is unavailable.
Copying selected text that includes a link writes out its reference, so it still works when
pasted. A link with custom text copies as `[text](reference)`.
The dispatcher explains the syntax to agents when it sends a prompt containing a reference,
and General's and Bot's instructions explain how to cite one. The CLI accepts the
reference in any task ID argument.

Epic references use `bottleneck-epic#<uuid>` and work the same way: the epic's page copies
them, links read "Epic" and a number, and they open the epic. `bottleneck epics` accepts them,
as does `--epic` on `add` and `edit`. Other task arguments reject them, and `bottleneck epics`
rejects task references.

Images pasted or dropped into New task, a draft task's prompt, or a reply are uploaded with
`attachments.create` and stored as `<data folder>/attachments/<id>.<ext>` on that
device. Saving them with `tasks.create`, `tasks.update`, or `tasks.respond`
records an `attachment` artifact in the same transaction. Its `eventId` is the
reply's `user.message` event, or null for the original prompt. `tasks.update`
appends images to the original prompt of a draft that has never started, up to
10 total. Each turn sends the
images for the prompt it sends: the original prompt's on a first turn, the
pending replies' on a resumed session (plus those of a retried turn, recorded
in `run.started` data as `attachmentIds`), and all of them when the
conversation is rebuilt without a session. Adapters pass them through native
image input. At launch, the app deletes unsent uploads older than a week when
no saved New task or reply draft references them. A deleted task's reply draft
keeps its unsent images through the same one-week recovery period as its sent
images. After that period, the app removes the sent image files and their
artifact records stay with the deleted task. Image bytes do not sync.

The paired browser review prototype stages screenshots through the attachment
service. It creates and queues the task through the task service and commits the
local submission receipt in the same SQLite transaction. The receipt tracks
retries on this profile and stays outside the sync outbox.

The latest `run.started` event's ID is the durable cursor separating replies
included in that attempt from later messages. Its `data.prompt` and
`data.continuation` allow failed follow-ups to retry after restart. Continuation
resumes only a session recorded for this task from the same provider and device; it never
selects the provider's latest session. Without a usable session, core rebuilds
context from task intent and saved user/agent messages. Provider-owned session
files remain local even though the run contains their session ID.

Switching a running task into or out of Full Access waits for the old process
to exit. The dispatcher records the exit, saves the new task permission mode,
and queues a continuation together. The existing session ID and worktree carry
over to the next run. A switch still waiting for process exit is held in memory.
Stopping the task during that wait cancels the switch.

Task Detail shows the last request’s input size for resumable Claude and
Codex sessions. While an agent runs, the execution store records the latest
main-session usage in `resume_cache_device_local`, keyed by task, device,
provider and session. These observations stay out of activity and the outbox.
Compaction clears the counts until the next request. Run totals remain separate.

The private read-only desktop IPC call resolves the exact session eligible
to resume. Claude uses the locally observed response time and a single reported
five-minute or one-hour lifetime. Read-only hits inherit the last known
lifetime for the same model. Older sessions and missing lifetimes can use
Claude’s transcript. Codex uses the last request’s input count, which already
includes cache reads. For older Codex sessions without a snapshot, Bottleneck
reads up to 4 MiB from the end of the unique matching local rollout. Its tooltip dates historical hits because the stream
provides no expiry. Opening the gauge launches no process and writes no records.

Task Detail shows Codex's latest reported active context as a percentage of
the reported model window when both counts are available. These counts travel
in the existing usage events. The run's accumulated token accounting is
separate. Confirmed context compactions from Codex and Claude appear in
activity. The visible conversation remains available after compaction.

In Task Detail, the `/compact` reply command and a standalone `/compact` reply
use the same desktop IPC action. The command appears in the reply's `/` menu
only while the task can compact. The shell sends the task ID and main confirms the
request comes from Bottleneck's own page. The dispatcher resumes the exact local
Codex or Claude session on an idle task and holds an execution slot until
compaction finishes. Compaction leaves the task status, reply cursor, and
attachments in place. Any reply queued in the meantime waits for the provider
to close. Activity shows a temporary "Context compacting…" row while it runs.
Success appears in activity after the provider confirms compaction.

`/delegate` [splits a task's plan into drafts](epics.md#splitting-a-plan-into-tasks) through another
desktop-only IPC call. Main reads the available models and saves a `user.message` whose data has
`delegate`: `{ epic, models }`, where `epic` is `"new"`, an epic's ID, or null. The turn's
`run.started` data repeats it, so a retry or an answered question asks again. Only these turns get
the instructions and model list, so other turns use no extra tokens. The agent ends its reply with JSON in a
`<bottleneck-tasks>` block, because a sandboxed agent can't write to the database itself. Activity
hides the block. The transaction that finishes the run creates the epic, the drafts, and a
`task.delegated` event with `taskIds` and `epicId`. If any of them can't be created, none are, and
the run fails. `execution/delegation.ts` has the instructions and parsing, and
`services/delegation.ts` creates the records. The agent names each task's prerequisites by title;
they are saved as IDs. Drafts are created in plan order, because the queue starts the oldest task
first, with `updatedAt` a millisecond apart the other way so the board shows the first one on top.

A task's optional `dependsOn`, kept in `extra`, lists the tasks to finish before it. An empty list
means it was planned and needs none; without one, its order isn't known. `tasks.update` replaces the
list, and refuses loops and tasks from other projects. It is advice for the user: the
dispatcher doesn't read it. `shared/task-dependencies.ts` works out the steps and what each draft is waiting
for, and the CLI's `WaitingFor` in `store/records.go` must match. Needing no migration, it is safe
beside an earlier CLI, which keeps the field but doesn't show it.

Task search ranks titles and prompts in the renderer (`task-search.ts`), and the CLI
has the same ranking in `match.go`; change both together. Neither searches replies or
agent messages. A full ID, a copied task link, or at least the first or last eight
characters of an ID puts that task first, within the tasks being searched. Agent search uses desktop IPC, which mods can't call. The shell sends the
agent, the search, and the IDs in scope, and main reads the tasks and runs Claude or Codex once in an
empty temporary folder with tools, MCP servers, hooks, and session saving off. The prompt
holds up to 200,000 characters of titles and prompt openings. Large boards get shorter
openings, then lose the tasks with the oldest activity. Nothing is stored, so these
requests don't appear in the app's usage. The app setting `search.agent` holds
`{ provider, model }`, read by the renderer: a null provider turns agent search off, a null model uses the
provider's smallest, and no value follows the default agent. Hidden agents never search.

### Forking a conversation

The fork button under a completed response, in Task Detail or the Bot pane, asks for a title and
project, then creates a draft with `tasks.create`. The draft's prompt is empty: it is the next
message in the conversation. `forkedFrom` holds the original task's ID and the ID of the
response's `run.exited` event, in `extra`. The main process accepts only completed responses.
In either reply box, choose `/fork` from the shortcut menu or send it on its own to open
the same dialog for the latest forkable response in the loaded conversation.

Task Detail shows the earlier conversation above the fork's own messages, including while
the fork is a draft. It reads each source through the response named in `forkedFrom`, following
that link through nested forks. Replies queued for later turns and tool activity stay out of
this view. If a source is archived or unavailable, Task Detail shows the history it can read.

The conversation is copied when the draft's first turn starts, not when it is created:

- **Kept everything.** Claude and Codex copy the original session up to that response, including
  tool output, into a new session. The original is never changed. `agents/fork-point.ts` finds
  where to cut in the provider's own log, from the time the response finished. The run has
  no session ID until the copy reports its own, so a failed start copies again. The first message
  also names the folder to work in, and tells a copy of Bot's session that it is now a task's
  agent. A slash command is sent without that note.
- **Recent messages.** This is used when the session is on another device, its log is gone, Claude has
  compacted it since, or the draft has another agent. The prompt holds the original request, up to
  12,000 characters of messages before the response, the whole response, and the draft's prompt. Tool output is left
  out. Images sent before the response are included. Grok always starts this way.
  OpenCode and Antigravity refuse, because they shouldn't be sent replayed history.

`agent.forked` records which one happened, shown as a divider. Later turns resume the fork's own
session. A fork can be forked.

The draft keeps the tags, agent, model, effort, and whether the original uses a worktree. It
doesn't copy the permission mode or epic. Forks of OpenCode tasks go to the default agent, or
Claude if the default can't take them. Antigravity's responses have no fork button.
[Task worktrees](worktrees.md#lifecycle) covers what a fork's worktree starts from. The CLI queues
forked drafts for the desktop app instead of starting them.

### Side questions

A reply that starts with `/btw` or `/side`, or the button under a completed response, asks a
question beside the conversation in Task Detail or the Bot pane. The task's agent never sees it.
Asking works while a turn runs or waits on the user. It uses no execution slot, creates no run, and
doesn't change the task's status, activity time, or next prompt. `execution/side-chats.ts` runs
them, and the shell reaches it over desktop IPC, which mods can't call.

A chat is a question and its follow-ups, stored as events with no run ID:

- `side.question` holds the question, and in `data` the agent, any response it is about, and any
  text selected from it. A follow-up's `chatId` is the ID of the chat's first question.
- `side.answer` or `side.failed` holds the outcome, with `questionId`, the chat's own provider
  session, and whether the agent had only recent messages. A question with neither, once the app
  has restarted, is shown as failed.

Code that reads a conversation picks events by kind, so handoffs, forks, and the CLI's
`tasks --history` leave these out. Keep it that way when adding a query.

Claude and Codex answer from a copy of the task's session with its model and effort. From the
button, the copy ends at that response, as for a fork. From `/btw`, it is the whole session,
including what a running turn has done so far. Follow-ups continue the copy. When there is no
session to copy, and always for Grok, the agent gets the recent messages described above, without
images. The default agent answers for OpenCode, and Antigravity has no side questions.

The agent can read files but not change them, since the task's turn may be working in the same
folder. Codex uses its read-only sandbox. For Claude, the sandbox blocks writes and Bottleneck
refuses every tool except those that read, search, or run shell commands. Anything that needs
approval is refused. "Add to reply" puts a question and its answer in the unsent reply.

### Bot's sessions

The Bot conversation can span several provider sessions. A long session resends its
whole context with every request, most of it old tool output, and a return after the
prompt cache expires sends all of it uncached. `conversations.send` therefore replaces
the session when all of these hold:

- the conversation is idle, with no replies waiting;
- its last request had at least 30,000 tokens of context, from `resume_cache_device_local`;
- that request was over an hour ago on Claude, or two hours ago on Codex. Claude's
  longest cache lifetime is one hour. Codex reports none, so two hours is an estimate.
  Other providers record no cache use and keep their session;
- the message isn't a slash command, which acts on the current session.

`context: "new"` starts a new session at any time (**New topic**), and `context: "full"`
keeps the current one (**Keep full context**). Before an automatic fresh start, the pane
says so and offers that choice. Plan approvals and answers to questions always keep
their session, since they don't go through `conversations.send`.

A fresh start saves an `agent.context_fresh` event, shown as a divider, and marks the
reply's data with `freshContext`. The turn's prompt then holds the latest messages, up to
8,000 characters and 4,000 for any one, followed by the new message. It leaves out tool
output and earlier images. Antigravity and OpenCode get only the new message. The
`run.started` data records `fresh`, so a retry can resend that prompt if the turn failed
before its session was saved. The new session also loads Bot's memory file as it is then.
Compacting a cold session would have to read all of it first, so Bottleneck doesn't.

### Switching model or agent

A started task can move to another model, or to Claude, Codex, or Grok. OpenCode and
Antigravity tasks can leave but not be moved to, since neither should be sent replayed
history. The Bot conversation's agent can't change.

A prompt cache belongs to one model, so keeping a session means sending all of it uncached
once. `tasks.update` therefore takes `context` with the new `provider` or `model`:

| `context` | What the next turn gets | Cost |
| --- | --- | --- |
| `full` | A resumed session: the last one that ran on this model, or else this agent's latest. If it missed turns, it also gets the messages since. | The whole session uncached, unless its own cache is still warm |
| `summary` | A new session with a note of up to 1,000 words from the previous agent, and the latest exchange | One read-only turn on the old session and model, cheap while its cache is warm |
| `new` | A new session with up to 12,000 characters of recent messages, and 4,000 for any one | No extra model call |

New sessions also get the original request, the unanswered messages in full, and up to 100
changed file paths. An earlier summary stands in for the turns before it, and a newer one replaces it. Tool output is never copied. When messages were cut, the prompt names
`bottleneck tasks <id> --history`, which prints the rest. Antigravity's replies are left out
of both, since Google objects to sending them to other agents.

The choice is saved as `switchContext` in the data of the `task.updated` or
`task.status_changed` event, so it survives a restart and applies to a retry as well as a
reply. It is pending until the next `run.started`. `execution/agent-switch.ts` works out what
is pending and falls back to `new` when the choice isn't possible. Without a choice, as from
the CLI, a new model resumes the session and a new agent gets `new`. A summary never runs
unless it was asked for.

The dispatcher writes the summary before the run starts. It holds an execution slot, has
120 seconds, and can be stopped with the task. The old session is resumed with every tool
refused, rather than compacted, so switching back loses nothing. Only Claude and Codex can
summarize: Grok fixes a session's sandbox when it is created. The note is saved as
`agent.handoff_summary`, and a retry reuses it. If it fails, `agent.handoff_failed` says why
and the switch goes ahead with `new`. Its usage isn't added to a run, but it appears in the
usage report, which reads the agents' own logs. The run that makes the switch records
`agent.switched`, shown as a divider.

Private desktop IPC returns the possible choices with estimated tokens and API-price cost, and
the one to preselect (`execution/switch-context.ts`). `agent.switchContext` controls that.
Balanced picks:

| | Up to 60,000 tokens | Larger, old cache warm | Larger, old cache cold |
| --- | --- | --- | --- |
| This agent has a session | `full` | `summary` | `full` |
| It has none | `summary` if the old cache is warm, otherwise `new` | `summary` | `new` |

An earlier session whose own cache is still warm on the chosen model is kept at any size.
To recognize that model, the dialog saves the new agent's exact default model, not null.
An unknown size counts as small, and an unknown cache as cold. Codex reports no cache
lifetime, so an hour is assumed.

`interrupt: true` lets `tasks.update` make the change while the app's agent is working (**Stop
and switch**). The task is queued with the change; the dispatcher stops the run, saves its
work, and then starts the new one. The next prompt says the last turn was cut short. A
terminal's turn can't be interrupted this way.

A new agent starts in its own permission mode, and Full Access never carries over. Changing
effort alone keeps the session. On Claude models before Opus 5.5, Sonnet 5.5, Haiku 5.5, and
Fable 5.1 it also drops the prompt cache, and Task Detail says so.

`events.list` defaults to ascending UUIDv7 order, with exclusive `afterId` and
`beforeId` bounds, optional descending order, and a 1–500 limit (default 100).
The activity views load the latest page descending, fetch older pages on
scroll, and poll forward ascending so multi-page bursts are not skipped.
Raw `agent.command` results and `run.usage` events are stored but hidden by task
detail. Task Detail also hides routine task lifecycle, run and session
startup, and permission-mode confirmation events. It groups consecutive
commands from the same run in an expandable count. The renderer polls for activity.

OpenCode writes long replies to activity in entries of up to 16,000 UTF-16 code
units. The final entry carries the reply ending into turn completion so the
[worktree merge subject](worktrees.md) can be extracted.

Task Detail splits activity into turns: one or more messages, then the work and response that
followed. With `ui.collapsePreviousTurns` on, every turn but the latest folds to one line.
A message sent while an agent runs belongs to the next turn, and one typed in that run's
terminal, which has a `runId`, to the current one. The conversation with Bottleneck's agent uses the same turns without folding them.
User prompts, follow-ups, and answers appear in right-aligned message bubbles. Opening an earlier
turn shows its messages above the activity and responses.

Within a turn, completed run progress folds into an expandable count of commands and updates
before the final response, with the elapsed time beside it. The response shows the local finish
time. Other timeline events omit their timestamps.
The renderer uses the saved run timing,
with start and exit event timestamps as a fallback. The summary covers elapsed
time from start to finish. The feed keeps paginating over the raw timeline so
older steps can join an existing summary as they load. It also loads older pages until it has
the prompt of the latest turn.

Board and project task cards derive their previews from existing run and event
records, plus the live request from `tasks.execution` for a permission wait.
The board bounds concurrent preview reads, caches settled results in memory,
and polls the events after the last cursor for active runs.

With **Show warm cache indicators** enabled, the visible board checks the
existing resume estimate for idle Claude tasks updated within the past hour.
A flame beside the relative timestamp marks an estimated cache that still
has time remaining. The flame clears at expiry.

## Existing setting keys

These values use the existing JSON setting schema, not separate SQL tables.
Listing a key here records its current use and is not permission to change
its meaning for existing clients.

A merge target selected before a worktree exists is stored in the project-scoped
setting `tasks.<taskId>.worktreeTarget`. An extra directory appends its folder
name as another segment. The value is a branch name and clears once the new
worktree is ready. Past worktree artifacts keep their merge history.

| Key                             | Scope and meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent.defaults`                | App/project execution defaults; app UI also remembers per-provider model/effort choices in `providerDefaults`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `agent.visibility`              | App; visibility exclusions for providers, models, and permission modes, plus an optional default mode per provider                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `agent.lastPermissionModes`     | App; maps each provider to the native mode last chosen for one of its tasks (`tasks.setPermissionMode`, including New task). New task starts on it if it is visible and the provider has no configured default. When the last-used mode differs from the provider’s usual default, New task saves it on the created task                                                                                                                                                                                                                                                                                                                                                                                                      |
| `agent.switchContext`           | App; `balanced` (default), `most`, or `least`: which way of carrying context is preselected when a started task changes model or agent; edited in Settings → Models                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `execution.limits`              | App; global/per-project integers 1–32, defaults 4/1; edited in Settings → General                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `terminal.folder`               | App; folder where terminals start when a mod passes no project, an absolute or `~/` path, default `~/`; edited in Settings → General                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `terminal.paneFolders`          | App; `{ deviceId, panes: [{ paneId, start, folder }] }`, the folder each Terminal pane was last in when it differs from `start`, its starting folder. Written by main, ignored on other devices, and limited to the 200 most recently changed panes                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tasks.<taskId>.execution`      | Project; per-task `sandbox` (`read-only` or `workspace-write`); missing setting defaults to workspace write                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `execution.worktree`            | Project; `{ enabled, conventionalCommits, conventionalBranches, epicBranchPattern, copyFiles, setupCommand, checkCommand, directories? }` for [task worktrees](worktrees.md). `directories` holds the same three setup fields and an optional `defaultBranch` per extra directory, by folder name. The project folder's default branch is the project's own `defaultBranch`. The commands run on this device outside the agent sandbox, so future sync must not activate them on another device without consent                                                                                                                                                                                                                                                                                                              |
| `projects.defaults`             | App; the `execution.worktree` value that new projects are created with, without `directories`; edited in Settings → Projects. Copied by `projects.create` and the CLI, with `enabled` off outside Git. |
| `tasks.<taskId>.worktree`       | Project; boolean override of `execution.worktree.enabled`, used until the task's first run                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tasks.<taskId>.permissionMode` | Project; `{ provider, mode }` stores a native mode preference. It carries no filesystem/network grants. Approving a Claude plan saves the mode chosen for implementation. Choosing a mode never assigns the task's agent: an unassigned task still resolves its agent, model, and effort when queued, and applies the saved mode only if it resolves to the saved provider. A different provider does not inherit the saved identifier. Moving an unstarted task copies this setting and `tasks.<taskId>.execution` to its new project. Without a saved mode, a legacy read-only setting selects Plan. The provider’s configured default is saved at its first run on the task. Without a configured default, the provider’s usual default applies. |
| `ui.taskComposer`               | App; persisted unsent composer prompt, project, epic, and agent choices; cleared after successful creation. Agent fields the user has not changed (dropdown or `#`), tracked per field in `chosen`, only preview defaults and are created as unassigned nulls. An epic without an `id` is created along with the task                                                                                                                                                                                                                                                                                                                                |
| `ui.taskComposer.lastProject`   | App; project from the last task successfully created in New task, retained after clearing the unsent prompt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ui.taskReply.<taskId>`         | App; unsent task detail reply `{ body, attachments, comments, citations }`, autosaved while typing and null once sent or cleared. Every open view of the task shares it. `comments` are about lines of the task's diff; a mod that declares `comments` can change them through the shell                                                                                                                                                                                                                                                                                                                                                                        |
| `appearance.theme`              | App; current theme preferences                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `board.layout`                  | App; the Default workflow's columns, their rules, and the column for each status. Missing means the standard board. Written only by the board service. |
| `board.previousLayout`          | App; the Default workflow's layout before its last save, for **Undo last save**. Written only by `board.save`. |
| `board.workflow.<id>`           | App; `{ name, layout, previous }` for each workflow other than Default. Written only by the board service, and deleted by `board.deleteWorkflow`. |
| `board.assignments`             | App; `{ groups, projects }`, each mapping an ID to the ID of the workflow the user chose for it. Default has a fixed ID, `DEFAULT_WORKFLOW_ID`. Written only by the board service. |
| `ui.links`                      | App; `{ web, file }`, what a click on a link does, edited in Settings → General. `web` is `pane` (default) or `browser`; `file` is `app` (default), which previews files in Bottleneck when it can, or `defaultApp`. |
| `ui.conversationWidth`          | App; widest the text in a task's conversation gets: `narrow` (88ch), `standard` (110ch, default), `wide` (140ch), or `full` (no limit); edited in Settings → General. |
| `ui.collapsePreviousTurns`      | App; boolean, defaults to false, edited in Settings → General. Folds every turn but the latest to one line in a task's conversation. |
| `ui.mods`                       | App; disabled mod IDs in `disabledIds`, mod and built-in pane order in `order`, new pane choices in `inNewPanes`                                       |
| `ui.projectGroups`              | App; the project filter's groups as `{ groups: [{ id, name, projectIds }] }` in display order. A project is in at most one group. A group's workflow in `board.assignments` applies to its projects. IDs of deleted projects are ignored                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ui.showWarmCacheIndicators`    | App; boolean, defaults to false, edited in Settings → Experimental. Shows a flame beside the board card timestamp for an eligible warm prompt cache.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ui.showTerminalIndicators`     | App; boolean, defaults to false, edited in Settings → Experimental. Shows a terminal icon on shell task cards when the task's open workspace contains an enabled terminal pane.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `ui.showMergeStatus`            | App; boolean, defaults to false, edited in Settings → Experimental. Shows a branch icon on worktree task cards and highlights it once `tasks.workspace` reports that all directories have merged.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ui.enableJournal`              | App; boolean, defaults to false, edited in Settings → Experimental. Lets Cmd/Ctrl+J add a note to the journal and lists its keybinds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `mod.<modId>:<key>`             | App; main-derived mod namespace for SDK storage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `ui.workspaceTabs`              | App; the navbar's workspace tabs in order, as `{ tabs: [{ id, number, name? }] }`. `number` names the tab until it has a `name`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ui.workspaceTabs.<tabId>`      | App; that workspace's split tree, with a `ratio` (the first side's share) on uneven splits, and Task Detail, Task List, Browser, Files, or mod selection per pane, with the `paneData` JSON its mod saved. Live terminal sessions and unsaved task edits stay in memory; unsent replies persist in `ui.taskReply.<taskId>`. Null once the tab closes.                                                                                                                                                                                                                                                                                               |
| `ui.workspaceLayout`            | App; the single Workspace page's layout from before tabs. Copied to the first tab when `ui.workspaceTabs` is missing, and otherwise unused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ui.taskWorkspace.<taskId>`     | App; split layout of the task workspace, where every task opens, in the `ui.workspaceTabs.<tabId>` format. The assigned task pane stays in the layout when the workspace closes.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Settings → Appearance stores the color scheme (`id`) and interface style
(`styleId`) together in `appearance.theme`. The renderer infers the original
style for saved presets that contain only an `id`. The two selections can then
be changed independently.

Settings → Notifications stores `ui.toastDurationSeconds` as an app-scoped
integer from 1 to 60. Missing or invalid values default to 5 seconds. Toasts
count only the time when they are neither hovered nor focused, no modal is
open, and the window isn't hidden or fully covered. Saving a new duration also
updates the countdown for visible toasts.

The app-scoped `ui.disabledToasts` array lists the kinds of toast turned off in
Settings → Notifications. Missing state shows every kind, including ones added
later. A turned-off toast is neither shown nor announced, and doesn't count in a
toast that covers several tasks.

The board shows a toast when a refresh finds that a queued or working task moved
to Review or Needs input. This includes sessions tracked by the CLI. It compares
each refresh with the tasks it last showed, so the user's own moves and work that
finished while the window was closed show none. Neither do runs a restart cut
short or terminal sessions the user interrupted. A permission request that
follows another before the next refresh shows no second toast. The bot's conversation isn't on the board; its button shows an unread dot
instead.

The shell rebuilds the inbox from `tasks.list` and `runs.list` on each board
refresh, including the first one. Each listed task has at most one entry. A task
that needs attention shows only that; otherwise its last non-cancelled exit is
its run history entry, keyed by run ID. That result can double as a current
review or failure. Live permission requests use the waiting run ID and update time.
Current start failures use the `run.start_failed` event ID from the activity
preview. Other requests without a matching run use task ID and update time.
Requests disappear when resolved, while run history remains until the task
leaves the board data. The inbox lists and counts only items in the project
filter's projects, and **Mark all read** leaves the others unread. The app-scoped `ui.inboxRead` array records seen IDs.
Opening a task, or **Mark all read**, also records the IDs of the task's finished
runs, so an earlier result does not return as unread.
For tasks waiting for input whose activity preview is still loading, the inbox
also records the task ID and update time to match a start failure once its event
ID arrives. New requests and run results can become unread again. The inbox opens
on **Unread**, and **All** includes read items. Missing state means everything
is unread. Both sections list the newest first. Clicking **Needs attention** while it is showing
switches it between newest and oldest first; reopening the inbox resets it.

The app-scoped boolean `ui.systemNotifications` defaults to false. When enabled,
the unfocused shell sends a desktop notification for each batch of agents that
finished or need attention, whether or not their toasts are turned off. Main checks the saved preference and trusted top-level frame before
granting notification access. Clicking the alert opens the inbox. There is no
background service or replay of alerts after restart.

Mod settings calls are restricted to their own app namespace: mods cannot
read/write project or core settings through `settings.*`. Declared domain
operations otherwise expose the authorized task/project/run/event data; the
storage namespace is not a separate task database for each mod.

The `ui.mods` setting also keeps `terminalEnabledIds` and `terminalDeviceId`
for terminal-capable mods. Main only honors these IDs on the matching device.
Terminal sessions and output are in memory. Future sync must keep terminal
activation local.

Personal-mod deletion is a trusted desktop lifecycle operation, not a public
settings or mod SDK operation. It clears values and unknown extra payloads in
the exact app-scoped `mod.<modId>:` namespace, sets existing-schema tombstones,
and logs each changed setting atomically with removing that ID from
`ui.mods.disabledIds`, `ui.mods.order`, and `ui.mods.inNewPanes`. Minimal identity/timestamp metadata remains; child mod
namespaces and domain records are unaffected. No migration is needed. Mod calls
are blocked during deletion and accepted calls finish before cleanup. Source
files are staged on disk with recovery metadata; database failure restores the
folder, and partial file deletion remains blocked and retryable after restart.
See [personal-mod deletion](mods.md#delete-personal-mods).

The removed Grid mod's saved rows (`ui.taskGrid` and `mod.bottleneck.grid:`
keys) stay in existing databases, unused.

New task restores a recoverable prompt's project first, then the last
successfully used project, then the board's project filter (a group's first
project) or first available project. Missing or deleted projects are skipped.
Both Save draft and Queue
remember the project after task creation succeeds, even if queueing later fails.

The toolbar's agent picker dropdown writes the existing `agent.defaults`
on each change; the same picker in New task changes only that prompt's draft.
Settings → Models writes `agent.visibility` through the same generic
JSON settings API. Provider/model exclusions affect shell selection lists,
`#` suggestions, and A/M cycling. Existing assignments remain intact, and visibility
is not an execution or account-capability restriction. No migration is needed.
Per-provider `disabledModes` hide native permission modes from mode pickers and
Shift+Tab, keeping a task's current or pending mode listed. The optional
`defaultModes` mapping stores the checked default for each provider. It takes
precedence over the last-used mode in New task and applies to unstarted drafts
with no saved choice. Hiding the checked mode clears the preference. With no
configured or saved mode, execution uses the provider default or its first
visible mode when that default is hidden. OpenCode requires a per-task choice.

Fresh New task prompts display the current app agent/model/effort defaults as
selections, but only preview them. The prompt records each agent field the
user changes (dropdown or `#`) in `chosen`; changing a model or effort also
records the agent, and picking a permission mode records none of them.
Unchosen fields are created as unassigned nulls that resolve task → project →
app at first queue entry. Recovered prompts keep only chosen fields and
preview the current defaults for the rest; prompts saved with the older
`agentChosen` flag keep all three. Recovery writes are debounced by 500 ms and
serialized through the same setting API. Closing the dialog flushes pending
edits; successful creation cancels pending edits before clearing the saved
prompt, so a delayed autosave cannot restore it.

Edits to a draft that has never started autosave to the task itself through
`tasks.update`, 1 second after the last change and when its detail closes, its
workspace is hidden, or the window unloads. Each save writes only the fields
that differ from the last known task. New images are written only on leaving or
by an explicit save, because saved prompt images can't be removed. Leaving asks
first only when a save failed or an image is still being read.

## Planned boundaries

Mod preferences use syncable settings, but there is no mod-source entity or
file distribution/sync implementation. Mod data stays in settings for now; its
limits are listed in [the mod contract](mods.md#storage-limits), and a
dedicated mod data store waits for a mod that needs one. Copy mod includes code and manifest,
excluding settings and app data. There is no network sync implementation for
any domain record yet. Large output, attachments, session files, conflict
resolution, retention, and multi-device execution assignment still need design.

The built-in **General** project's fixed ID is `GENERAL_PROJECT_ID` in `#schema`. On each launch core creates
or restores it and points this device's paths at `~/.bottleneck/app`, adding
`BOTTLENECK_MODS_DIR` as an extra directory when that lies outside. Core then
updates the marked sections of `~/.bottleneck/app/AGENTS.md` and `mod-authoring.md`,
and creates `CLAUDE.md` if missing. The agent conversation is a General task that runs in
its own folder,
`~/.bottleneck/bots/bot`, whose instruction files core keeps the same way. Core also creates
Bot's memory, `memory.md`, there if missing. It is a
plain file outside SQLite, like the journal. `projects.list` returns General first, then other projects by name.
`projects.create` accepts any existing folder without requiring Git, and
`task.projectId` remains required. Pipelines likewise have no entity or public operation yet.

The database's protection from agent tool writes comes from provider sandboxes
and, for Claude file tools, an additional host path check. Core deliberately
allows project folders that contain application data or mod source, so an
allowed project root can include the database. These controls do not establish
a separate Bottleneck-owned OS container for the CLI and all its extensions.
Full Access and OpenCode runs have none of these protections, so such an agent can change
the database. See
[agent limits](agent-limits.md) for exact enforcement and remaining verification.
