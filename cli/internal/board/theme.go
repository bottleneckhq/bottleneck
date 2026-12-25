package board

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

const themeKey = "cli.themes"

type palette struct {
	Name       string `json:"name"`
	Background string `json:"background"`
	Text       string `json:"text"`
	Muted      string `json:"muted"`
	Divider    string `json:"divider"`
	Accent     string `json:"accent"`
	Todo       string `json:"todo"`
	Working    string `json:"working"`
	NeedsYou   string `json:"needsYou"`
	Review     string `json:"review"`
	Done       string `json:"done"`
}

var hexColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

func (p palette) validate() error {
	if p.Name == "" || p.Name != strings.TrimSpace(p.Name) || p.Name != clean(p.Name) ||
		utf8.RuneCountInString(p.Name) > 48 {
		return errors.New("theme needs a name of 1–48 characters")
	}
	for _, color := range []string{p.Background, p.Text, p.Muted, p.Divider, p.Accent, p.Todo, p.Working, p.NeedsYou, p.Review, p.Done} {
		if !hexColor.MatchString(color) {
			return errors.New("theme colors must be six-digit hex values")
		}
	}
	for _, color := range []string{p.Text, p.Muted, p.Accent, p.Todo, p.Working, p.NeedsYou, p.Review, p.Done} {
		if strings.EqualFold(color, p.Background) {
			return errors.New("theme text and status colors must differ from its background")
		}
	}
	return nil
}

type themeLibrary struct {
	Active   int       `json:"active"`
	Previous *int      `json:"previous,omitempty"`
	Saved    []palette `json:"saved"`
}

func readThemes(db *store.Conn) (themeLibrary, error) {
	var library themeLibrary
	raw, err := db.Meta(themeKey)
	if err != nil || raw == "" {
		return library, err
	}
	if err := json.Unmarshal([]byte(raw), &library); err != nil {
		return themeLibrary{}, errors.New("saved theme settings are unreadable")
	}
	if library.Active < 0 || library.Active > len(library.Saved) ||
		library.Previous != nil && (*library.Previous < 0 || *library.Previous > len(library.Saved)) {
		return themeLibrary{}, errors.New("saved theme settings refer to a missing theme")
	}
	for _, theme := range library.Saved {
		if err := theme.validate(); err != nil {
			return themeLibrary{}, fmt.Errorf("invalid saved theme: %w", err)
		}
	}
	return library, nil
}

func (l themeLibrary) name(index int) string {
	if index == 0 {
		return "Bottleneck (default)"
	}
	name := l.Saved[index-1].Name
	version := 1
	for _, previous := range l.Saved[:index-1] {
		if strings.EqualFold(previous.Name, name) {
			version++
		}
	}
	if version > 1 {
		return fmt.Sprintf("%s (%d)", name, version)
	}
	return name
}

func (m *model) setThemes(library themeLibrary) {
	m.themes = library
	m.themeStyles = defaultStyles
	if library.Active > 0 {
		m.themeStyles = library.Saved[library.Active-1].styles()
	}
}

func (m *model) changeTheme(index int, generated *palette, undo bool) error {
	var library themeLibrary
	err := m.store.Tx(func(db *store.Conn) error {
		var err error
		if library, err = readThemes(db); err != nil {
			return err
		}
		if generated != nil {
			if err := generated.validate(); err != nil {
				return err
			}
			library.Saved = append(library.Saved, *generated)
			index = len(library.Saved)
		}
		if undo {
			if library.Previous == nil {
				return errors.New("there is no theme change to undo")
			}
			index = *library.Previous
		}
		if index < 0 || index > len(library.Saved) {
			return errors.New("that theme is no longer available")
		}
		if index == library.Active {
			return nil
		}
		previous := library.Active
		library.Active, library.Previous = index, &previous
		data, err := json.Marshal(library)
		if err != nil {
			return err
		}
		return db.SetMeta(themeKey, string(data))
	})
	if err == nil {
		m.setThemes(library)
	}
	return err
}

type boardStyles struct {
	text, bold, mark, muted, divider, notice lipgloss.Style
	cardBackground, selectedBackground       lipgloss.TerminalColor
	cardText, cardMuted                      lipgloss.TerminalColor
	status                                   [5]lipgloss.TerminalColor
	background                               string
}

