package board

import (
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
	"github.com/bottleneckhq/bottleneck/cli/internal/worktree"
)

// Brief describes open tasks for an agent to read: what each waits for, what was last
// asked and answered, and whether its changes are merged. A project ID limits it to one.
func Brief(w io.Writer, s *store.Store, project string) error {
	tasks, err := s.Tasks(0)
	if err != nil {
		return err
	}
	projects, err := s.Projects()
	if err != nil {
		return err
	}
	columns := arrange(tasks, project)
	order := []int{2, 3, 1, 0}
	var counts, names []string
	var trees [][]store.Worktree
	for _, c := range order {
		counts = append(counts, fmt.Sprintf("%s %d", columnNames[c], len(columns[c].tasks)))
		if c == 0 {
			continue
		}
		for _, t := range columns[c].tasks {
			list, err := s.WorktreeHistory(t.ID)
			if err != nil {
				return err
			}
			trees = append(trees, list)
		}
	}
	for _, p := range projects {
		names = append(names, clean(p.Name))
	}
	fmt.Fprintf(w, "Open tasks: %s\nProjects: %s\n", strings.Join(counts, ", "), strings.Join(names, ", "))
	fmt.Fprintln(w, "Long text is shortened here. `bottleneck tasks <id>` shows one task in full.")
	fmt.Fprintln(w, "Changes are only known for tasks that have their own worktree.")

	// Git is the slow part, so ask about every task at once.
	changes := make([]string, len(trees))
	var wait sync.WaitGroup
	for i, list := range trees {
		wait.Go(func() { changes[i] = describeChanges(list) })
	}
	wait.Wait()

	for _, c := range order {
		if len(columns[c].tasks) == 0 {
			continue
		}
		fmt.Fprintf(w, "\n## %s\n", columnNames[c])
		for _, t := range columns[c].tasks {
			fmt.Fprintf(w, "\n- %s\n  %s\n", clean(cardTitle(t)), facts(t))
			if c == 0 {
				if reason := waitingFor(t); reason != "" {
					fmt.Fprintf(w, "  Waiting for: %s\n", reason)
				}
				continue
			}
			request, question, said, err := exchange(s, &t)
			if err != nil {
				return err
			}
			// The title is usually the start of the first prompt.
			if request == prompt(&t) {
				request = ""
			}
			// Stopping to wait for an answer leaves only a note that the agent stopped.
			if question != "" {
				said = ""
			}
			for _, line := range []struct{ label, text string }{
				{"Waiting for", waitingFor(t)},
				{"Latest request", excerpt(request, 140, 0)},
				{"Question", excerpt(question, 360, 0)},
				{"Latest message", excerpt(said, 180, 120)},
				{"Changes", changes[0]},
			} {
				if line.text != "" {
					fmt.Fprintf(w, "  %s: %s\n", line.label, line.text)
				}
			}
			changes = changes[1:]
		}
	}
	return nil
}

// Show describes one task without shortening anything.
func Show(w io.Writer, s *store.Store, id string) error {
	t, err := s.Task(id)
	if err != nil {
		return err
	}
	if t == nil {
		return fmt.Errorf("no task has the ID %q", id)
	}
	request, question, said, err := exchange(s, t)
	if err != nil {
		return err
	}
	trees, err := s.WorktreeHistory(t.ID)
	if err != nil {
		return err
	}
	fmt.Fprintf(w, "%s\n%s\nStatus: %s\n", clean(cardTitle(*t)), facts(*t), columnNames[columnOf[t.Status]])
	for _, setting := range []struct{ label, value string }{
		{"Model", t.Model}, {"Effort", t.Effort}, {"Permission mode", agent.DescribeMode(t.PermissionMode)},
	} {
		if setting.value != "" {
			fmt.Fprintf(w, "%s: %s\n", setting.label, clean(setting.value))
		}
	}
	if t.EpicID != "" {
		epic, err := s.Epic(t.EpicID)
		if err != nil {
			return err
		}
		if epic != nil {
			fmt.Fprintf(w, "Epic: %s, id %s\n", clean(epic.Title), epic.ID)
		}
	}
	if reason := waitingFor(*t); reason != "" {
		fmt.Fprintf(w, "Waiting for: %s\n", reason)
	}
	if t.Status != store.Draft && t.Status != store.Queued {
		changes := describeChanges(trees)
		if changes == "" {
			changes = "unknown, because it has no worktree"
		}
		fmt.Fprintf(w, "Changes: %s\n", changes)
	}
	if request == prompt(t) {
		request = ""
	}
	for _, part := range []struct{ title, text string }{
		{"First prompt", prompt(t)}, {"Latest request", request}, {"Question", question}, {"Latest message", said},
	} {
		if part.text != "" {
			fmt.Fprintf(w, "\n## %s\n\n%s\n", part.title, cleanLines(part.text))
		}
	}
	return nil
}

// History shows a task's whole conversation, for an agent that took the task over
// with only its recent messages.
func History(w io.Writer, s *store.Store, id string) error {
	t, err := s.Task(id)
	if err != nil {
		return err
	}
	if t == nil {
		return fmt.Errorf("no task has the ID %q", id)
	}
	messages, err := s.History(id)
	if err != nil {
		return err
	}
	fmt.Fprintf(w, "%s\n%s\n\n## First prompt\n\n%s\n", clean(cardTitle(*t)), facts(*t), cleanLines(prompt(t)))
	for _, m := range messages {
		title, text := "User", m.Text
		switch {
		case m.Provider == "antigravity":
			// Google objects to sending Antigravity's replies to other agents.
			title, text = "Antigravity", "(This reply is not shown to other agents.)"
		case m.Kind == "agent.handoff_summary":
			title = "Summary for the next agent"
		case m.Provider != "":
			title = agent.Name(m.Provider)
		}
		if strings.TrimSpace(text) == "" {
			text = "(images or comments only)"
		}
		fmt.Fprintf(w, "\n## %s\n\n%s\n", title, cleanLines(text))
	}
	return nil
}

