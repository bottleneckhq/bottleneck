package board

import (
	"fmt"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

const (
	minColumn  = 24
	cardHeight = 4 // Title, project, agent and time, then bottom padding.
	headHeight = 4 // Title bar, blank line, column titles, blank line.
	footHeight = 6 // Rule, three preview lines, message, keys.
)

// window returns the first visible column and how many fit.
func (m *model) window() (first, count int) {
	count = min(max(m.width/minColumn, 1), len(m.columns))
	first = min(max(m.col-count+1, 0), len(m.columns)-count)
	return first, count
}

func (m *model) rows() int { return max((m.height-headHeight-footHeight)/cardHeight, 1) }

// scroll returns the first visible card in a column.
func (m *model) scroll(col int) int {
	if col != m.col {
		return 0
	}
	return max(m.row()-m.rows()+1, 0)
}

func (m *model) View() string {
	s := m.styles()
	var view string
	switch {
	case m.form != nil:
		view = m.formView(m.boardView(s), s)
	case m.merge != nil:
		view = m.mergeView()
	default:
		view = m.boardView(s)
	}
	if s.background != "" {
		view = fillBackground(view, m.width, m.height, s.text.Background(lipgloss.Color(s.background)))
	}
	switch {
	case m.settings != nil:
		view = m.modalOverlay(view, s, m.settingsView)
	case m.picker != nil:
		view = m.modalOverlay(view, s, m.pickerView)
	case m.search != nil:
		view = m.modalOverlay(view, s, m.searchView)
	case m.question != nil && m.question.title != "":
		view = m.modalOverlay(view, s, m.questionView)
	}
	return view
}

func (m *model) boardView(s boardStyles) string {
	first, count := m.window()
	width := m.width / count
	var columns []string
	for c := first; c < first+count; c++ {
		columns = append(columns, m.columnView(c, width))
	}
	body := lipgloss.JoinHorizontal(lipgloss.Top, columns...)
	body = lipgloss.NewStyle().Height(max(m.height-footHeight-2, 0)).MaxHeight(max(m.height-footHeight-2, 0)).Render(body)

	enter := "open"
	if t := m.current(); t != nil && m.editable(t) {
		enter = "edit"
	}
	text, keys := m.preview, m.keys("?", "help", "enter", enter, "n", "new", "s", "start", "a", "agent", "m", "merge", "d", "done", "del", "archive", "ctrl+k", "search", "p", "project", "q", "quit")
	if q := m.question; q != nil && q.title == "" {
		text, keys = q.text, m.questionKeys("any other key")
	}
	preview := lipgloss.NewStyle().Width(max(m.width-2, 1)).Render(strings.TrimSpace(clean(text)))
	lines := strings.Split(preview, "\n")
	if len(lines) > 3 {
		lines = append(lines[:2], strings.TrimRight(lines[2], " ")+" …")
	}
	for len(lines) < 3 {
		lines = append(lines, "")
	}
	message := s.muted.Render(m.message)
	if m.failed {
		message = s.notice.Render(m.message)
	}
	foot := []string{s.divider.Render(strings.Repeat("─", max(m.width, 1)))}
	for _, l := range lines {
		foot = append(foot, " "+l)
	}
	foot = append(foot, " "+message, keys)
	return m.fit(m.titleBar(s) + "\n\n" + body + "\n" + strings.Join(foot, "\n"))
}

// fit cuts long lines, so one can't wrap and push the board off the screen.
func (m *model) fit(view string) string {
	return fitView(view, m.width, m.height)
}

func fitView(view string, width, height int) string {
	lines := strings.Split(view, "\n")
	lines = lines[:min(len(lines), max(height, 1))]
	for i := range lines {
		lines[i] = ansi.Truncate(lines[i], width, "")
	}
	return strings.Join(lines, "\n")
}

func (m *model) keys(pairs ...string) string {
	s := m.styles()
	var b strings.Builder
	for i := 0; i < len(pairs); i += 2 {
		b.WriteString(" " + s.mark.Render(pairs[i]) + " " + s.muted.Render(pairs[i+1]) + " ")
	}
	return b.String()
}

func (m *model) columnView(c, width int) string {
	s := m.styles()
	column := m.columns[c]
	style := lipgloss.NewStyle().Foreground(s.status[c]).Bold(c == m.col)
	lines := []string{" " + style.Render(fmt.Sprintf("%s %d", column.title, len(column.tasks))), ""}
	start := m.scroll(c)
	end := min(start+m.rows(), len(column.tasks))
	if hidden := len(column.tasks) - end; hidden > 0 {
		lines[0] = ansi.Truncate(lines[0]+s.muted.Render(fmt.Sprintf("  %d more", hidden)), width, "")
	}
	for _, t := range column.tasks[start:end] {
		lines = append(lines, m.cardView(t, width))
	}
	// In a very narrow terminal let fit clip the header instead of wrapping
	// it and shifting the cards away from their mouse targets.
	return lipgloss.NewStyle().Width(max(width, minColumn)).Render(strings.Join(lines, "\n"))
}

func (m *model) cardView(t store.Task, width int) string {
	s := m.styles()
	bg := s.cardBackground
	// The bar sits in the gutter, against the card. Inside the card, its half-height
	// end would need three colors in one cell: bar, card and board.
	bar, barEnd := " ", " "
	if t.ID == m.selected {
		bg = s.selectedBackground
		bar, barEnd = "▐", "▝"
	}
	base := lipgloss.NewStyle().Background(bg)
	accent := lipgloss.NewStyle().Foreground(s.mark.GetForeground())
	edge := accent.Render(bar) + base.Render(" ")
	title := base.Foreground(s.cardText).Bold(true)
	meta := base.Foreground(s.cardMuted)

	// Leave a gutter and a cell of padding on each side. Reserve the right
	// field first so even a long project or agent can't push it off the card.
	inner := max(width-4, 0)
	row := func(left string, leftStyle lipgloss.Style, right string, rightStyle lipgloss.Style) string {
		if right != "" {
			right = " " + right
		}
		right = ansi.Truncate(right, inner, "…")
		room := inner - ansi.StringWidth(right)
		left = ansi.Truncate(left, room, "…")
		gap := strings.Repeat(" ", room-ansi.StringWidth(left))
		return edge + leftStyle.Render(left+gap) + rightStyle.Render(right+" ")
	}

	project := clean(t.Project)
	hint, short := m.hint(t)
	if ansi.StringWidth(project)+1+ansi.StringWidth(hint) > inner {
		hint = short
	}
	hintStyle := base.Foreground(s.cardText)
	if t.Status == store.NeedsYou {
		hintStyle = base.Foreground(s.status[2])
	}
	if t.Status == store.Draft && accessLabel(t.PermissionMode) != "" {
		hintStyle = base.Foreground(s.status[2]).Bold(true)
	}
	name := taskAgent(t)
	if name == "" {
		name = "Default"
	}
	// The latest run was in a terminal, not in the desktop app.
	if t.Run.External {
		name += " CLI"
	}
	for _, value := range []string{t.Model, t.Effort} {
		if t.Status == store.Draft && value != "" {
			name += " · " + clean(value)
		}
	}

	// A standard upper half block extends the card into the spacer row.
	// Leave it blank without color, where the blocks would look like text.
	padding := ""
	if lipgloss.ColorProfile().Name() != "Ascii" {
		padding = accent.Render(barEnd) + lipgloss.NewStyle().Foreground(bg).Render(strings.Repeat("▀", max(width-2, 0)))
	}
	updated := age(time.Since(time.UnixMilli(t.UpdatedAt)))
	return strings.Join([]string{
		row(clean(cardTitle(t)), title, "", base),
		row(project, meta, hint, hintStyle),
		row(name, meta.Bold(true), updated, meta),
		padding,
	}, "\n")
}

func (m *model) hint(t store.Task) (full, short string) {
	switch {
	case m.merging[t.ID]:
		return "merging", "merging"
	case t.Status == store.Queued:
		return "queued in the app", "queued"
	case t.Status == store.Draft && m.open[t.ID]:
		return "starting", "starting"
	case t.Status == store.Draft && t.WaitingFor != "":
		return "waiting for other tasks", "waiting"
	case t.Status == store.Draft && t.PermissionMode != "":
		if label := accessLabel(t.PermissionMode); label != "" {
			return label, label
		}
		return t.PermissionMode, t.PermissionMode
	case m.blocked(t):
		return "open to continue", "open"
	case t.Status == store.NeedsYou && t.Reason == store.Approval:
		return "wants permission", "permission"
	case t.Status == store.NeedsYou && t.Reason == store.SignIn:
		return "needs sign-in", "sign-in"
	}
	return "", ""
}

func accessLabel(mode string) string {
	switch mode {
	case "fullAccess":
		return "Full Access"
	case "openCodeNative":
		return "No sandbox"
	}
	return ""
}

func taskAgent(t store.Task) string {
	provider := t.Provider
	if t.Run.Provider != "" {
		provider = t.Run.Provider
	}
	if provider == "" {
		return ""
	}
	return clean(agent.Name(provider))
}

func age(d time.Duration) string {
	switch {
	case d < time.Minute:
		return "now"
	case d < time.Hour:
		return fmt.Sprintf("%dm", int(d.Minutes()))
	case d < 24*time.Hour:
		return fmt.Sprintf("%dh", int(d.Hours()))
	}
	return fmt.Sprintf("%dd", int(d.Hours()/24))
}

// clean removes control characters. Agent text could otherwise redraw the terminal.
func clean(s string) string {
	return strings.Map(func(r rune) rune {
		if r == '\n' {
			return ' '
		}
		if r < 32 || r >= 127 && r < 160 {
			return -1
		}
		return r
	}, ansi.Strip(s))
}

func (m *model) click(msg tea.MouseMsg) tea.Cmd {
	switch msg.Button {
	case tea.MouseButtonWheelUp:
		m.selectRow(m.row() - 1)
	case tea.MouseButtonWheelDown:
		m.selectRow(m.row() + 1)
	case tea.MouseButtonLeft:
		first, count := m.window()
		col := first + msg.X/max(m.width/count, 1)
		if col >= first+count || msg.Y < headHeight || msg.Y >= m.height-footHeight {
			return nil
		}
		y := msg.Y - headHeight
		if y/cardHeight >= m.rows() || y%cardHeight == cardHeight-1 {
			return nil // Padding or blank space.
		}
		row := m.scroll(col) + y/cardHeight
		if row >= len(m.columns[col].tasks) {
			return nil
		}
		// A second click on the selected card opens it.
		if id := m.columns[col].tasks[row].ID; id == m.selected {
			return m.enter(m.current())
		}
		m.col = col
		m.selectRow(row)
	}
	return nil
}

func cardTitle(t store.Task) string {
	if t.EpicID != "" {
		return "[Epic task] " + t.Title
	}
	return t.Title
}
