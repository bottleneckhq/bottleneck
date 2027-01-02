# Creating mods for users

Status: current guide for the implemented page-mod format, checked against
source on 2026-10-18. [The mod implementation](mods.md) defines the boundary
and its rationale. This guide describes the same rules as steps for authors.

Give this file to an agent that is writing or editing a mod for a Bottleneck
user. It is self-contained: an agent can follow it without the Bottleneck
repository. Links to source files are for reference only. Bottleneck bundles
this file as `~/.bottleneck/app/mod-authoring.md`, which the instructions for General
tasks and Bot point to, so changes here ship with the next build.

Open **Settings → Mods → Documentation** for the installed app's full operation
schemas and the [account quota example](mod-usage.md).

## What a mod can do

A mod adds one page that the user opens in a Workspace pane, chosen from the pane
menu. It doesn't get a navbar item. The page runs in a sandboxed
iframe and talks to Bottleneck only through `window.bottleneckMod`, the SDK.
Through the SDK, a mod can:

- read and change projects, tasks, runs, and events through the public API;
- save its own JSON preferences;
- open a task in its Bottleneck workspace.
- start and control local shell sessions with the terminal capability.

Native task permissions are available through three declared public operations:

```js
// Include these operation names in your manifest before calling them.
const execution = await sdk.api.call("tasks.execution", { id: task.id });
// Display effectiveMode for a live run; selectedMode is the next-run preference.
// Use modes[].available and unavailableReason to build the picker and its cycle.
await sdk.api.call("tasks.setPermissionMode", {
  id: task.id,
  mode: selectedNativeId,
});
// Invoke only for an explicit user decision on the currently displayed request.
await sdk.api.call("tasks.resolveApproval", {
  id: task.id,
  requestId: displayedRequest.id,
  decision: "deny", // or "allow" when displayedRequest.canAllow is true
  note: "Stay within the project.", // optional follow-up, max 2,000 characters
});
// Answer a pending question (a request whose `questions` is non-empty).
await sdk.api.call("tasks.answerQuestion", {
  id: task.id,
  requestId: displayedQuestion.id,
  // One entry per question ID. Values are option labels, or free text when
  // the question's allowsOther is true. Use one value unless multiSelect.
  answers: { [question.id]: [chosenLabel] },
});
```

A task may run in its own Git worktree. Setting its status to `done` without
merging permanently deletes that work, so merge a reviewed task first, and ask the
user before finishing one whose workspace says `unmerged`. A merged task stays in `pending_approval` for
the user to verify; set it to `done` when they finish it again:

```js
// Declare both operations in your manifest.
let workspace = await sdk.api.call("tasks.workspace", { id: task.id });
if (task.status === "pending_approval" && workspace.phase === "ready") {
  // Call when the user asks to finish. Bottleneck shows its own confirmation, where
  // the user can edit the commit message.
  workspace = await sdk.api.call("tasks.merge", { id: task.id });
  // If the user cancels, the merge does not start and the phase stays "ready".
  // Read tasks.workspace about once a second while phase is "merging" or "checking".
  // Then phase is "merged", or `error` says why it stopped. A task with nothing
  // to merge is already done.
} else {
  await sdk.api.call("tasks.update", { id: task.id, status: "done" });
}
```

`tasks.workspace` returns `worktree`, `branch`, `targetBranch`, `phase` (`none`,
`preparing`, `ready`, `merging`, `checking`, or `merged`), `unmerged`, `error`,
`failedCheck`, and `directories`. `failedCheck` is `{ command, output, directory? }`
while a check that failed during a merge waits for the user, otherwise null. It
never returns a folder path. `tasks.resolveCheck` takes `{ id, action }`: `fix` sends the
output to the task's agent, which starts a turn and uses tokens, and `dismiss`
clears it. Call it only when the user chooses.

A project can have extra directories, and a task can have a worktree for each.
`directories` lists the task's worktrees as
`{ directory, branch, targetBranch, merged, unmerged }`. `directory` is the extra
directory's folder name, or null for the project folder. `branch` and
`targetBranch` above are the project folder's, while `phase`, `unmerged`, and
`error` cover all of them, as does `tasks.merge`. Pass a name from the list as
`directory` to `tasks.diff`, `tasks.diffFile`, `tasks.diffOptions`,
`tasks.branches`, `tasks.branchConflicts`, or `tasks.setBranch` to use that
worktree. Leave it out for the project folder.

Without a task, `projects.directories` lists a project's repositories. Pass a `directory`
from it to `projects.diff`, `projects.diffFile`, `projects.diffOptions`, or `terminal.open`.
It is the folder's name, with parent folders such as `work/api` when two extra directories
have the same one. Leave it out when it is null. Folders outside Git, and ones in a checkout
already listed, are left out.

`tasks.changes` returns `taskId`, `branch`, `additions`, `deletions`,
`conflicts`, and `directories`. The first fields describe the project folder, and
`directories` has `{ directory, branch, additions, deletions, conflicts }` for
each of the task's worktrees. For a worktree task, `branch` and the counts are the
branch it merges into and its unmerged lines. Otherwise they are the project folder's checked-out branch and
all uncommitted lines there. `branch` is null outside Git or with a detached
HEAD. `conflicts` lists the files a test merge of `branch` into the task's saved
commits would conflict in, or is empty when it merges cleanly. It is null without
a ready, unmerged worktree, when the target branch is gone, or with Git older
than 2.38. Each call runs Git, so read it for one open task, not for every task
in a list.

