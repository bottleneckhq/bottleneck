# Bottleneck desktop app

The desktop app’s JavaScript source and tooling live in this directory. The local foundation
uses Electron, React, electron-vite, CSS Modules, Zod, and built-in `node:sqlite`.
It has no separate SQLite driver or root JavaScript workspace.

Run commands from `app/`. Use the Node version in [`.nvmrc`](.nvmrc) and the
pnpm version in [`package.json`](package.json). The app requires Node 22.13 or later.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm start
```

`build` creates bundles in `out/`; it does not create a signed installer.
The postinstall script downloads the Electron platform executable. If install
scripts were skipped or the download failed, run `pnpm exec install-electron`
before starting the app.

The app displays a board with [columns you can change](#customize-the-board), project filtering, search, a task composer,
and a full-width task workspace with paginated activity. On wide panes, Task Detail
centers the activity column and draft prompt text. Project creation, saved
agent defaults, task creation, edits, status movement, and soft deletion use the
real preload → IPC → service → SQLite path.

The project filter sits in the title bar, to the right of **Settings**. It is a
folder icon until you choose a project or group, then shows its name. Choosing a
project from any page opens the board filtered to it.

Choose a page from the **Settings** sidebar. With focus in the sidebar,
use **↑** and **↓** to switch pages or **Home** and **End** to jump to either end.

On the board, press **P** to open the project filter with search focused. Type
part of a project name and press **Enter** to filter to the highlighted match.
Use **↑** and **↓** to highlight a different match. To return to **All projects**,
start typing its name or press **Backspace** in the empty search, then press
**Enter**. **Esc** dismisses the picker and keeps the current filter.

Click **+ Create group** at the bottom of the picker, type a name, and press
**Enter** to add a project group. Drag projects onto a group to move them into
it; **Esc** cancels a drag. Click a group to filter the board to all of its
projects and expand it; click it again to collapse it. The trash
icon on a grouped project's row takes it out of the group without deleting the
project. An empty group has its own trash icon, which deletes the group.
Searching lists matching projects and groups, plus the projects in those groups.

Press **⌘K** on any page to search task titles, task prompts, and epic titles.
Use **↑** and **↓** to highlight a match and **Enter** to open its task workspace or epic detail
page. Press **⌘Enter** to open the result in a new workspace tab.
Search covers only the filtered project or group when the project filter is set. Exact
text comes first, then results with every word, then results with some of them. Titles rank above
prompts, and word endings and small typos still match.

When words aren't enough, choose **Ask Claude to find…** (or Codex) below the matches.
A small model looks for tasks by meaning, usually in a few seconds, and its picks move
to the top. This sends the titles of the tasks being searched, and the first 300
characters of their prompts, to that agent's provider, only when you choose it.
**Settings → Models → Agent search** picks the agent and model, or turns it off.
Automatic uses your default agent when that's Claude or Codex.

The journal is experimental and off by default. Turn on **Settings → Experimental →
Enable journal**, then press **⌘J** on any page to add a thought or to-do without making a
task. **⌘Enter** saves it and returns you to what you were doing, **Enter** adds a
line, and **Esc** discards it. Press **⌘J** again to open the journal,
where you can read and edit it; an unsaved note waits for the next **⌘J**. **Esc** or going
to another page closes the journal. Notes are saved newest first, with the time, in
`~/.bottleneck/app/journal.md`, which you can edit in any editor. To go over them, start
a task in **General**, such as "Review my journal. What have I missed?" Agents in other
projects aren't told about the journal, so give them the file's path.

Press **⌘P**, or click **+ Create project** at the bottom of the project filter's
picker, then **Browse…** to select any folder, such as a Git
repository, with the native folder picker. The folder name fills the project
name when it is blank; you can also type a folder path. Use **Add directory…** to select
extra directories and **Remove** to drop them. Folder paths stay on this
device. Click the **agent selector in the toolbar** to choose the agent, model,
and effort for new tasks in a dropdown below it. Each change applies at once;
**Esc** or a click outside closes the dropdown. The selector shows the provider's
logo or the **Custom** label, and its tooltip names the selected provider. Each
agent remembers its own model and effort when you switch providers there or
with A, including across app restarts. **Settings → Models** lists every provider
and its reported models, with saved toggles to hide agents or individual models from
pickers and shell `#` suggestions. A skips disabled agents. Saved selections
remain visible, marked disabled where applicable, until explicitly changed;
these visibility preferences do not block execution or alter existing tasks.
Settings retains disabled and saved unverified models so they can be re-enabled.
On a provider’s **Modes** tab, check **Default** beside a visible mode to
preselect it for new tasks and drafts that have no mode of their own.
Uncheck it to restore the usual selection.
Model dropdowns refresh from the installed CLI when opened. The refresh
icon in the agent dropdowns and the task detail's agent dialog, or **Refresh models** in
Settings, retries discovery. Codex effort choices follow the selected model's reported
capabilities. Claude labels the existing model
aliases with the versions reported by the installed CLI, such as Opus 5.5.
If the CLI cannot resolve an alias during discovery, its label says
“version unavailable.” The task's activity shows the starting model ID when
Claude reports it. The model picker shows current alias mappings, which can
change over time.
Grok, Antigravity, and OpenCode models are also read from their CLIs; custom discovery is not supported. CLI default leaves the preference
unset; draft task defaults inherit app/project settings at first queue entry.
Previously saved choices remain visible when absent from the catalog.
New task has the same compact selector beside its project. Its dropdown changes
only that task. It shows the current app agent, model, and effort as selected values
rather than `App default (…)` entries. Until you pick one, they only preview
the defaults: the task is saved unassigned and resolves its defaults at first
queue entry.