var defaultStyles = func() boardStyles {
	accent := lipgloss.AdaptiveColor{Light: "#c83e08", Dark: "#ff5a1f"}
	muted := lipgloss.AdaptiveColor{Light: "#5c6673", Dark: "#8d98a7"}
	s := makeStyles(lipgloss.NoColor{}, accent, muted,
		lipgloss.AdaptiveColor{Light: "#c4cad2", Dark: "#363c45"},
		[5]lipgloss.TerminalColor{
			muted, accent,
			lipgloss.AdaptiveColor{Light: "#8a6100", Dark: "#f5c451"},
			lipgloss.AdaptiveColor{Light: "#6d3fc4", Dark: "#a77bf3"},
			lipgloss.AdaptiveColor{Light: "#1c7a3f", Dark: "#3fb96a"},
		})
	// Automatic color conversion maps both dark backgrounds to near-black.
	s.cardBackground = lipgloss.CompleteAdaptiveColor{
		Light: lipgloss.CompleteColor{TrueColor: "#e9edf3", ANSI256: "255", ANSI: "7"},
		Dark:  lipgloss.CompleteColor{TrueColor: "#282d36", ANSI256: "236", ANSI: "0"},
	}
	s.selectedBackground = lipgloss.CompleteAdaptiveColor{
		Light: lipgloss.CompleteColor{TrueColor: "#ffe3d6", ANSI256: "224", ANSI: "15"},
		Dark:  lipgloss.CompleteColor{TrueColor: "#472f29", ANSI256: "238", ANSI: "8"},
	}
	s.cardText = lipgloss.AdaptiveColor{Light: "#202733", Dark: "#f1f4f8"}
	s.cardMuted = lipgloss.AdaptiveColor{Light: "#505c6c", Dark: "#adb8c8"}
	return s
}()

func makeStyles(text, accent, muted, divider lipgloss.TerminalColor, status [5]lipgloss.TerminalColor) boardStyles {
	return boardStyles{
		text:    lipgloss.NewStyle().Foreground(text),
		bold:    lipgloss.NewStyle().Foreground(text).Bold(true),
		mark:    lipgloss.NewStyle().Foreground(accent).Bold(true),
		muted:   lipgloss.NewStyle().Foreground(muted),
		divider: lipgloss.NewStyle().Foreground(divider),
		notice:  lipgloss.NewStyle().Foreground(status[2]),
		status:  status,
	}
}

func (p palette) styles() boardStyles {
	s := makeStyles(lipgloss.Color(p.Text), lipgloss.Color(p.Accent), lipgloss.Color(p.Muted), lipgloss.Color(p.Divider),
		[5]lipgloss.TerminalColor{lipgloss.Color(p.Todo), lipgloss.Color(p.Working), lipgloss.Color(p.NeedsYou), lipgloss.Color(p.Review), lipgloss.Color(p.Done)})
	s.background = p.Background
	s.cardText, s.cardMuted = lipgloss.Color(p.Text), lipgloss.Color(p.Muted)
	s.cardBackground = tintBackground(p.Background, p.Text, 8)
	s.selectedBackground = tintBackground(p.Background, p.Accent, 20)
	return s
}

// tintBackground blends two validated hex colors a channel at a time.
func tintBackground(background, tint string, percent uint64) lipgloss.Color {
	base, _ := strconv.ParseUint(background[1:], 16, 24)
	target, _ := strconv.ParseUint(tint[1:], 16, 24)
	var color uint64
	for _, shift := range []uint{16, 8, 0} {
		from, to := (base>>shift)&0xff, (target>>shift)&0xff
		color |= ((from*(100-percent) + to*percent) / 100) << shift
	}
	return lipgloss.Color(fmt.Sprintf("#%06x", color))
}

func (m *model) styles() boardStyles {
	if m.themeStyles.status[0] == nil {
		return defaultStyles
	}
	return m.themeStyles
}

// fillBackground restores base colors after styled spans reset them and
// fills the region without changing the terminal's profile.
func fillBackground(view string, width, height int, style lipgloss.Style) string {
	prefix, _, _ := strings.Cut(style.Render(" "), " ")
	if prefix == "" {
		return view
	}
	lines := strings.Split(view, "\n")
	for len(lines) < height {
		lines = append(lines, "")
	}
	restore := strings.NewReplacer("\x1b[0m", "\x1b[0m"+prefix, ansi.ResetStyle, ansi.ResetStyle+prefix)
	for i, line := range lines {
		padding := strings.Repeat(" ", max(width-ansi.StringWidth(line), 0))
		lines[i] = prefix + restore.Replace(line+padding) + ansi.ResetStyle
	}
	return strings.Join(lines, "\n")
}
