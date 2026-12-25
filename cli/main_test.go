package main

import (
	"io"
	"os"
	"slices"
	"testing"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

func TestParseFindsFlagsAfterWords(t *testing.T) {
	var project, title string
	flags := map[string]*string{"project": &project, "title": &title}
	words, err := parse("add", []string{"Fix", "it", "--project", "my app", "now", "--title=Login"}, flags)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(words, []string{"Fix", "it", "now"}) || project != "my app" || title != "Login" {
		t.Errorf("got %q, project %q, title %q", words, project, title)
	}
	// A mistyped flag must not end up in the prompt, or file the task somewhere else.
	if _, err := parse("add", []string{"Fix it", "--projet", "app"}, flags); err == nil {
		t.Error("accepted an unknown flag")
	}
}

func TestAddFilesATaskWithoutStartingIt(t *testing.T) {
	t.Setenv("BOTTLENECK_USER_DATA", t.TempDir())
	s, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	app, err := s.CreateProject("app", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := add([]string{"Check the redirect too", "--project", "APP", "--title", "Fix login"}, os.Stdin, io.Discard); err != nil {
		t.Fatal(err)
	}
	if err := add([]string{"Fix it", "--project", "missing"}, os.Stdin, io.Discard); err == nil {
		t.Error("filed a task in a project that doesn't exist")
	}
	tasks, err := s.Tasks(-1)
	if err != nil {
		t.Fatal(err)
	}
	if len(tasks) != 1 {
		t.Fatalf("got %d tasks", len(tasks))
	}
	got := tasks[0]
	if got.ProjectID != app.ID || got.Status != store.Draft || got.Title != "Fix login" || got.Body != "Check the redirect too" {
		t.Errorf("got %+v", got)
	}
	if got.Provider != "" || got.Model != "" || got.Effort != "" || got.PermissionMode != "" || got.Run.ID != "" {
		t.Errorf("add without agent flags should leave defaults and no run: %+v", got)
	}
}
