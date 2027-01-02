# Epics

An epic is a collection of tasks with a title and notes about the plan and goal.
It shows how many of its tasks are done. Task cards show their epic's title as an
accent-colored tag, ahead of the task's own tags. Clicking the tag opens the epic's page.
Cmd/Ctrl+click any link to a task or epic to open it in a new workspace tab instead. On the
board, Cmd/Ctrl+clicking a card still selects it. Right-clicking one offers **Open** and
**Open in new tab**, and inside a workspace pane, **Open in split pane**.

In **New task**, use the epic button beside the project, or type `/epic` in the prompt,
to search the project's epics by title. Text that matches no title exactly offers to
create an epic with that title. A new epic is created when the task is saved or queued,
so closing the dialog creates nothing. If the task can't join its epic, it stays a draft.
The choice is kept with the unsent prompt and applies only to the project it was made for.
Opening New task from an epic's page starts in that epic, unless there is an unsent prompt.

**Edit task**, in a task's actions menu, has the same epic button and `/epic` command. Use it to
add the task to an epic, move it to another, or choose **No epic** to take it out. The change
applies when you save, and works in any status. To move a task to another project, choose
**No epic** first; you can then pick an epic in the new project in the same edit.

You can also create one in a project's **Epics** section, which lists the project's epics.
Choosing one opens its page. It is also linked from the header of each task in it. The page
shows the notes and every task, finished ones included. Click the title to rename the epic.
Write `- [ ]` items in the notes to get checkboxes; checking one on the page saves it to the notes.

