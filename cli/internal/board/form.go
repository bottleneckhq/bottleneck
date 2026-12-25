package board

import (
	"errors"
	"strings"

	"github.com/charmbracelet/bubbles/key"
	"github.com/charmbracelet/bubbles/textarea"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
	"github.com/bottleneckhq/bottleneck/cli/internal/track"
)

const (
	minInput       = 3
	maxInput       = 12
	maxSuggestions = 6
)

// form is the task composer, shown over the bottom of the board.
type form struct {
	input    textarea.Model
	maxInput int

	projects                []store.Project
	project                 int
	provider, model, effort string
	config                  agent.Config // The agent's own settings.

	// Whether the user chose a project with @, and the draft as last saved.
	pickedProject bool
	saved         string

	edit *edit // Nil when writing a new task.

	query *query // Nil when there's nothing to suggest.
	pick  int
}

// newForm has the desktop app's default agent and the project the board is on.
func (m *model) newForm() (*form, error) {
	provider, model, effort, err := m.agentSettings()
	if err != nil {
		return nil, err
	}
	project := m.home
	if m.filter != "" {
		project = m.filter
	}
	f := &form{projects: m.projects, provider: provider, model: model, effort: effort}
	for i, p := range f.projects {
		if p.ID == project {
			f.project = i
		}
	}
	return f, nil
}

// openForm writes a new task, or edits one that hasn't started when t is set.
func (m *model) openForm(t *store.Task) tea.Cmd {
	f, err := m.newForm()
	if !m.check(err) {
		return nil
	}
	input := textarea.New()
	input.Placeholder = "Describe the work. Use @ for a project or # for agent, model, and effort."
	input.ShowLineNumbers = false
	input.Prompt = ""
	input.CharLimit = 0
	input.MaxHeight = 0 // It would also limit how many lines can be written.
	input.KeyMap.InsertNewline = key.NewBinding(key.WithKeys("enter", "alt+enter", "ctrl+j"))
	s := m.styles()
	input.FocusedStyle.CursorLine = s.text
	input.FocusedStyle.Text = s.text
	input.FocusedStyle.Placeholder = s.muted
	f.input = input
	m.message, m.failed = "", false
	if t == nil {
		m.restoreChoice(f)
		m.restoreDraft(f)
	} else {
		m.restoreTask(f, t)
	}
	f.readConfig()
	m.loadStartKey()
	f.resize(m.width, m.height)
	m.form = f
	focus := f.input.Focus()
	// Scroll to the cursor at the end of a long draft. The input can only do
	// that once it has drawn its text.
	f.input.View()
	f.input, _ = f.input.Update(nil)
	return tea.Batch(focus, toTerminal(distinctKeys), m.agents.load(m.agents.providers...))
}

// closeForm also runs next, once the terminal's keys are back to normal.
func (m *model) closeForm(next tea.Cmd) tea.Cmd {
	m.form = nil
	return tea.Sequence(toTerminal(usualKeys), next)
}

func (f *form) resize(width, height int) {
	f.input.SetWidth(max(width-4, 1))
	f.maxInput = max(min(height/2-4, maxInput), 1)
	f.fit()
}

// fit grows the input with its text.
func (f *form) fit() {
	rows := 0
	for _, line := range strings.Split(f.input.Value(), "\n") {
		// The space is room for the cursor after a full line.
		rows += 1 + strings.Count(ansi.Wrap(line+" ", f.input.Width(), ""), "\n")
	}
	f.input.SetHeight(min(max(rows, minInput), f.maxInput))
}

func (f *form) update(msg tea.Msg) tea.Cmd {
	type position struct {
		text      string
		line, col int
	}
	at := func() position {
		info := f.input.LineInfo()
		return position{f.input.Value(), f.input.Line(), info.StartColumn + info.ColumnOffset}
	}
	before := at()
	// At full height first, so the text doesn't scroll when there's room to grow.
	f.input.SetHeight(f.maxInput)
	var cmd tea.Cmd
	f.input, cmd = f.input.Update(msg)
	f.fit()
	if now := at(); now != before {
		line := []rune(strings.Split(now.text, "\n")[now.line])
		f.query, f.pick = findQuery(string(line[:min(now.col, len(line))])), 0
	}
	return cmd
}

func (m *model) formKey(msg tea.KeyMsg) tea.Cmd {
	f := m.form
	if options := f.options(&m.agents); len(options) > 0 {
		f.pick = min(f.pick, len(options)-1) // The list can change as models load.
		switch msg.String() {
		case "up", "ctrl+p":
			f.pick = (f.pick + len(options) - 1) % len(options)
			return nil
		case "down", "ctrl+n":
			f.pick = (f.pick + 1) % len(options)
			return nil
		case "enter", "tab":
			m.applyOption(f, options[f.pick])
			f.fit()
			return nil
		case "esc":
			f.query = nil
			return nil
		}
	}
	switch msg.String() {
	case "esc":
		m.message, m.failed = "", false
		m.keepForm(true)
		return m.closeForm(nil)
	case "ctrl+s":
		return m.submit(false)
	case anyStart:
		m.rememberStartKey(anyStart)
		return m.submit(true)
	case "shift+tab":
		m.nextMode(f.provider)
		return nil
	}
	return f.update(msg)
}

// keepForm saves what's in the composer. done is set when it's about to close.
func (m *model) keepForm(done bool) {
	if m.form.edit != nil {
		m.saveEdit(done)
		return
	}
	m.saveDraft()
}

