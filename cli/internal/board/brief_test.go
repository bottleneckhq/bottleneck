package board

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

func TestBriefShortensAndShowDoesNot(t *testing.T) {
	s, err := store.OpenPath(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	app, err := s.CreateProject("app", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.CreateProject("other", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateTask(other.ID, "Later", "", "", "", ""); err != nil {
		t.Fatal(err)
	}
	task, err := s.CreateTask(app.ID, "Fix login", "Fix login\nand logout", "claude", "", "")
	if err != nil {
		t.Fatal(err)
	}
	reply := "Fixed it.\n" + strings.Repeat("detail ", 200) + "\n\x1b[2JShould I merge?"
	for _, event := range [][2]string{{"user.message", "Try again"}, {"run.exited", reply}} {
		if err := s.AddEvent(task.ID, "", event[0], event[1], nil); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.SetStatus(task, store.NeedsYou, store.Question); err != nil {
		t.Fatal(err)
	}

	var all, one, full strings.Builder
	if err := Brief(&all, s, ""); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Needs you 1, Review 0, Working 0, To do 1", "id " + task.ID + ", app, Claude",
		"Waiting for: a reply", "Latest request: Try again", "Latest message: Fixed it.", "Should I merge?\n", "- Later\n"} {
		if !strings.Contains(all.String(), want) {
			t.Errorf("missing %q in:\n%s", want, all.String())
		}
	}
	if strings.Contains(all.String(), "\x1b") || strings.Count(all.String(), "detail") > 60 {
		t.Errorf("not cleaned or shortened:\n%s", all.String())
	}
	if err := Brief(&one, s, other.ID); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(one.String(), "Fix login") || !strings.Contains(one.String(), "Later") {
		t.Errorf("project filter gave:\n%s", one.String())
	}
	if err := Show(&full, s, task.ID); err != nil {
		t.Fatal(err)
	}
	if strings.Count(full.String(), "detail") != 200 || !strings.Contains(full.String(), "Fix login\nand logout") ||
		!strings.Contains(full.String(), "Changes: unknown") {
		t.Errorf("got:\n%s", full.String())
	}
	if err := Show(&full, s, "missing"); err == nil {
		t.Error("showed a task that doesn't exist")
	}
}

func TestDescribeChanges(t *testing.T) {
	got := describeChanges([]store.Worktree{
		{Merged: true, Base: "main"},
		{Base: "dev", Extra: true, Directory: "cli"},
		// Git can't check this folder, so its work might not be merged.
		{Ready: true, Base: "main", Extra: true, Directory: "docs", Path: t.TempDir(), Branch: "task"},
	})
	want := "merged into main; worktree still being set up from dev in cli; NOT merged into main in docs"
	if got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
}