`tasks.branches` returns `taskId` and `branches`, the local branches a task can
use. `tasks.setBranch` takes `{ id, branch, directory?, resolveConflicts? }` and returns the
same fields as `tasks.changes`. For a worktree task it changes the branch to
merge into. When that branch lacks commits the task's branch got from its old
target, it moves only the task's own changes onto it. Conflicts there reject the
call unless `resolveConflicts` is true, which leaves them for the task's agent in
a new turn and uses tokens, so set it only after the user chooses. Otherwise it
switches the project folder's branch, which affects every task there, so call it
only when the user picks a branch. It rejects with a message while an agent is
working or when Git would overwrite files.

`tasks.branchConflicts` takes `{ id, branch, directory? }` and returns `taskId`, `branch`,
and `conflicts`: the files moving a worktree task's changes onto `branch` would
conflict in. It is empty when they move cleanly or nothing has to move, and null
when Git can't test it, such as before version 2.38. It changes nothing.

Each request has `questions`: empty for approvals, otherwise
`{ id, header, question, options: [{ label, description }], multiSelect,
allowsOther, secret }`. Every question must be answered in one call. Deny the
request with `tasks.resolveApproval` to skip it.

`tasks.execution` returns `provider`, `selectedMode`, `effectiveMode`,
`pendingMode`, `runId`, `sandboxEnabled`, native `modes`, and local pending
`requests`. These are execution controls, not namespaced mod storage keys.
Never use `tasks.respond` or arbitrary JSON to resolve a permission. Do not
guess a decision from agent output, replay an old request ID, or offer a
non-allowable request as approvable. A task can be Needs input while its agent
process is still alive; the approval resolves that original action. Notes are
ordinary follow-ups and may be delivered in the next turn. Scope grants and
rich structured question answers are not exposed by this initial contract.

For a Shift+Tab shortcut, handle only the focused prompt/reply or mode button,
skip disabled native modes, and preserve ordinary reverse focus navigation
elsewhere. Where you handle it, always call `preventDefault()`, including on key
repeat and when no switch can start yet, so focus never jumps instead. A saved selection is not evidence of an
active switch: keep showing `effectiveMode` until acknowledgement, and show
pending/error state. The core requires sandboxing in every mode
except `fullAccess`, which runs the agent with no sandbox or permission prompts.
Select it only on an explicit user choice, label it clearly, and treat
`sandboxEnabled: false` as a Full Access run.

A mod cannot add board columns, card fields, toolbar buttons, filters, themes,
global CSS, or background jobs. The browser frame cannot directly reach the
network, filesystem, Node, Electron, or parent window. Terminal access is
available through the SDK described below.

## Pick a delivery method

A mod has three parts: a manifest, one JavaScript file, and an optional CSS
file. You can deliver them in one of two ways.

**Write a folder** when you can write files on the user's machine. Personal
mods live in `~/.bottleneck/app/mods/<folder>/`. The `BOTTLENECK_MODS_DIR` environment
variable overrides this directory. Name the folder after the mod ID.

```text
~/.bottleneck/app/mods/personal.waiting/
  manifest.json
  index.js
  style.css
```

Bottleneck watches this directory. New, changed, and removed mods reload
without a restart. A new mod is not offered in panes until the user clicks its
eye icon in Settings → Mods. Write the JavaScript and CSS before `manifest.json`. A
manifest that names a missing file shows a load error until the file exists.

**Return pasteable JSON** when you cannot write files, for example in a chat.
The user opens **Settings → Mods → Add mod**, pastes it, and clicks
**Install mod**, then clicks its eye icon to list it in new panes. The object holds the manifest and the file contents as
strings:

```json
{
  "manifest": { "id": "personal.waiting", "...": "..." },
  "script": "(() => {\n  const sdk = window.bottleneckMod;\n  ...\n})();\n",
  "css": "body { margin: 0; }\n"
}
```

`css` is optional, but CSS requires a `stylesheet` filename in the manifest.
Return the complete object as valid JSON in one code block, with code
escaped as JSON strings. Generate it with `JSON.stringify` if you can run
code. To update a mod that is already installed, keep its `id`; the user
must tick **Replace**, which keeps the mod's saved settings.

Users can also click **Copy mod** in Settings → Mods to copy an installed mod
in this format. Use it as input when editing a mod you did not write.

## Manifest

```json
{
  "id": "personal.waiting",
  "name": "Waiting on me",
  "version": "0.1.0",
  "modApiVersion": 1,
  "apiVersion": 1,
  "entry": "index.js",
  "stylesheet": "style.css",
  "page": { "title": "Waiting" },
  "icon": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 7v5l3 2\"/></svg>",
  "operations": [
    "tasks.list",
    "projects.list",
    "settings.get",
    "settings.update"
  ]
}
```

