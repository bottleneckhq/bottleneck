package board

import (
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"strings"

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
)

type settingsPage int

const (
	helpPage settingsPage = iota
	themesPage
	describeThemePage
	usagePage
)

type settingsModal struct {
	page      settingsPage
	row       int
	offset    int // How far Help or Usage is scrolled.
	tokens    int // The chosen tokenRanges entry.
	input     textinput.Model
	providers []string
	provider  int
	request   *themeRequest
	message   string
}

type themeRequest struct{ cancel context.CancelFunc }

type themeResult struct {
	request *themeRequest
	palette palette
	err     error
}

const themeSchema = `{
  "type": "object",
  "properties": {
    "name": {"type": "string"},
    "background": {"type": "string"},
    "text": {"type": "string"},
    "muted": {"type": "string"},
    "divider": {"type": "string"},
    "accent": {"type": "string"},
    "todo": {"type": "string"},
    "working": {"type": "string"},
    "needsYou": {"type": "string"},
    "review": {"type": "string"},
    "done": {"type": "string"}
  },
  "required": ["name","background","text","muted","divider","accent","todo","working","needsYou","review","done"],
  "additionalProperties": false
}`

func (m *model) closeSettings() {
	if m.settings != nil && m.settings.request != nil {
		m.settings.request.cancel()
	}
	m.settings = nil
}

func (m *model) settingsKey(key tea.KeyMsg) tea.Cmd {
	f := m.settings
	if key.String() == "esc" {
		f.message = ""
		switch f.page {
		case describeThemePage:
			if f.request != nil {
				f.request.cancel()
				f.request = nil
			}
			f.page = themesPage
		case themesPage:
			f.page, f.row = helpPage, 0
		case usagePage:
			f.page, f.row, f.offset = helpPage, 1, 0
		case helpPage:
			m.closeSettings()
		}
		return nil
	}
	switch f.page {
	case helpPage:
		switch key.String() {
		case "?":
			m.closeSettings()
		case "up", "k":
			if f.offset > 0 {
				f.offset--
			} else {
				f.row = 0
			}
		case "down", "j":
			if f.row == 0 {
				f.row = 1
				break
			}
			_, height, _ := m.modalSize()
			room, _ := helpRows(height, f.message)
			f.offset = min(max(0, len(shortcutHelp)-room), f.offset+1)
		case "enter":
			if f.row == 1 {
				return m.openUsage()
			}
			library, err := readThemes(&m.store.Conn)
			if err != nil {
				f.message = err.Error()
				return nil
			}
			m.setThemes(library)
			f.page, f.row, f.offset = themesPage, 0, 0
		}
	case usagePage:
		m.usageKey(key.String())
	case themesPage:
		switch key.String() {
		case "up", "k":
			f.row = max(0, f.row-1)
		case "down", "j":
			f.row = min(len(m.themes.Saved)+1, f.row+1)
		case "enter":
			if f.row == 0 {
				return m.openThemePrompt()
			}
			m.applyTheme(f.row-1, nil, false)
		case "u":
			if m.themes.Previous != nil {
				m.applyTheme(0, nil, true)
			}
		}
	case describeThemePage:
		if f.request != nil {
			return nil
		}
		switch key.String() {
		case "tab", "shift+tab":
			if len(f.providers) > 1 {
				f.provider = (f.provider + 1) % len(f.providers)
			}
			return nil
		case "enter":
			prompt := strings.TrimSpace(f.input.Value())
			if prompt != "" && len(f.providers) > 0 {
				return m.generateTheme(prompt)
			}
			return nil
		default:
			var cmd tea.Cmd
			f.input, cmd = f.input.Update(key)
			return cmd
		}
	}
	return nil
}

func (m *model) openThemePrompt() tea.Cmd {
	f := m.settings
	f.page, f.message = describeThemePage, ""
	f.providers, f.provider = nil, 0
	for _, provider := range agent.Providers {
		if _, err := exec.LookPath(provider); err == nil {
			f.providers = append(f.providers, provider)
		}
	}
	if len(f.providers) == 0 {
		f.message = "Install Claude Code or Codex to generate a theme."
		return nil
	}
	f.input = m.modalInput("Make this Solarized Dark")
	f.input.CharLimit = 600
	return f.input.Focus()
}

func (m *model) generateTheme(description string) tea.Cmd {
	f := m.settings
	ctx, cancel := context.WithCancel(context.Background())
	request := &themeRequest{cancel: cancel}
	f.request, f.message = request, ""
	provider := f.providers[f.provider]
	current := m.themes.name(0)
	if m.themes.Active > 0 {
		data, _ := json.Marshal(m.themes.Saved[m.themes.Active-1])
		current = string(data)
	}
	prompt := "Design a color theme for the Bottleneck terminal task board. Return only the requested JSON object. " +
		"Use only #RRGGBB values, maintain readable contrast against the background, and keep the name under 49 characters. " +
		"Accent marks the selection and keyboard shortcuts. Status colors appear as small text. Preserve unrelated colors when refining a supplied palette.\n" +
		"Current theme: " + current + "\nUser request: " + description
	return func() tea.Msg {
		output, err := agent.GenerateTheme(ctx, provider, prompt, themeSchema)
		result := themeResult{request: request, err: err}
		if err == nil {
			result.palette, result.err = decodeTheme(output)
		}
		return result
	}
}

