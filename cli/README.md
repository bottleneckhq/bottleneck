# Bottleneck CLI

A terminal board for your coding agents. It shows what needs you across every
project, runs Claude Code and Codex in the background, and moves each card as its
agent works.

It shares one local database with the desktop app. Neither needs the other. This board
has its own five columns. Columns you customize in the desktop app don't show here.

## Install

You need Go 1.26 or later and Make to build it. Put `$HOME/.local/bin` on your
`PATH`, and install [tmux](https://github.com/tmux/tmux) to keep agents running
when you leave them. Install and authenticate Claude Code or Codex before
starting an agent task. Run these commands from `cli/`:

```sh
make install   # Installs bottleneck, and bn as a shortcut, in ~/.local/bin
bottleneck     # Opens the board
```

If you use the desktop app with the CLI, build both from the same checkout and
update them together. The app [updates the CLI for you](#stay-up-to-date). When upgrading from a desktop build that predates the
shared data directory, open the updated app once **before starting the CLI**.
It copies the old database and attachments only if the shared database does
not already exist.

### Stay up to date

If you run the desktop app from source, it updates the CLI that `make install` or the app
put in `~/.local/bin`. After you pull, start or restart the app. When `cli/` has newer commits
than the installed CLI was built from, the app builds it with Go in the background and
replaces it. Restart an open board to use the new version. If you track terminal
sessions, the app also runs `bottleneck install` again, in case the new version has new
hooks.

Updating doesn't install a missing CLI. The app also leaves the CLI alone when:

- the app is running from a linked Git worktree, or is a test copy (`BOTTLENECK_USER_DATA`
  is set, or a coding agent launched it)
- the CLI was built from a commit that isn't in your checkout's history, such as another
  branch. Run `make install` once to get back on track
- `cli/` has uncommitted changes
- `~/.local/bin/bottleneck` is a link or another program

The app's terminal output says why it didn't update, or why a build failed. If you
don't run the app, run `make install` after pulling.

Codex asks you to trust Bottleneck's hooks the first time. Open the card and choose
**Trust all and continue**. Until you do, the card waits in Needs you.

## Use the board

Each card shows the task title, its project, and the agent. The time at the
bottom right tells you how long ago the task was updated. A bar on the left
marks the selected card.

The top line is laid out like the desktop app's. On the left are the agent, model, and
effort a new task would run with, then how much of that account's session and weekly
limits you've used and when each resets. On the right are how many tasks are working
and waiting on you, then the project you're showing. A narrow window leaves out the
reset times first, then the effort and model.

Usage is checked every minute without using an agent turn. Codex only reports it when
it runs, so its numbers are from your last Codex turn.

| Key | What it does |
| --- | --- |
| Arrows, or `h` `j` `k` `l` | Move between cards |
| `ctrl+d` / `ctrl+u` | Page down / up in the selected column |
| `enter` | [Edit](#edit-a-task) a task in To do. Otherwise open the agent full screen, resuming its session if it was closed |
| `ctrl+]` | Leave the agent running and go back to the board |
| `n` or `i` | [Write a new task](#write-a-task) |
| `s` | Start the selected task in the background |
| `a` | Switch a task that hasn't started between Claude and Codex |
| `m` | Merge a task that has its own worktree |
| `d` | Mark the task done, close its agent, and delete its worktree and branch. Asks first if that would lose work |
| `delete` or `backspace` | Archive the selected task. Press `enter` to confirm or `esc` to cancel |
| `ctrl+k` | [Search tasks](#search-tasks) |
| `p` | [Show one project](#filter-by-project) |
| `?` | Open shortcuts and settings |
| `q` | Quit the board. Agents keep running |

Without tmux, `enter` still opens an agent, but it stops when you leave it.

Archiving a task removes it from the board and search. Its history, notes,
attachments, worktrees, and branches are kept, including unmerged changes.
If its agent is in a turn or open in another terminal, stop it or close it there first.
If you share data with the desktop app, update and restart both programs before archiving.

You can continue any Claude or Codex task here or in the desktop app, wherever it
started. If you've replied in the app since you last opened a card, `enter` restarts
its agent to catch up. Sending a prompt here while the app is working on the task stops
the app's turn and continues in your terminal.

The ChatGPT app keeps its Codex sessions to itself while it has them open. Quit
ChatGPT before you open one of those cards.

### Search tasks

`ctrl+k` lists your tasks, most recent activity first. Type words from a title or
prompt to narrow it to the best matches. Exact text comes first, then tasks with every
word, then tasks with some of them, and word endings and small typos still match.
Choose with the arrows, and press `enter`, or click a task, to
open it. As on the board, that edits a task in To do and opens the agent for any other.

It finds every finished task, including ones too old for the board to show. If you're
showing one project, it only searches that one.

### Filter by project

`p` opens a list of your projects, with how many tasks in each are waiting on you
or working. Type part of a name to narrow it, use the arrows to choose, and press
`enter` to show only that project. Choose **All projects** to see everything again,
or press `esc` to leave the board as it was. New tasks go to the project you're
showing.

### Write a task

`n` opens a composer over the bottom of the board.

| Key | What it does |
| --- | --- |
| `@` | Pick a project |
| `#` | Pick an agent, model, or effort, such as `#opus` or `#high` |
| `enter` | Add a line, or apply the highlighted suggestion |
| `ctrl+r`, `ctrl+enter`, or `cmd+enter` | Start the task |
| `shift+tab` | Switch permission mode |
| `ctrl+s` | Save it for later |
| `esc` | Dismiss the suggestions, or close the composer |

Under the prompt, the composer shows the project, agent, model, effort, and
permission mode the task will run with. It remembers the last agent and model
you picked and the effort you last picked for each model, even after submitting
or quitting. Until you pick, it uses the desktop app's default agent and the
model and effort in Claude Code's or Codex's own settings. It shows
`default effort` when neither says which one.

Agents and models you've hidden in the desktop app are left out. Models come from
the installed Claude Code and Codex, so they can take a few seconds to appear the
first time.

A prompt you don't submit is still there the next time you open the composer,
even after quitting, with its project. Submitting it, or deleting the text, lets
you start fresh. A project you picked stays picked until you submit.

#### Edit a task

`enter` on a task in To do opens its prompt in the composer again, with its
project, agent, model, effort, and permission mode. Nothing runs until you press a
start key, or `s` on the board. `ctrl+s` and `esc` both keep your changes.

A title written separately from the prompt, as the desktop app can do, stays as it
is.

#### Permission modes

`shift+tab` switches Claude between its default permissions, **Accept edits**,
**Plan mode**, and **Auto**, and Codex between its default and **Approve for me**.
New tasks use the last mode you picked for that agent in the composer, even
after quitting the CLI. Modes you've hidden in the desktop app are left out.

If you change a task's mode later inside Claude, or approve its plan, the task
reopens in the new mode. The desktop app uses a task's mode too. Starting a draft
in a desktop-only mode, such as Full Access or Bypass permissions, queues it in
the desktop app. So does starting a draft forked there, since the app copies its
conversation.

#### Start keys

`ctrl+r` works in every terminal. `ctrl+enter` and `cmd+enter` only work if your
terminal sends them. The composer shows `ctrl+r` until another one has worked in
your terminal, then shows the one you used last.

If they don't work, set them up in your terminal:

- **iTerm2:** In Settings > Keys > Key Bindings, add the shortcut with the action
  **Send Escape Sequence**. Use the value `[13;5u` for `ctrl+enter` and `[13;9u`
  for `cmd+enter`, which is otherwise full screen.
- **Ghostty:** `ctrl+enter` needs no setup. For `cmd+enter`, add
  `keybind = super+enter=unbind` to your config.

### Themes

Press `?` to open Help over the board, then open **Theme** under Settings.
Pick a saved theme or choose
**Describe a theme…** and enter a request such as “Make this Solarized Dark.”
Bottleneck asks an installed Claude Code or Codex to design the palette. Press
Tab in the prompt to switch providers when both are installed. Theme generation
uses the selected provider's login or credentials.

A generated theme takes effect as soon as it's ready and is saved for future
launches. Describe a follow-up change to build on the active theme. In Theme
settings, press `u` to undo the last switch or choose **Bottleneck (default)**
to restore the built-in colors.

### Usage

Press `?`, then open **Usage** under Settings. **Limits** shows how much of each
agent's session and weekly limits you've used and when they reset. Agents you've
hidden in the desktop app are left out.

**Tokens** totals what your agents processed in the past 24 hours, 7, 30, or 90 days,
with a breakdown by model. Press `←` and `→` to change the range. The totals include
sessions started outside Bottleneck, and follow the same rules as the desktop app's.
They come from the logs Claude Code, Codex, and OpenCode keep on this computer, which
Bottleneck only reads, so history an agent has deleted is missing. The desktop app saves
its totals and can show more. The logs are read each time you open Usage.

### Merging

Tasks the desktop app gave a worktree can be merged from either program. `m` saves
the task's changes, brings in the latest target branch, runs the project's check
command, and adds the result to the target as one commit. You can edit the message
first. The task then waits in Review until you mark it done.

If the target's folder has uncommitted edits to files the task also changes, the merge
stops and asks. `a` adds the edits to the task's branch and has its agent make both work
together; they become part of the task's commit when you merge again. `c` merges now and
leaves the edits uncommitted, without checking that both work together. It's offered
only when they change different lines. Staged edits have to be committed or unstaged first.

If there are conflicts or the check fails, the target isn't touched. The board shows
what happened and asks before using an agent turn to fix it.

The CLI doesn't make worktrees. Tasks started here work in the project folder.

## Track sessions from other terminals

With the desktop app, turn on **Settings → General → Track terminal sessions**. It runs
`bottleneck install` for you, first building and installing the CLI with Go if you don't
have it. Turning it off runs `bottleneck uninstall`.

Installing is unavailable without Go, from a linked Git worktree, or while `cli/` has
uncommitted changes. The switch says which. A CLI that's already installed needs no Go.

Or from the terminal:

```sh
bottleneck install      # Adds hooks to Claude Code and Codex
bottleneck uninstall    # Removes them and keeps your tasks
```

Agents opened from the board don't need this. Install keeps your other settings and
saves a backup beside the file it changes. Scripted runs (`claude -p`, `codex exec`)
and agents started by other agents don't get cards.

Codex can run a session in a shared background server. Bottleneck can't tell whether
such a session is still open, so close it yourself before archiving or merging its task.

`bottleneck status` prints open tasks as plain text.

## Let an agent manage tasks from the terminal

These print plain text for an agent, and work from any terminal with the desktop app open or
closed. The app's Bottleneck agent uses them.

```sh
bottleneck tasks                     # Every open task: what it waits for, what was last said
bottleneck tasks --project my-app    # One project's
bottleneck tasks <id>                # One task in full
bottleneck tasks <id> --history      # Every message of one task, uncut
bottleneck epics                     # Every epic and its progress. Also takes --project
bottleneck epics <id>                # An epic's notes and all its tasks
bottleneck add "Fix the login page"  # Adds it to To do, in the current folder's project
bottleneck add --project my-app --title "Fix login" < prompt.md
bottleneck add --epic "Launch" --title "Write release notes" < prompt.md
bottleneck models codex              # Model IDs and supported effort levels
bottleneck add --project my-app --provider codex --model gpt-6-luna --effort low --permission-mode auto_review < prompt.md
bottleneck edit <id> --title "Fix sign-in" --prompt "Check the redirect after sign-in."
bottleneck start <id>
bottleneck reply <id> "Check Firefox too."
bottleneck merge <id> --message "fix: preserve the sign-in redirect"
bottleneck done <id>
bottleneck archive <id>
```

Each `<id>` accepts a UUID or a `bottleneck-task#<uuid>` reference copied from Task Detail.
Use the full reference when citing a task in conversation so the desktop app can link to it.

`tasks` asks Git whether each task's worktree still has something to merge. It can't tell for
tasks that work in the project folder.

`add` files a draft. Without `--title`, the prompt's first line becomes the title.
`add` and `edit` take `--project`, `--provider`, `--model`, `--effort`, and `--permission-mode`.
Run `bottleneck add --help` for native permission modes and `bottleneck models <provider>`
for the installed provider's model IDs and effort choices. Pick a model and effort suited to
the task and the least-permissive mode that lets it finish without repeated prompts.
`fullAccess` requires an explicit choice and runs without a sandbox or permission prompts.
The add confirmation and `bottleneck tasks <id>` show the saved choices.
The project is fixed once work starts. The provider can still change to Claude, Codex, or
Grok while the task is idle, which clears its model and effort unless you pass them. The next
turn then starts a new session with recent messages. To keep a session or have the previous
agent write a summary, switch in the desktop app. A new model alone resumes the session,
which sends all of it uncached once.

`start` and `reply` use the desktop app's execution queue. The app picks up requests while it is
running. A reply sent during a turn waits for that turn to finish.
`merge` runs the project's configured checks and reports conflicts or failures.
`done` needs `--discard` if finishing would permanently delete unmerged work.
`archive` hides an idle task, including a finished one, and keeps its history and files.

Commands that change tasks need write access to [your data](#your-data). Run them outside the
agent's sandbox if it blocks that access.

## How a card moves

| What happens | Where the card goes |
| --- | --- |
| You send a prompt | Working |
| The agent stops before your prompt is sent, to ask about folder trust or sign-in | Needs you |
| The agent asks something, proposes a plan, or wants permission | Needs you |
| The turn ends with a question | Needs you |
| The turn ends and files changed | Review |
| The turn ends with nothing changed | Needs you |
| You interrupt it, or it fails, closes, or crashes | Needs you |

Agents can't report a trust or sign-in screen. If one opened from the board hasn't
sent your prompt after five seconds, the board moves its card to Needs you.

File changes are checked with Git. If two agents share a folder, one can be credited
with the other's changes. Outside Git, finished turns go to Needs you.

A session belongs to the project whose folder contains it. A Git repository that
Bottleneck doesn't know becomes a new project, and anything else goes to General.

## Your data

Bottleneck saves task data locally in `~/.bottleneck/data`, including prompts
and final replies. Agent CLIs can send prompts and context to their providers.
Removing the Bottleneck executable leaves your data in place.
Hook problems are written to `hook-errors.log` there. `BOTTLENECK_USER_DATA` uses a
different folder.

## Develop

`make test` runs the checks. To try the board with a separate database and tmux socket:

```sh
make build
BOTTLENECK_USER_DATA="$(mktemp -d)" BOTTLENECK_TMUX_SOCKET="bottleneck-dev-$$" bin/bottleneck
```

The CLI builds and tests on its own. The desktop app in [`app/`](../app/README.md) owns
the database schema, so don't edit `internal/store/migrations` by hand. Run this from
`app/`:

```sh
BOTTLENECK_CLI_REPO=../cli pnpm test      # Checks they work together
BOTTLENECK_CLI_REPO=../cli pnpm test src/main/db/migrate.test.ts -u   # Also updates the migrations here
```

Run it after changing how tasks, runs, or events are stored in either one.

## Epics

An epic is a collection of tasks. The board labels its tasks, which work like any
other task. `bottleneck epics <id>` shows an epic's notes, progress, branch, and every task in it.
It accepts a UUID or the `bottleneck-epic#<uuid>` reference copied from the epic's page.
Without an ID, it lists epics.

`--epic` on `add` and `edit` puts a task in an epic, by title, UUID, or reference. `add` files the
task in the epic's project unless you pass `--project`. `edit <id> --epic ""` takes a task out.
A task and its epic must share a project, so pass both `--project` and `--epic` to move a task
to an epic in another one. If the epic has a branch and the task is running or has an open
worktree, add it in the desktop app, which can move its work to that branch.

A draft that depends on unfinished tasks says which ones it is waiting for. Set what a task depends
on in the desktop app.

Create or edit an epic in the Bottleneck desktop app.
Upgrade the app and CLI together when using a shared database with epics.
