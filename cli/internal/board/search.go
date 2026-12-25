package board

import (
	"errors"
	"slices"
	"strings"

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

// taskSearch is the modal that finds a task and opens it.
type taskSearch struct {
	input textinput.Model
	tasks []store.Task // Every task in the projects shown, including finished ones the board leaves out.
	pick  string       // A task ID, so the highlight stays on its task when the list reloads.
}

func (m *model) openSearch() tea.Cmd {
	placeholder := "Search tasks"
	for _, p := range m.projects {
		if p.ID == m.filter {
			placeholder += " in " + clean(p.Name)
		}
	}
	m.search = &taskSearch{input: m.modalInput(placeholder)}
	if !m.check(m.loadSearch()) {
		m.search = nil
		return nil
	}
	return m.search.input.Focus()
}

func (m *model) loadSearch() error {
	tasks, err := m.store.Tasks(-1) // No limit on finished tasks.
	if err != nil {
		return err
	}
	m.search.tasks = slices.DeleteFunc(tasks, func(t store.Task) bool { return m.filter != "" && t.ProjectID != m.filter })
	return nil
}

// matches follows the desktop app: tasks whose title or prompt contains the
// text, most recently updated first. Empty text matches them all.
func (f *taskSearch) matches() (list []store.Task, pick int) {
	text := strings.ToLower(strings.TrimSpace(f.input.Value()))
	for _, t := range f.tasks {
		if strings.Contains(strings.ToLower(t.Title+"\n"+t.Body), text) {
			if t.ID == f.pick {
				pick = len(list)
			}
			list = append(list, t)
		}
	}
	return list, pick
}

func (m *model) searchKey(key tea.KeyMsg) tea.Cmd {
	f := m.search
	list, pick := f.matches()
	switch key.String() {
	case "esc":
		m.search = nil
	case "up", "ctrl+p":
		if len(list) > 0 {
			f.pick = list[(pick+len(list)-1)%len(list)].ID
		}
	case "down", "ctrl+n":
		if len(list) > 0 {
			f.pick = list[(pick+1)%len(list)].ID
		}
	case "enter":
		if len(list) > 0 {
			return m.openFound(list[pick].ID)
		}
	default:
		return m.updateSearch(key)
	}
	return nil
}

// updateSearch passes typing and pasting to the input, and highlights the first
// match when the text changes.
func (m *model) updateSearch(msg tea.Msg) tea.Cmd {
	f := m.search
	before := f.input.Value()
	var cmd tea.Cmd
	f.input, cmd = f.input.Update(msg)
	if f.input.Value() != before {
		f.pick = ""
	}
	return cmd
}

// openFound does what enter does on the task's card.
func (m *model) openFound(id string) tea.Cmd {
	m.search = nil
	t, err := m.store.Task(id)
	if !m.check(err) {
		return nil
	}
	if t == nil {
		m.check(errors.New("this task was removed"))
		return nil
	}
	// Older finished tasks have no card to select.
	before := m.selected
	if m.selected = id; m.current() == nil {
		m.selected = before
	}
	m.check(m.loadPreview())
	if m.merging[id] {
		m.say("Still merging “%s”.", t.Title)
		return nil
	}
	return m.enter(t)
}

// searchLayout returns how many lines are above the results, and how many
// results fit. It's sized for every task, so the modal doesn't jump while typing.
func (m *model) searchLayout(height int) (top, room int) {
	top = 4
	if height < 8 {
		top = 2
	}
	return top, max(min(len(m.search.tasks), height-top-2), 1)
}

func (m *model) searchMouse(msg tea.MouseMsg) tea.Cmd {
	if msg.Action != tea.MouseActionPress {
		return nil
	}
	f := m.search
	list, pick := f.matches()
	if len(list) == 0 {
		return nil
	}
	switch msg.Button {
	case tea.MouseButtonWheelUp:
		f.pick = list[max(pick-1, 0)].ID
	case tea.MouseButtonWheelDown:
		f.pick = list[min(pick+1, len(list)-1)].ID
	case tea.MouseButtonLeft:
		width, height, framed := m.modalSize()
		top, room := m.searchLayout(height)
		x, y := msg.X, msg.Y
		if framed {
			// The modal is centered, inside a border.
			x -= (m.width-width-2)/2 + 1
			y -= (m.height-(top+room+2)-2)/2 + 1
		}
		row := y - top
		if i := max(pick-room+1, 0) + row; x >= 0 && x < width && row >= 0 && row < room && i < len(list) {
			return m.openFound(list[i].ID)
		}
	}
	return nil
}

func (m *model) searchView(s boardStyles, width, height int) string {
	f := m.search
	top, room := m.searchLayout(height)
	rows := []string{" " + s.mark.Render(")(") + " " + s.bold.Render("Search tasks"), "", " " + f.input.View(), ""}
	if top == 2 {
		rows = []string{rows[0], rows[2]}
	}
	list, pick := f.matches()
	first := max(pick-room+1, 0)
	for i, t := range list[first:min(first+room, len(list))] {
		mark, style := "  ", s.text
		if first+i == pick {
			mark, style = s.mark.Render("▌ "), s.bold
		}
		place := columnOf[t.Status]
		// Keep some of the title, however long the project is.
		status := ansi.Truncate(columnNames[place], max(width-16, 0), "…")
		project := ""
		if m.filter == "" {
			project = ansi.Truncate(clean(t.Project), max(min(width/3, width-16-ansi.StringWidth(status)), 0), "…") + "  "
		}
		inner := max(width-4-ansi.StringWidth(project+status), 1)
		title := ansi.Truncate(clean(t.Title), max(inner-2, 1), "…")
		gap := strings.Repeat(" ", max(inner-ansi.StringWidth(title), 0))
		rows = append(rows, " "+mark+style.Render(title)+gap+s.muted.Render(project)+s.text.Foreground(s.status[place]).Render(status))
	}
	if len(list) == 0 {
		empty := "No matching tasks"
		if len(f.tasks) == 0 {
			empty = "No tasks yet"
		}
		rows = append(rows, "   "+s.muted.Render(empty))
	}
	for len(rows) < top+room {
		rows = append(rows, "")
	}
	rows = append(rows, "", m.keys("↑ ↓", "choose", "enter", "open", "esc", "close"))
	return fitView(strings.Join(rows, "\n"), width, height)
}
