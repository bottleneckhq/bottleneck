# Task worktrees

Status: implemented on 2026-12-19. This describes current behavior.

A task can run in its own Git worktree: a separate folder and branch that share
the project's repository. Several agents can then work on one project without
overwriting each other. Bottleneck runs every Git command; the agent is only
started in the folder.

## Turning it on

- **Project Settings → Use Git worktrees** sets the project's
  default. It starts off, unless you turn it on for new projects in
  [Settings → Projects](#defaults-for-new-projects).
- The **Use worktree** button in the New task and saved draft footers overrides
  it for one task. Its outline and icon use the primary button color when on
  and are muted when off. In the New task or saved draft prompt, type `/wor`
  and press Enter to select `/worktree` and toggle the same setting. Selecting
  the command removes it from the prompt. In a saved draft, the choice saves at
  once, as the button's does.
- The choice is fixed at the first run. A task that started in the project
  folder stays there. A **Worktree** or **Project folder** label below the reply shows
  where replies work, including after a merge.
- General always uses the folder itself. In a folder outside Git, the button
  still shows when the project defaults to worktrees, but it can only turn them
  off; once off it is disabled. A task left on fails with a message asking for
  a Git repository. With the default off, the button is hidden.
- **Agents per project** still applies and defaults to 1. Raise it in Settings →
  General for tasks to run in parallel.

## Lifecycle

1. **Prepare.** When a queued task gets a slot, Bottleneck creates
   `bottleneck/<title>-<id>`, or a [conventional name](#project-settings), from [its epic's branch](epics.md#a-branch-for-the-epic) if it has one,
   or else the [default branch](#default-branches) set for the project folder, or else the branch
   the folder has checked out,
   copies the listed ignored files, and runs the setup command. The task holds
   its slot and stays Queued. Uncommitted changes in the project folder are not
   included, and activity says so. If setup fails, the worktree is removed and
   the task moves to Needs input with the output.
   A [forked task](data-architecture.md#forking-a-conversation) starts from the original task's
   last saved commit as of the response it was forked from, and has the same target branch. It
   starts from the target branch instead if that work has been merged, its commit is gone, or
   you pick a different target or put the fork in an epic with a different branch.
2. **Run.** The agent starts in the worktree. Replies use the same folder, so
   provider sessions resume.
3. **Save.** After every turn, including failed and stopped ones, Bottleneck
   commits any changes to the task branch. Hooks and signing are skipped.
4. **Merge.** Confirm the target and edit the commit message in Bottleneck's
   dialog. If a test merge found conflicts, the dialog lists them instead and
   offers **Resolve with agent**; see below. If the project has a check command, the dialog shows it and its
   access to your account. Bottleneck merges the latest target branch into the task
   branch, runs the check command if there are changes, then adds the result to
   the target as one commit with that message. The worktree and task branch
   are removed. The **Unmerged** label clears and the task goes where its **Merge**
   button sends it. On the standard board it stays in Review.
5. **Verify.** Test the change in the project folder as you normally would. Then
   mark the task done, or reply to have the agent fix it.

**Merge** and **Done** are separate buttons in task detail. Edit board sets where each sends
the task, so a **Merge** can also mark it done. **Done**, and moving a card to a column that
finishes tasks, never merge. If the worktree has unmerged commits or uncommitted edits, they
ask before deleting them. A clean worktree whose commits are already in the target branch
goes straight to Done and is cleaned up without a question, check command, merging status,
or merge message in activity.

The suggested **commit message** comes from the task's own agent. Bottleneck adds a
short instruction to each prompt in a worktree, and the agent ends its reply with
a `Commit:` line that describes the full set of changes to merge. Activity hides
that line. Bottleneck uses the latest subject from a user-driven turn when
available. Subjects from turns driven only by Bottleneck's merge-recovery
replies are a fallback. No extra model call is made.
If a task continues after a merge, the agent is asked to describe only the changes made since then.
Project settings let you enable Conventional Commits for these suggestions. By default, agents are asked for a plain imperative subject.
Prompts that start with `/` are sent unchanged. If no turn in the worktree gave a
message, Bottleneck shortens the task's prompt instead. If you edit the message and
the merge does not land, your wording is suggested again until Bottleneck closes.

The target is the branch the task starts from, unless you change it in task
detail. It stays the same if the project folder switches. If the target is checked out, its files update too.
If the target moves during the check, the merge and
check run again.

The desktop app and CLI record each task branch’s commit before running any checks.
Only those commits can land. If a task branch moves or a worktree has uncommitted
changes after checks, the merge stops. Review the changes and merge again to rerun checks.
Copied files still stay out of the merge. Cleanup leaves the worktree and its
branch in place if Git finds uncommitted edits or untracked files, including
copied files that the task stopped ignoring.

**Uncommitted edits in the way are your call.** The checked-out target can have
uncommitted edits to files the merge changes, for example from a task working directly
in the project folder. The merge dialog lists those files and offers:

- **Resolve with agent** adds the edits to the task's branch and starts a turn in which
  its agent makes both work together. You approve the merge again afterwards. The edits
  become part of the task's commit, so the check command covers them.
- **Combine and merge** merges now and leaves the edits uncommitted beside the merged
  changes. Git only sees that they change different lines. Nothing checks that they work
  together, so the dialog says so. It is not offered when they change the same lines.
- **Cancel**, to wait until whoever is editing has committed.

Edits that appear or spread to another file after you choose stop the merge, as do
conflicts with the target, which are resolved first. The merge also stops, changing
nothing there, if a file it changes has staged edits, if the task renames or deletes an
edited file and Git can't match them up, or if an ignored file is in the way. An
untracked file that the task also adds counts as an edit: it lands without asking when
both are the same, and otherwise only the agent can combine them. Task detail shows the reason. Finding edits before you merge has the same limits as
finding conflicts. The CLI asks the same question when a merge runs into edits.

Above the reply box, left of **Merge** or **Done**, task detail shows line counts with an
arrow to the target branch. Hover it for the name of the worktree's branch. The counts
show additions and deletions that are not merged yet, including work the agent has
not finished. Before the worktree exists, it shows the selected target or the
branch the project folder has checked out. A task with worktrees turned off
shows the project folder's branch, with every
uncommitted line in the project folder, including changes made by you or other
tasks. Untracked files count; binary files and untracked files over 5 MB do not.
It is hidden for folders outside Git or with a detached HEAD.
Tasks with several worktrees show [a count of branches](#extra-directories) instead of
the target branch.

Under that line, task detail shows worktree setup, merge, and check progress
as well as worktree errors. Idle worktrees leave that area empty. The activity
timeline shows worktree creation with the branch and base, along with failures.
Several worktrees made together fold into one line, such as "Created 7 worktrees",
that opens to list each one.
The timeline omits preparation and save confirmations.

Click the branch to pick another local branch. Bottleneck's own task
branches are not listed.

- **With worktrees enabled**, you can pick a target with zero pending changes,
  before the first turn, and after a merge cleans up a worktree. A selection
  made between worktrees becomes the starting branch and target of the next
  worktree. During an active turn, merge, or unresolved conflict, wait until
  that work is finished before changing the target. See
  [moving to another branch](#moving-to-another-branch) for existing changes.
- **+ Create branch** in a worktree's merge target list takes a branch name and
  creates a local branch at the current target's latest commit. It immediately
  selects the new target and keeps both checkouts as they are. Click **Merge**
  when ready to land the work on the new branch.
- **Without a worktree**, this switches the project folder, which affects every
  task that works there. Bottleneck refuses while an agent is working in that
  checkout, including one from another project that has it as an extra directory,
  and no agent starts during the switch. Uncommitted changes carry
  over; Git refuses when it would overwrite them or ignored files. Git hooks are
  skipped.

### Moving to another branch

A worktree task carries only its own changes to a new target. Suppose it
started from `main` and you pick `release`. If `release` already has every
`main` commit the task's branch has, the target just changes, and Merge brings
`release` up to date as usual. Otherwise Bottleneck moves the task's changes:

1. It saves any uncommitted changes in the worktree.
2. It rebuilds the task branch on the latest `release` as one commit with only
   the changes the task made after its last `main` commit, like
   `git rebase --onto` with the task's commits squashed. Hooks and signing are
   skipped. The worktree's files now match `release` plus the task's changes,
   and the counts and Code Diff compare with `release`. Earlier turns are no
   longer shown as **Latest turn**.
3. Activity says the changes moved. The old branch tip stays in Git's reflog
   and in the event's data.

Before moving, the picker test-replays the changes with `git merge-tree`, which
touches no worktree, index, or ref, and with Git 2.38 or later. When the test
finds conflicts, the picker lists the files and offers **Resolve with agent**
and **Cancel**. Cancel leaves the task as it is. When the test can't run, the
picker says so, and **Change branch** lets the agent resolve any conflicts. If
conflicts appear that you weren't shown, because a branch moved after the test,
Bottleneck undoes the move and asks you to pick the branch again.

With **Resolve with agent**, the task branch points at `release`, the files keep
their conflict markers, and the conflicted files go to the task's agent as a
reply, as with a merge. Bottleneck saves the resolution as the moved commit, and
unresolved conflicts send the task to Needs input. The target cannot change and
the task cannot merge until they are resolved.

Changes that apply cleanly can still break on a different base, for example a
call to a function `release` doesn't have. The project's check command runs
before the merge as usual, and a failure waits in task detail. The setup command
does not run again after a move, so rerun installs or other setup yourself if
the new base needs them.

**Conflicts are found before you merge.** While task detail is open, Bottleneck
test-merges the target into the task's saved commits with
`git merge-tree --write-tree`, which touches no worktree, index, or ref. It runs
again only when the task branch or the target gets a new commit. When it finds
conflicts, a red count such as **2 conflicts** appears beside **Merge**, after
the line counts, and hovering lists the files. Polling checks only idle tasks eligible to merge, reading both branch
tips in one Git process. Testing needs Git 2.38 or later. Bottleneck skips the
test if Git has an external merge driver configured, since a preview could run
that command. The driver lookup and test each have a three-second timeout.
When a preview is unavailable, the dialog says so and approving it lets the
agent resolve any conflicts. The test covers saved commits only.

**Resolving conflicts costs an agent turn, so you choose.** When conflicts are
expected, the merge dialog lists them, says the agent will resolve them in a new
turn, and its button reads **Resolve with agent**. Cancel leaves the task as it
is, so you can wait, merge it another way, or reply with your own instructions.
If a merge you approved without a conflict warning hits one anyway, because the
target moved after the test, Bottleneck undoes that merge, leaves the worktree as
it was, and asks you to merge again to choose.

When you choose **Resolve with agent**, the conflicted files go back to the
task's agent as a reply. It edits the files, Bottleneck commits, and you approve
again. Unresolved conflicts, including unchanged binary or modify/delete
results, send the task to Needs input. If the intended resolution is exactly
what Git left on disk, explicitly stage the file to confirm it.

**The resolving turn can run differently.** The button has a dropdown that sets the
session, model, and effort for that one turn, and the dialog says what is picked. It applies
to conflicts and to uncommitted edits, within the task's own agent:

- **Current session** resumes the task's session with everything the agent knows. Once its
  prompt cache expires, or on another model, the whole session is sent again uncached.
- **New, clean context** starts a separate session with the original request, recent
  messages, and the files to resolve. It is preselected when the current session is over
  60,000 tokens and its cache has probably expired, or when there is no session to resume.

The task keeps its own model and effort. The next reply after a separate session goes back to
the task's own session, which is told what it missed. A retry, or the answer to a question,
stays with the resolving turn. If you add a message while that turn is still waiting, it
becomes an ordinary turn. The dropdown is left out for OpenCode and Antigravity tasks, which
shouldn't be sent replayed history, while a change of model or agent is waiting, and in the
CLI. Cache expiry is an estimate, known only for Claude and Codex.

The choice travels with the approval over desktop-only IPC and is saved on the reply's
`user.message` event as `turn`; its `run.started` event repeats it, with `separate` for a
separate session. Both clients skip separate runs when resuming a task's session.

**Merge** stays available in task detail for a task in Draft or Needs input with
saved worktree changes, even if its column has no button that merges, for example after a conflict-resolution turn stops or
fails. Merging from there returns the task to Review once its changes land. If conflicts
are still unresolved, the merge dialog lists them and offers **Resolve with
agent** again. While the agent waits for a permission its turn is still running,
so task detail shows no **Merge** or **Done** button until you answer or stop it.

**A failed check waits for you too.** The check command (see Project settings)
catches a merge with no conflicts that still breaks the code, such as a call to
a function another task renamed. When it fails, the merge stops and the task
keeps its current status. Review cards show **Check failed**, and task detail
shows the command's output with **Ask agent to fix**, which sends the output to the agent
as a reply and starts a turn, and **Dismiss**. Replying yourself, changing the
target branch, or merging again also clears it. The choice is kept in memory,
so it is gone after Bottleneck restarts, while the reason stays in activity.

Cards show **Unmerged** while a finished or done task has
saved worktree changes to merge into its local target branch.

**Settings → Experimental → Show merge status** adds a branch icon to worktree
task cards on the board, project pages, and Workspace Task List. The icon is
neutral until all of the task's worktrees have merged, then uses the theme's Done
color. The setting defaults to off.

Marking a task **done without merging** deletes its worktrees and task branches,
while the task stays on the board. This covers **Done without
merging** in the task actions menu, moving to a column that finishes tasks, `tasks.update` from a
mod, and `d` in the CLI. The app and CLI ask first when work would be lost; a mod has
to ask itself. The CLI has its own copy of the merge and removal rules (`internal/worktree`), so change both together. A reply later starts a new worktree from the latest target.
Tasks finished this way before 2026-12-22 keep their worktrees, and can still be
merged from task detail.

A file link in a task's activity that points into one of its removed worktrees opens
the same file in the folder the worktree was made from. That copy shows what the
folder has checked out now, so line numbers can differ.

**Archiving** a task removes it from the board and keeps its worktree folders,
task branches, and any uncommitted or unmerged work. This also applies to the
existing `tasks.delete` operation.

A reply to a merged task creates a new worktree in the same folder from the
selected target, which defaults to its epic's branch, or else the previous merge target. Merging again
adds another commit.
Bottleneck has no undo for a merge; use `git revert` to drop one.

## Extra directories

In a worktree task, each of the project's extra directories in Git gets a worktree
too, whether or not the agent changes it. They are beside the project folder's
worktree, so `../api` leads to the task's copy when the original folders are
siblings. All use the same branch name, each from its own directory's
[default branch](#default-branches) if you set one, or else the branch its folder has
checked out.

- A folder outside Git stays shared, as does a second checkout of a repository the
  task already has. A folder in the same checkout as another uses that one's worktree.
- The agent gets the worktree paths in place of the originals. A hidden instruction
  lists each original folder with its copy, because Full Access has no sandbox and
  instruction files may name the original paths.
- If any directory can't be prepared, the task moves to Needs input and nothing this
  attempt made is kept. Two extra directories with the same folder name are refused.
- A directory added to the project gets a worktree at the task's next turn. A task
  whose worktree was made before 2026-12-21 keeps its extra directories shared.

In task detail, a count such as **3 branches** replaces the target branch name, and
the line counts are totals. Hovering or focusing it lists each directory with its
target branch, line counts, and conflicts. Clicking keeps the list open, where each
target can be changed with the branch picker. This includes drafts and queued tasks, which
list the worktrees they will get before those exist. Code Diff has a menu for the directory.

**One Merge covers every directory.** The dialog lists the ones that will change,
with their targets, checks, and any conflicts, and has one commit message. Bottleneck
merges every target into the task's branches, runs the checks, and tests that every
checkout can be updated before it moves the first branch. A check can therefore use
the other directories' merged results. Extra directories land first and the project
folder last. Unchanged ones are only cleaned up.

Git can't update several repositories at once. If a later one still fails, the task
says which landed, such as **Merged api. Could not merge the project folder: …**, and
stays Unmerged. Merge then lands only the rest. If you reply instead, the landed
directories get a fresh worktree from their target. Bottleneck does not roll back what
landed.

## Default branches

Project Settings has a **Default branch** field for the project folder and for each extra
directory in Git that gets its own worktree. An empty field shows the default Bottleneck found,
such as `develop (default)`, using the [same order as epic branches](epics.md#where-the-branch-starts).
The project page shows the branch that applies to each directory. A folder you just added shows its
default after you save.

Enter a branch to override it for that directory in this project only:

- New epic branches start from it.
- New worktree tasks without an epic start from it and merge into it, whatever is checked out. If
  only the remote has the branch, Bottleneck creates the local one from it. If neither does, the
  task moves to Needs input. You can still pick another target for one task.

With the field empty, new epic branches use the default shown, and tasks without an epic use the
branch the folder has checked out. Existing worktrees and replies to merged tasks keep their target.

## Project settings

**Use conventional names for task branches** names new ones `<type>/<title>-<id>`, such as
`bugfix/login-redirect-1a2b3c4d`. The type is `feature`, `bugfix`, `hotfix`, or `chore`, guessed from the
prompt's wording because the branch exists before the agent reads it. A prompt that starts with a
Conventional Commits type, such as `docs:`, decides it. Existing task branches keep their names.

**Epic branch name** is the name suggested for [an epic's branch](epics.md#a-branch-for-the-epic).

Each extra directory in Git has its own **Worktree setup for** section with the same
fields. It is saved by folder name, along with the directory's default branch, so renaming the
folder means entering both again.
Setup commands run for extra directories first, then the project folder.

| Field                 | Use                                                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Ignored files to copy | Paths ignored in both checkouts, such as `.env`. Copied paths stay out of automatic commits even if ignore rules change |
| Setup command         | Runs in each new worktree, such as `pnpm install`                                                                       |
| Check command         | Must succeed before a merge, such as `pnpm test`                                                                        |

Both commands run in your login shell, outside the agent sandbox, for at most 30
minutes, with `BOTTLENECK_PROJECT_PATH`, `BOTTLENECK_WORKTREE_PATH`, and
`BOTTLENECK_TASK_PATH` set. The last is the folder that holds the task's worktrees.

## Defaults for new projects

**Settings → Projects** sets what new projects start with: worktrees, Conventional Commits,
conventional branches, the epic branch name, and the project folder's worktree setup. **Add
project** starts from these values and can change them. Each project gets its own copy, so later
changes to the defaults don't affect it.

Projects added by a mod, or by the CLI when it tracks a session in a new repository, get the
defaults too. A folder outside Git starts with worktrees off, whatever the default.

## Implementation

- [`git.ts`](../../app/src/main/execution/git.ts) holds the Git commands.
  [`workspaces.ts`](../../app/src/main/execution/workspaces.ts) connects them to
  tasks. [`dispatcher.ts`](../../app/src/main/execution/dispatcher.ts) prepares a
  worktree before a run and saves it before the run finishes.
- Worktrees live in `~/.bottleneck/worktrees/<project>/<task>/<repository>`, or under
  `BOTTLENECK_WORKTREES_DIR`. The task's folder is removed once it is empty. Tasks
  whose worktree was made before 2026-12-21 keep it directly at `<project>/<task>`,
  because providers find saved sessions by folder. Claude reads `CLAUDE.md` from parent folders, so
  `~/.bottleneck` itself must not contain one. General's instructions are in
  `~/.bottleneck/app` and Bot's in `~/.bottleneck/bots/bot`, beside the worktrees.
- A worktree's Git data is in the main repository, outside a sandboxed agent's
  writable folders, so agents may be unable to commit. Bottleneck does it instead.
- The `worktree` artifact stores `branchName`, `baseBranch`, and `mergedCommit`.
  The path is in `artifact_device_local`, with a `source_path` that is null for the
  project folder. Each extra directory's worktree has its own artifact, with its folder
  name in `directory`. `workspace.*` events record progress and the starting commit.
  The Git directory and its ownership marker are stored on this device.
- `tasks.changes` reads the branch and line counts without taking Git's index
  lock. Only the open task reads it, 3 seconds after the previous read ends.
  Its `conflicts` come from `git merge-tree`, cached in memory per worktree by
  the task branch and target commits. The test merge writes Git objects but
  never a ref, so Git's garbage collection removes them.
- Clicking those counts opens the bundled Code Diff mod in a right-hand pane.
  The mod loads patches through `tasks.diff`, which uses the same comparison as
  the counts unless another is chosen. [Code Diff](mods.md#code-diff) describes
  the pane and preview limits.
- [`commit-message.ts`](../../app/src/main/execution/commit-message.ts) asks for
  and reads the commit message. It is saved as `commitMessage` in the data of the
  turn's `run.exited` event.
- Main asks the window to approve a merge over desktop-only IPC. Only the app's
  own page can answer, so a mod can't approve its own request.
- `planLanding` tests a checked-out target with `git read-tree --dry-run`. Git refuses
  a file with uncommitted edits, or an untracked one, even when the contents are the same, so those files go through
  `git merge-tree` in a temporary index. Landing writes the combined files and stages
  the landed versions, which lets Git fast-forward around them, and restores both if
  that fails. For the agent, the edits are committed as `Bottleneck: uncommitted edits`
  and merged into the task's branch. Landing finds that commit by its message and uses
  it as the merge base, so edits the task already has never conflict or ask again. The
  squash leaves it out of the target's history. A file that changed since the test stops the merge. The CLI's copy is
  `internal/worktree/edits.go`.
- One operation runs per task at a time. Bottleneck serializes branch writes and
  checks the target ref and parent during a checked-out fast-forward. At
  startup, Bottleneck saves leftover changes and finishes cleanup. It only
  removes a folder that Git still registers as the task's worktree.

## Limits

- Extra directories outside Git are shared, not isolated.
- Ports, local databases, and other services are shared between worktrees.
- Squashed commits skip commit hooks and are not signed.
- Submodules and Git LFS are untested. Initialize submodules in the setup command.
- Bottleneck does not push or open pull requests.
- The Terminal mod opens the project folder, not a task's worktree.