| Field           | Rule                                                                                                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`            | Two or more dot-separated parts. Each part starts with a lowercase letter, then lowercase letters, digits, or hyphens. Up to 100 characters. Prefer `personal.<name>`. |
| `name`          | 1–80 characters. Shown in Settings → Mods.                                                                                                                             |
| `version`       | 1–40 characters. Not interpreted; use `0.1.0` style and bump it when you change the mod.                                                                               |
| `modApiVersion` | Exactly `1`.                                                                                                                                                           |
| `apiVersion`    | Exactly `1`.                                                                                                                                                           |
| `entry`         | A filename ending in `.js`, using only letters, digits, `_`, and `-` before the extension. No directories.                                                             |
| `stylesheet`    | Optional. Same rule, ending in `.css`.                                                                                                                                 |
| `page.title`    | 1–80 characters. Shown in the pane menu. Keep it short.                                                                                                                |
| `icon` | Optional. One complete `<svg>` element, up to 16,384 characters. Shown beside the title. See [Icon](#icon). |
| `operations`    | The API operations the mod calls. Calls to anything else fail.                                                                                                         |
| `terminal`      | Optional. Set to `true` to request access to local shell sessions. Users enable the mod in Settings → Mods. |
| `comments`      | Optional. Set to `true` to add code comments to the unsent reply of the task the page is opened on. |

Declare only the operations the mod uses. Users see this list in Settings →
Mods. Storage needs `settings.get` to read and `settings.update` to write.

Installed mod IDs are reserved, including the bundled `bottleneck.terminal`,
`bottleneck.code-diff`, `bottleneck.git-visualizer`, `bottleneck.notes`, and
`bottleneck.performance`.
To customize a bundled mod, copy it and give it a new ID. The copied script is
readable JavaScript.
Each file must be at most 4 MiB.

## Icon

Set `icon` to help users spot the mod in the pane list and pane menu. Without
one, the mod gets a generic puzzle piece.

- Start with `<svg` and include `xmlns="http://www.w3.org/2000/svg"` and a square
  `viewBox`. Leave out XML declarations and comments before the element.
- Only the shape is used. Bottleneck fills it with the theme's text color, so
  colors are ignored and an opaque background shows as a solid square.
- It appears at 14px. Use simple outlines on a 24 by 24 grid with a stroke width
  near 1.8. SVGs copied from [Lucide](https://lucide.dev) fit well.
- Scripts and links to other files in the SVG don't run or load.

To change it later, edit the mod in Settings → Mods under **Raw JSON**.

## Terminal access

Set `"terminal": true` in the manifest and enable the mod in Settings → Mods.
The user is granting the mod the ability to send any local shell command and
read its output. Bottleneck starts the account's normal shell in a project's
folder, or in the folder from Settings → General when you don't pass a
project. The shell runs with the user's permissions and can leave that folder.
Mods should open a shell from a user action and make any automated command
they send clear in the UI.

| SDK method | Result |
| --- | --- |
| `terminal.open({ projectId, directory, cols, rows })` | Returns a session ID. `projectId` is optional: use a project UUID from `projects.list`, or omit it to start in the folder from Settings → General (`~/` by default). `directory` is also optional: with a project, pass a name from `projects.directories` to start in that extra directory. A folder that is missing on this device returns an error. |
| `terminal.write(id, data)` | Sends up to 65,536 UTF-16 units of input. Include a carriage return for Enter. Queue writes to preserve input order. |
| `terminal.resize(id, cols, rows)` | Updates the terminal dimensions. Open and resize accept 2–500 columns and 1–300 rows. |
| `terminal.read(id)` | Returns `{ data, truncated, exitCode }`. Reads consume up to 65,536 UTF-16 units of output. An empty string means no new output. `truncated` indicates earlier unread output was dropped. A numeric `exitCode` ends the session after its last output. |
| `terminal.close(id)` | Closes the session. Call it when closing your terminal pane. |

Declare `projects.list` only if your script calls it. Terminal methods are
separate from the public domain operations in `operations`. Each mod frame
can only use its own sessions. Keep one read in flight per session and pause
reading when hidden. Bottleneck holds at most 262,144 UTF-16 units of unread
output per session while the shell continues running. Sessions close when
the page reloads, unloads, or Bottleneck quits. Catch errors and surface them
in the page.

To display a real terminal, bundle xterm.js and its CSS with the mod. Forward
terminal input to `write` and send read results to xterm.js as terminal text.
The bundled Terminal mod uses this approach and can be copied as a JSON mod
from Settings → Mods.

## Code comments

Set `"comments": true` in the manifest to let the page add comments on code to
its task's unsent reply. They appear above the reply box in task detail, and
only the user sends them. Bundled Code Diff works this way.

| SDK method | Result |
| --- | --- |
| `comments.onChange(listener)` | Calls `listener(comments)` immediately and on every change, including when the user removes or sends them. `comments` is in the order the reply numbers them, or `null` when none can be added: the page has no task, or the task hasn't started. Returns an unsubscribe function. |
| `comments.add(comment)` | Adds a comment. Rejects a repeated `id` or a 51st comment. |
| `comments.update(comment)` | Replaces the comment with the same `id`. Does nothing if it was already sent or removed. |
| `comments.remove(id)` | Removes a comment. |

A comment is `{ id, path, directory?, compare, start, end, excerpt, text }`:

- `id`: a string you choose, unique in the reply, up to 100 characters.
- `path`: the file's path from the diff.
- `directory`: the extra directory the diff was read from. Leave it out for the
  project folder.
- `compare`: the diff comparison the lines were read from.
- `start` and `end`: the first and last lines, each `{ side, line }`. `side` is
  `"old"` for a removed line and `"new"` for any other.
- `excerpt`: the lines as the diff shows them, each starting with a space, `+`,
  or `-`. Up to 20,000 characters.
- `text`: what the user wrote, up to 10,000 characters.

Add comments only when the user asks to. These methods are separate from
`operations` and always apply to the page's own task.

## Runtime environment

Bottleneck builds the page as follows:

```html
<html>
  <head>
    <style>
      /* your CSS */
    </style>
  </head>
  <body>
    <div id="root"></div>
    <!-- SDK, then your JavaScript, as classic scripts -->
  </body>
</html>
```

When your script runs, `#root` exists and `window.bottleneckMod` is ready. Your
code must follow these limits:

- **One classic script.** Do not use `import`, `export`, or top-level `await`.
  Do not load other scripts. Wrap your code in an IIFE so it does not create
  globals.
- **No `eval`.** `eval`, `new Function`, and string timers are blocked. Some
  template libraries depend on them.
