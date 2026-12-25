package board

import (
	"slices"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

func TestProjectPicker(t *testing.T) {
	m := composer(t)
	press(m, "esc")
	site := m.projects[slices.IndexFunc(m.projects, func(p store.Project) bool { return p.Name == "Marketing site" })]
	if _, err := m.store.CreateTask(site.ID, "Fix the footer", "", "", "", ""); err != nil {
		t.Fatal(err)
	}

	press(m, "p", "SITE")
	if o := m.projectOptions(); len(o) != 1 || o[0].ID != site.ID {
		t.Fatalf("options = %+v", o)
	}
	press(m, "enter")
	if m.picker != nil || m.filter != site.ID {
		t.Fatalf("not filtered: %q", m.filter)
	}
	if task := m.current(); task == nil || task.ProjectID != site.ID {
		t.Error("the project's task isn't selected")
	}

	// It reopens on the current project, and esc leaves the filter alone.
	press(m, "p")
	if got := m.projectOptions()[m.picker.pick].ID; got != site.ID {
		t.Errorf("opened on %q", got)
	}
	press(m, "down", "esc")
	if m.picker != nil || m.filter != site.ID {
		t.Fatalf("esc changed the filter to %q", m.filter)
	}

	// Enter with nothing matching does nothing, and keys that are board
	// shortcuts are only typed.
	press(m, "p", "qdn", "enter")
	if m.picker == nil || m.filter != site.ID || m.picker.input.Value() != "qdn" {
		t.Fatal("the picker didn't stay open")
	}
	if view := ansi.Strip(m.View()); !strings.Contains(view, "No matching projects") {
		t.Errorf("no empty message:\n%s", view)
	}

	press(m, "esc", "p", "all", "enter")
	if m.filter != "" {
		t.Errorf("All projects left the filter at %q", m.filter)
	}
}

func TestProjectPickerFitsAnyWindow(t *testing.T) {
	m := &model{columns: arrange(nil, ""), width: 80, height: 24}
	for i := range 40 {
		m.projects = append(m.projects, store.Project{
			ID: string(rune('A' + i)), Name: "\x1b[2J" + strings.Repeat("日本語 ", i%8), Path: "/a/long/path/" + strings.Repeat("x", i),
		})
	}
	m.key("p")
	m.picker.pick = 30
	for _, size := range [][2]int{{200, 60}, {80, 24}, {30, 12}, {10, 5}} {
		m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
		view := m.View()
		if strings.Contains(view, "\x1b[2J") {
			t.Error("a project name reached the terminal unfiltered")
		}
		lines := strings.Split(view, "\n")
		if len(lines) > size[1] {
			t.Errorf("%v: %d lines", size, len(lines))
		}
		for _, l := range lines {
			if ansi.StringWidth(l) > size[0] {
				t.Errorf("%v: line is %d wide", size, ansi.StringWidth(l))
			}
		}
		if size[0] >= 30 && !strings.Contains(view, "▌") {
			t.Errorf("%v: the choice scrolled out of view", size)
		}
	}
}

func TestProjectPickerTellsSameNamesApart(t *testing.T) {
	long := "/srv/" + strings.Repeat("deeply/nested/", 6)
	m := &model{columns: arrange(nil, ""), width: 80, height: 24, projects: []store.Project{
		{ID: "a", Name: "app", Path: long + "work/app"},
		{ID: "b", Name: "app", Path: long + "play/app"},
	}}
	m.key("p")
	view := ansi.Strip(m.View())
	if !strings.Contains(view, "work/app") || !strings.Contains(view, "play/app") {
		t.Errorf("the folders look the same:\n%s", view)
	}
}