Press ⌘N or click the **New task** icon to compose a task. Drag a card between columns, or
open it and click a button at the bottom, such as **Queue** or **Done**, to move it. Shift-click to select
a range of cards or Cmd/Ctrl-click to toggle individual cards. Drag any
selected card to move the group to another column. Click an empty spot on the board
or press Esc while a board card has focus to clear the selection. Changes and activity persist across
restarts; no demo records are inserted into the user's database.

Task moves, queueing and retries, merges, and archiving show a brief notification
under the title bar. The notification names the result and shows the saved task
title. A merge can leave the task in Review for
verification. A multi-card drop summarizes the confirmed outcomes, and the board
reports any individual failures. Notifications pause while hovered, focused, or
behind a dialog.

Open **Inbox** next to Settings to catch up. It follows the project filter, so choose
**All projects** to see everything. The badge counts unread items. **Needs attention**
shows current requests, reviews, and failures. **Run history** shows past results,
including earlier runs of the same task and runs from the CLI. The inbox opens on
**Unread**; choose **All** to include read items. Opening a task from the board or the
inbox marks its current items read. **Mark all read** covers both sections of the
filtered projects, including older runs. Reading a request never approves or dismisses it.

In **Settings → Notifications**, choose which actions show an in-app toast and how long
toasts stay on screen. Turn on **System notifications** to receive
alerts for new agent toasts while the app is running in the background.
These can show task titles. Click one to open the inbox. When the app is
closed, check the inbox on your next launch.

### Customize the board

Open **Settings → Board** and select **Edit** beside a workflow, or click **⋯** in a column's
header. Nothing changes until you save.

A **workflow** has its own columns, rules, and task buttons. To give some projects their own:

1. Select **New workflow** in Settings → Board. It starts as a copy.
2. Change it, such as removing a review step, then save it.
3. Choose it for a project group or a project in **Settings → Board**. A project's own choice
   comes before its group's, and projects without either use **Default**.

**All projects** shows the columns of every workflow in use. A column that several workflows
have is one column on the board, so its name, color, and visibility are the same in all of them.
Use **Add column…** to add a column from another workflow. You can drag a card only to columns
in its own workflow.
Click **Board** or the Bottleneck logo, or press **⌘1** (**Ctrl+1** on Windows/Linux),
to return to the board. Reopen **Edit board** to resume unsaved edits.

- **Columns:** add, rename, recolor, remove, or stack them. Drag to reorder, or use
  **Move left** and **Move right**. Show a column always, only when it has cards, or
  never. A hidden column with cards becomes a narrow strip with a count.
