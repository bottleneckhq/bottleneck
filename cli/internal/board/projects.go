package board

import (
	"os"
	"slices"
	"strconv"
	"strings"

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

const allProjects = "All projects"

// projectPicker is the modal that chooses which project the board shows.
type projectPicker struct {
	input textinput.Model
	pick  int
}

// activity counts a project's tasks, as the title bar does.
type activity struct{ waiting, working int }

func (a activity) String() string {
	var parts []string
	if a.waiting > 0 {
		parts = append(parts, strconv.Itoa(a.waiting)+" waiting")
	}
	if a.working > 0 {
		parts = append(parts, strconv.Itoa(a.working)+" working")
	}
	return strings.Join(parts, ", ")
}

// countActivity counts each project's tasks, and every project's under "".
func countActivity(tasks []store.Task) map[string]activity {
	counts := map[string]activity{}
	for _, t := range tasks {
		for _, id := range []string{"", t.ProjectID} {
			a := counts[id]
			switch t.Status {
			case store.NeedsYou, store.Review:
				a.waiting++
			case store.Working:
				a.working++
			}
			counts[id] = a
		}
	}
	return counts
}

// options lists the projects matching what's typed: exact names first, then
// names starting with it, then names containing it.
func (m *model) projectOptions() []store.Project {
	search := strings.ToLower(strings.TrimSpace(m.picker.input.Value()))
	var ranked [3][]store.Project
	for _, p := range append([]store.Project{{Name: allProjects}}, m.projects...) {
		switch name := strings.ToLower(clean(p.Name)); {
		case search == "":
			ranked[0] = append(ranked[0], p)
		case name == search:
			ranked[0] = append(ranked[0], p)
		case strings.HasPrefix(name, search):
			ranked[1] = append(ranked[1], p)
		case strings.Contains(name, search):
			ranked[2] = append(ranked[2], p)
		}
	}
	return slices.Concat(ranked[:]...)
}

// openPicker starts on the project already shown, so enter changes nothing.
func (m *model) openPicker() tea.Cmd {
	m.picker = &projectPicker{input: m.modalInput("Type a project name")}
	m.picker.pick = max(slices.IndexFunc(m.projectOptions(), func(p store.Project) bool { return p.ID == m.filter }), 0)
	return m.picker.input.Focus()
}

func (m *model) pickerKey(key tea.KeyMsg) tea.Cmd {
	f := m.picker
	options := m.projectOptions()
	// The list can shrink while it's open.
	f.pick = max(min(f.pick, len(options)-1), 0)
	switch key.String() {
	case "esc":
		m.picker = nil
	case "up", "ctrl+p":
		if len(options) > 0 {
			f.pick = (f.pick + len(options) - 1) % len(options)
		}
	case "down", "ctrl+n":
		if len(options) > 0 {
			f.pick = (f.pick + 1) % len(options)
		}
	case "enter", "tab":
		if len(options) > 0 {
			m.picker = nil
			m.setFilter(options[f.pick].ID)
		}
	default:
		return m.updatePicker(key)
	}
	return nil
}

// updatePicker passes typing and pasting to the input, and highlights the best
// match when the text changes.
func (m *model) updatePicker(msg tea.Msg) tea.Cmd {
	f := m.picker
	before := f.input.Value()
	var cmd tea.Cmd
	f.input, cmd = f.input.Update(msg)
	if f.input.Value() != before {
		f.pick = 0
	}
	return cmd
}

func (m *model) setFilter(id string) {
	m.filter = id
	if m.check(m.load()) && m.current() == nil {
		m.selectFirst()
	}
}

// projectDetail is what's shown beside a project's name. Its folder is only
// needed to tell apart projects with the same name, and loses its start to fit,
// because the end is what differs.
func (m *model) projectDetail(p store.Project, room int) string {
	var parts []string
	if p.ID == m.filter {
		parts = append(parts, "current")
	}
	if a := m.counts[p.ID].String(); a != "" {
		parts = append(parts, a)
	}
	if p.Path != "" && slices.ContainsFunc(m.projects, func(o store.Project) bool { return o.ID != p.ID && o.Name == p.Name }) {
		path := p.Path
		if home, err := os.UserHomeDir(); err == nil && strings.HasPrefix(path, home+string(os.PathSeparator)) {
			path = "~" + strings.TrimPrefix(path, home)
		}
		path = clean(path)
		over := ansi.StringWidth(strings.Join(append(parts, path), " · ")) - room
		if over > 0 {
			path = ansi.TruncateLeft(path, over+1, "…")
		}
		parts = append(parts, path)
	}
	return strings.Join(parts, " · ")
}

func (m *model) pickerView(s boardStyles, width, height int) string {
	f := m.picker
	heading := " " + s.mark.Render(")(") + " " + s.bold.Render("Filter by project")
	footer := m.keys("↑ ↓", "choose", "enter", "filter", "esc", "close")
	top := []string{heading, "", " " + f.input.View(), ""}
	if height < 8 {
		top = []string{heading, " " + f.input.View()}
	}
	// Sized for every project, so the modal doesn't jump while filtering.
	room := max(min(len(m.projects)+1, height-len(top)-2), 1)

	options := m.projectOptions()
	pick := max(min(f.pick, len(options)-1), 0)
	first := max(pick-room+1, 0)
	var lines []string
	for i, p := range options[first:min(first+room, len(options))] {
		mark, style := "  ", s.text
		if first+i == pick {
			mark, style = s.mark.Render("▌ "), s.bold
		}
		// Keep some of the name, however long the detail is.
		limit := max(width-16, 0)
		detail := m.projectDetail(p, limit-2)
		if detail != "" {
			detail = "  " + detail
		}
		detail = ansi.Truncate(detail, limit, "…")
		name := ansi.Truncate(clean(p.Name), max(width-3-ansi.StringWidth(detail), 1), "…")
		lines = append(lines, " "+mark+style.Render(name)+s.muted.Render(detail))
	}
	if len(options) == 0 {
		lines = []string{"   " + s.muted.Render("No matching projects")}
	}
	for len(lines) < room {
		lines = append(lines, "")
	}
	rows := append(append(top, lines...), "", footer)
	return fitView(strings.Join(rows, "\n"), width, height)
}
