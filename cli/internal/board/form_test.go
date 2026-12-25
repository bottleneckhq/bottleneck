package board

import (
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

// sequence stands in for Bubble Tea's unexported message for unknown input.
type sequence []byte

func press(m *model, keys ...string) {
	for _, k := range keys {
		switch k {
		case "enter":
			m.Update(tea.KeyMsg{Type: tea.KeyEnter})
		case "esc":
			m.Update(tea.KeyMsg{Type: tea.KeyEsc})
		case "ctrl+k":
			m.Update(tea.KeyMsg{Type: tea.KeyCtrlK})
		case "down":
			m.Update(tea.KeyMsg{Type: tea.KeyDown})
		default:
			if strings.HasPrefix(k, "\x1b") {
				m.Update(sequence(k))
				continue
			}
			for _, r := range k {
				m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{r}})
			}
		}
	}
}

func composer(t *testing.T) *model {
	t.Helper()
	// Keep the computer's own agent settings out of the tests.
	t.Setenv("HOME", t.TempDir())
	for _, name := range []string{"CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTHROPIC_MODEL", "CLAUDE_CODE_EFFORT_LEVEL"} {
		t.Setenv(name, "")
	}
	s, err := store.OpenPath(filepath.Join(t.TempDir(), "bottleneck.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	home, err := s.CreateProject("app", "/app")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateProject("Marketing site", "/site"); err != nil {
		t.Fatal(err)
	}
	m := &model{store: s, home: home.ID, merging: map[string]bool{}, width: 80, height: 24}
	if err := m.load(); err != nil {
		t.Fatal(err)
	}
	press(m, "n")
	m.agents.providers = []string{"claude", "codex"}
	m.agents.hidden = map[string][]string{"claude": {"old"}}
	m.agents.models = map[string][]agent.Model{
		"claude": {{ID: "opus-id", Label: "Opus 5", Default: true, Efforts: []string{"low", "xhigh", "high"}}, {ID: "old", Label: "Opus 4"}},
		"codex":  {{ID: "gpt", Label: "GPT", Default: true, Efforts: []string{"low"}}},
	}
	return m
}

func TestComposerShortcutsAndSubmit(t *testing.T) {
	m := composer(t)
	press(m, "Fix #opus")
	if o := m.form.options(&m.agents); len(o) != 1 || o[0].value != "opus-id" {
		t.Fatalf("hidden or missing model: %+v", o)
	}
	press(m, "enter", "#high")
	if o := m.form.options(&m.agents); len(o) != 2 || o[0].value != "high" {
		t.Fatalf("the exact match isn't first: %+v", o)
	}
	press(m, "enter", "@marketing s", "enter", "it", "enter", "now")
	if view := ansi.Strip(m.View()); !strings.Contains(view, "Marketing site · Claude · Opus 5 · high") || !strings.Contains(view, "TO DO") {
		t.Fatalf("the settings or the board aren't visible:\n%s", view)
	}
	if m.form == nil {
		t.Fatal("enter alone submitted the task")
	}
	press(m, "\x1b[115;5u") // ctrl+s
	tasks, err := m.store.Tasks(0)
	if err != nil || len(tasks) != 1 || m.form != nil {
		t.Fatalf("not saved: %+v, %v", tasks, err)
	}
	if got := tasks[0]; got.Body != "Fix it\nnow" || got.Project != "Marketing site" || got.Provider != "claude" || got.Model != "opus-id" || got.Effort != "high" {
		t.Errorf("saved %+v", got)
	}
	// Another agent can't use them.
	if err := m.store.Assign(&tasks[0], "codex"); err != nil {
		t.Fatal(err)
	}
	if got, err := m.store.Task(tasks[0].ID); err != nil || got.Provider != "codex" || got.Model != "" || got.Effort != "" {
		t.Errorf("after switching agents: %+v, %v", got, err)
	}
}

func TestComposerSwitchingAgentDropsItsModel(t *testing.T) {
	m := composer(t)
	press(m, "#opus", "enter", "#high", "enter", "#gpt", "enter")
	if f := m.form; f.provider != "codex" || f.model != "gpt" || f.effort != "" {
		t.Errorf("got %s %s %s", f.provider, f.model, f.effort)
	}
}

func TestComposerEscape(t *testing.T) {
	m := composer(t)
	press(m, "Ask @", "\x1b[27u")
	if m.form == nil || m.form.query != nil {
		t.Fatal("the first escape should only dismiss suggestions")
	}
	press(m, "\x1b[27u")
	if m.form != nil {
		t.Error("the second escape should cancel")
	}
}

func TestDecodeKey(t *testing.T) {
	for in, want := range map[string]string{
		"\x1b[99;5u": "ctrl+c", "\x1b[99;69u": "ctrl+c", // With caps lock.
		"\x1b[115;9u": "ctrl+s", "\x1b[13;2u": "enter", "\x1b[13;3u": "alt+enter", "\x1b[27u": "esc",
		"\x1b[9;2u": "shift+tab", "\x1b[127;3u": "alt+backspace", "\x1b[98;3u": "alt+b", "\x1b[1;129A": "up",
	} {
		if k, ok := decodeKey(sequence(in)).(tea.KeyMsg); !ok || k.String() != want {
			t.Errorf("%q = %v, want %s", in, k, want)
		}
	}
	for _, in := range []string{"\x1b[13;9u", "\x1b[13;5u", "\x1b[13;73u", "\x1b[57414;5u"} {
		want := ctrlEnter
		if strings.HasPrefix(in, "\x1b[13;9") || strings.HasPrefix(in, "\x1b[13;7") {
			want = cmdEnter
		}
		if got := decodeKey(sequence(in)); got != want {
			t.Errorf("%q = %v, want %s", in, got, want)
		}
	}
	if k, ok := decodeKey(sequence("\x1b[99;9u")).(tea.KeyMsg); ok {
		t.Errorf("cmd+c became %s", k)
	}
}

func TestComposerShowsAStartKeyThatWorks(t *testing.T) {
	m := composer(t)
	shows := func(want string) {
		t.Helper()
		if view := ansi.Strip(m.View()); !strings.Contains(view, " "+want+" start") {
			t.Errorf("%s isn't shown:\n%s", want, view)
		}
	}
	shows("ctrl+r")
	press(m, "\x1b[?1u") // A terminal's claim isn't enough.
	shows("ctrl+r")
	press(m, "\x1b[13;5u")
	shows("ctrl+enter")
	m = reopen(t, m)
	shows("ctrl+enter")
	m.Update(tea.KeyMsg{Type: tea.KeyCtrlR})
	shows("ctrl+r")
}

func TestComposerPermissionMode(t *testing.T) {
	m := composer(t)
	m.agents.hiddenModes = map[string][]string{"claude": {"auto"}}
	next := func(want string) {
		t.Helper()
		m.Update(tea.KeyMsg{Type: tea.KeyShiftTab})
		if view := ansi.Strip(m.View()); !strings.Contains(view, "· "+want+" ") {
			t.Errorf("%s isn't shown:\n%s", want, view)
		}
	}
	next("Accept edits")
	next("Plan mode")
	next("Default permissions")
	next("Accept edits")
	next("Plan mode")
	press(m, "#codex", "enter")
	next("Approve for me")
	press(m, "#claude", "enter", "Fix it", "\x1b[115;5u")
	tasks, err := m.store.Tasks(0)
	if err != nil || len(tasks) != 1 {
		t.Fatalf("%+v, %v", tasks, err)
	}
	if mode, err := m.store.Mode(&tasks[0], "claude"); mode != "plan" || err != nil {
		t.Errorf("saved %q, %v", mode, err)
	}
	if mode, _ := m.store.Mode(&tasks[0], "codex"); mode != "" {
		t.Errorf("Claude's mode used for Codex: %q", mode)
	}
	if mode := reopen(t, m).agents.mode("claude"); mode.ID != "plan" {
		t.Errorf("the next task starts in %q", mode.ID)
	}
}

func TestComposerPermissionModeAcrossBoards(t *testing.T) {
	claude := composer(t)
	path, err := claude.store.Path()
	if err != nil {
		t.Fatal(err)
	}
	s, err := store.OpenPath(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	codex := reopen(t, &model{store: s, home: claude.home})
	codex.agents.providers = []string{"codex"}
	press(codex, "#codex", "enter")
	shiftTab := tea.KeyMsg{Type: tea.KeyShiftTab}
	claude.Update(shiftTab)
	codex.Update(shiftTab)

	m := reopen(t, claude)
	if mode := m.agents.mode("claude").ID; mode != "acceptEdits" {
		t.Errorf("Claude mode after picking a Codex mode: %q", mode)
	}
	if view := ansi.Strip(m.View()); !strings.Contains(view, "· Approve for me ") {
		t.Errorf("Codex mode after reopening:\n%s", view)
	}
	m.Update(shiftTab)
	if view := ansi.Strip(reopen(t, m).View()); !strings.Contains(view, "· Default permissions ") {
		t.Errorf("explicit default after reopening:\n%s", view)
	}
}

func TestComposerFitsAnyWindow(t *testing.T) {
	m := composer(t)
	press(m, strings.Repeat("日本語 words ", 40), "enter", "#")
	for _, size := range [][2]int{{200, 60}, {80, 24}, {30, 12}, {10, 5}, {3, 2}} {
		m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
		lines := strings.Split(m.View(), "\n")
		if len(lines) > size[1] {
			t.Errorf("%v: %d lines", size, len(lines))
		}
		for _, l := range lines {
			if ansi.StringWidth(l) > size[0] {
				t.Errorf("%v: line is %d wide", size, ansi.StringWidth(l))
			}
		}
	}
}

func TestEnterEditsATaskThatHasNotStarted(t *testing.T) {
	m := composer(t)
	press(m, "Fix it", "\x1b[115;5u")
	saved := func() store.Task {
		t.Helper()
		tasks, err := m.store.Tasks(0)
		if err != nil || len(tasks) != 1 {
			t.Fatalf("%+v, %v", tasks, err)
		}
		return tasks[0]
	}
	events := func() (n int) {
		t.Helper()
		path, err := m.store.Path()
		if err != nil {
			t.Fatal(err)
		}
		db, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		if err := db.QueryRow("SELECT COUNT(*) FROM events WHERE kind = 'task.updated'").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	before := saved()

	press(m, "enter")
	if m.form == nil || m.form.input.Value() != "Fix it" {
		t.Fatal("enter didn't reopen the prompt")
	}
	press(m, "esc")
	if got := saved(); got != before || events() != 0 {
		t.Errorf("looking changed the task: %+v", got)
	}

	press(m, "enter", " now", "enter", "please @marketing", "enter", "#codex", "enter")
	m.Update(tick{})
	if got := saved(); got.Title != "Fix it now" || got.Body != "Fix it now\nplease" || events() != 0 {
		t.Errorf("not kept while editing: %+v", got)
	}
	m.Update(tea.KeyMsg{Type: tea.KeyShiftTab})
	press(m, "esc")
	got := saved()
	if got.ID != before.ID || got.Project != "Marketing site" || got.Provider != "codex" || got.Status != store.Draft || events() != 1 {
		t.Errorf("saved %+v, %d events", got, events())
	}
	if mode, err := m.store.Mode(&got, "codex"); mode == "" || err != nil {
		t.Errorf("mode %q, %v", mode, err)
	}

	// The new task composer keeps its own prompt and agent, and remembers
	// the permission mode explicitly chosen while editing.
	m = reopen(t, m)
	if got := m.form.input.Value() + "|" + settings(m.form) + "|" + m.agents.mode("codex").ID; got != "|app claude  |auto_review" {
		t.Errorf("new task composer: %q", got)
	}
}

func TestEditKeepsASeparateTitle(t *testing.T) {
	m := composer(t)
	press(m, "esc")
	task, err := m.store.CreateTask(m.home, "Login bug", "Users can't sign in", "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	m.selected = task.ID
	if err := m.load(); err != nil {
		t.Fatal(err)
	}
	press(m, "enter", " today", "\x1b[115;5u")
	got, err := m.store.Task(task.ID)
	if err != nil || got.Title != "Login bug" || got.Body != "Users can't sign in today" || got.Provider != "" {
		t.Errorf("%+v, %v", got, err)
	}
}

func TestEditLeavesAStartedTaskAlone(t *testing.T) {
	m := composer(t)
	press(m, "Fix it", "\x1b[115;5u", "enter", " now")
	task, err := m.store.Task(m.selected)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.store.SetStatus(task, store.Queued, ""); err != nil {
		t.Fatal(err)
	}
	press(m, "\x1b[115;5u")
	got, err := m.store.Task(task.ID)
	if err != nil || got.Title != "Fix it" || m.form == nil || !m.failed {
		t.Errorf("%+v, %v, %q", got, err, m.message)
	}
}
