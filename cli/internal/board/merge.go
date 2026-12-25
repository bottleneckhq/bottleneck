package board

import (
	"errors"
	"fmt"
	"strings"

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
	"github.com/bottleneckhq/bottleneck/cli/internal/track"
	"github.com/bottleneckhq/bottleneck/cli/internal/worktree"
)

// question waits for an answer. A title shows it as a modal until answered or cancelled.
type question struct {
	title   string
	text    string
	answers []answer
}

type answer struct {
	key, label string
	do         func() tea.Cmd
}

// mergeForm asks how to merge a task.
type mergeForm struct {
	task  store.Task
	open  []store.Worktree
	input textinput.Model
}

type merged struct {
	task    store.Task
	message string
	into    []string
	err     error
}

func (m *model) askMerge(t *store.Task) tea.Cmd {
	list, err := m.store.Worktrees(t.ID)
	if !m.check(err) {
		return nil
	}
	open := worktree.Open(list)
	switch {
	case t.Run.Active() || t.Status == store.Queued:
		m.check(errors.New("wait for the agent to finish, or stop it, before merging"))
		return nil
	case len(open) == 0:
		m.say("Nothing to merge. This task has no worktree of its own.")
		return nil
	case !worktree.Unmerged(list):
		m.say("Nothing to merge. Press d to finish the task.")
		return nil
	case !m.open[t.ID] && t.Run.SessionID != "" && track.SessionAlive(&m.store.Conn, t.Run.Provider, t.Run.SessionID):
		m.check(errors.New("this session is open in another terminal. Close it there before merging"))
		return nil
	}
	message, err := worktree.Message(m.store, t, open)
	if !m.check(err) {
		return nil
	}
	input := textinput.New()
	if s := m.styles(); s.background != "" {
		input.TextStyle = s.text
	}
	input.Prompt = ""
	input.CharLimit = 200
	input.SetValue(message)
	m.message = ""
	m.merge = &mergeForm{task: *t, open: open, input: input}
	m.merge.resize(m.width)
	return m.merge.input.Focus()
}

func (f *mergeForm) resize(width int) { f.input.Width = max(min(width-8, 96), 20) }

func (m *model) mergeKey(msg tea.KeyMsg) tea.Cmd {
	switch msg.String() {
	case "esc":
		m.merge, m.message = nil, ""
		return nil
	case "enter":
		message := worktree.OneLine(m.merge.input.Value())
		if message == "" {
			m.check(errors.New("enter a commit message"))
			return nil
		}
		task := m.merge.task
		m.merge = nil
		return m.startMerge(task, message, worktree.Choice{})
	}
	var cmd tea.Cmd
	m.merge.input, cmd = m.merge.input.Update(msg)
	return cmd
}

// startMerge merges in the background. The agent is closed first, so it can't
// change files while they merge. Its session can be resumed.
func (m *model) startMerge(t store.Task, message string, choice worktree.Choice) tea.Cmd {
	if m.open[t.ID] {
		m.tmux.Close(t.ID)
	}
	m.merging[t.ID] = true
	m.say("Merging “%s”…", t.Title)
	return func() tea.Msg {
		into, err := worktree.Merge(m.store, t.ID, message, choice)
		return merged{t, message, into, err}
	}
}

func (m *model) afterMerge(msg merged) tea.Cmd {
	delete(m.merging, msg.task.ID)
	m.check(m.load())
	var stuck *worktree.NeedsAgent
	var edits *worktree.EditsInTheWay
	switch {
	case msg.err == nil && len(msg.into) == 0:
		m.say("Everything in “%s” was already merged, so it's done.", msg.task.Title)
	case msg.err == nil:
		m.say("Merged “%s” into %s. Press d when you're happy with it.", msg.task.Title, strings.Join(msg.into, " and "))
	case !errors.As(msg.err, &stuck) && !errors.As(msg.err, &edits):
		m.check(fmt.Errorf("couldn't merge “%s”: %w", msg.task.Title, msg.err))
	case m.form != nil || m.merge != nil || m.question != nil:
		// Don't take over what the user is doing.
		m.check(fmt.Errorf("“%s” wasn't merged. Press m on it to try again", msg.task.Title))
	case edits != nil:
		m.askEdits(msg, edits)
	default:
		m.askAgent(msg, stuck)
	}
	return nil
}