- **When a card arrives:** do nothing, run the agent, mark the task done, or stop the agent.
  An agent column can have instructions for tasks that have already run, such as
  "Review your changes." You still approve every merge.
- **When the agent finishes here:** choose the next column. **Add rule** sends some cards
  elsewhere, depending on whether the task has changes to merge or, for a task without a
  worktree, whether the project folder has uncommitted changes. Rules are checked from the
  top, and the first match wins. The project folder is shared, so its changes can be yours or
  another task's. Sending finished cards to **Done** marks them done, except tasks with unmerged
  changes, which wait in the default column for finished cards. The **Separate merges** preset gives tasks with changes to merge their own column.
- **When the agent needs input:** on the column for working cards, rules can separate questions
  and failures, permission requests, and sign-in problems.
- **Task detail buttons:** up to three per column, shown beside the status above the reply box.
  Drag the grips to set the order, or focus a grip and use the up and down arrow keys.
  Save the board to apply the new order in Task Detail. Reordering keeps the same **Main** button.
  Choose one as **Main** to highlight it and press it with Cmd/Ctrl+Shift+Enter; until you do,
  it is the first. Pick what each does (**Merge**, **Mark done**, **Run agent**,
  **Only move**, or **Stop agent**) and the column it moves the task to. A button does its own
  action, not what the column does when a card arrives. **Merge** moves the task only once its
  changes land, or can leave it where it is, and is hidden while there is nothing to merge.
  **Mark done** never merges, and asks before deleting unmerged changes; so does dragging a
  card to **Done**. Without a label, a button is named after what it does.

**Workflow map** shows the board’s routes and actions. Select a column to edit its rules. **Board check** blocks saving when
cards could get stuck, agents could loop, or finished work has nowhere to wait. It only
warns about an unusual order, and **Arrange by workflow** fixes that. When you remove a
column with cards, choose where they go. **Undo last save** loads the previous board,
and presets give you a starting point.

Moving several cards into a column that runs agents asks first. In Task Detail,
click the task's status, such as **Draft**, to move it to any column in its workflow. Buttons that can't act yet, such as **Merge** while
the agent works, are left out. When a column has no button that finishes tasks, **Mark done**
is in the **Task actions** menu, and unmerged work still gets a **Merge** button. The
[CLI](../cli/README.md) board keeps its own five columns, and tasks that finish in a terminal
go to the default columns instead of following rules.

Right-click a task or epic, such as a card, a card's epic tag, a task in a navbar status
count dropdown, or a link in a prompt, reply, or note. **Copy task link** copies its
`bottleneck-task#<uuid>` reference, which becomes a link when pasted into a prompt, reply,
or note. **Copy task ID** copies the UUID alone. **Shift+F10** opens the same menu when
the card, row, or link has keyboard focus.

In a task prompt or reply, type `@` and part of a project name to switch projects,
or `#` to choose an agent, model, or effort. `#agent`, `#model`, and `#effort`
filter the suggestions; `#model` lists models for the current agent, while a
model name also finds models from other discovered agents. Selecting a model
also selects its agent. Effort choices follow the selected model's capabilities.
Use Up/Down and Enter or Tab to apply a suggestion, or Escape to dismiss it.
Suggestions appear beside the typed shortcut, directly below its text line,
and follow wrapping and scrolling. They flip above the line when space is tight.
Focusing a recovered prompt also opens suggestions for a shortcut at the caret.
Applying a suggestion removes its shortcut text and updates the existing
controls. New task saves the prompt and selections together for recovery.

