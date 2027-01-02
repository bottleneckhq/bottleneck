# Frontend mods: first implementation

Status: implemented, checked against source on 2026-10-18. This is the current
mod boundary. See [data architecture](data-architecture.md) for the related persistence rules.

Terminal, Code Diff, Git Visualizer, Notes, and Performance are bundled mods. They run through
the same manifest, asset loader, frame host, and public API bridge as personal
mods. The board, task detail, project page, composer, settings, and the [Files pane](#files), and the
[Browser pane](browser.md) remain in the shell for this first slice.

## Workspace panes

Press ⌘T, or click the **+** button in the navbar, to open a workspace in a new
tab. It works from any page, including inside a mod. Tabs are named **Workspace 1**,
**Workspace 2**, and so on, and a tab keeps its number when others close. Each tab
has its own panes.

Click the current tab to rename it in place. Enter or clicking elsewhere saves the
name, and Escape cancels. A blank name goes back to the numbered one. Clicking
another tab shows that workspace.

**Open in new tab**, in a task's header or a task link's context menu, opens the task's
workspace in a new workspace tab named after the task, with the same panes, sizes, and
selections. Panes that followed the workspace's task, such as Terminal and Code Diff,
stay on that task. The tab gets a copy of the layout, so later changes to either don't
affect the other, and its terminals start new shells. A task with no saved workspace
opens as its Task Detail alone. The header button is hidden in a tab whose only pane is
that task.

A workspace starts with an empty pane that lists its available content. Click an
enabled bundled or personal mod, Task Detail, Task List, [Files](#files), or [Browser](browser.md)
to open it in that slot. [Settings → Mods](#mods-in-new-panes) chooses which mods
are listed. Task Detail opens task search. Type in the focused
search field to narrow the list, use ↑ or ↓ to highlight a match, and press
Enter to open it. The list ends with **Close pane**, or **Close workspace** when
it is the only pane. Each choice has an icon; a mod's comes from its manifest's
optional `icon`, or is a generic puzzle piece. A handle on the pane's top border opens a menu to choose its
content, split, clear, or close it. The handle floats over the content, so it
takes no height. It is hidden until the pointer comes near the top of the pane,
and also shows while it has keyboard focus, its menu is open, or it is being
dragged. Its tooltip names the content.

**Task List** is a built-in pane with a scrollable column of task cards from
all projects and statuses. It updates with the board and orders cards by most
recent activity (`updatedAt`). A card opens the task's workspace, and
leaving that returns to the list.

Drag the top-center handle onto another pane to move it. The
highlight shows which half will receive the moved pane. Drop near the left or
right edge for a side-by-side split, or near the top or bottom for a stacked
split. Escape cancels the drag. Moving a pane keeps its live content, and the
new arrangement is saved for the workspace tab or the task's workspace.

Drag the border between panes to resize them. Only the panes touching the border
change size, and dragging leaves each of them at least 100px. Each split keeps
its proportions when the window resizes.

⌘D splits the focused pane, or the last one used, to the right, and ⌘⇧D splits
it down. The new pane opens with its search field focused. A focused mod that
uses these keys itself keeps them.

A new pane takes an equal share of the row or column it joins: two even panes
become three thirds, not a half and two quarters. The other panes shrink in
proportion, so sizes you dragged stay relative to each other. Closing or moving
a pane gives its space back the same way.

⌘[ and ⌘] focus the previous and next pane in reading order, wrapping. Focus lands in the mod, the task's prompt or reply, or an empty pane's
search field. They always step Workspace panes, even when a mod is focused.
Showing a workspace tab focuses the last pane used, or the first. Opening or
returning to a task workspace focuses the assigned Task Detail pane, so Escape
leaves the workspace without a click.
Task Detail shortcuts follow the focused pane, or the last pane used when a
click on non-focusable content leaves keyboard focus on the page. Outside text
fields, I focuses the task's prompt or reply. Use
Cmd/Ctrl+Enter to queue a draft, send a reply, or retry a task that needs input.
Cmd/Ctrl+W closes the focused pane. Closing the last pane of a workspace tab
closes the tab, as does the close button on the current tab. Closing a tab ends its
terminals and asks before discarding unsaved edits. Open tabs return on the next
launch with their split layout, sizes, and selections. A missing task or disabled mod leaves a selectable
pane available for a new selection.

In a task workspace, Cmd/Ctrl+S and **Save draft** save the
task and leave the workspace. In a workspace tab, they save the task and keep it
open in its pane. **Done**, or Cmd/Ctrl+Shift+Enter when it is the main button, leaves it
once the task is marked done, including when its worktree finishes with nothing
to merge. Deleting the assigned task also leaves it. With that pane
focused, Cmd/Ctrl+W and the pane menu's **Close workspace** action leave the
workspace. That pane always shows the assigned task. Other panes can still be
cleared, replaced, or closed independently. Bottleneck checks for unsaved edits
before closing the workspace or deleting its assigned task. Draft task edits
save themselves, so they don't prompt.

Tasks always open in a workspace, whether from a board card, search, a toast, a
navbar count, the usage dialog, a task link, a project or epic page, a Task List, or a
mod. Leaving it returns to the page it was opened from, such as an epic page, a
workspace tab, or another task's workspace, or to the board if that page has closed.
A task opened from the journal closes the journal and returns to the page under it.

Each task workspace saves its own split layout, sizes, and selections. Opening the
task again restores them, including across launches.
If an older layout has no assigned task pane, the task opens in the first blank
pane or in a new pane on the left.

Leaving a task workspace that has an enabled terminal mod hides it so its shells
keep running. Reopening the task shows the same sessions. Marking the task done
ends its shells, including from the board while the workspace is hidden,
unless that workspace holds unsaved edits. A done task's workspace closes whenever
it leaves view, whether by Escape, the navbar, or a page shortcut, so a task that
finished while its workspace was open, or was reopened after finishing, doesn't
keep shells or Browser pages running. Archiving the task closes its workspace and
ends its shells. The saved workspace layout is kept.

The shell hosts each mod instance in its own sandboxed frame. Frames use the
installed mod's permissions and storage namespace. Switching tabs hides
the frames and keeps them mounted. Closing or replacing a mod pane unloads
its frame and releases its terminal sessions. Terminal ships enabled and can be
disabled in Settings → Mods, which removes it from the pane picker.

### Mods in new panes

Each row in Settings → Mods has an eye icon that shows or hides the mod in new
panes. Hiding it removes the mod from the blank pane's list and the pane menu. Unlike
disabling the mod, it changes nothing else: open and restored panes keep the mod, and Code Diff still
opens from a task's line counts. A pane's menu always lists the pane's current mod.

Bundled mods are listed by default. A newly added personal mod is not, however it
was added, until its eye icon is clicked. Replacing a mod keeps the choice, and
deleting it forgets it. The eye is closed and unavailable while a mod is disabled.

Files, Browser, Task List, and Task Detail are part of the shell, not mods. They appear
in the same list, marked **Built-in**, with an eye icon and a place in the order, but
no enable switch or menu. They are listed by default, and hiding one still lets it open
elsewhere, such as Browser from a link.

The choices are saved as `ui.mods.inNewPanes`, a map of mod ID to boolean. Built-in
panes use the IDs `pane:files`, `pane:browser`, `pane:task-list`, and `pane:task`, here and in
`ui.mods.order`. The
first catalog scan without it records the personal mods already installed as
listed, so upgrading hides nothing.

## Code Diff

Code Diff ships enabled and can be disabled in Settings → Mods. Clicking the
added and deleted line counts in Task Detail opens a Code Diff pane immediately
to its right. Repeated clicks focus an already adjacent diff for
that task. In a task workspace, Code Diff always shows that
task, including when chosen from a pane's menu or restored later. In a
workspace tab there is no task, so it asks for a project and shows the
uncommitted changes in that project's folder. The pane keeps its project and
comparison when its workspace or the app reopens, as does one showing commits
opened from Git Visualizer.

Files start expanded and can be collapsed individually. The **Collapse all**
icon to the right of **Refresh** switches to **Expand all** once every file is
collapsed. The diff reloads while visible or when you click the refresh icon,
preserving each existing file's expanded or collapsed state. The unified view
shows old and new line numbers, context, additions, and deletions. The preview
lists up to 500 changed files, including binary changes. If the comparison is
too large to preview all of its patches, click **Load diff** on a listed file to
read its patch separately. A file that exceeds the individual display limit
shows a size message. The refresh icon also reloads patches opened this way.

Where unchanged lines are hidden, buttons show 20 more above or below a block, or
all of them. The first click reads the file once through `tasks.diffFile`.
Expanded lines stay through refreshes until that file's diff or the comparison
changes.

When a task has a worktree for [extra
directories](worktrees.md#extra-directories), the first menu in the toolbar chooses
which one to show. The shell supplies the main project's folder name to the bundled
diff pane. It starts with the project folder, or the first directory with changes
to merge when the project folder has none.

The next menu chooses what to compare:

- **Changes** (the default) shows what the task would add to its target branch,
  saved or not, using the same base as the footer's `tasks.changes` counts. For
  tasks using the project folder, it shows that checkout's uncommitted changes.
  A second menu compares with another local or remote-tracking branch instead.
  It only changes the view, not where the task merges, and Bottleneck does not
  fetch, so a remote branch is as recent as your last fetch.
- **Uncommitted** shows changes since the last commit. Bottleneck commits a
  worktree after each turn, so this is usually empty between turns.
- **Staged** shows the part of those changes that is in Git's index, and **Unstaged**
  shows the rest, including untracked files. A file with both kinds of change is in
  both. While a merge is being resolved, conflicted files are in **Unstaged**.
- **Latest turn** shows the current turn so far, or the last one that changed
  files. Only worktree tasks have it, because their turns are saved as commits.
  A turn that resolves merge conflicts also shows what the merge brought in.
- **Commits** shows one commit: the task's own with a worktree, otherwise any of
  the project folder's latest 100.
- **Branches** shows what one branch would add to another, without a checkout, merge,
  or pull request. Choose a **Compare** branch and, to its right, the
  **Base** it would merge into, from the repository's local
  and remote-tracking branches, without Bottleneck's own `bottleneck/` task branches. It
  shows what the compare branch has committed since it split from the base, like
  `git diff base...compare`, and never uncommitted work. It starts with the task's target
  or the folder's branch against the main one. It needs only the repository, so it still
  works after a task's worktree is merged or removed, and in a project folder with a
  detached HEAD. Another directory in the first menu has its own branches, and names it
  also has stay selected. The direction matters: a compare branch that is only behind the
  base has nothing to show. The swap button after the menus reverses them.

Without a task, **Uncommitted** is the default and there is no **Latest turn**.
**Changes** can compare the folder with another branch.

The choice lasts while the pane is open on that task or project. `tasks.diffOptions` lists
what a task can compare. `tasks.diff` reads it through its optional `compare`
input, and `tasks.diffFile` reads one of its files with every unchanged line.
`projects.diffOptions`, `projects.diff`, and `projects.diffFile` do the same for a
project's folder, or for the extra directory named in `directory`. All are read-only. A mod can read only files that are in a diff.

### Find

⌘F opens a search box above the diff while the pane has focus, starting with any
text selected on a line. It highlights every match in file names and code, ignoring
case, and jumps to the first one from where you are. Enter or ⌘G goes to the next
match, ⇧Enter or ⌘⇧G to the previous one, and Escape closes it. Jumping to a match
in a collapsed file expands it. Unchanged lines that are still hidden aren't
searched, and neither are comments.

### Comments

On a task that has started, hover a line and click **+**, or drag over line
numbers, to comment on those lines. ⌘↵ or **Add comment** puts the comment in the
task's unsent reply, where Task Detail lists it in a numbered row above the reply
box. The next reply sends every comment to the agent with the lines it is about.
A reply can be only comments, and can have up to 50. Answering an agent's question
or running `/compact` leaves them for the next reply. There are no comments on a
project's diff or a task that hasn't started, because neither takes replies.

A comment follows its lines when the diff changes, using the text it quotes. When
that text is gone from the comparison it was written in, the comment moves to the
top as **Outdated** and can still be sent. In another comparison, it shows only if
the same lines do. A comment belongs to the directory it was written in, which its label
names. Comments being written stay in the pane through refreshes, and
are lost if it closes; added ones are saved with the reply. Selecting lines needs a
pointer; there is no keyboard shortcut yet.

Sent comments appear with their reply in Task Detail, where each expands to its
lines.

### Access

Code Diff has no private access. It declares `projects.list`, those six
operations, `tasks.workspace` to list a task's directories, and `comments`, and a personal mod that declares them gets the same access.
Mods can't run Git, so core reads it for them in
[`task-diffs.ts`](../../app/src/main/execution/task-diffs.ts), apart from the
worktree lifecycle in `workspaces.ts`. To customize Code Diff, use **Copy mod**
and install the copy under another ID. A copy appears in the pane
picker, where it finds its task or project the same way. The line counts in Task Detail always open the
bundled mod.

## Git Visualizer

Enable **Git Visualizer** in Settings → Mods, then open it from the Workspace
pane picker. History loads when you choose a project or when the pane preselects
one. A task workspace preselects its task's project when available. If there is
only one project in the picker, the pane selects it automatically. After you choose
a project, repository, or history view, the pane reopens with that choice.

When a project has [extra directories](worktrees.md#extra-directories) in other Git
repositories, a second menu chooses which repository to show. It starts with the project
folder, or the first extra directory in Git when the project folder isn't. Clicking a
commit opens Code Diff on that repository. Folders outside Git aren't listed, and folders
in the same checkout are listed once.

Use the history view menu to switch between **Current branch**, **Local branches**,
and **All branches**. Current branch follows the repository's checked-out `HEAD`,
including when it points directly to a commit. Local branches shows commits reachable
from any local branch. All branches is the default and also includes remote-tracking
branches, tags, and other refs already present on this device. Changing the view
loads its newest page and clears the commit selection.

Each commit gets a row with its parents drawn in the graph. The row includes
the commit subject, author, date, abbreviated hash, and any ref labels.
When a commit has more than two refs, hover or focus the **+N** label to list the rest.
Hover a shortened ref label to see its full name.
Click a row to open that commit's changes in Code Diff immediately to its
right. Clicking another commit updates the same pane as long as it is still
adjacent. A merge commit is compared with its first parent.

Shift+click selects every commit listed between the last one clicked and this one.
Cmd/Ctrl+click adds or removes one commit, and with Shift it adds a range. Code Diff
then shows what the selected commits changed together, up to 200 of them. Commits that
follow each other show as one net diff. Commits skipped between them are left out, so a
file changed on both sides of a gap has a labeled part for each side, and its hidden
lines can't be expanded. Refreshing or loading older commits keeps the selection.

**Load older commits** extends the graph and **Refresh** rereads the latest
history. The graph and controls follow the active Bottleneck theme.

The mod uses the existing terminal permission to run a read-only `git log`
in a short-lived project shell on macOS and Linux. Hiding the pane cancels the
read and releases its session. Returning to the pane automatically reloads the
latest page of history for the selected repository and view, just like **Refresh**.

## Files

Choose **Files** in a pane menu to browse the task's current worktree or project
folder. In a workspace tab, choose a project. Selecting a file opens its source.
Markdown opens in Preview, with **Source** available from the toolbar. Text file
links in task activity or the Bottleneck agent conversation open a preview beside
the conversation. HTML opens in [Browser](browser.md) and other text opens in Files.
If Files is already open, it switches to the linked file after confirming any
unsaved edits.

**Edit** enables the source editor. **Save** or Cmd/Ctrl+S writes the file. Files
outside the checkout open read-only from links. The folder tree stays within the
checkout and omits Git metadata and symlink entries. Files supports UTF-8 text up to
1 MiB. If another editor or agent changes a file while you work on it, save reports
a conflict and keeps your draft. **Reload** reads the current file after confirming
any discard. Closing, changing, or replacing a pane asks before discarding edits.

Workspace layouts save the pane's task or project and last file selection. Opening
a saved pane reads the file from disk. File contents and unsaved edits live in
memory while the pane is mounted.

## Notes

Notes ships enabled and can be disabled in Settings → Mods. Type Markdown in the pane,
and use **Write** and **Preview**, or ⌘E, to switch between the text and the formatted
note. Preview supports GitHub extensions such as tables and task lists. Raw HTML shows
as typed. Mods can't open links or load images, so a link shows its address on hover
and an image shows its description.

In a task workspace, Notes opens that task's notes. Each task has one note, saved with
`sdk.storage` under `task.<taskId>`, so it returns when the pane or workspace is reopened
and after a restart. Edits save half a second after typing pauses, and at once when focus
leaves the text, the pane is hidden, or Cmd or Ctrl is pressed. Quitting or closing the
window any other way within that half second can lose the last edits. Panes on the same
task share its note: each reads it again when it gains focus, and asks which version to
keep if both changed. If the note can't be read, the pane stays read-only and offers
**Retry**. Disabling the mod or archiving the task keeps the saved note. Agents don't see it.

In a workspace tab there is no task, so notes aren't saved yet and the toolbar shows
**Unsaved**. Each pane has its own note
in memory, which survives switching tabs. Closing the pane, reloading or disabling the
mod, or quitting the app discards it without asking.

Escape while typing only leaves the text field; pressing it again leaves the task
workspace.

Pressing Cmd/Ctrl+J in the journal dialog opens Notes on the journal file instead,
starting in **Preview**. It fills the page below the navbar without adding a tab. Escape or
Cmd/Ctrl+W closes it and returns to the page it was opened from, and going to any other
page or task closes it too. Nothing about it is saved except the journal. The shell reads
the file every two seconds while the journal is open, passes it as pane data
(`{ journal: string | null, error? }`), and saves the edits Notes sends with
`savePaneData` (`{ text, previous }`). Notes has no access to the file itself.

Main sorts neighboring dated notes newest first when it reads the journal, so files from
when notes were added at the end also show in that order. Headings, undated items, and other
text stay in place. Reading doesn't change the file; adding a note or editing in the pane
saves the new order.

Edits to the journal save as you type. Main replaces the file only if it still holds the
text the edit began from. If an agent, another pane, or an editor changed it first, Notes
stops saving and asks whether to keep your version or use the other one. Until you choose,
Escape while typing only leaves the text field; leaving the journal discards those edits.

Notes declares `settings.get` and `settings.update` for its storage.

## Performance

Performance ships enabled and can be disabled in Settings → Mods. It shows CPU, memory, GPU,
network, disk space, and battery, with a five-minute history of CPU and memory, and what is
using them. **Grouped** totals each task and app; expand a row for its processes, or click
**Open task**. **Processes** lists them all with their IDs. Nothing in it can stop a process.

It declares `system.metrics`, which `app/src/main/system/` answers with Node and commands that
come with macOS. A command that fails makes only its own metric null. On other platforms,
the process list, GPU, network, and battery are null. Names are returned without paths, arguments,
or users, since those can hold secrets. Any enabled mod that declares the operation can read them.

- The mod reads every two seconds while visible, and stops when hidden or paused. Main samples only
  when asked, and calls within a second share a sample. History is in the page's memory, and time
  while hidden is a gap in the line.
- CPU is measured between two samples. For a process, 100% is one full core.
- Memory by process is the footprint Activity Monitor shows. `top` takes most of a second of CPU
  time to read it, so it updates about every 15 seconds. A process not read yet shows its resident memory.
- A process belongs to a task when it descends from the task's agent or is in the agent's process
  group, which keeps children whose parent has exited. One that starts its own group and then loses its
  parent isn't linked. Agents started by the CLI aren't linked either.
- Otherwise a process belongs to the outermost app bundle it runs in, or that of its nearest
  ancestor, so a shell counts toward its terminal app. Bot, side chats, and Terminal panes count
  toward Bottleneck.

The chosen view and sort order are saved with `sdk.storage`.

## Boundaries

A mod can declare `tasks.execution`, `tasks.setPermissionMode`,
`tasks.resolveApproval`, and `tasks.answerQuestion` to show the native mode,
switch it, and answer permission requests and agent questions. These are ordinary
public API calls, not new SDK or desktop privileges. Requests retain the live
run; core validates their task/run identity and one-time resolution. See
[agent limits](agent-limits.md) for provider restrictions.

- Main owns persistence, validation, task/run lifecycle, agents, and authorization.
- The shell owns navigation, mod hosting, theme propagation, and mod settings.
- Each mod owns its UI, data loading, styles, and local component state.
- Bundled mods live in `app/src/renderer/mods/`. They use only the SDK and theme
  variables, not board components, board state, the app stylesheet, or the
  desktop preload bridge.

Read the [mod authoring AGENTS.md](../../app/src/renderer/mods/AGENTS.md) when
changing bundled mods.

A mod page runs in an iframe with `sandbox="allow-scripts"`, without
`allow-same-origin`, Node, Electron, or access to the parent document. Its CSP
blocks network requests, external assets, nested frames, and form navigation.
Main blocks frame navigation away from the host document. This is a browser
capability boundary; an iframe does not promise its own OS process or prevent
CPU-heavy JavaScript from affecting renderer responsiveness.

The shell's production CSP permits one fixed, hashed inline bootstrap. Bundles
arrive through a message from the parent and execute using Blob URLs created
inside the frame. The host accepts messages only from that frame's window;
the SDK accepts responses and context only from its parent. Main accepts the
mod IPC channels only from the existing trusted top-level app sender. Main
then looks up the installed mod and checks its declared operations and enabled
state before using the existing version/input/output-validated API dispatcher.
Frames have no direct Node, SQL, filesystem, or native folder-picker access.
Declared task operations can trigger agent work through core as usual. A mod
that declares `"terminal": true` can drive a local shell through the terminal SDK
after the user enables it.

## Folder format

Personal mods live at `~/.bottleneck/app/mods/<folder>/`. `BOTTLENECK_MODS_DIR` overrides
that directory for development or isolated testing. A folder contains
`manifest.json`, one self-contained browser JavaScript bundle, and an optional
CSS file. This first format has no runtime module imports or external assets;
framework-based mods must bundle their browser dependencies.

```json
{
  "id": "personal.example",
  "name": "Example",
  "version": "0.1.0",
  "modApiVersion": 1,
  "apiVersion": 1,
  "entry": "index.js",
  "stylesheet": "style.css",
  "page": { "title": "Example" },
  "operations": ["tasks.list", "settings.get", "settings.update"]
}
```

IDs are stable dot-separated names; persisted record IDs remain UUIDv7.
Manifest and asset validation rejects unsupported versions, unknown API
operations, duplicate or reserved IDs, paths outside the mod folder, and files
over 4 MiB. Asset names are simple filenames, without directories. Local mods
cannot override a bundled mod's identity. Invalid folders are reported in
Settings → Mods and do not prevent other pages or the board from loading.

Mod contracts live in `app/src/contract/mod/`. These are new pre-release mod
and desktop IPC contracts. Existing domain API operations, entity schemas,
migrations, and operation snapshots are unchanged. Existing Vite builds the SDK
and compiles Terminal with xterm.js and its WebGL add-on, Code Diff, Git Visualizer,
Notes with Marked, and Performance. The app runs the compiled files, and **Copy
mod** copies those same files. Compiled mods are not minified, so a copy stays
readable.
Electron main uses the native `node-pty` package for terminal sessions.

## SDK

The host installs `window.bottleneckMod` before running a mod's code. TypeScript
interfaces are in `app/src/renderer/mods/sdk/index.ts`. The container provides
`<div id="root"></div>`. For a plain JavaScript mod, `index.js` can be:

```js
const sdk = window.bottleneckMod;
const root = document.getElementById("root");

async function refresh() {
  try {
    const { tasks } = await sdk.api.call("tasks.list", {});
    root.textContent = `${tasks.length} tasks`;
  } catch (error) {
    root.textContent = error.message;
  }
}

sdk.onVisibilityChange((visible) => {
  if (visible) void refresh();
});
```

Available SDK methods:

| Method                         | Behavior                                                            |
| ------------------------------ | ------------------------------------------------------------------- |
| `api.call(operation, input)`   | Typed public data API call, restricted to declared operations       |
| `storage.get(key)`             | Read this mod's JSON setting; missing values return `undefined`     |
| `storage.set(key, value)`      | Save this mod's JSON setting through core                           |
| `openTask(taskId)`             | Open the task's workspace from the active mod page                  |
| `openPane(modId, data?)`       | Open or update an adjacent Workspace mod pane with JSON data        |
| `onPaneData(listener)`         | Report the current pane data and later changes                      |
| `savePaneData(data)`           | Replace the pane's data, saved with its workspace                   |
| `getTaskId()`                  | Task the frame was opened for, else its task workspace's, or `null` |
| `terminal`                     | Open and control this frame's local shell sessions                  |
| `isVisible()`                  | Current page visibility                                             |
| `onVisibilityChange(listener)` | Immediately report visibility, then changes; returns unsubscribe    |
| `onCommand(listener)`          | Reserved: the shell currently sends none; returns unsubscribe       |

Storage requires the corresponding `settings.get` / `settings.update`
permissions. Keys are up to 100 letters, digits, underscores, dots, or hyphens.
Main derives `mod.<modId>:<key>`; a mod cannot choose a different namespace,
project scope, or core setting.
Settings continue using the existing SQLite persistence and change log; this
adds no sync engine and does not synchronize mod bundle files.

### Opening a mod beside another

An active Workspace pane can call `openPane` to open an enabled mod by manifest
ID. The shell opens it immediately to the right, or updates one already opened
there by the same pane. Both bundled and personal mods can use it. The
destination receives JSON from the shell through `onPaneData`. The shell keeps
the data with the pane when saving the workspace, so the pane reopens with it.
The destination interprets the data using its own permissions.

A mod in any Workspace pane can also call `savePaneData` to replace its own data,
such as the project it shows. The shell saves it in the pane's layout and reports
it through `onPaneData` when the workspace or app reopens. Each pane has its own
data. Closing the pane or choosing other content for it discards the data.

### Terminal access

The bundled **Terminal** mod uses the public SDK to render a local shell.
In a task workspace, Terminal reads the assigned task through `tasks.get` and
starts each new shell in that task's project folder. Elsewhere it uses the
**Terminal starting folder** from Settings → General, which defaults to `~/`.
A changed folder applies to the next shell that starts.

A Terminal pane remembers the folder its shell was last in. The pane's next shell
starts there, including after Bottleneck restarts. Running commands and earlier
output are not restored. The pane uses its usual starting folder when the
remembered one is missing, or when the starting folder itself has changed. Main
reads the folder from the running shell on macOS and Linux, about a second after
output appears, and never sends it to the mod. Windows panes always use the
starting folder. Folders are remembered only for the bundled Terminal: personal
mods always start where `terminal.open()` says.

Exiting the shell ends the
session; press Enter or return to the tab to start another. Cmd/Ctrl+W closes the
pane and its session.

Terminal fits whole rows to the available height.
The space below the last row uses the same theme background as the shell output.
It draws with xterm's WebGL renderer, so block and box characters join up between
rows. Without WebGL it falls back to xterm's DOM renderer, which leaves small gaps.

Personal mods use the same interface:
`terminal.open({ projectId, directory, cols, rows })` returns a session ID. `projectId` is
optional. Omit it to start in the **Terminal starting folder**. `directory` starts in one of
the project's extra directories, by its name from `projects.directories`.
`write(id, data)`, `resize(id, cols, rows)`, `read(id)`, and `close(id)`
operate on that session. The [authoring guide](mod-authoring.md#terminal-access)
describes inputs and how to consume output.

The bundled Terminal is enabled by default. Git Visualizer and personal mods declaring
`terminal: true` default to disabled. Settings → Mods shows **Can run local commands and read terminal
output** in the mod's expanded details and in its enable switch's tooltip. Adding the capability to an enabled
mod requires enabling it again. The existing switch covers edits to a mod
whose shell capability is already enabled. Git Visualizer and personal mods
require approval on each device.

The trusted frame host attaches the installed mod ID and a frame identifier.
Main checks the sender, enabled capability, session owner, and request shape.
Main resolves the project's folder on this device, or the `terminal.folder`
setting when no project is given, and starts the default shell there with the
user's account permissions. The mod does not receive the path from the setting,
though its shell can print it. The folder is the starting
directory. It does not restrict filesystem or network access.

Sessions and unread output are in memory. Switching tabs preserves sessions
and the bundled Terminal pauses polling while hidden. Main caps unread output
at 262,144 UTF-16 units per session and marks dropped output on the next read.
Disabling, deleting, removing, or reloading the frame closes its terminal
sessions. Window exit or renderer failure also closes them. See
[Workspace panes](#workspace-panes) for when a task's workspace keeps its frames.

### Storage limits

Each key holds one JSON value of any shape, and a mod can use any number of
keys. This suits preferences and small-to-medium data. A dedicated mod data store is deferred until a mod needs one.
Current behavior:

- `set` replaces the whole value. Concurrent writes to one key keep the last
  write, so large collections should be split across keys.
- A mod cannot list its keys or delete one; `set(key, null)` stores JSON null.
- Disabling a mod or manually removing its folder keeps stored values.
  **Delete mod** in Settings → Mods removes a personal mod's whole source folder
  and clears its saved values and extra payloads. Minimal setting tombstones
  and outbox entries remain for the future-sync boundary.
- No per-mod or per-value size limit is enforced.
- Each changed value appends a change-log row, and the log is not compacted.
  Mods should batch or debounce frequent writes, such as per-keystroke saves.
- Values are syncable settings, so all mod data would sync once sync exists.
  There is no device-only option.
- Sandboxed mod frames have no origin of their own, so `localStorage` and
  IndexedDB are unavailable; SDK storage is the only persistence.

This namespace applies to settings storage. Declared domain operations still
provide the same task/project/run/event data as the public API, rather than a
separate task database for each mod. The shell owns the `ui.mods` setting,
`{ disabledIds, order, inNewPanes, terminalDeviceId, terminalEnabledIds }`; runtime mods cannot change that core setting through
their namespace.

Settings → Mods lists one row per mod, with an eye icon, an enable switch, and a
menu holding **Copy mod**, plus **Edit mod** and **Delete mod** for personal mods. Click a
row's name to show the mod's API operations and other access.

Drag a row in Settings → Mods, or focus its grip and press the up or down
arrow key, to reorder mods. The order is saved as `ui.mods.order` and the
catalog returns mods in that order, which the Workspace pane menu and picker
follow. Mods missing from the order, such as new installs, follow the ordered
entries in folder-scan order, then any built-in panes missing from it.

The navbar lists **Board**, then each workspace tab. Cmd/Ctrl+1–9 and
Cmd/Ctrl+Shift+`[` and `]` follow the navbar. Every mod, bundled or personal, opens
in a Workspace pane.

Theme variables and `data-*` appearance flags are sent initially and whenever
the theme changes. Requests correlate by ID,
time out after 30 seconds, and reject on unload. A timeout does not cancel an
operation already accepted by core.

## Copy, paste, and edit

Open **Settings → Mods → Add mod**, paste a complete mod, and click
**Install mod**. **Use example mod** supplies a working task-count page that
uses theme tokens and needs no build step. The new mod appears in the Workspace
pane picker once its eye icon is clicked. The installed Electron app loads personal code at runtime.

**Copy mod** copies a JSON object containing `manifest`, `script`, and `css`.
The manifest uses the folder format above; `script` is the browser JavaScript
text and `css` is optional stylesheet text. Providing CSS requires the manifest's
`stylesheet` field. Personal settings and application data are never included.
The existing 4 MiB per-asset limit applies, including UTF-8 size, and pasted
text is limited to 64 Mi characters before parsing, allowing for JSON escaping.

**Edit mod** opens a personal mod's name, page title, JavaScript, CSS, and declared
operations as readable fields. **Raw JSON** switches the editor to the complete
mod in the Copy mod format, so a whole copied mod can be pasted at once. Raw
edits must keep the mod's manifest ID; installing under another ID uses
**Add mod**. Switching back to fields requires valid JSON. **Save mod** writes
and reloads it without restarting Electron. Saved preferences remain; unsent input inside the reloaded
page is lost. Browser JavaScript works directly; React/JSX and TypeScript source
must be compiled by the author before sharing. Framework dependencies belong
in the self-contained browser bundle.

An existing personal ID requires an explicit **Replace** checkbox when
importing. Replacement preserves its settings and enabled/disabled state.
Bundled IDs cannot be replaced: to customize one, copy it, change the manifest
ID in the pasted JSON, and install it as a personal mod. Its saved settings
start separately from the bundled mod.

The clipboard schema lives in `app/src/contract/mod/package.ts`. The new
desktop-only `saveMod(mod, replace)` IPC checks the trusted top-level sender
and validates again in main before writing. Files are staged before activation;
failed staging leaves the old mod in place. Extra files in an existing personal
folder are retained. Runtime mods have no installation or filesystem capability.
The domain API and its snapshot are unchanged; this adds no dependencies or
compatibility/versioning system.

### Delete personal mods

**Delete** is available for enabled and disabled personal mods. Confirmation
names the mod and explains that its complete folder (including additional source
files) and saved mod data will be permanently removed. It disappears from the
list and navigation; reinstalling requires a copy of its package or source and
starts without saved preferences. Disable retains files and preferences.
Bundled mods can be disabled but cannot be deleted.

The trusted-shell-only `deleteMod(modId)` call uses `bottleneck:mods-delete` with
the existing sender checks. Main resolves the mod ID to a validated personal
folder, rejects symlinked directories and bundled IDs, and serializes catalog
scans, installation and deletion. Deletion blocks new mod calls and waits for
accepted calls to finish before clearing settings. Frames cannot delete mods.

Cleanup clears app-scoped `mod.<modId>:` settings' values and unknown extra
payloads, records existing-schema tombstones and outbox entries transactionally,
and removes only this ID from `ui.mods.disabledIds`, `ui.mods.order`, and
`ui.mods.inNewPanes`. Child mod namespaces and
other settings are preserved. Projects, tasks, runs and events created through
domain operations remain application data.

Files are staged under a hidden `.delete-<modId>` directory with recovery
metadata before database cleanup; database failures restore the original folder.
Partial file-removal failures remain visible as disabled pages with a retry
message. Delete again finishes cleanup, including after restarting. Source files
and recovery metadata must be removed before success is reported. No database
schema, public domain API, mod SDK, dependencies, or domain snapshots change.

For an agent to generate or edit a mod, provide the
[mod authoring guide](mod-authoring.md). It covers the runtime limits, SDK,
operations, theme variables, a complete template, and both delivery paths:
writing a folder in the mods directory, or returning the clipboard JSON
object for the same Add mod flow.

## Lifecycle and development

The pane menu is generated from the enabled manifests chosen for new panes. Mods mount when first shown
and stay mounted while switching views or opening a task, preserving their
unsent input. Disabling or removing a mod unloads it; unsent in-memory drafts
are lost. Disabling or manually removing its folder retains saved preferences;
Delete also clears saved mod data. Settings → Mods shows declared operations,
load errors, enable/disable controls, and personal-mod deletion.

Mods should unsubscribe and pause polling when hidden. The SDK cleans
up pending requests on unload. Runtime errors and load timeouts show a page
error with **Reload mod**.

The shell's shortcuts work in every mod, and a mod can't see or block them. The SDK
loads before the mod's code, takes these keys in a capturing window listener, and
posts them to the shell:

- Cmd+Shift+`[` and `]` for the previous and next navbar page, and Cmd+1–9 to jump to
  a page (9 is the last).
- Cmd+B to open or close Bot, including when Code Diff has focus.
- Cmd+N, P, K, T, U, `,`, and J (ignored unless the experimental journal is on).
- In a Workspace pane, Cmd+`[` and `]` to move between panes, and Cmd+D and
  Cmd+Shift+D to split. The shell's `context` message tells the SDK when the frame is
  `embedded` there.
- Outside text fields, `?`, and A, M, and E to cycle the default agent, model, and
  effort, with Shift to cycle backward.

A mod can keep Escape, and any of these pressed with Ctrl instead of Cmd, by calling
`preventDefault()`. Terminal needs its Ctrl keys. `bootstrap.test.ts` presses every
shortcut in the Global and Workspace keybind lists, so adding one there without
forwarding it fails.

This stops ordinary mod code, not code written to defeat it. The listener shares the
frame with the mod, which could still replace built-in browser functions, rewrite its
document, or move focus into a hidden text field or a frame of its own.

A frame posts a `focus` message when it gains focus. The shell gets no event when
focus moves between two frames, and its `document.activeElement` can keep naming
the old one, so Workspace tracks the focused mod pane from these messages. Embedded
mods cannot take focus from another pane: the SDK holds a mod's `focus()` call until
its frame has focus, unless it responds to a click or key. It also restores the
last focused control when focus returns, because Chromium clears it.

Cmd/Ctrl+W never reaches a page as a key. The app menu binds it to a Close item
instead of Electron's default Close Window, which quit Bottleneck; the item sends
a close request to the shell. The shell closes the focused pane, or
the open project page, epic page, or journal. With a dialog open, or nothing to
close, the request does nothing.

Folder changes are debounced and reload affected pages. During `pnpm dev`,
edits to a bundled mod are rebuilt into the bundled mods directory, which
reloads the page without restarting Electron. Outside the dev server,
`pnpm build` or Cmd/Ctrl+Shift+B builds them and removes the output of mods the app no
longer ships. Manifest permissions, mod protocol, main, and preload changes
require the existing Cmd/Ctrl+Shift+B rebuild after tasks finish.

Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` from `app/`.
A manual smoke check should create a project and task, then open Code Diff and a
personal mod in Workspace panes. Move between them with ⌘[ and ⌘], and verify that
⌘⇧] switches navbar pages and ⌘N opens the task composer directly from the
personal mod. Switch themes, disable and re-enable Code Diff, and add and edit a
personal mod. Also paste the example, edit and save its JavaScript and CSS, copy
and reinstall it under another ID, and verify duplicate-ID replacement requires
consent. Confirm a personal mod cannot access `parent.document`,
`window.bottleneck`, Node, or another mod's settings.

Later work includes other extension points, broader SDK documentation and
examples, and any reviewed sync distribution for mod source. The
first implementation supports pages and navigation only. Global user CSS,
mod-contributed themes, columns, card fields, toolbar buttons, and filters are
not current capabilities. Existing manifest version fields/checks remain,
while new version-management and compatibility-testing work is deferred.
The built-in General project runs agents in `~/.bottleneck/app`, where
`AGENTS.md` points to a copy of this format's [authoring guide](mod-authoring.md), so a
General task can write mod folders directly. So can Bot, whose instructions point to the same copy. Agents elsewhere can still return
pasteable browser-ready JSON or edit a mod folder through the user's own tools.