Under **Add tasks**, draft new tasks in the epic, or
use **Search existing tasks** to find tasks by title or prompt, best match first. Suggestions are
limited to tasks in that project that have no epic. Removing a task from an epic
keeps the task. Epic tasks are ordinary tasks: they run and merge like any other, unless the
epic has [a branch](#a-branch-for-the-epic).
General has no
epics, and epics cannot be deleted yet.

The epic's page copies a `bottleneck-epic#<uuid>` reference. Paste it into a prompt, reply,
or epic's notes to link to the epic, or pass it to `bottleneck epics` to read the epic and
its tasks from the terminal. `bottleneck epics` alone lists them. Bot and other agents put a task in
an epic with `--epic` on `bottleneck add` or `bottleneck edit`. The CLI can't move existing work to
an epic's branch, so it refuses a running task, or one with an open worktree, if the epic has one.
You can also right-click an epic in a project's list, its tag on a task card, its name in a task's
header, or a link to it, to open it or copy the link or the ID alone.

## Splitting a plan into tasks

When a plan has several phases, each phase can run as its own task, on its own model, while the
task that planned them keeps the plan. Choose `/delegate` in a started task's reply menu, or type
it at the start of a reply. Text after it becomes directions, such as "keep the migration separate".
A dialog lets you edit the directions and choose where the tasks go: a new epic, this task's
epic if it has one, or no epic. General offers only no epic.

The task's agent then spends one turn dividing the work. Bottleneck creates a draft for each part,
with a prompt that stands alone, a suggested agent, model, and effort, and
[the tasks it depends on](#the-order-to-run-tasks-in). The task's activity
lists the drafts by step. Nothing starts until you start it, and you can edit or delete any draft first.

- If a plan is waiting for approval, `/delegate` sets it aside without approving it, and the task
  keeps its mode. Answer any other request from the agent first.
- Suggestions come from the visible models of Claude, Codex, Grok, and Antigravity. OpenCode
  is left out, because each of its tasks needs you to choose running without a sandbox. A suggested
  model that isn't available becomes the default, and the list says so.
- A new epic's notes hold the goal and shared decisions. They link to the task that
  planned it. Each prompt links to the epic, or to that task if there is no epic.
- If the agent doesn't return a list Bottleneck can read, no tasks or epic are created and the task
  moves to Needs input. Retry asks again. The same happens if a task depends on one that isn't in
  the list, or tasks wait for each other.

Bottleneck doesn't start or merge the parts for you. [Set a branch](#a-branch-for-the-epic) to keep them all off your main branch
until the epic is done. The command isn't available in Bot's conversation or the CLI's board.

## The order to run tasks in

A task can depend on others in its project. `/delegate` sets this for the drafts it creates. To
change it, choose **Edit task** in a task's actions menu and use **Depends on**. Tasks that would
end up waiting for each other can't be chosen.

- The epic's page groups its tasks into steps. Merge each step before you start the next; tasks in
  the same step can run together, up to the project's limit on running agents, which is one unless
  you raise it in Settings. An epic whose tasks have no known order lists the latest
  activity first, as before.
- A draft's card says **Ready**, or which task it is **Waiting for**. Its task detail links to
  every task it waits for.
- **Start ready tasks** on the epic's page queues every draft that isn't waiting, in order. It leaves
  out tasks you stopped.
- A dependency counts until its task is done, not when its agent stops, because the next task's
  worktree wouldn't have its work before it is merged. Archived tasks no longer count.
- Starting a waiting task asks first, but you can go ahead. Nothing starts by itself when a
  task becomes ready.

Moving a task to another project clears what it depends on. The CLI shows what a draft is waiting
for, in `bottleneck tasks`, `bottleneck epics`, and its board, but doesn't edit it or ask before
starting one early.

## A branch for the epic

**Set branch** on the epic's page gives its tasks one branch to start from and merge into,
instead of the branch the project folder has checked out. Type the name of a local branch to
use it, or a new name to create one from the [default branch](#where-the-branch-starts).
If the project has an **Epic branch name** in Project Settings, such as `epic/{title}`, the field
starts with that name, using the epic's title in lowercase with hyphens. You can change it before saving.
Nothing is checked out or pushed. Each of the project's
[extra directories](worktrees.md#extra-directories) in Git gets the branch too.

- Tasks in the epic use worktrees, even if the project's default is off. One with **Use
  worktree** turned off, or that already started in the project folder, stays there.
- Tasks already in the epic, and ones added later, move to the branch, including while their
  agent works. A task that is being set up or merged moves afterwards.
- Moving never starts an agent turn. If a task's changes conflict with the branch, or its
  files would have to change while its agent works, it keeps its target. Task detail and its
  activity say why, and you can [pick the branch](worktrees.md#moving-to-another-branch) there.
- You can still pick another target for one task in task detail. That selection lasts for its
  next worktree, as usual; later ones start from the epic's branch again.
- If the branch was deleted in Git, the next task creates it again.

**Rename** renames the branch in Git, in every folder that has it checked out. Open tasks,
merged tasks that may continue, saved selections, and other epics that use the branch follow.
Tasks you pointed elsewhere stay there. The rename changes nothing if the name is taken in any
of the directories, or while a task that uses the branch is being set up or merged. If you
already renamed the branch yourself, entering its new name here updates the rest.
A branch on a remote is not renamed.

**Stop using** keeps the branch in Git. Open worktrees still merge into it, and tasks that
start later use the project's branch. Taking a task out of the epic does the same for that task.
Bottleneck does not merge the epic's branch into another one; use Git when the epic is finished.

### Where the branch starts

A new epic branch starts from each directory's own default branch, whatever is checked out there:

1. The [default branch](worktrees.md#default-branches) set for that directory in Project Settings.
   Without one, a directory that is also another project's folder uses that project's setting. If
   the named branch doesn't exist, Bottleneck says so and creates nothing.
2. The default branch of the `origin` remote, as recorded in `origin/HEAD`.
3. `main`, or else `master`.
4. The checked-out branch, only if there is none of these.

The local copy of the default branch is used, or the remote's if there is no local one.
Bottleneck doesn't fetch, so update the default branch first if you need its newest commits.

## Storage

Epics have their own `epics` table and `Epic` type. An epic has a project, a title, and its
notes in `body`. An optional `branch`, kept in `extra`, names its Git branch. The app sets it
over desktop-only IPC, so mods can read it but not create or rename branches. It has no status, agent, runs, or timeline. Its tasks carry `epicId` in
`extra`, and the IDs of the tasks they depend on in `dependsOn`. Up to migration 8, an epic was a task record marked with `epic`. Migration 9 moves
those to the table with the same IDs, and drops their timeline events. Upgrade the desktop
app and CLI together. The CLI labels epic tasks, reads epics, and
sets a task's `epicId`. It leaves creating and editing epics to the app.
