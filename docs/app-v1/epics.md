# Epics

An epic is a collection of tasks with a title and notes about the plan and goal.
It shows how many of its tasks are done. Task cards show their epic's title as an
accent-colored tag, ahead of the task's own tags. Clicking the tag opens the epic's page.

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
keeps the task. Epic tasks are ordinary tasks: they run, branch, and merge like any other.
General has no
epics, and epics cannot be deleted yet.

The epic's page copies a `bottleneck-epic#<uuid>` reference. Paste it into a prompt, reply,
or epic's notes to link to the epic, or pass it to `bottleneck epics` to read the epic and
its tasks from the terminal. Right-click an epic in a project's list to copy the ID alone.

## Storage

Epics have their own `epics` table and `Epic` type. An epic has a project, a title, and its
notes in `body`. It has no status, agent, runs, or timeline. Its tasks carry `epicId` in
`extra`. Up to migration 8, an epic was a task record marked with `epic`. Migration 9 moves
those to the table with the same IDs, and drops their timeline events. Upgrade the desktop
app and CLI together. The CLI labels epic tasks and reads epics, and leaves editing them to the app.
