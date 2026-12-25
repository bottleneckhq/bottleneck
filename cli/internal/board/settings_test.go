package board

import (
	"path/filepath"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

func TestThemeSettingsPersistAndUndo(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "bottleneck.db")
	s, err := store.OpenPath(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	m := &model{store: s, columns: arrange(nil, ""), width: 90, height: 24}
	if view := ansi.Strip(m.View()); !strings.Contains(view, "? help") || strings.Contains(view, "Theme") {
		t.Fatalf("unexpected board footer:\n%s", view)
	}
	m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("?")})
	if view := ansi.Strip(m.View()); !strings.Contains(view, "Shortcuts") || !strings.Contains(view, "Theme") {
		t.Fatalf("help is missing theme settings or shortcuts:\n%s", view)
	}
	m.Update(tea.KeyMsg{Type: tea.KeyEnter})

	proposal, err := decodeTheme([]byte(`{"name":"Solarized Dark","background":"#002b36","text":"#93a1a1","muted":"#839496","divider":"#586e75","accent":"#2aa198","todo":"#839496","working":"#268bd2","needsYou":"#b58900","review":"#6c71c4","done":"#859900"}`))
	if err != nil {
		t.Fatal(err)
	}
	invalid := proposal
	invalid.Text = "#002b36"
	if err := m.changeTheme(0, &invalid, false); err == nil {
		t.Fatal("accepted unreadable text color")
	}
	request := &themeRequest{cancel: func() {}}
	m.settings.request = request
	m.Update(themeResult{request: &themeRequest{cancel: func() {}}, palette: proposal})
	if m.themes.Active != 0 || m.settings.request != request {
		t.Fatal("a stale result displaced the current theme or request")
	}
	m.Update(themeResult{request: request, palette: proposal})
	if m.settings != nil || m.styles().background != proposal.Background {
		t.Fatal("the generated theme did not apply to the running board")
	}

	defer lipgloss.SetColorProfile(lipgloss.ColorProfile())
	lipgloss.SetColorProfile(0) // TrueColor
	task := store.Task{ID: "task", Title: "Fix search", Project: "Bottleneck", Status: store.Draft}
	cardTint, _, _ := strings.Cut(lipgloss.NewStyle().Background(lipgloss.Color("#0b343e")).Render(" "), " ")
	if view := m.cardView(task, minColumn); !strings.Contains(view, cardTint) {
		t.Fatal("the card did not use the generated theme's background")
	}
	m.selected = task.ID
	selectionTint, _, _ := strings.Cut(lipgloss.NewStyle().Background(lipgloss.Color("#084249")).Render(" "), " ")
	if view := m.cardView(task, minColumn); !strings.Contains(view, selectionTint) || !strings.Contains(view, "▐") {
		t.Fatalf("the selected card did not use the generated theme's accent: %q", view)
	}

	reopened, err := store.OpenPath(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	saved, err := readThemes(&reopened.Conn)
	if err != nil || saved.Active != 1 || len(saved.Saved) != 1 || saved.Saved[0] != proposal {
		t.Fatalf("unexpected saved themes: %+v, error: %v", saved, err)
	}

	m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("?")})
	m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("u")})
	saved, err = readThemes(&reopened.Conn)
	if err != nil || saved.Active != 0 || len(saved.Saved) != 1 || m.styles().background != "" {
		t.Fatalf("undo didn't restore the default and retain the generated theme: %+v, error: %v", saved, err)
	}
	m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("?")})
	m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m.Update(tea.KeyMsg{Type: tea.KeyDown})
	m.Update(tea.KeyMsg{Type: tea.KeyDown})
	m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	if m.settings != nil || m.themes.Active != 1 || m.styles().background != proposal.Background {
		t.Fatal("the saved theme couldn't be reapplied from the picker")
	}

}

func TestSettingsOverlayCentersOverBoard(t *testing.T) {
	m := &model{columns: arrange(nil, ""), width: 90, height: 24}
	board := strings.Split(ansi.Strip(m.View()), "\n")
	m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("?")})

	for _, size := range [][2]int{{90, 24}, {38, 14}} {
		m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
		lines := strings.Split(ansi.Strip(m.View()), "\n")
		first, last := -1, -1
		for i, line := range lines {
			if x := strings.Index(line, "╭"); x >= 0 {
				first = i
				left := ansi.StringWidth(line[:x])
				right := ansi.StringWidth(line[strings.Index(line, "╮")+len("╮"):])
				if right-left < 0 || right-left > 1 {
					t.Fatalf("modal isn't horizontally centered: %q", line)
				}
			}
			if strings.Contains(line, "╰") {
				last = i
			}
		}
		if first < 1 || last < first || m.height-1-last-first < 0 || m.height-1-last-first > 1 {
			t.Fatalf("modal isn't vertically centered in %v: top=%d bottom=%d", size, first, last)
		}
		if !strings.Contains(lines[0], "bottleneck") || !strings.Contains(lines[len(lines)-1], "? help") {
			t.Fatal("the modal covered the board header or footer")
		}
	}
	m.Update(tea.WindowSizeMsg{Width: 90, Height: 24})
	m.Update(tea.KeyMsg{Type: tea.KeyEsc})
	if restored := ansi.Strip(m.View()); restored != strings.Join(board, "\n") {
		t.Fatal("closing Help didn't restore the board")
	}
}

func TestOverlayClipsWideCharactersAtBothEdges(t *testing.T) {
	const board = "\x1b[31mabc界de界fgh\x1b[0m"
	view := overlay(board, "MOD ", 12, 1)
	if got := ansi.Strip(view); got != "abc MOD  fgh" {
		t.Fatalf("overlay shifted the board: %q", got)
	}
	if !strings.Contains(view, "\x1b[31mfgh") {
		t.Fatalf("overlay lost the uncovered board's style: %q", view)
	}
}