// Epics lists epics with their progress. A project ID limits it to one project.
func Epics(w io.Writer, s *store.Store, project string) error {
	epics, err := s.Epics(project)
	if err != nil {
		return err
	}
	if len(epics) == 0 {
		fmt.Fprintln(w, "No epics. Create one in the desktop app.")
		return nil
	}
	fmt.Fprintln(w, "`bottleneck epics <id>` shows one epic's notes and tasks.")
	for _, e := range epics {
		tasks, err := s.EpicTasks(e.ID)
		if err != nil {
			return err
		}
		fmt.Fprintf(w, "\n- %s\n  id %s, %s, %s\n", clean(e.Title), e.ID, clean(e.Project), progress(tasks))
	}
	return nil
}

func progress(tasks []store.Task) string {
	done := 0
	for _, t := range tasks {
		if t.Status == store.Done {
			done++
		}
	}
	return fmt.Sprintf("%d of %d done", done, len(tasks))
}

// ShowEpic describes an epic and every task in it, finished ones included.
func ShowEpic(w io.Writer, s *store.Store, id string) error {
	epic, err := s.Epic(id)
	if err != nil {
		return err
	}
	if epic == nil {
		return fmt.Errorf("no epic has the ID %q", id)
	}
	tasks, err := s.EpicTasks(id)
	if err != nil {
		return err
	}
	fmt.Fprintf(w, "%s\nEpic id %s · %s\n%s\n", clean(epic.Title), epic.ID, clean(epic.Project), progress(tasks))
	if epic.Branch != "" {
		fmt.Fprintf(w, "Tasks merge into %s\n", clean(epic.Branch))
	}
	if epic.Body != "" {
		fmt.Fprintf(w, "\n## Plan and goal\n\n%s\n", cleanLines(epic.Body))
	}
	if len(tasks) == 0 {
		fmt.Fprintln(w, "\nNo tasks yet.")
		return nil
	}
	fmt.Fprintln(w, "\n## Tasks\n\n`bottleneck tasks <id>` shows one task in full.")
	for _, t := range tasks {
		fmt.Fprintf(w, "\n- %s\n  %s · %s\n", clean(t.Title), columnNames[columnOf[t.Status]], facts(t))
		if reason := waitingFor(t); reason != "" {
			fmt.Fprintf(w, "  Waiting for: %s\n", reason)
		}
	}
	return nil
}

func prompt(t *store.Task) string {
	if t.Body != "" {
		return t.Body
	}
	return t.Title
}

// exchange is the last thing the user asked, the question left open, and the agent's reply
// or why it stopped.
func exchange(s *store.Store, t *store.Task) (request, question, said string, err error) {
	if request, err = s.LastRequest(t.ID); err != nil {
		return
	}
	if request == "" {
		request = prompt(t)
	}
	if t.Status == store.NeedsYou {
		if question, err = s.PausedQuestion(t); err != nil {
			return
		}
	}
	said, err = s.LastMessage(t.ID)
	return
}

func facts(t store.Task) string {
	parts := []string{"id " + t.ID, clean(t.Project)}
	if name := taskAgent(t); name != "" {
		parts = append(parts, name)
	}
	if mode := accessLabel(t.PermissionMode); mode != "" {
		parts = append(parts, mode)
	}
	if t.Status == store.Queued {
		parts = append(parts, "queued to run")
	}
	updated := age(time.Since(time.UnixMilli(t.UpdatedAt)))
	if updated != "now" {
		updated += " ago"
	}
	return strings.Join(append(parts, "updated "+updated), ", ")
}

func waitingFor(t store.Task) string {
	if t.Status == store.Draft {
		return clean(t.WaitingFor)
	}
	if t.Status != store.NeedsYou {
		return ""
	}
	switch t.Reason {
	case store.Approval:
		return "permission to continue"
	case store.SignIn:
		return "sign-in"
	}
	return "a reply"
}

// describeChanges says where a task's work is. Git decides whether anything is left to merge,
// because an agent can add commits or edits at any time. It's "" without a worktree.
func describeChanges(list []store.Worktree) string {
	var parts []string
	for _, w := range list {
		state := "nothing left to merge into "
		switch {
		case w.Merged:
			state = "merged into "
		case !w.Ready:
			state = "worktree still being set up from "
		case worktree.Unmerged([]store.Worktree{w}):
			state = "NOT merged into "
		}
		parts = append(parts, clean(state+w.Base+w.In()))
	}
	return strings.Join(parts, "; ")
}

// excerpt keeps the start and end of long text: agents open with the outcome and close with
// what they need.
func excerpt(text string, head, tail int) string {
	letters := []rune(strings.Join(strings.Fields(clean(text)), " "))
	if len(letters) <= head+tail+3 {
		return string(letters)
	}
	return strings.TrimSpace(string(letters[:head]) + " … " + string(letters[len(letters)-tail:]))
}

func cleanLines(text string) string {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	for i, line := range lines {
		lines[i] = clean(strings.ReplaceAll(line, "\t", "    "))
	}
	return strings.Join(lines, "\n")
}
