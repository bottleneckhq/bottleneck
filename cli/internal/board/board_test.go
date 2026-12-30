package board

import (
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
	"github.com/bottleneckhq/bottleneck/cli/internal/worktree"
)

func TestViewFitsAnyWindow(t *testing.T) {
	var tasks []store.Task
	for i := range 40 {
		tasks = append(tasks, store.Task{ID: string(rune('A' + i)), Status: store.NeedsYou, Project: "repo",
			Title: "A fairly long title with \x1b[2Jan escape and 日本語 " + strings.Repeat("x", i)})
	}
	for _, size := range [][2]int{{200, 60}, {80, 24}, {30, 12}, {10, 5}} {
		m := &model{columns: arrange(tasks, ""), selected: "Z", col: 2, preview: strings.Repeat("words ", 200)}
		m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
		view := m.View()
		if strings.Contains(view, "\x1b[2J") {
			t.Error("agent text reached the terminal unfiltered")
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
	}
}

func TestFullAccessDraftShowsModeAndQueuesInDesktop(t *testing.T) {
	m := composer(t)
	press(m, "esc")
	task, err := m.store.CreateTask(m.home, "Review settings", "Review settings", "codex", "gpt-6-luna", "low")
	if err != nil {
		t.Fatal(err)
	}
	if err := m.store.SetMode(task, "codex", "fullAccess"); err != nil {
		t.Fatal(err)
	}
	if err := m.load(); err != nil {
		t.Fatal(err)
	}
	m.selected = task.ID
	card := ansi.Strip(m.cardView(*m.current(), 40))
	for _, want := range []string{"Codex", "gpt-6-luna", "low", "Full Access"} {
		if !strings.Contains(card, want) {
			t.Errorf("draft card lacks %q: %s", want, card)
		}
	}
	press(m, "enter")
	if mode := m.formMode(m.form); mode.ID != "fullAccess" || !strings.Contains(ansi.Strip(m.View()), "Full Access") {
		t.Fatalf("editing the draft hid its Full Access mode: %+v", mode)
	}
	press(m, "esc")
	press(m, "s")
	queued, err := m.store.Task(task.ID)
	if err != nil || queued == nil || queued.Status != store.Queued || queued.PermissionMode != "fullAccess" || queued.Run.ID != "" {
		t.Fatalf("expected a desktop queue entry: %+v, %v", queued, err)
	}
}

func TestForkedDraftQueuesInDesktop(t *testing.T) {
	path := filepath.Join(t.TempDir(), "bottleneck.db")
	s, err := store.OpenPath(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	project, err := s.CreateProject("app", "/app")
	if err != nil {
		t.Fatal(err)
	}
	task, err := s.CreateTask(project.ID, "Try again", "Try again", "codex", "gpt-6-luna", "low")
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`UPDATE tasks SET extra = json_set(extra, '$.forkedFrom', json('{"taskId":"a","eventId":"b"}')) WHERE id = ?`, task.ID); err != nil {
		t.Fatal(err)
	}
	m := &model{store: s, home: project.ID, merging: map[string]bool{}, width: 80, height: 24}
	if err := m.load(); err != nil {
		t.Fatal(err)
	}
	m.selected = task.ID
	if _, _, err := m.prepare(m.current()); err == nil || !strings.Contains(err.Error(), "desktop app") {
		t.Fatalf("a fork started without its conversation: %v", err)
	}
	press(m, "s")
	queued, err := m.store.Task(task.ID)
	if err != nil || queued == nil || queued.Status != store.Queued || queued.Run.ID != "" {
		t.Fatalf("expected a desktop queue entry: %+v, %v", queued, err)
	}
}

func TestCardLayout(t *testing.T) {
	task := store.Task{
		ID: "a", Title: "Fix search", ProjectID: "p", Project: "日本語", Status: store.Working,
		Provider: "claude", Run: store.Run{Provider: "codex"}, UpdatedAt: time.Now().Add(-5 * time.Minute).UnixMilli(),
	}
	m := &model{columns: arrange([]store.Task{task}, "p"), col: 1, selected: "a", filter: "p", width: 24, height: 24}
	lines := strings.Split(ansi.Strip(m.View()), "\n")
	for i, want := range []string{"▐ Fix search", "▐ 日本語", "▐ Codex             5m"} {
		if got := strings.TrimRight(lines[headHeight+i], " "); got != want {
			t.Errorf("card line %d = %q, want %q", i+1, got, want)
		}
	}
}

func TestCardMarksCLIRuns(t *testing.T) {
	task := store.Task{ID: "a", Status: store.Working, Run: store.Run{Provider: "codex", External: true}}
	m := &model{columns: arrange([]store.Task{task}, ""), col: 1, selected: "a", width: 24, height: 24}
	if view := ansi.Strip(m.View()); !strings.Contains(view, "Codex CLI") {
		t.Errorf("card does not say CLI:\n%s", view)
	}
}

func TestCardPadding(t *testing.T) {
	defer lipgloss.SetColorProfile(lipgloss.ColorProfile())
	lipgloss.SetColorProfile(0) // TrueColor
	tasks := []store.Task{{ID: "a", Status: store.Draft}, {ID: "b", Status: store.Draft}, {ID: "c", Status: store.Draft}}
	m := &model{columns: arrange(tasks, ""), width: 24, height: 18, selected: "b"}
	lines := strings.Split(ansi.Strip(m.View()), "\n")
	if !strings.Contains(lines[2], "1 more") {
		t.Errorf("missing count in %q", lines[2])
	}
	if strings.TrimSpace(lines[headHeight-1]) != "" {
		t.Error("expected a blank line below the column title")
	}
	for i, edge := range []string{" ", "▝"} { // The second card is selected.
		got := lines[headHeight-1+(i+1)*cardHeight]
		if got != edge+strings.Repeat("▀", 22)+" " {
			t.Errorf("unexpected padding %q", got)
		}
	}

	lipgloss.SetColorProfile(3) // Ascii
	lines = strings.Split(m.View(), "\n")
	if got := strings.TrimSpace(lines[headHeight+cardHeight-1]); got != "" {
		t.Errorf("expected a blank spacer without color, got %q", got)
	}
}

func TestCardKeepsStatusAndTimeVisible(t *testing.T) {
	task := store.Task{
		ID: "a", Status: store.NeedsYou, Reason: store.Approval, Title: "Check",
		Project: "\x1b[2J" + strings.Repeat("日本語", 10), Provider: strings.Repeat("a", 30),
		UpdatedAt: time.Now().UnixMilli(),
	}
	m := &model{}
	card := m.cardView(task, minColumn)
	if strings.Contains(card, "\x1b[2J") {
		t.Fatal("unfiltered project name")
	}
	lines := strings.Split(ansi.Strip(card), "\n")
	if !strings.Contains(lines[1], "日本語") || !strings.HasSuffix(lines[1], "… permission ") || !strings.HasSuffix(lines[2], "… now ") {
		t.Errorf("unexpected narrow card:\n%s", card)
	}
	task.Status, task.Provider = store.Draft, ""
	if card := ansi.Strip(m.cardView(task, minColumn)); !strings.Contains(card, "Default          now") {
		t.Errorf("missing draft agent or timestamp:\n%s", card)
	}
}

func TestClickScrolledCards(t *testing.T) {
	var tasks []store.Task
	open := map[string]bool{}
	for _, id := range []string{"a", "b", "c", "d"} {
		tasks = append(tasks, store.Task{ID: id, Status: store.NeedsYou, Title: id})
		open[id] = true
	}
	// Two visible cards (b and c), bottom padding, and a spare row.
	m := &model{columns: arrange(tasks, ""), open: open, selected: "c", col: 2, width: 24, height: 19}
	for _, y := range []int{7, 11, 12} {
		m.click(tea.MouseMsg{Button: tea.MouseButtonLeft, X: 5, Y: y})
		if m.selected != "c" {
			t.Fatalf("click outside a card at y=%d selected %s", y, m.selected)
		}
	}
	m.click(tea.MouseMsg{Button: tea.MouseButtonLeft, X: 5, Y: 6})
	if m.selected != "b" {
		t.Errorf("click on first visible agent selected %s, want b", m.selected)
	}
}

func TestBoardPageShortcuts(t *testing.T) {
	s, err := store.OpenPath(filepath.Join(t.TempDir(), "bottleneck.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	var tasks []store.Task
	for i := range 8 {
		tasks = append(tasks, store.Task{ID: string(rune('a' + i)), Status: store.Working})
	}
	// Three cards fit in the viewport.
	m := &model{store: s, columns: arrange(tasks, ""), col: 1, selected: tasks[0].ID, width: 80, height: 24}
	for _, step := range []struct {
		key tea.KeyType
		row int
	}{
		{tea.KeyCtrlU, 0},
		{tea.KeyCtrlD, 3},
		{tea.KeyCtrlD, 6},
		{tea.KeyCtrlD, 7},
		{tea.KeyCtrlU, 4},
		{tea.KeyCtrlU, 1},
		{tea.KeyCtrlU, 0},
	} {
		m.Update(tea.KeyMsg{Type: step.key})
		if m.col != 1 || m.selected != tasks[step.row].ID || m.question != nil {
			t.Fatalf("%v: selected %q in column %d with question %v, want row %d in Working", step.key, m.selected, m.col, m.question, step.row)
		}
	}
}

func TestFinishingAsksBeforeLosingWork(t *testing.T) {
	tasks := []store.Task{{ID: "a", Title: "Fix", Status: store.Review}}
	m := &model{columns: arrange(tasks, ""), selected: "a", col: 3, width: 80, height: 24}
	m.question = &question{text: "Unmerged changes", answers: []answer{{"y", "delete and finish", func() tea.Cmd { t.Error("wrong key"); return nil }}}}
	if view := ansi.Strip(m.View()); !strings.Contains(view, "Unmerged changes") || !strings.Contains(view, "delete and finish") {
		t.Errorf("the question isn't visible:\n%s", view)
	}
	// Any key but y must cancel.
	if m.key("d"); m.question != nil {
		t.Error("still asking")
	}
}

func TestAsksAboutUncommittedEdits(t *testing.T) {
	task := store.Task{ID: "a", Title: "Fix", Status: store.Review}
	m := &model{columns: arrange([]store.Task{task}, ""), selected: "a", col: 3, width: 80, height: 24}
	for _, conflict := range []bool{false, true} {
		m.askEdits(merged{task: task}, &worktree.EditsInTheWay{Conflict: conflict,
			Summary: "This task changes files that have uncommitted edits in the target's folder: README.md."})
		view := ansi.Strip(m.View())
		if !strings.Contains(view, "README.md") || !strings.Contains(view, "ask the agent") || strings.Contains(view, " …") {
			t.Errorf("the question isn't readable:\n%s", view)
		}
		if strings.Contains(view, "combine and merge now") == conflict {
			t.Errorf("wrong choices when conflict is %v:\n%s", conflict, view)
		}
	}
}

func TestArchiveSelectedTask(t *testing.T) {
	s, err := store.OpenPath(filepath.Join(t.TempDir(), "bottleneck.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	project, err := s.CreateProject("repo", "/repo")
	if err != nil {
		t.Fatal(err)
	}
	create := func(title string) *store.Task {
		t.Helper()
		task, err := s.CreateTask(project.ID, title, "", "", "", "")
		if err != nil {
			t.Fatal(err)
		}
		return task
	}
	task, neighbor := create("Archive me"), create("Keep me")
	m := &model{store: s, selected: task.ID, width: 80, height: 24}
	if err := m.load(); err != nil {
		t.Fatal(err)
	}
	deleteKey := tea.KeyMsg{Type: tea.KeyDelete}
	backspace := tea.KeyMsg{Type: tea.KeyBackspace}
	m.merging = map[string]bool{task.ID: true}
	for _, key := range []tea.KeyMsg{deleteKey, backspace} {
		m.Update(key)
		if m.question != nil || !strings.Contains(m.message, "Still merging") {
			t.Fatalf("%v: expected archiving to be blocked while merging", key)
		}
	}
	delete(m.merging, task.ID)
	m.Update(deleteKey)
	if view := ansi.Strip(m.View()); !strings.Contains(view, "Archive task? Archive me") ||
		!strings.Contains(view, "history and files") || !strings.Contains(view, "enter archive") {
		t.Fatalf("missing archive confirmation:\n%s", view)
	}
	m.Update(backspace)
	m.Update(ctrlEnter)
	if got, err := s.Task(task.ID); got == nil || err != nil {
		t.Fatalf("task changed before confirmation: %v, %v", got, err)
	}
	press(m, "esc")
	if m.question != nil {
		t.Fatal("Escape didn't close the warning")
	}
	m.Update(backspace)
	press(m, "enter")
	if got, err := s.Task(task.ID); got != nil || err != nil {
		t.Fatalf("confirmed task was not archived: %v, %v", got, err)
	}
	if m.question != nil || m.selected != neighbor.ID {
		t.Fatalf("after archiving, selected %q, want %q", m.selected, neighbor.ID)
	}
}

func TestReopensAgentsTheAppHasContinued(t *testing.T) {
	opened := time.Now()
	later, earlier := opened.Add(time.Minute).UnixMilli(), opened.Add(-time.Minute).UnixMilli()
	m := &model{open: map[string]bool{"a": true}, opened: map[string]time.Time{"a": opened}}
	for _, c := range []struct {
		name string
		task store.Task
		want bool
	}{
		{"app turn since", store.Task{ID: "a", Run: store.Run{ID: "r", UpdatedAt: later}}, true},
		{"app turn before", store.Task{ID: "a", Run: store.Run{ID: "r", UpdatedAt: earlier}}, false},
		{"own turn", store.Task{ID: "a", Run: store.Run{ID: "r", UpdatedAt: later, External: true}}, false},
		{"never started", store.Task{ID: "a"}, false},
		{"not open", store.Task{ID: "b", Run: store.Run{ID: "r", UpdatedAt: later}}, false},
	} {
		if got := m.behind(&c.task); got != c.want {
			t.Errorf("%s: behind = %v", c.name, got)
		}
	}
}

func TestTerminalLeavesAPendingSwitchToTheApp(t *testing.T) {
	m := &model{}
	task := store.Task{ID: "a", Provider: "codex", Status: store.Review,
		Run: store.Run{ID: "r", Provider: "claude", SessionID: "s", Status: store.Exited}}
	if _, _, err := m.prepare(&task); err == nil || !strings.Contains(err.Error(), "moving from Claude to Codex") {
		t.Errorf("got %v", err)
	}
}