func decodeTheme(data []byte) (palette, error) {
	var theme palette
	if err := json.Unmarshal(data, &theme); err != nil {
		return theme, errors.New("the agent didn't return a theme")
	}
	return theme, theme.validate()
}

func (m *model) applyTheme(index int, generated *palette, undo bool) {
	if err := m.changeTheme(index, generated, undo); err != nil {
		m.settings.message = err.Error()
		return
	}
	m.closeSettings()
	m.say("Theme applied: %s", m.themes.name(m.themes.Active))
}

func (m *model) afterTheme(result themeResult) {
	f := m.settings
	if f == nil || f.request != result.request {
		return
	}
	f.request.cancel()
	f.request = nil
	if result.err != nil {
		f.message = result.err.Error()
		return
	}
	m.applyTheme(0, &result.palette, false)
}

var shortcutHelp = [][2]string{
	{"↑ ↓ ← → / h j k l", "Move between cards"},
	{"ctrl+d / ctrl+u", "Page down / up in the selected column"},
	{"enter", "Edit To do task, or open agent"}, {"ctrl+]", "Back from agent"},
	{"n / i", "New task"}, {"ctrl+r", "Start from composer"}, {"ctrl+s", "Save draft in composer"},
	{"@", "Pick a project in composer"}, {"#", "Pick an agent, model, or effort in composer"},
	{"shift+tab", "Switch permission mode in composer"},
	{"s", "Start in background"}, {"a", "Switch agent"},
	{"m", "Merge worktree"}, {"d", "Mark done"},
	{"delete / backspace", "Archive selected task after confirmation"},
	{"ctrl+k", "Search tasks"}, {"p", "Filter by project"}, {"q", "Quit the board"},
}

// helpRows returns how many shortcuts fit, and whether there's also room for a
// blank line above them.
func helpRows(height int, message string) (rows int, gap bool) {
	if message != "" {
		height--
	}
	if height > 8 {
		return height - 8, true
	}
	return max(1, height-7), false
}

func (m *model) settingsView(s boardStyles, width, height int) string {
	f := m.settings
	var title, footer string
	var lines []string
	if f.message != "" {
		lines = append(lines, " "+s.notice.Render(clean(f.message)))
	}
	switch f.page {
	case helpPage:
		title = "Help"
		lines = append(lines, " "+s.bold.Render("Settings"))
		for i, name := range []string{"Theme", "Usage"} {
			if f.row == i {
				lines = append(lines, " "+s.mark.Render("▌ "+name))
			} else {
				lines = append(lines, "   "+name)
			}
		}
		room, gap := helpRows(height, f.message)
		if gap {
			lines = append(lines, "")
		}
		lines = append(lines, " "+s.bold.Render("Shortcuts"))
		first := min(f.offset, max(0, len(shortcutHelp)-room))
		for _, row := range shortcutHelp[first:min(first+room, len(shortcutHelp))] {
			lines = append(lines, " "+s.mark.Render(row[0])+"  "+row[1])
		}
		footer = m.keys("↑ ↓", "move", "enter", "open", "esc", "close")
	case themesPage:
		title = "Settings / Theme"
		options := []string{"Describe a theme…"}
		for i := 0; i <= len(m.themes.Saved); i++ {
			name := m.themes.name(i)
			if i == m.themes.Active {
				name += " (active)"
			}
			options = append(options, name)
		}
		room := max(1, height-3-len(lines))
		first := max(0, f.row-room+1)
		for i := first; i < min(first+room, len(options)); i++ {
			if f.row == i {
				lines = append(lines, " "+s.mark.Render("▌ "+options[i]))
			} else {
				lines = append(lines, "   "+options[i])
			}
		}
		footer = m.keys("↑ ↓", "choose", "enter", "apply")
		if m.themes.Previous != nil {
			footer += m.keys("u", "undo")
		}
		footer += m.keys("esc", "back")
	case usagePage:
		title = "Settings / Usage"
		body := m.usageLines(s, width)
		lines = body[min(f.offset, max(0, len(body)-usageRows(height))):]
		footer = m.keys("← →", "range", "↑ ↓", "scroll", "esc", "back")
	case describeThemePage:
		title = "Settings / Theme / Describe a theme"
		if len(f.providers) > 0 {
			lines = append(lines, " "+s.muted.Render("Using "+agent.Name(f.providers[f.provider])))
			lines = append(lines, " "+f.input.View())
		}
		footer = m.keys("esc", "back")
		if f.request != nil {
			lines = append(lines, " "+s.muted.Render("Generating theme…"))
			footer = m.keys("esc", "cancel")
		} else if len(f.providers) > 0 {
			footer = m.keys("enter", "generate", "esc", "back")
			if len(f.providers) > 1 {
				footer += m.keys("tab", "switch agent")
			}
		}
	}
	heading := " " + s.mark.Render(")(") + " " + s.bold.Render(title)
	if height < 3 {
		return fitView(heading+"\n"+footer, width, height)
	}
	// Preserve the menu controls even when the terminal truncates the body.
	rows := []string{heading, ""}
	rows = append(rows, lines[:min(len(lines), height-3)]...)
	rows = append(rows, footer)
	return fitView(strings.Join(rows, "\n"), width, height)
}
