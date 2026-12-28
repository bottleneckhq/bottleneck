# Epics

An epic is a collection of tasks with a title and notes about the plan and goal.
It shows how many of its tasks are done. Task cards show their epic's title as an
accent-colored tag, ahead of the task's own tags.

In **New task**, use the epic button beside the project, or type `/epic` in the prompt,
to search the project's epics by title. Text that matches no title exactly offers to
create an epic with that title. A new epic is created when the task is saved or queued,
so closing the dialog creates nothing. If the task can't join its epic, it stays a draft.
The choice is kept with the unsent prompt and applies only to the project it was made for.
Opening New task from a project page with an epic expanded starts in that epic, unless
there is an unsent prompt.

You can also open a project's **Epics** section to create one. Draft new tasks in the epic, or
use **Search existing tasks** to find tasks by title or prompt. Suggestions are
limited to tasks in that project that have no epic. Removing a task from an epic
keeps the task. Epic tasks are ordinary tasks: they run, branch, and merge like any other.
A task must leave its epic before it can move to another project. General has no
epics, and epics cannot be deleted yet.

An epic is a task record marked with `epic`, hidden from the board, with its notes
in `body`. Its tasks carry `epicId`. Upgrade the desktop app and CLI together. The
CLI labels epic cards and their tasks, and leaves editing epics to the app.