- **No inline handlers.** HTML attributes such as `onclick="..."` do not run.
  Use `addEventListener`.
- **No network.** `fetch`, `XMLHttpRequest`, `WebSocket`, and `EventSource` fail.
  External images, fonts, and stylesheets do not load. Images must be
  `data:` URLs or inline SVG. Web fonts cannot load; use the theme font
  variables.
- **No browser storage.** `localStorage`, `sessionStorage`, IndexedDB, and
  cookies are unavailable. Use `sdk.storage`.
- **No browser dialogs or navigation.** `alert`, `confirm`, `prompt`, popups,
  downloads, and form submission are blocked. Build confirmations in the
  page. A `<dialog>` with `showModal()` works. Handle a button click or Enter
  key instead of a form `submit` event; a sandboxed form does not fire one.
- **Clipboard access is not guaranteed.** Do not make a feature depend on it.
- **Errors take over the page.** Any uncaught exception or unhandled promise
  rejection replaces the page with an error and a **Reload mod** button.
  Catch errors from every SDK call and show them in the page.
- **Load fast.** If the script has not finished running after 15 seconds,
  the page shows a load error. Do not block at startup; fetch data after the
  page becomes visible.

The page stays mounted while the user switches to other pages or opens task
detail, so its in-memory state survives. Disabling, deleting, editing, or reloading the
mod discards it.

### Frameworks and TypeScript

Plain JavaScript with DOM APIs needs no build step and is the default choice.
Use a framework only if the user asks for one or the page is large. In that
case, compile the code yourself into one self-contained browser script, using
the IIFE format with every dependency bundled, and deliver only that output.
Bottleneck does not compile JSX or TypeScript or install packages. Keep the
source in the user's own project. Extra files that you place in a mod folder
are kept when the user replaces the mod, but are not loaded.

## SDK

```js
const sdk = window.bottleneckMod;
```

