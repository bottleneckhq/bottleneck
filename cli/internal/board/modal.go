package board

import (
	"strings"

	"github.com/charmbracelet/bubbles/textinput"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
)

// modalSize returns the available content area inside the modal. Very
// small terminals use the full window to leave space for the controls.
func (m *model) modalSize() (width, height int, framed bool) {
	if m.width < 28 || m.height < 12 {
		return m.width, m.height, false
	}
	return min(54, m.width-6), min(20, m.height-4), true
}

// modalInput makes a one-line input that fits the modal.
func (m *model) modalInput(placeholder string) textinput.Model {
	input := textinput.New()
	input.Prompt = ""
	input.Placeholder = placeholder
	if s := m.styles(); s.background != "" {
		input.TextStyle, input.PlaceholderStyle = s.text, s.muted
	}
	m.resizeInput(&input)
	return input
}

func (m *model) resizeInput(input *textinput.Model) {
	width, _, _ := m.modalSize()
	input.Width = max(1, width-3)
	input.SetCursor(input.Position())
}

func (m *model) questionKeys(cancel string) string {
	var pairs []string
	for _, a := range m.question.answers {
		pairs = append(pairs, a.key, a.label)
	}
	return m.keys(append(pairs, cancel, "cancel")...)
}

func (m *model) questionView(s boardStyles, width, height int) string {
	title := " " + s.notice.Render(ansi.Truncate(m.question.title, max(1, width-1), "…"))
	body := lipgloss.NewStyle().Width(max(1, width)).Render(m.question.text)
	lines := strings.Split(body, "\n")
	lines = lines[:min(len(lines), max(0, height-2))]
	rows := append([]string{title}, lines...)
	rows = append(rows, m.questionKeys("esc"))
	return fitView(strings.Join(rows, "\n"), width, height)
}

// modalOverlay draws a modal's content over the board.
func (m *model) modalOverlay(board string, s boardStyles, view func(boardStyles, int, int) string) string {
	width, height, framed := m.modalSize()
	content := view(s, width, height)
	if !framed {
		if s.background != "" {
			return fillBackground(content, width, height, s.text.Background(lipgloss.Color(s.background)))
		}
		return content
	}
	frame := lipgloss.NewStyle().Width(width).
		Border(lipgloss.RoundedBorder()).
		BorderForeground(s.mark.GetForeground()).
		Render(content)
	panel := fillBackground(frame, width+2, lipgloss.Height(frame),
		lipgloss.NewStyle().Foreground(s.cardText).Background(s.cardBackground))
	return overlay(board, panel, m.width, m.height)
}

func overlay(board, panel string, width, height int) string {
	rows, popup := strings.Split(board, "\n"), strings.Split(panel, "\n")
	x, y := (width-lipgloss.Width(panel))/2, (height-len(popup))/2
	for len(rows) < y+len(popup) {
		rows = append(rows, "")
	}
	for i, line := range popup {
		row := rows[y+i]
		row += strings.Repeat(" ", max(0, width-ansi.StringWidth(row)))
		left := ansi.Truncate(row, x, "")
		end := x + ansi.StringWidth(line)
		right := ansi.TruncateLeft(row, end, "")
		if ansi.StringWidth(right) > width-end {
			// Drop a wide glyph straddling the right edge.
			_, cells := ansi.FirstGraphemeCluster(ansi.Strip(right), ansi.GraphemeWidth)
			right = ansi.TruncateLeft(right, cells, "")
		}
		leftGap := strings.Repeat(" ", x-ansi.StringWidth(left))
		rightGap := strings.Repeat(" ", max(0, width-end-ansi.StringWidth(right)))
		rows[y+i] = left + ansi.ResetStyle + leftGap + line + ansi.ResetStyle + rightGap + right
	}
	return strings.Join(rows, "\n")
}
