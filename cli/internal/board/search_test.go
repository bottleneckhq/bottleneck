package board

import (
	"slices"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

func found(m *model) []string {
	list, _ := m.search.matches()
	var titles []string
	for _, t := range list {
		titles = append(titles, t.Title)
	}
	return titles
}

func TestSearch(t *testing.T) {
	m := composer(t)
	press(m, "esc", "ctrl+k")
	if view := ansi.Strip(m.View()); !strings.Contains(view, "No tasks yet") {
		t.Fatalf("no empty message:\n%s", view)
	}
	press(m, "enter", "esc")
	if m.search != nil {
		t.Fatal("esc didn't close the search")
	}

	site := m.projects[slices.IndexFunc(m.projects, func(p store.Project) bool { return p.Name == "Marketing site" })]
	create := func(project, title, body string) *store.Task {
		t.Helper()
		task, err := m.store.CreateTask(project, title, body, "claude", "", "")
		if err != nil {
			t.Fatal(err)
		}
		return task
	}
	old := create(m.home, "Ancient login work", "")
	if err := m.store.Finish(old); err != nil {
		t.Fatal(err)
	}
	for range finishedShown {
		if err := m.store.Finish(create(m.home, "Filler", "")); err != nil {
			t.Fatal(err)
		}
	}
	footer := create(site.ID, "Fix the footer", "It overlaps the LOGIN button.")
	create(m.home, "Unrelated", "")
	if err := m.load(); err != nil {
		t.Fatal(err)
	}

	// Titles match before prompts, and so do finished tasks the board leaves out.
	press(m, "ctrl+k", "login")
	if got := found(m); !slices.Equal(got, []string{"Ancient login work", "Fix the footer"}) {
		t.Fatalf("found %q", got)
	}
	if view := ansi.Strip(m.View()); !strings.Contains(view, "Marketing site  To do") || !strings.Contains(view, "app  Done") {
		t.Errorf("missing projects or statuses:\n%s", view)
	}

	// The highlight follows its task when the list reloads.
	press(m, "down")
	create(m.home, "New login", "")
	if err := m.load(); err != nil {
		t.Fatal(err)
	}
	if list, pick := m.search.matches(); len(list) != 3 || list[pick].ID != footer.ID {
		t.Errorf("highlighted %d of %q", pick, found(m))
	}

	// Enter does nothing when nothing matches.
	press(m, "footer", "enter")
	if view := ansi.Strip(m.View()); m.search == nil || !strings.Contains(view, "No matching tasks") {
		t.Fatalf("the search didn't stay open:\n%s", view)
	}

	// It opens a task that hasn't started in the composer, and selects its card.
	press(m, "esc", "ctrl+k", "footer", "enter")
	if m.search != nil || m.form == nil || m.form.edit == nil || m.form.edit.id != footer.ID || m.selected != footer.ID {
		t.Fatal("the task didn't open")
	}
	press(m, "esc")

	// A finished task with no card opens without losing the selection. Its
	// project folder doesn't exist here, so the agent can't start.
	press(m, "ctrl+k", "ancient", "enter")
	if m.search != nil || m.selected != footer.ID || !strings.Contains(m.message, "folder is missing") {
		t.Errorf("selected %q with message %q", m.selected, m.message)
	}

	// A filtered board only searches its project.
	m.setFilter(site.ID)
	press(m, "ctrl+k")
	if got := found(m); !slices.Equal(got, []string{"Fix the footer"}) {
		t.Errorf("found %q in the filtered project", got)
	}
}

func TestSearchClick(t *testing.T) {
	m := composer(t)
	press(m, "esc")
	for i := range 30 {
		if _, err := m.store.CreateTask(m.home, "Task "+string(rune('A'+i)), "", "claude", "", ""); err != nil {
			t.Fatal(err)
		}
	}
	if err := m.load(); err != nil {
		t.Fatal(err)
	}
	for _, size := range [][2]int{{80, 24}, {101, 41}, {27, 11}} {
		m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
		press(m, "ctrl+k")
		for range 25 { // Scrolls the list.
			m.Update(tea.MouseMsg{Button: tea.MouseButtonWheelDown, Action: tea.MouseActionPress})
		}
		list, pick := m.search.matches()
		if pick != 25 {
			t.Fatalf("%v: the wheel moved to %d", size, pick)
		}
		want := list[pick-1]
		// Only results have a status in the same line.
		lines := strings.Split(ansi.Strip(m.View()), "\n")
		y := slices.IndexFunc(lines, func(l string) bool { return strings.Contains(l, want.Title+" ") && strings.Contains(l, "To do") })
		if y < 0 {
			t.Fatalf("%v: %q isn't visible:\n%s", size, want.Title, strings.Join(lines, "\n"))
		}
		m.Update(tea.MouseMsg{Button: tea.MouseButtonLeft, Action: tea.MouseActionPress, X: size[0] / 2, Y: 0})
		if m.search == nil {
			t.Fatalf("%v: a click outside the results opened something", size)
		}
		m.Update(tea.MouseMsg{Button: tea.MouseButtonLeft, Action: tea.MouseActionPress, X: size[0] / 2, Y: y})
		if m.form == nil || m.form.edit.id != want.ID {
			t.Fatalf("%v: the click didn't open %q", size, want.Title)
		}
		press(m, "esc")
	}
}

func TestSearchFitsAnyWindow(t *testing.T) {
	m := composer(t)
	press(m, "esc")
	for i := range 40 {
		if _, err := m.store.CreateTask(m.home, "\x1b[2J"+strings.Repeat("日本語 ", i%12), "", "", "", ""); err != nil {
			t.Fatal(err)
		}
	}
	press(m, "ctrl+k")
	m.search.pick = m.search.tasks[30].ID
	for _, size := range [][2]int{{200, 60}, {80, 24}, {30, 12}, {10, 5}} {
		m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
		view := m.View()
		if strings.Contains(view, "\x1b[2J") {
			t.Error("a title reached the terminal unfiltered")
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
		if !strings.Contains(view, "▌") {
			t.Errorf("%v: the choice scrolled out of view", size)
		}
	}
}