// submit saves the task, and starts it unless it's for later.
func (m *model) submit(start bool) tea.Cmd {
	f := m.form
	text := strings.TrimSpace(f.input.Value())
	if text == "" {
		m.check(errors.New("write what you want done first"))
		return nil
	}
	if f.edit != nil {
		return m.submitEdit(start)
	}
	title, body := track.Split(text)
	var task *store.Task
	if !m.check(m.store.Tx(func(c *store.Conn) (err error) {
		task, err = c.CreateTask(f.projects[f.project].ID, title, body, f.provider, f.model, f.effort)
		if mode := m.agents.mode(f.provider); err == nil && mode.ID != "" {
			err = c.SetMode(task, f.provider, mode.ID)
		}
		return err
	})) {
		return nil
	}
	m.check(m.store.DeleteMeta(draftKey))
	m.selected = task.ID
	m.say("Added “%s” to To do.", title)
	var next tea.Cmd
	if m.check(m.load()) && start {
		next = m.begin(task)
	}
	return m.closeForm(next)
}

func (m *model) submitEdit(start bool) tea.Cmd {
	id := m.form.edit.id
	m.message, m.failed = "", false
	if !m.saveEdit(true) {
		return nil
	}
	var next tea.Cmd
	task, err := m.store.Task(id)
	switch {
	case !m.check(err):
	case task == nil:
		m.check(errors.New("this task was removed"))
	case start:
		next = m.begin(task)
	default:
		m.say("Saved “%s”.", task.Title)
	}
	return m.closeForm(next)
}

// begin starts a task from the composer: in the background when it can be.
func (m *model) begin(t *store.Task) tea.Cmd {
	if m.tmux == nil {
		if m.queueDesktopDraft(t) {
			return nil
		}
		return m.openTask(t)
	}
	m.startTask(t)
	return nil
}

// formView draws the composer over the bottom rows of the board.
func (m *model) formView(board string, s boardStyles) string {
	f := m.form
	inner := max(m.width-4, 0)
	edge := lipgloss.NewStyle().Foreground(s.mark.GetForeground())
	rule := func(left, right string) string {
		return edge.Render(left + strings.Repeat("─", max(m.width-2, 0)) + right)
	}
	row := func(text string) string {
		text = ansi.Truncate(text, inner, "…")
		return edge.Render("│") + " " + text + strings.Repeat(" ", max(inner-ansi.StringWidth(text), 0)) + " " + edge.Render("│")
	}

	input := strings.Split(f.input.View(), "\n")
	options := f.options(&m.agents)
	panel := []string{rule("╭", "╮")}
	// Six rows are the box's borders, divider, settings, message, and keys.
	if suggestions := f.suggestions(options, &m.agents, min(maxSuggestions, m.height-len(input)-6), s); len(suggestions) > 0 {
		for _, line := range suggestions {
			panel = append(panel, row(line))
		}
		panel = append(panel, rule("├", "┤"))
	}
	for _, line := range input {
		panel = append(panel, row(line))
	}
	model, effort := f.running(&m.agents)
	settings := []string{s.bold.Render(clean(f.projects[f.project].Name)), agent.Name(f.provider), clean(model), clean(effort)}
	if mode := m.formMode(f); accessLabel(mode.ID) != "" {
		settings = append([]string{s.notice.Render(mode.Label)}, settings...)
	} else if mode.ID != "" {
		settings = append(settings, s.mark.Render(mode.Label))
	} else {
		settings = append(settings, s.muted.Render("Default permissions"))
	}
	panel = append(panel, row(strings.Join(settings, s.muted.Render(" · "))), rule("╰", "╯"))
	if m.failed {
		panel = append(panel, " "+s.notice.Render(clean(m.message)))
	}
	if len(options) > 0 {
		panel = append(panel, m.keys("↑ ↓", "choose", "enter", "apply", "esc", "dismiss"))
	} else {
		panel = append(panel, m.keys(m.startKey, "start", "ctrl+s", "save", "enter", "new line", "shift+tab", "mode", "esc", "close"))
	}

	lines := strings.Split(board, "\n")
	for len(lines) < m.height {
		lines = append(lines, "")
	}
	return m.fit(strings.Join(append(lines[:max(m.height-len(panel), 0)], panel...), "\n"))
}

func (f *form) suggestions(options []option, a *agentChoices, room int, s boardStyles) []string {
	if f.query == nil || room < 1 {
		return nil
	}
	var notes []string
	if f.query.trigger == '#' && (len(options) > 0 || f.query.text == "") {
		for _, p := range a.providers {
			if a.loading[p] {
				notes = append(notes, "  "+s.muted.Render("Loading "+agent.Name(p)+" models…"))
			} else if err := a.failed[p]; err != nil {
				notes = append(notes, "  "+s.notice.Render(clean(err.Error())))
			}
		}
	}
	notes = notes[:min(len(notes), room-1)]
	room -= len(notes)
	pick := min(f.pick, max(len(options)-1, 0))
	first := max(pick-room+1, 0)
	var lines []string
	for i, o := range options[first:min(first+room, len(options))] {
		mark, name := "  ", o.label
		if first+i == pick {
			mark, name = s.mark.Render("▌ "), s.bold.Render(o.label)
		}
		lines = append(lines, mark+name+"  "+s.muted.Render(o.detail))
	}
	return append(lines, notes...)
}
