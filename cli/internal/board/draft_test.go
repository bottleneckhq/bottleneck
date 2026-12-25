package board

import (
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
)

// reopen starts a new board on the same database and opens the composer.
func reopen(t *testing.T, old *model) *model {
	t.Helper()
	m := &model{store: old.store, home: old.home, merging: map[string]bool{}, width: 80, height: 24}
	if err := m.load(); err != nil {
		t.Fatal(err)
	}
	press(m, "n")
	return m
}

func settings(f *form) string {
	return strings.Join([]string{f.projects[f.project].Name, f.provider, f.model, f.effort}, " ")
}

func TestComposerKeepsUnsentDraft(t *testing.T) {
	m := composer(t)
	press(m, "Fix it", "enter", "now #opus", "enter", "#high", "enter", "@marketing", "enter", "esc")
	m = reopen(t, m)
	if got := m.form.input.Value(); got != "Fix it\nnow " {
		t.Errorf("text %q", got)
	}
	if got := settings(m.form); got != "Marketing site claude opus-id high" {
		t.Errorf("settings %q", got)
	}

	// Submitting forgets it.
	press(m, "\x1b[115;5u")
	m = reopen(t, m)
	if got := m.form.input.Value() + "|" + settings(m.form); got != "|app claude opus-id high" {
		t.Errorf("after submit %q", got)
	}
}

func TestComposerRemembersModelAndEffort(t *testing.T) {
	m := composer(t)
	press(m, "#codex", "enter", "#gpt", "enter", "#low", "enter", "esc")
	for range 2 {
		m = reopen(t, m)
		if got := settings(m.form); got != "app codex gpt low" {
			t.Fatalf("settings %q", got)
		}
		press(m, "Do it", "\x1b[115;5u")
	}
}

func TestComposerRemembersEffortForEachModel(t *testing.T) {
	m := composer(t)
	models := m.agents.models
	models["claude"] = append(models["claude"], agent.Model{ID: "sol-id", Label: "Sol", Efforts: []string{"low", "high"}})
	// The previous format only saved one model and effort.
	if err := m.store.SetMeta(choiceKey, `{"provider":"claude","model":"opus-id","effort":"high"}`); err != nil {
		t.Fatal(err)
	}
	m = reopen(t, m)
	m.agents.providers, m.agents.models = []string{"claude"}, models
	shows := func(want string) {
		t.Helper()
		if view := ansi.Strip(m.View()); !strings.Contains(view, want) {
			t.Errorf("want %q:\n%s", want, view)
		}
	}

	press(m, "#sol", "enter")
	shows("Sol · default effort")
	press(m, "#low", "enter", "#opus", "enter")
	shows("Opus 5 · high")
	press(m, "#sol", "enter")
	shows("Sol · low")

	m = reopen(t, m)
	m.agents.providers, m.agents.models = []string{"claude"}, models
	shows("Sol · low")
	press(m, "#opus", "enter")
	shows("Opus 5 · high")
	press(m, "Fix it", "\x1b[115;5u")
	tasks, err := m.store.Tasks(0)
	if err != nil || len(tasks) != 1 || tasks[0].Model != "opus-id" || tasks[0].Effort != "high" {
		t.Fatalf("saved tasks %+v, %v", tasks, err)
	}
}

func TestComposerShowsWhatWillRun(t *testing.T) {
	m := composer(t)
	shows := func(want string) {
		t.Helper()
		if view := ansi.Strip(m.View()); !strings.Contains(view, want) {
			t.Errorf("want %q:\n%s", want, view)
		}
	}
	shows("app · Claude · Opus 5 · default effort")
	m.form.config.Model, m.form.config.Effort = "old", "medium"
	shows("app · Claude · Opus 4 · medium")
	m.form.config.Model = "unlisted"
	shows("app · Claude · unlisted · medium")
	press(m, "#high", "enter")
	shows("· high")
}

func TestComposerDraftSavedWithoutClosing(t *testing.T) {
	for name, leave := range map[string]tea.Msg{"tick": tick{}, "ctrl+c": tea.KeyMsg{Type: tea.KeyCtrlC}} {
		m := composer(t)
		press(m, "Half a thought")
		m.Update(leave)
		if got := reopen(t, m).form.input.Value(); got != "Half a thought" {
			t.Errorf("%s: %q", name, got)
		}
	}
}

func TestComposerDraftLeavesDefaultsAlone(t *testing.T) {
	m := composer(t)
	press(m, "esc")
	m.home = m.projects[len(m.projects)-1].ID
	if m.projects[len(m.projects)-1].Name != "Marketing site" {
		t.Fatalf("projects %+v", m.projects)
	}
	m = reopen(t, m)
	if got := settings(m.form); got != "Marketing site claude  " {
		t.Errorf("an untouched composer was remembered: %q", got)
	}

	// Clearing the prompt lets the project follow the board again.
	press(m, "x", "esc")
	m = reopen(t, m)
	m.Update(tea.KeyMsg{Type: tea.KeyBackspace})
	press(m, "esc")
	if raw, err := m.store.Meta(draftKey); err != nil || raw != "" {
		t.Errorf("an empty draft was kept: %q, %v", raw, err)
	}
}

func TestComposerShowsTheEndOfALongDraft(t *testing.T) {
	m := composer(t)
	for range 30 {
		press(m, "line", "enter")
	}
	press(m, "the end", "esc")
	if view := ansi.Strip(reopen(t, m).View()); !strings.Contains(view, "the end") {
		t.Errorf("the cursor is off screen:\n%s", view)
	}
}