The draft prompt editor, Edit task dialog, and task-detail replies
all support these shortcuts. Once a task starts, its project stays fixed.
Between turns you can change the model or effort, or switch the task to
Claude, Codex, or Grok. Click the agent name in Task Detail to review
[how much context to carry over](../docs/app-v1/data-architecture.md#switching-model-or-agent).
The new agent can receive earlier messages. Full Access does not carry
over to another agent. **Stop and switch** interrupts an app run and queues
the next one. Stop a terminal run in that terminal first.

Save edits or send the reply to apply the selections. Reply settings are saved
before the reply is submitted; failures keep the reply text and selections.

New task saves your unsent prompt, project, and agent choices in SQLite after
500 ms without another edit. A small footer spinner appears while changes
are pending or saving. Closing the dialog flushes pending edits immediately.
After closing the dialog or restarting the app, reopen **New task** to
continue. Creating the task clears the saved composer prompt; a failed creation
keeps it. The dialog reports recovery/save failures instead of silently discarding
your text.

## Running a task

Install and authenticate the Codex or Claude CLI in a terminal first (for
Codex, use `codex login`). Select the provider in the task or agent defaults,
then click **Queue** in New task
or press Cmd/Ctrl+Enter in task detail to save and queue a draft or retry a task
waiting on input. Cmd/Ctrl+Shift+Enter presses the column's main button. In Review that is
usually **Merge**, then **Done** on a second press. Cmd/Ctrl+W or Esc
closes task detail. The dispatcher starts the selected CLI automatically, and
the default board shows a running attempt in **Working**. On a custom
board, check the column's arrival action before dragging a task there.

Task detail has one line at the top with the title, links to the project and epic,
tags, a button that copies the task's reference, and the task actions. **Task actions → Add
tag** opens the entry field beside the tags. Below it is a full-height activity feed, with
times in the margin. Each earlier turn folds to one line with its prompt and how long the
agent worked; click it to open the turn. The latest prompt stays at the top while you read its
answer, and a long one expands when you point at it. Messages for the next turn wait at the
end. Activity opens at the latest output and follows new
entries while at the bottom. Scroll up to load older history without losing
your position; the down arrow returns to the latest output. Click an image
thumbnail or focus it and press **Enter** to open a larger preview. Press
**Esc**, click outside the preview, or use its close button to return to the
activity log. Each command the
agent runs appears as one truncated line (hover for the full command), while
raw command results are hidden. Agent responses render
Markdown, including tables, task lists, and code blocks. Web links open in
your browser. Local HTML file previews open in the Browser pane, and other text
file previews open in Files. Other files open in their default app or are shown
in the file manager. Raw HTML in a message shows as text. Before its first run,
a draft shows a prompt editor with **Save draft**
(Cmd/Ctrl+S) and its column's buttons, such as **Queue** (Cmd/Ctrl+Enter), which
save your edits first. Edits to a draft also save on their own as you type and when you
leave, except that new images wait until you leave so you can still remove them. **Save draft**
saves at once and closes task detail. **Task actions → Mark done** also
completes a draft. Once a task has started, click its title to rename it, in any
status. Enter or clicking elsewhere saves the new title, and Esc cancels. Open
**Task actions → Edit task** to change the title or prompt of an inactive task. Before its first run, you can also
choose a different **Project** there and click **Save changes**. Agent settings
open from the agent's name below the prompt or reply. Unsaved edits are preserved during polling.

Below the activity, a line in the color of the task's status shows where it stands and what you
can do next: the time a running agent has worked, its question, or when it finished, then the
changed lines, the branch they merge into, **Stop**, and the column's buttons. Permission
requests, answers to choose from, and merge problems open under it. One button is highlighted
at a time. It is the column's main button until you write a reply, and then **Send**.

For tasks in Queued, Working, Needs input, Review, or Done, a reply box
appears at the bottom. Type a follow-up and click **Send** or
press Cmd/Ctrl+Enter to request another turn. Each reply is saved
in the activity feed; the original task title and prompt stay unchanged. Replies
sent while queued or working are added to the next turn after the current turn
succeeds. You can send multiple replies and keep iterating. Failed sends preserve
your text. **Retry last attempt** retries a failed turn without adding a message.

The board and activity refresh automatically. On the default board,
successful runs go to **Review** and failures go to **Needs input**.
Custom boards can [route tasks to other columns](#customize-the-board).
Check the activity for the cause of a failure before retrying.

Press ⌘T, or click **+** in the navbar, to open a workspace in a new tab. It shows
mods and task details side by side in split panes.
Click the open workspace's tab to rename it.
The handle at the top center of each pane opens a menu to choose its content,
split, clear, or close it. ⌘D splits the focused pane to the right, ⌘⇧D splits it
down, and ⌘W closes it. Closing the last pane closes the workspace. ⌘[ and ⌘] move to the previous and next pane.

Choose **Task List** from a pane menu to see a scrollable column of task cards
across projects and statuses, most recent activity first. Select a card to open
its task details. Open workspaces and their layouts return on the next launch.

Terminal, Code Diff, Git Visualizer, Notes, and Performance are bundled frontend mods. **Settings → Mods**
enables or disables pages and reports mod errors. Personal mods load from
`~/.bottleneck/app/mods/`; `BOTTLENECK_MODS_DIR` selects a separate directory for testing.
See [the mod format and SDK](../docs/app-v1/mods.md) for the manifest, namespaced
storage, permissions, and hot reload. Disabling a mod keeps saved preferences
but unloads its unsent in-memory drafts.

In **Settings → Mods → Add mod**, paste a shared mod's JSON and click
**Install mod**, or choose **Use example mod** for a working themed page.
Each mod's menu has **Copy mod**; personal mods add **Edit mod** and **Delete mod**. Saving code reloads the
mod immediately; copying includes its manifest, JavaScript, and CSS, without
your settings or app data. Replacing an existing personal ID requires an
explicit checkbox and preserves its saved settings. Bundled mods can be copied
and installed under a different manifest ID. Browser-ready JavaScript/CSS needs
no app rebuild; React/JSX or TypeScript must be compiled before sharing.

Agents run in the project's folder, or in a separate Git worktree for each task
when that is on for the project; see [task worktrees](../docs/app-v1/worktrees.md).
`BOTTLENECK_WORKTREES_DIR` selects a separate directory for testing. Moving a task out of Working, or archiving it, requests
cancellation. Its execution slot remains
reserved until the child process closes. Quitting the app also stops its runs.

Agent, model, and effort defaults are captured when a task first enters Queued.
Changing defaults affects future queue entries and leaves assigned cards alone.

By default the dispatcher runs one task per project at a time, with no
overall limit. Adjust these limits in **Settings → General**.

Startup marks abandoned attempts interrupted and does not silently resume them.
Cards previously advanced to Working without a real run move to Needs input;
queue them to start. If a remembered process ID still exists after a crash,
Bottleneck conservatively holds its slot until it exits instead of starting a
duplicate or signalling an unverified process. Check Activity for details.

For live approvals, Codex uses app-server and Claude uses streaming JSON
with host controls. Follow-ups can resume a recorded session on this device.
When no usable session is available, the app can rebuild context from saved
messages. See [agent limits](../docs/app-v1/agent-limits.md) for approval,
sandbox, and session behavior.
Grok, Antigravity, and OpenCode run over ACP; Antigravity requires macOS. Custom providers exist in the contract but cannot execute yet.
See the [official CLI reference](https://learn.chatgpt.com/docs/developer-commands?surface=cli)
for the underlying execution flags.

## Source layout

| Path | Responsibility |
| --- | --- |
| `src/contract/schema/` | Zod domain schemas, imported as `#schema` |
| `src/contract/api/` | Operation schemas and validated client, imported as `#api` |
| `src/main/db/` | SQLite connection, transaction helper, and numbered migrations |
| `src/main/repositories/` | Device identity, projects, tasks, runs, settings, and timeline persistence |
| `src/main/services/` | Project validation, task mutations, and settings with atomic outbox writes |
| `src/main/execution/` | Persisted run lifecycle, queue dispatch, concurrency, and recovery |
| `src/main/agents/` | Codex/Claude/Grok/Antigravity/OpenCode CLI adapters, output decoding, model catalog, and account usage |
| `src/main/ipc/` | Sender/version/input/output validation and typed handler dispatch |
| `src/main/system/` | CPU, memory, and process readings for `system.metrics` |
| `src/main/mods/` | Manifest/assets, namespaced API access, and mod file watching |
| `src/main/window.ts` | Hardened BrowserWindow and navigation restrictions |
| `src/preload/` | The narrow data API and native folder-picker bridge |
| `src/renderer/src/board/` | Board, task composer/detail, and data hooks using the public API client |
| `src/renderer/src/mods/` | Generic sandboxed page host and mod settings state |
| `src/renderer/mods/` | Browser SDK and self-contained bundled mods |
| `src/contract/mod/` | Mod manifest and frame-message contracts |

The app implements `agents.catalog`, `agents.usage`, `system.metrics`, `meta.versions`, `projects.list`, `projects.get`,
`projects.create`, `projects.update`, all existing `tasks.*` operations, `events.list`,
`settings.get`, `settings.update`, and `runs.list`. The
[API reference](src/contract/api/README.md) describes each operation. See the
[data architecture](../docs/app-v1/data-architecture.md) for task assignment,
event-based replies, settings, and local-file boundaries.

Each migration runs transactionally. Applied SQL is checksummed so edits to
applied migrations are rejected. Add migrations rather than rewriting applied
ones. Projects retain unknown fields and write their change-log entry in the
same transaction. The change log is groundwork for later sync, not a sync engine.
Task changes likewise commit their record, timeline event, and both outbox rows
together. Unchanged updates produce no duplicate event. Leaving `needs_input`
clears the reason; entering it requires a reason. Board moves use `tasks.move` to apply the
column or button action. See [board columns](../docs/app-v1/data-architecture.md#board-columns).

The preload also exposes `pickFolder()` for the desktop's native directory
dialog. It accepts no paths or arbitrary options and is restricted to the
trusted app window, using the same sender checks as data API calls. The dialog
opens in the parent of the folder last picked this session, else of this
device's most recently saved project folder, else the home folder. Project
creation still validates the selected repository through `projects.create`.
`projectPaths(projectId)` likewise lets only the trusted window read a
project's folder and extra directories on this device, for the project page and
Edit project form; `projects.update` saves them. `openFile(taskId, href)` opens a
file link from a task's output, resolving relative links from the task's project
folder.
`terminalTracking(enabled?)` reads, and optionally switches, terminal session tracking.
It accepts only a boolean, and runs the CLI's `install` or `uninstall`.
These desktop IPC additions do not change the domain API snapshot.

## The installed CLI

**Settings → General → Track terminal sessions** installs the
[CLI](../cli/README.md) and its agent hooks, so sessions from your own terminal show on
the board. The agents' settings files say whether it's on.

An app run from source also rebuilds an installed CLI at startup when `cli/` has
[newer commits](../cli/README.md#stay-up-to-date). Building needs Go.

Test copies can't change the CLI or agent settings unless `HOME` points to another
folder. A packaged app has no CLI source: it can switch tracking for a CLI that is
already installed, but can't install or update one. Release packaging has to include a
prebuilt CLI and install and update it from that copy, so people don't need Go.

## Local data

The app stores `bottleneck.db` and images in `~/.bottleneck/data`, shared with the
[CLI](../cli/README.md). If the shared database is missing, the app can copy
the database and images from Electron's application-data directory, where
earlier builds kept them. It leaves the originals in place.
Only one app instance can own the same profile.

Use a separate data directory for development or manual testing:

```sh
BOTTLENECK_USER_DATA="$(mktemp -d)" pnpm dev
```

Coding agents' development copies open behind your other windows and don't take the
keyboard. The app treats a launch as an agent's when its environment has
`BOTTLENECK_HOOKS=off`, which Bottleneck sets for the agents it runs, or `CLAUDECODE`,
which Claude Code sets. Click the copy's window or Dock icon to use it. A packaged
app always opens in front.

For tests involving personal mods or worktrees, set `BOTTLENECK_MODS_DIR`
and `BOTTLENECK_WORKTREES_DIR` to separate test directories as well.
The journal and provider configuration still use their usual paths.

`ELECTRON_RENDERER_URL` is
used by electron-vite in development; packaged apps ignore it. The production
HTML restricts scripts to bundled code. Development additionally permits the
inline React refresh preamble.

A built-in **General** project
runs tasks outside a repository. The outbox prepares for future sync;
neither mod source files nor provider session files are synchronized.

## Troubleshooting

If `pnpm dev` builds main/preload but fails with `Error: Electron uninstall`,
Electron's executable has not been downloaded. From `app/`, run:

```sh
pnpm exec install-electron
pnpm dev
```

The installer needs network access to Electron's release downloads unless the
matching release is already cached. This error does not require changing the
Electron version or reinstalling the app's other dependencies.

Main/preload edits do not automatically restart
Electron or reload the window. After running tasks finish, press **Cmd+Shift+B**
(**Ctrl+Shift+B** on Windows/Linux) to rebuild and restart. The app checks for
live execution before building and again before relaunching, including processes
that are still stopping or were recovered after an interruption. If work is
active, wait for it to finish and press the shortcut again. Build failures keep
the current app running and display the error. A progress dialog appears while
the build runs. Renderer hot updates remain available during `pnpm dev`;
after Cmd+Shift+B, the relaunched app uses the newly built renderer.

If a newly added operation fails with `unknown_operation`, apply it with Cmd+Shift+B
after tasks finish. Reloading only the renderer leaves the old main process
running. For an already running instance without this shortcut, quit after work
finishes and run `pnpm dev` once to load the new workflow.

Codex live model discovery uses the public `agents.catalog` operation and Codex's
[documented app-server model list](https://learn.chatgpt.com/docs/app-server).
It uses the same device-local executable override and environment as task runs,
creates no task or agent turn, and bounds process lifetime and output.

The public `agents.usage` operation also reports account quota where available:
Codex reads local quota reports, Claude invokes its CLI's `/usage` report, and
Grok reads the percentage and reset time from the CLI billing report that
`/usage` shows, and Antigravity runs print-mode `/usage` only when it is
selected or refreshed, reporting the model group closest to its weekly limit. Missing or unsupported reports return null windows and
availability detail. This is separate from the token/cost usage recorded for
an individual run.

The title bar shows one line per allowance, with the percentage beside its
reset time. Weekly resets include the weekday, and hovering over a line shows
the full reset date and report details. Click the usage readout to refresh it.
When you switch agents, the title bar shows that agent's last report from this
app session while checking for an update.

## Icon credits

The New task worktree icon uses Microsoft’s VS Code Codicons `worktree` glyph,
embedded as inline SVG. [Source artwork](https://github.com/microsoft/vscode-codicons/blob/main/src/icons/worktree.svg) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

The Code Diff, Git Visualizer, Notes, Performance, Task List, Task Detail, and generic mod
icons are from [Lucide](https://lucide.dev), embedded as inline SVG.
[ISC License](https://github.com/lucide-icons/lucide/blob/main/LICENSE), copyright
Lucide Icons and Contributors.

The Claude, Codex, Grok, Antigravity, and OpenCode marks are from
[Lobe Icons](https://github.com/lobehub/lobe-icons), embedded as inline SVG.
[MIT License](https://github.com/lobehub/lobe-icons/blob/master/LICENSE), copyright
LobeHub. The marks are trademarks of their respective owners.

## Task workspaces

Select a task from the board or global task search to open its workspace. Use the
pane menu, **⌘D**, or **⌘⇧D** to split it. Each task remembers its layout when
reopened, even after pressing Esc, marking the task done, or restarting
Bottleneck. Task workspaces stay out of the navbar. To open a task's details in a
new navbar workspace tab, click **Open in new tab** in its header or Cmd-click
(Ctrl-click on Windows/Linux) its toast.
Press Esc to return to the board. Terminals in the workspace keep running until you mark the task done,
close their pane, or quit Bottleneck. Closing the last pane also closes it, and
resets the layout to the task details alone.

The built-in [Files pane](../docs/app-v1/mods.md#files) browses the task’s checkout,
opens linked Markdown and code beside the conversation, and edits text files inside
the checkout.

Press **⌘B** (**Ctrl+B** on Windows/Linux) to open or close Bot beside the current
view. After a long break, Bot continues a large conversation in a fresh session with
its recent messages, which uses less than resending everything. Choose **Keep full
context** to resend it, or **New topic** to start fresh at any time.

### Running an OpenCode task

Install OpenCode 2 and check `opencode models --standalone` in a terminal.
Use `opencode auth login` to connect additional providers. In New task, select
OpenCode and a model, then open **Choose mode** and select **OpenCode · No sandbox**.
OpenCode can run commands and change files as your user without asking, depending
on its rules. Only use it with trusted projects. Refresh models after connecting
a provider. See [OpenCode limits](../docs/app-v1/agent-limits.md#opencode).