| Method                         | Behavior                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `api.call(operation, input)`   | Calls a declared API operation. Resolves with its output, or rejects with an `Error`.                   |
| `storage.get(key)`             | Resolves with this mod's saved JSON value, or `undefined` if none was saved.                            |
| `storage.set(key, value)`      | Saves one JSON value under this mod's key, replacing the previous value.                                |
| `openTask(taskId)`             | Opens the task's workspace. Rejects if the mod's page is not the active page.                               |
| `openPane(modId, data?)`       | From a visible Workspace pane, opens an enabled mod to its right. Reuses the adjacent pane opened by the caller for that mod. |
| `onPaneData(listener)`         | Reports the current data (initially `null`) and changes. Returns an unsubscribe function.                |
| `savePaneData(data)`           | Replaces this Workspace pane's data, which is saved with the workspace. Rejects if the save fails. |
| `getTaskId()`                  | The task this frame was opened for, else its task workspace's, else `null`. Read it once visible.       |
| `isVisible()`                  | Whether the page is currently shown.                                                                    |
| `onVisibilityChange(listener)` | Calls `listener(visible)` immediately and on every change. Returns an unsubscribe function.             |
| `onCommand(listener)`          | Reserved for shell commands. Bottleneck currently sends none. Returns an unsubscribe function.          |
| `comments`, `terminal`         | See [Code comments](#code-comments) and [Terminal access](#terminal-access).                            |

Every SDK promise can reject: invalid input, an undeclared operation, a
disabled mod, a core error, or no response within 30 seconds.
`tasks.merge` has no time limit, because it waits for the user. A timeout
does not cancel an operation that core already accepted, so retry a
creating or replying call only after checking whether the first one
succeeded.

Call `openPane` in response to a user action. The optional payload is a JSON
value with a maximum serialized length of 16,384 UTF-16 code units. The
destination validates its own data format and uses its own declared
permissions. Pane data is saved with the workspace, and discarded when the pane
is closed or its content is replaced.

Use `savePaneData` to remember what a pane shows, such as its selected project.
The same size limit applies. `onPaneData` reports the data before the page first
becomes visible when the workspace or app reopens, and again after each save.
Each save replaces the previous data and is recorded in the change log, so save
when the user makes a choice, not on a timer. Use [storage](#storage) for data
that all of the mod's panes share.

The page starts hidden. Visibility becomes true after Bottleneck sends the
first context message. Start loading data in `onVisibilityChange`, as in the
template below, not at the top level of the script.

### Storage

Storage keys are 1–100 letters, digits, `_`, `.`, or `-`. Bottleneck stores
each key as `mod.<modId>:<key>`, so mods cannot read each other's data or
core settings.

- `set` replaces the whole value. Split large collections across keys.
- A mod cannot list or delete keys. `set(key, null)` stores `null`.
- Each write is recorded in a change log that is never compacted. Debounce
  saves made while the user types, and do not save on every animation frame
  or poll.
- Values remain after disabling a mod or manually removing its folder, and are
  not device-local. Settings → Mods → **Delete mod** permanently removes the personal
  mod's entire source folder and clears its saved data. Reinstalling starts
  fresh. Minimal setting tombstones remain for future sync; other mods' settings
  and application projects, tasks, runs, and events stay intact. Frames cannot
  delete mods. Bundled mods support Enable/Disable rather than deletion.
- No size limit is enforced, but storage is meant for preferences and small
  data. A mod that stores large or fast-growing data needs a different design;
  tell the user rather than working around this limit.

Calling `api.call("settings.get" | "settings.update", ...)` directly gets the
same namespacing. Use `sdk.storage` instead.

## API operations

All IDs are UUIDv7 strings. All timestamps are UTC Unix epoch milliseconds.
Every input is validated before it is sent; unknown or missing required
fields reject the call. Each entity has `id`, `createdAt`, `updatedAt`,
`deletedAt`, and `deviceId` in addition to the fields shown. List and get
operations omit deleted records. A task's `updatedAt` is the time of the last
input or output in its conversation: a draft's prompt, a reply or answer, or the agent
starting, asking, or finishing. Other changes, such as a card move, add only 1 ms.

| Operation            | Input                                                                                                   | Output                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `projects.list`      | `{}`                                                                                                    | `{ projects: Project[] }`, General first, then by name                              |
| `projects.get`       | `{ id }`                                                                                                | `{ project: Project }`                                                              |
| `projects.create`    | `{ name, repoPath, defaultBranch?, extraDirectoryPaths? }`                                              | `{ project: Project }`                                                              |
| `projects.update`    | `{ id, name?, repoPath?, defaultBranch?, extraDirectoryPaths? }`                                        | `{ project: Project }`; General cannot be edited                                    |
| `projects.directories` | `{ id }` | `{ projectId, directories }`: its Git repositories on this device as `{ directory, name }`. A null `directory` is the project folder |
| `projects.diff`      | `{ id, directory?, compare? }`                                                                                      | `{ projectId, branch, files, truncated }`: its folder's diff, by default uncommitted |
| `projects.diffFile`  | `{ id, path, directory?, compare? }`                                                                                | `{ projectId, file }`: one file of that diff with every unchanged line              |
| `projects.diffOptions` | `{ id, directory? }`                                                                                                | `{ projectId, branch, branches, commits }` for `compare`                            |
| `board.get`          | `{}`                                                                                                    | `{ layout, previous, problem, workflows, assignments, projectWorkflows }`: columns and rules |
| `epics.list`         | `{ projectId? }`                                                                                        | `{ epics: Epic[] }`, oldest first. `branch`, if set, is read-only                   |
| `epics.create`       | `{ projectId, title, body }`                                                                            | `{ epic: Epic }`; General cannot have epics                                         |
| `epics.update`       | `{ id, title, body }`                                                                                   | `{ epic: Epic }`                                                                    |
| `epics.addTask`      | `{ id, title, body }`                                                                                   | `{ task: Task }`, a draft in the epic                                               |
| `epics.setTask`      | `{ taskId, epicId }` (null `epicId` removes the task from its epic)                                     | `{ task: Task }`                                                                    |
| `tasks.list`         | `{ projectId?, status? }`                                                                               | `{ tasks: Task[] }` without the agent conversation                                  |
| `tasks.get`          | `{ id }`                                                                                                | `{ task: Task }`                                                                    |
| `tasks.diff`         | `{ id, directory?, compare? }`                                                                          | `{ taskId, branch, files, truncated }`: a bounded diff, by default pending changes  |
| `tasks.diffFile`     | `{ id, path, directory?, compare? }`                                                                    | `{ taskId, file }`: one file of that diff with every unchanged line                 |
| `tasks.diffOptions`  | `{ id, directory? }`                                                                                    | `{ taskId, branch, targetBranch, branches, latestTurn, commits }` for `compare`     |
| `tasks.create`       | `{ projectId, title, body, provider?, model?, effortLevel?, tags?, attachments?, forkedFrom? }`         | `{ task: Task }` with status `draft`                                                |
| `tasks.update`       | `{ id, projectId?, title?, body?, status?, needsInputReason?, provider?, model?, effortLevel?, tags?, dependsOn?, attachments?, context?, interrupt? }` | `{ task: Task }` |
| `tasks.move`         | `{ id, columnId, action?, discardUnmerged? }`                                                           | `{ task: Task, workspace }`: the merge it started, or null                          |
| `tasks.delete`       | `{ id }`                                                                                                | `{ task: Task }`, now archived                                                      |
| `tasks.respond`      | `{ id, message, attachments?, comments?, citations? }`                                                  | `{ task: Task }`                                                                    |
| `attachments.create` | `{ filename, dataUrl }` (PNG or JPEG)                                                                   | `{ attachment: { id, filename, mediaType, byteSize } }` to pass in `attachments`    |
| `attachments.read`   | `{ id }`                                                                                                | `{ dataUrl }`                                                                       |
| `attachments.list`   | `{ taskId }`                                                                                            | `{ attachments: Artifact[] }` with kind `attachment`                                |
| `runs.list`          | `{ taskId? }`                                                                                           | `{ runs: Run[] }`, oldest first                                                     |
| `events.list`        | `{ taskId, afterId?, beforeId?, order?: "asc" \| "desc", limit?: 1–500 }`                               | `{ events: Event[] }`; default oldest first, limit 100                              |
| `agents.catalog`     | `{ provider }`                                                                                          | `{ provider, models: { id, label, isDefault, supportedEfforts, defaultEffort }[] }` |
| `agents.usage`       | `{ provider }`                                                                                          | `{ provider, checkedAt, observedAt, primary, weekly, detail }`                      |
| `usage.report`       | `{ range: "24h" \| "7d" \| "30d" \| "90d" \| "1y" }`                             | `{ range, checkedAt, periods, sessions, usage: { period, provider, model, taskId, tokens, cost }[], unreadable, prices }`; all agent sessions on this device, with estimated cost in US dollars. `taskId` is null for sessions with no listed task |
| `system.metrics`     | `{}` | `{ checkedAt, uptimeSeconds, cpu, memory, gpu, network, disk, battery, processes }`: this computer's performance now. See [System metrics](#system-metrics) |
| `meta.versions`      | `{}`                                                                                                    | `{ apiVersion, minSupportedVersion, latestVersion }`                                |
| `settings.get`       | Use `sdk.storage.get`                                                                                   |                                                                                     |
| `settings.update`    | Use `sdk.storage.set`                                                                                   |                                                                                     |

### System metrics

`system.metrics` reads this computer's performance:

- `cpu`: `model`, `usagePercent`, `cores` (percent for each), and `loadAverage` over 1, 5, and 15 minutes.
- `memory`: `totalBytes`, `usedBytes`, and `compressedBytes`, `swapUsedBytes`, and `pressure`
  (`normal`, `warning`, or `critical`), which can each be null.
- `gpu` (`{ usagePercent }`), `network` (`{ receivedPerSecond, sentPerSecond }` in bytes),
  `disk` (`{ totalBytes, freeBytes }`), and `battery` (`{ percent, charging }`). Each is null when
  this computer can't report it.
- `processes`: `{ pid, parentPid, name, app, cpuPercent, memoryBytes, taskId }[]`, or null when
  unavailable, such as outside macOS. `cpuPercent` is 100 for one full core, so it can be higher, and is
  null without an earlier reading. `app` is the app it belongs to or was started from. `taskId` is the
  task whose agent started it. Both can be null.

The first call takes about a second. Poll no more than every two seconds, and only while visible.
Process names show what the user is running, so don't send them to an agent or save them unless the user asks.

Entity fields:

- **Project:** `name`, `defaultBranch` (string or null).
- **Epic:** `projectId`, `title`, `body` (notes on the plan and goal). Its tasks are the
  ones with its ID in `epicId`.
- **Task:** `projectId`, `epicId` (absent when the task has no epic), `title`, `body`, `status`, `needsInputReason`,
  `provider`, `model`, `effortLevel`, `tags`, and optional `placement`, `dependsOn` (IDs of the
  tasks to finish first), and `forkedFrom`
  (`{ taskId, eventId }`: the response whose conversation it continues). `status` is one of `draft`, `queued`,
  `working`, `needs_input`, `pending_approval`, or `done`.
  When status is `needs_input`, `needsInputReason` is `question`, `permission`,
  `auth`, `budget`, or null if someone moved the task there by hand. It is null
  for every other status. `tags` is a list of short labels
  (empty when there are none). Sending `tags` replaces the whole list. Each tag
  can have up to 50 characters after trimming, and repeats that differ only by
  case are dropped.
- **Diff comparison** (`compare`): `{ kind: "changes", branch? }`,
  `{ kind: "uncommitted" }`, `{ kind: "staged" }`, `{ kind: "unstaged" }` (which includes
  untracked files), `{ kind: "turn" }` when a task's `latestTurn` is true,
  `{ kind: "commit", commit }`, `{ kind: "commits", commits }`, or
  `{ kind: "branches", base, compare }`. Take `branch`, `base`, and `compare` from
  `branches` and use full commit IDs. The choices in `commits` are
  `{ commit, message, committedAt }`.
  `branches` shows what `compare` has committed since it split from `base`. It works even
  when `branch` in the options is null, such as after a task's worktree merges.
  Project comparisons also accept commits reachable from a local ref or HEAD.
  `commits` takes 1 to 200 IDs in any order and shows only what they changed. Each
  unbroken run of them is one net diff. When several runs change a file, its `patch`
  has each run's hunks, oldest first, after a line such as `Commit 1a2b3c4d` or
  `Commits 1a2b3c4d to 5e6f7a8b`. Line numbers belong to that run's version of the file.
- **Diff file:** `path`, `previousPath` (for renames and copies, or null), and
  `patch` (unified hunks with 3 lines of context, or null when there is no
  preview). From the `diffFile` operations, one hunk spans the whole file, so context and
  `+` lines are the new version, and context and `-` lines are the old one. Use
  it to expand context, highlight syntax, or show versions side by side. `file`
  is null when the path is no longer in the diff. Read it when the user asks for
  it, not for every file.
- **Attachment artifact:** `taskId`, `runId` (null), `kind` (`attachment`),
  `eventId` (the reply's `user.message` event, or null for the original
  prompt), `filename`, `mediaType`, `byteSize`.
- **Run:** `taskId`, `provider`, `model`, `status` (`pending`, `running`,
  `needs_input`, or `exited`), `exitReason` (`completed`, `error`,
  `cancelled`, `budget_exceeded`, `timeout`, `crashed`, or null), `timing`
  (`{ startedAt, finishedAt }`), `costUsd`, `tokens` (`{ input, output, total }`
  or null), `sessionId`, and `effort`.
- **Event:** `taskId`, `runId`, `kind`, `message` (string or null), and
  `data` (a JSON object). `kind` is an open dotted name, such as
  `task.status_changed`, `agent.message`, or `run.exited`. Ignore kinds you
  do not recognize. A `user.message` sent with [code comments](#code-comments)
  has them in `data.comments`, without `id`, and its `message` can be empty.
- **Provider:** `claude`, `codex`, `grok`, `antigravity`, `opencode`, or `custom`.

Board columns belong to the user and are separate from `status`. Read them with
`board.get`. Each project can have its own workflow: use the `layout` of the entry in
`workflows` whose `id` is `projectWorkflows[task.projectId]`, or the top-level `layout` when the
project isn't in `projectWorkflows`. A card is in `placement.columnId` when `placement.status`
equals the task's `status` and that layout has the column; otherwise it is in
`layout.landing[status]`. Workflows share columns, so the same column ID is the same column on the board. Don't assume
a column's name or that the standard columns exist. Don't work out where a card will go from a
column's `whenFinished`, `finishRules`, or `needsInputRules`; read its placement once it moves.
A mod cannot call `board.save`, `board.assign`, or `board.deleteWorkflow`.

Some operations change real work. Setting a task's status to `queued` starts
an agent. `tasks.move` does what the column's `arrival.action` says: `run` starts an
agent, `finish` marks the task done without merging, and `stop` stops the agent. Pass
`action` to do that instead of what the column does, or `merge` to ask the user to approve a
merge and move the card once its changes land. Finishing a task with unmerged work fails.
Passing `discardUnmerged: true` deletes that work, so do it only after the user agrees.
`tasks.respond` sends a reply to a waiting agent. `tasks.delete`
archives a task and returns it with `deletedAt` set. Its history and files are kept.
Make actions like these explicit buttons. Ask for confirmation in the page
before archiving.

`tasks.update` with `dependsOn` replaces the list of tasks to finish first, up to 20. They must be in
the task's project and can't depend on it in turn. Nothing stops a task from starting early.

`tasks.update` can change a task's project only before its
first run. The destination project must be live. Provider, model, and effort can change
before the first run or between runs; working tasks and queued follow-ups reject setting
changes. After the first run, `provider` can only become `claude`, `codex`, or `grok`, and
changing it clears `model` and `effortLevel` unless you pass them. Pass `context` with a new
provider or model to choose what the next turn keeps: `full` resumes a session and may resend
all of it uncached, `summary` has the previous agent write a note first, and `new` sends
recent messages without an extra model call. `summary` and `full` can use a lot of the user's
quota, so let the user choose them. `interrupt: true` stops a working agent to make the
change and queues the task, so ask first. A queued task that has never started may still change its settings.
Check `runs.list` for a non-null `timing.startedAt` rather than inferring this
from task status. Core enforces the locks after restart as well. A mod that
offers prompt shortcuts can discover models with `agents.catalog` and save
selections through `tasks.update`; declare both operations. For reply inputs,
save allowed settings before `tasks.respond`, retain text on failure, and keep
reply text separate from the task's original `body`.

For a draft that has never started, pass new uploads as `tasks.update.attachments`
to append them to its original prompt. The prompt can have up to 10 images total.
The update can also queue the task.

`projects.create` needs an absolute local folder path, which a mod cannot
select. Avoid it unless the user will type the path. `projects.update` replaces
the whole extra directory list when given, and no operation returns paths, so
omit `repoPath` and `extraDirectoryPaths` unless the user supplies them. A path
new to the project must be an existing directory. One it already has is kept even
if the folder has since been moved or deleted.

The Zod definitions in
[`app/src/contract/api/operations.ts`](../../app/src/contract/api/operations.ts)
and [`app/src/contract/schema/`](../../app/src/contract/schema/) are the
authoritative versions of these tables.

## Theme

Bottleneck sets the current theme's CSS variables on the page's `<html>`
element and updates them when the user changes theme. Use them for every
color, font, and radius so the page matches the rest of the app:

| Purpose    | Variables                                                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Background | `--bg`, `--bg-image`, `--surface`, `--surface-2`, `--overlay`, `--hover`                                                      |
| Text       | `--text`, `--text-dim`, `--text-faint`, `--text-on-accent`                                                                    |
| Accent     | `--accent`, `--accent-soft`, `--accent-hover`                                                                                 |
| Lines      | `--border`, `--border-style`, `--shadow`, `--blur`                                                                            |
| Shape      | `--radius`, `--radius-sm`, `--radius-lg`, `--radius-control`                                                                  |
| Type       | `--font`, `--font-heading`, `--font-size`, `--title-weight`, `--heading-scale`, `--mono`                                      |
| Status     | `--status-draft`, `--status-queued`, `--status-working`, `--status-needs-input`, `--status-pending-approval`, `--status-done` |
| Terminal   | `--terminal-bg`, `--terminal-text`                                                                                            |

Bottleneck also sets `data-scheme` (`light` or `dark`), `data-badge`,
`data-button`, `data-glow`, `data-highlight`, and `data-blur` attributes on
`<html>`. Most mods can ignore them. Do not hard-code a light or dark palette;
if your page sets `color-scheme`, follow `data-scheme`:

````css
:root {
  color-scheme: dark;
}

:root[data-scheme="light"] {
  color-scheme: light;
}
``` Do not use `--danger`; Bottleneck does not
send it to mods.

## Behavior requirements

- **Pause when hidden.** Start polling only while the page is visible, and
  clear intervals and timeouts when it becomes hidden. A few seconds between
  polls is enough.
- **Keep the user's input.** Do not clear a text field until the call that
  uses it succeeds. Keep it in the page on failure so the user can retry.
- **Disable buttons while their call is pending** to prevent duplicate
  creates and replies.
- **Show errors in the page** with the error's `message`. Show an empty state
  when there is no data.
- **Use `textContent`, not `innerHTML`, for API data.** Task titles, bodies,
  and agent messages are untrusted text.
- **Keyboard shortcuts.** Bottleneck's shortcuts always win, and your page never
  sees these keys, so choose others for your own:
  - Everywhere, including text fields: Cmd+`b` (Bot), `n`, `p`, `j`, `k`, `t`, `u`, and `,`,
    Cmd+1–9, and Cmd+Shift+`[` and `]`.
  - In a Workspace pane: Cmd+`[` and `]`, Cmd+D, and Cmd+Shift+D.
  - Outside text fields: `a`, `m`, and `e`, with or without Shift, and `?`. Use a real
    `<input>`, `<textarea>`, or `contenteditable` element for typing, so these
    letters reach it.
- **Escape and Ctrl.** Escape closes the task workspace your page is in, and the
  shortcuts above also work with Ctrl. To use one of these yourself, call
  `event.preventDefault()` in your own `keydown` handler.
- **Focus in Workspace.** Calling `focus()` when your page loads or is shown is
  fine. If another pane has focus, the call waits until the user moves to yours.
- **Cmd/Ctrl+W.** Your page never sees this key. In Workspace it closes the pane
  your page is in, so give anything inside your page its own close button.
- **Accessibility.** Use real `<button>` elements for actions, labels for
  inputs, a visible `:focus-visible` style, and `role="status"` for messages
  that change.

## Template

This complete mod lists tasks waiting on the user, refreshes every five
seconds while visible, opens a task when clicked, and remembers a compact
layout preference. Start new mods from it.

`manifest.json`:

```json
{
  "id": "personal.waiting",
  "name": "Waiting on me",
  "version": "0.1.0",
  "modApiVersion": 1,
  "apiVersion": 1,
  "entry": "index.js",
  "stylesheet": "style.css",
  "page": { "title": "Waiting" },
  "operations": [
    "tasks.list",
    "projects.list",
    "settings.get",
    "settings.update"
  ]
}
```

`index.js`:

```js
(() => {
  const sdk = window.bottleneckMod;
  const root = document.getElementById("root");
  const reasons = {
    question: "Question",
    permission: "Permission",
    auth: "Sign-in",
    budget: "Budget",
  };

  const header = document.createElement("header");
  const title = document.createElement("h1");
  title.textContent = "Waiting on me";
  const compactLabel = document.createElement("label");
  const compact = document.createElement("input");
  compact.type = "checkbox";
  compactLabel.append(compact, " Compact");
  header.append(title, compactLabel);
  const status = document.createElement("p");
  status.className = "status";
  status.setAttribute("role", "status");
  const list = document.createElement("ul");
  root.append(header, status, list);

  function showError(error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  }

  function render(tasks, projects) {
    const names = new Map(
      projects.map((project) => [project.id, project.name]),
    );
    list.replaceChildren(
      ...tasks.map((task) => {
        const button = document.createElement("button");
        button.type = "button";
        const name = document.createElement("strong");
        name.textContent = task.title;
        const detail = document.createElement("span");
        const reason =
          task.status === "pending_approval"
            ? "Plan approval"
            : (reasons[task.needsInputReason] ?? "Needs input");
        detail.textContent = `${names.get(task.projectId) ?? "Unknown project"} · ${reason}`;
        button.append(name, detail);
        button.addEventListener("click", () =>
          sdk.openTask(task.id).catch(showError),
        );
        const item = document.createElement("li");
        item.append(button);
        return item;
      }),
    );
    status.textContent = tasks.length ? "" : "Nothing is waiting on you.";
  }

  async function load() {
    try {
      const [{ tasks }, { projects }] = await Promise.all([
        sdk.api.call("tasks.list", {}),
        sdk.api.call("projects.list", {}),
      ]);
      render(
        tasks.filter(
          (task) =>
            task.status === "needs_input" || task.status === "pending_approval",
        ),
        projects,
      );
    } catch (error) {
      showError(error);
    }
  }

  function applyCompact() {
    document.body.classList.toggle("compact", compact.checked);
  }

  compact.addEventListener("change", () => {
    applyCompact();
    sdk.storage.set("compact", compact.checked).catch(showError);
  });
  sdk.storage
    .get("compact")
    .then((value) => {
      compact.checked = value === true;
      applyCompact();
    })
    .catch(showError);

  let timer = null;
  sdk.onVisibilityChange((visible) => {
    clearInterval(timer);
    timer = null;
    if (!visible) return;
    void load();
    timer = setInterval(() => void load(), 5000);
  });
})();
```

`style.css`:

```css
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  padding: clamp(16px, 4vw, 40px);
  background: var(--bg);
  color: var(--text);
  font: var(--font-size) / 1.5 var(--font);
}
#root {
  max-width: 720px;
  margin: auto;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
h1 {
  font-family: var(--font-heading);
  font-weight: var(--title-weight);
}
label,
.status {
  color: var(--text-dim);
}
ul {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
li button {
  display: grid;
  width: 100%;
  gap: 2px;
  padding: 12px 16px;
  border: 1px var(--border-style) var(--border);
  border-left: 3px solid var(--status-needs-input);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
li button:hover {
  background: var(--hover);
}
li button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
li span {
  color: var(--text-dim);
}
.compact li button {
  padding: 6px 12px;
}
.compact li span {
  display: none;
}
```

Settings → Mods → **Use example mod** inserts a smaller task-count mod. Its
source is in
[`app/src/renderer/src/mods/example.ts`](../../app/src/renderer/src/mods/example.ts).

## Checklist before handing off

1. The manifest matches the rules above, and `operations` lists exactly the
   operations the code calls, including `settings.get` and `settings.update`
   if it uses storage.
2. The script is one classic script with no imports, network calls, `eval`,
   `innerHTML` with API data, or browser storage.
3. Every SDK call has a rejection handler, and errors appear in the page.
4. Polling and timers stop when the page is hidden.
5. Colors, fonts, and radii use theme variables.
6. Actions that start agents, send replies, or delete tasks are explicit
   buttons. Deleting asks for confirmation in the page.
7. You either wrote the folder, with the manifest last, or returned one
   complete JSON object. Updates keep the same `id`.

Tell the user how to see the result: click the mod's eye icon
in Settings → Mods to list it in new panes, then press Cmd/Ctrl+T for a new workspace and choose
`page.title`. Load errors appear in Settings → Mods, where the user can also
disable or edit the mod. If the page shows an error, ask the user for the
error message before you change the code.