// askEdits asks what to do about uncommitted edits that a merge ran into.
func (m *model) askEdits(msg merged, edits *worktree.EditsInTheWay) {
	m.message = ""
	agent := answer{"a", "ask the agent to combine them", func() tea.Cmd {
		return m.mergeForAgent(msg, worktree.Choice{Reconcile: true})
	}}
	if edits.Conflict {
		m.question = &question{text: edits.Summary + " They change the same lines, so only the agent can combine them.",
			answers: []answer{agent}}
		return
	}
	m.question = &question{text: edits.Summary + " Merging now leaves them uncommitted, and nothing checks that both work together.",
		answers: []answer{agent, {"c", "combine and merge now", func() tea.Cmd {
			return m.startMerge(msg.task, msg.message, worktree.Choice{Combine: edits.Files})
		}}}}
}

// askAgent offers to have the task's agent fix what stopped a merge, which
// costs a turn.
func (m *model) askAgent(msg merged, stuck *worktree.NeedsAgent) {
	m.message = ""
	if stuck.Output != "" {
		lines := strings.Split(stuck.Output, "\n")
		m.question = &question{text: stuck.Summary + " " + lines[len(lines)-1], answers: []answer{
			{"y", "ask the agent to fix it", func() tea.Cmd { return m.tellAgent(msg.task.ID, stuck.Reply) }},
		}}
		return
	}
	m.question = &question{text: stuck.Summary + " The agent can resolve them, then you can merge again.", answers: []answer{
		{"y", "ask the agent to resolve them", func() tea.Cmd { return m.mergeForAgent(msg, worktree.Choice{Resolve: true}) }},
	}}
}

// mergeForAgent merges what stopped a merge into the task's files, for its agent.
func (m *model) mergeForAgent(msg merged, choice worktree.Choice) tea.Cmd {
	// Find out now if the agent can't be opened, before leaving conflicts in its files.
	t, err := m.store.Task(msg.task.ID)
	if err == nil && t != nil {
		_, _, err = m.resume(t)
	}
	if !m.check(err) || t == nil {
		return nil
	}
	m.merging[t.ID] = true
	return func() tea.Msg {
		into, err := worktree.Merge(m.store, t.ID, msg.message, choice)
		return resolving{merged{*t, msg.message, into, err}}
	}
}

// resolving is a merge that leaves what stopped it for the agent.
type resolving struct{ merged }

func (m *model) afterResolving(msg resolving) tea.Cmd {
	var stuck *worktree.NeedsAgent
	if errors.As(msg.err, &stuck) && stuck.Output == "" {
		delete(m.merging, msg.task.ID)
		return m.tellAgent(msg.task.ID, stuck.Reply)
	}
	return m.afterMerge(msg.merged)
}

func (m *model) resume(t *store.Task) (folder string, args []string, err error) {
	if t.Run.SessionID == "" {
		return "", nil, errors.New("this task has no agent session to continue")
	}
	return m.prepare(t)
}

// tellAgent resumes a task's agent with a message.
func (m *model) tellAgent(taskID, text string) tea.Cmd {
	t, err := m.store.Task(taskID)
	if !m.check(err) || t == nil {
		return nil
	}
	if m.open[t.ID] {
		m.tmux.Close(t.ID)
	}
	folder, args, err := m.resume(t)
	if !m.check(err) {
		return nil
	}
	args = append(args, text)
	if m.tmux == nil {
		return tea.ExecProcess(agent.Direct(t.ID, folder, args), func(err error) tea.Msg { return returned{err} })
	}
	if m.check(m.tmux.Start(t, folder, args, m.width, m.height)) {
		m.say("Asked %s. Merge again when “%s” is back in Review.", agent.Name(t.Run.Provider), t.Title)
		m.check(m.load())
	}
	return nil
}

func (m *model) mergeView() string {
	s := m.styles()
	f := m.merge
	lines := []string{
		" " + s.mark.Render(")(") + " " + s.bold.Render("Merge “"+clean(f.task.Title)+"”"), "",
		s.mark.Render("▌ Commit message"), "    " + f.input.View(), "",
	}
	for _, w := range f.open {
		lines = append(lines, "  "+s.muted.Render("Into ")+clean(w.Base+w.In()))
		if w.Check != "" {
			lines = append(lines, "  "+s.muted.Render("After running ")+clean(w.Check))
		}
	}
	lines = append(lines, "", "  "+s.muted.Render("This closes the agent and deletes the task's worktree and branch once they're merged."), "")
	message := ""
	if m.failed {
		message = " " + s.notice.Render(m.message)
	}
	return m.fit(strings.Join(append(lines, message, m.keys("enter", "merge", "esc", "cancel")), "\n"))
}
