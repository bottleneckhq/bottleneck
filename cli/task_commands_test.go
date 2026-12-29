package main

import (
	"bytes"
	"database/sql"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bottleneckhq/bottleneck/cli/internal/board"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

func taskStore(t *testing.T) (*store.Store, store.Project) {
	t.Helper()
	t.Setenv("BOTTLENECK_USER_DATA", t.TempDir())
	s, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	folder, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	p, err := s.CreateProject("test-project", folder)
	if err != nil {
		t.Fatal(err)
	}
	return s, p
}

func taskCLI(t *testing.T, command, id string, args ...string) (string, error) {
	t.Helper()
	var out bytes.Buffer
	err := taskCommand(command, append([]string{id}, args...), os.Stdin, &out)
	return out.String(), err
}

func requireActionError(t *testing.T, err error, text string) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), text) {
		t.Fatalf("expected error about %q, got %v", text, err)
	}
}

func fakeCodexCatalog(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	script := `#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"id":0'*) echo '{"id":0,"result":{}}' ;;
    *'"method":"model/list"'*) echo '{"id":1,"result":{"data":[{"model":"gpt-6-luna","isDefault":true,"supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}]}],"nextCursor":null}}' ;;
  esac
done
`
	if err := os.WriteFile(filepath.Join(dir, "codex"), []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
}

func TestTaskCommandsAcceptCopiedReferences(t *testing.T) {
	s, p := taskStore(t)
	task, err := s.CreateTask(p.ID, "A referenced task", "Original prompt", "", "", "")
	if err != nil {
		t.Fatal(err)
	}

	reference := "bottleneck-task#" + task.ID
	if err := tasks([]string{reference}); err != nil {
		t.Fatal(err)
	}
	if _, err := taskCLI(t, "edit", strings.ToUpper(reference), "--title", "Updated title"); err != nil {
		t.Fatal(err)
	}
	got, err := s.Task(task.ID)
	if err != nil || got == nil || got.Title != "Updated title" {
		t.Fatalf("expected the task to be updated, got %+v, %v", got, err)
	}
}

func TestEpicsShowsEveryTask(t *testing.T) {
	s, p := taskStore(t)
	id := store.NewID()
	db, err := sql.Open("sqlite", filepath.Join(os.Getenv("BOTTLENECK_USER_DATA"), "bottleneck.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`INSERT INTO epics (id, project_id, title, body, created_at, updated_at, device_id)
		VALUES (?, ?, 'Launch', 'Ship it.', 1, 1, 'device')`, id, p.ID); err != nil {
		t.Fatal(err)
	}
	reference := "bottleneck-epic#" + id
	show := func(argument string) string {
		t.Helper()
		var out bytes.Buffer
		if err := epics([]string{argument}, &out); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}
	if got := show(id); !strings.Contains(got, "No tasks yet.") {
		t.Errorf("empty epic: %s", got)
	}

	var ids []string
	for _, title := range []string{"Finished work", "Open work"} {
		task, err := s.CreateTask(p.ID, title, "Prompt", "", "", "")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`UPDATE tasks SET extra = json_object('epicId', ?) WHERE id = ?`, id, task.ID); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, task.ID)
		if title == "Finished work" {
			if err := s.SetStatus(task, store.Done, ""); err != nil {
				t.Fatal(err)
			}
		}
	}
	got := show(strings.ToUpper(reference))
	for _, want := range []string{"Launch\n", id, "test-project", "1 of 2 done", "Ship it.",
		"- Finished work\n  Done · id " + ids[0], "- Open work\n  To do · id " + ids[1]} {
		if !strings.Contains(got, want) {
			t.Errorf("epic lacks %q: %s", want, got)
		}
	}

	requireActionError(t, epics([]string{ids[0]}, io.Discard), "no epic has the ID")
	requireActionError(t, epics([]string{"bottleneck-task#" + ids[0]}, io.Discard), "bottleneck tasks")
	for _, args := range [][]string{nil, {"--project", p.Name}} {
		var list bytes.Buffer
		if err := epics(args, &list); err != nil || !strings.Contains(list.String(), "- Launch\n  id "+id+", test-project, 1 of 2 done") {
			t.Errorf("epics %v: %s (%v)", args, &list, err)
		}
	}
	requireActionError(t, epics([]string{""}, io.Discard), "one epic ID")
	requireActionError(t, tasks([]string{reference}), "bottleneck epics")
	_, err = taskCLI(t, "start", reference)
	requireActionError(t, err, "bottleneck epics")
}

func TestAssignEpic(t *testing.T) {
	s, p := taskStore(t)
	other, err := s.CreateProject("other-project", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", filepath.Join(os.Getenv("BOTTLENECK_USER_DATA"), "bottleneck.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	newEpic := func(project, title, extra string) string {
		t.Helper()
		id := store.NewID()
		if _, err := db.Exec(`INSERT INTO epics (id, project_id, title, body, created_at, updated_at, device_id, extra)
			VALUES (?, ?, ?, '', 1, 1, 'device', ?)`, id, project, title, extra); err != nil {
			t.Fatal(err)
		}
		return id
	}
	launch := newEpic(p.ID, "Launch", "{}")
	shared := newEpic(p.ID, "Shared", `{"branch":"epic/shared"}`)
	elsewhere := newEpic(other.ID, "Elsewhere", "{}")
	newEpic(p.ID, "Twin", "{}")
	newEpic(other.ID, "Twin", "{}")

	// The epic decides the project, because Bot runs in a folder of its own.
	var out bytes.Buffer
	if err := add([]string{"Work", "--epic", "launch"}, os.Stdin, &out); err != nil || !strings.Contains(out.String(), "epic “Launch”") {
		t.Fatalf("add: %s (%v)", &out, err)
	}
	list, err := s.EpicTasks(launch)
	if err != nil || len(list) != 1 || list[0].ProjectID != p.ID || list[0].Status != store.Draft {
		t.Fatalf("epic tasks: %+v, %v", list, err)
	}
	id := list[0].ID
	for _, test := range []struct{ epic, project, text string }{
		{"Missing", p.Name, "Choices: Launch, Shared, Twin"},
		{"Twin", "", "more than one epic"},
		{elsewhere, p.Name, "belongs to the project other-project"},
		{"bottleneck-task#" + id, "", "bottleneck tasks"},
		{"", "", "--epic needs a value"},
	} {
		args := []string{"Must not save", "--epic", test.epic}
		if test.project != "" {
			args = append(args, "--project", test.project)
		}
		requireActionError(t, add(args, os.Stdin, io.Discard), test.text)
	}
	if tasks, err := s.Tasks(0); err != nil || len(tasks) != 1 {
		t.Fatalf("invalid add left tasks: %+v, %v", tasks, err)
	}

	in := func(want, project string) {
		t.Helper()
		if got, err := s.Task(id); err != nil || got.EpicID != want || got.ProjectID != project {
			t.Fatalf("expected epic %q in %s, got %+v, %v", want, project, got, err)
		}
	}
	edit := func(args ...string) {
		t.Helper()
		if out, err := taskCLI(t, "edit", id, args...); err != nil || !strings.Contains(out, "epic") {
			t.Fatalf("edit %v: %s (%v)", args, out, err)
		}
	}
	edit("--epic", "")
	in("", p.ID)
	target := "tasks." + id + ".worktreeTarget"
	if _, err := db.Exec(`INSERT INTO settings (id, scope, project_id, key, value, created_at, updated_at, device_id)
		VALUES (?, 'project', ?, ?, '"old"', 1, 1, 'device')`, store.NewID(), p.ID, target); err != nil {
		t.Fatal(err)
	}
	edit("--epic", "bottleneck-epic#"+shared, "--title", "Renamed")
	in(shared, p.ID)
	var value string
	if err := db.QueryRow("SELECT value FROM settings WHERE key = ?", target).Scan(&value); err != nil || value != "null" {
		t.Fatalf("the old target still wins over the epic's branch: %s, %v", value, err)
	}
	_, err = taskCLI(t, "edit", id, "--project", other.ID)
	requireActionError(t, err, "remove this task from its epic")
	edit("--project", other.ID, "--epic", "Elsewhere")
	in(elsewhere, other.ID)

	// Only the desktop app can move work that has started to the epic's branch.
	queued, err := s.CreateTask(p.ID, "Queued", "", "codex", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetStatus(queued, store.Queued, ""); err != nil {
		t.Fatal(err)
	}
	_, err = taskCLI(t, "edit", queued.ID, "--epic", "Shared", "--title", "Must not save")
	requireActionError(t, err, "in the desktop app")
	if got, err := s.Task(queued.ID); err != nil || got.EpicID != "" || got.Title != "Queued" {
		t.Fatalf("refused edit changed the task: %+v, %v", got, err)
	}
	if _, err := taskCLI(t, "edit", queued.ID, "--epic", "Launch"); err != nil {
		t.Fatal(err)
	}
}

func TestAddWithAgentSettings(t *testing.T) {
	s, p := taskStore(t)
	fakeCodexCatalog(t)
	inputPath := filepath.Join(t.TempDir(), "prompt")
	if err := os.WriteFile(inputPath, []byte("Original prompt\n\nWith context.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	input, err := os.Open(inputPath)
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	var confirmation bytes.Buffer
	if err := add([]string{"--project", p.ID, "--title", "Original title", "--provider", "codex",
		"--model", "6-luna", "--effort", "low", "--permission-mode", "auto_review"}, input, &confirmation); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"To do", "provider codex", "model gpt-6-luna", "effort low", "permission mode auto_review"} {
		if !strings.Contains(confirmation.String(), want) {
			t.Errorf("confirmation lacks %q: %s", want, &confirmation)
		}
	}
	tasks, err := s.Tasks(0)
	if err != nil || len(tasks) != 1 {
		t.Fatalf("tasks: %+v, %v", tasks, err)
	}
	task := tasks[0]
	if task.Status != store.Draft || task.Provider != "codex" || task.Model != "gpt-6-luna" || task.Effort != "low" ||
		task.PermissionMode != "auto_review" || task.Run.ID != "" || task.Body != "Original prompt\n\nWith context." {
		t.Fatalf("unexpected filed task: %+v", task)
	}
	var shown bytes.Buffer
	if err := board.Show(&shown, s, task.ID); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Codex", "Model: gpt-6-luna", "Effort: low", "Permission mode: auto_review"} {
		if !strings.Contains(shown.String(), want) {
			t.Errorf("task detail lacks %q: %s", want, &shown)
		}
	}
	if _, err := taskCLI(t, "start", task.ID); err != nil {
		t.Fatal(err)
	}
	queued, err := s.Task(task.ID)
	if err != nil || queued == nil || queued.Status != store.Queued || queued.Provider != task.Provider ||
		queued.Model != task.Model || queued.Effort != task.Effort || queued.PermissionMode != task.PermissionMode {
		t.Fatalf("settings changed on queue entry: %+v, %v", queued, err)
	}
	var choices bytes.Buffer
	if err := listModels([]string{"codex"}, &choices); err != nil || !strings.Contains(choices.String(), "gpt-6-luna (default)\tlow, high") {
		t.Fatalf("model choices: %s (%v)", &choices, err)
	}
}

func TestAddRejectsInvalidSettings(t *testing.T) {
	s, p := taskStore(t)
	fakeCodexCatalog(t)
	t.Setenv("CODEX_HOME", t.TempDir())
	for _, test := range []struct {
		flag, value, errorText string
	}{
		{"--provider", "other", `unknown provider "other"`},
		{"--provider", "custom", "can't run the custom provider"},
		{"--provider", " ", "--provider needs a value"},
		{"--model", "invented", `model "invented" is unavailable`},
		{"--model", "", "--model needs a value"},
		{"--effort", "max", `effort "max" is unavailable`},
		{"--effort", "", "--effort needs a value"},
		{"--permission-mode", "invalid", `permission mode "invalid" is unavailable`},
		{"--permission-mode", "acceptEdits", `permission mode "acceptEdits" is unavailable for codex`},
		{"--permission-mode", "", "--permission-mode needs a value"},
	} {
		err := add([]string{"Invalid task", "--project", p.ID, test.flag, test.value}, os.Stdin, io.Discard)
		requireActionError(t, err, test.errorText)
	}
	if tasks, err := s.Tasks(0); err != nil || len(tasks) != 0 {
		t.Fatalf("invalid add left tasks: %+v, %v", tasks, err)
	}
}

func TestAddFullAccessIsExplicit(t *testing.T) {
	s, p := taskStore(t)
	path, err := s.Path()
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`INSERT INTO settings (id, scope, key, value, created_at, updated_at, device_id)
		VALUES (?, 'app', 'agent.visibility', '{"disabledModes":{"codex":["default","plan","auto_review"]}}', 1, 1, ?)`,
		store.NewID(), s.DeviceID); err != nil {
		t.Fatal(err)
	}
	if err := add([]string{"Safe draft", "--project", p.ID}, os.Stdin, io.Discard); err != nil {
		t.Fatal(err)
	}
	var confirmation bytes.Buffer
	if err := add([]string{"Unrestricted draft", "--project", p.ID, "--permission-mode", "fullAccess"}, os.Stdin, &confirmation); err != nil {
		t.Fatal(err)
	}
	const warning = "fullAccess (Full Access, no sandbox or prompts)"
	if !strings.Contains(confirmation.String(), warning) {
		t.Fatalf("missing Full Access warning: %s", &confirmation)
	}
	tasks, err := s.Tasks(0)
	if err != nil || len(tasks) != 2 {
		t.Fatalf("tasks: %+v, %v", tasks, err)
	}
	for _, task := range tasks {
		if task.Status != store.Draft || task.Run.ID != "" || task.Provider != "codex" {
			t.Fatalf("unexpected task: %+v", task)
		}
		if task.Title == "Safe draft" {
			if task.PermissionMode != "default" {
				t.Fatalf("native safe default was not saved: %+v", task)
			}
			continue
		}
		var details bytes.Buffer
		if err := board.Show(&details, s, task.ID); err != nil || !strings.Contains(details.String(), warning) {
			t.Fatalf("missing Full Access in task detail: %s (%v)", &details, err)
		}
	}
}

func TestEditTaskOptions(t *testing.T) {
	s, p := taskStore(t)
	fakeCodexCatalog(t)
	task, err := s.CreateTask(p.ID, "Original title", "Original prompt", "codex", "gpt-6-luna", "low")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetMode(task, "codex", "auto_review"); err != nil {
		t.Fatal(err)
	}

	other, err := s.CreateProject("other-project", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_, err = taskCLI(t, "edit", task.ID, "--title", "Revised", "--prompt", "New prompt", "--project", other.ID, "--effort", "high")
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.Task(task.ID)
	if err != nil || got == nil || got.Title != "Revised" || got.Body != "New prompt" || got.ProjectID != other.ID || got.Effort != "high" {
		t.Fatalf("edit: %+v, %v", got, err)
	}
	if mode, err := s.Mode(got, "codex"); err != nil || mode != "auto_review" {
		t.Fatalf("moved mode: %q, %v", mode, err)
	}
	_, err = taskCLI(t, "edit", task.ID, "--title", "Must not save", "--effort", "invalid")
	requireActionError(t, err, "effort")
	if current, err := s.Task(task.ID); err != nil || *current != *got {
		t.Fatalf("invalid edit changed the task: %+v, %v", current, err)
	}
}

func TestArchiveTaskCommand(t *testing.T) {
	s, p := taskStore(t)
	task, err := s.CreateTask(p.ID, "Filed task", "Keep this prompt", "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if out, err := taskCLI(t, "archive", task.ID); err != nil || !strings.Contains(out, "Archived “Filed task”.") {
		t.Fatalf("archive: %q, %v", out, err)
	}
	if tasks, err := s.Tasks(-1); err != nil || len(tasks) != 0 {
		t.Fatalf("board after archive: %+v, %v", tasks, err)
	}
	if archived, err := s.TaskArchived(task.ID); err != nil || !archived {
		t.Fatalf("recorded archive: %v, %v", archived, err)
	}
	_, err = taskCLI(t, "archive", task.ID)
	requireActionError(t, err, "no task has the ID")
}

func TestTaskTurnsAndEditRestrictions(t *testing.T) {
	s, p := taskStore(t)
	task, err := s.CreateTask(p.ID, "Work", "Original request", "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = taskCLI(t, "reply", task.ID, "Too early")
	requireActionError(t, err, "start this task")
	if out, err := taskCLI(t, "start", task.ID); err != nil || !strings.Contains(out, "Queued") {
		t.Fatalf("start: %q, %v", out, err)
	}
	current, err := s.Task(task.ID)
	if err != nil || current.Status != store.Queued || current.Provider != "codex" || current.Run.ID != "" {
		t.Fatalf("start: %+v, %v", current, err)
	}
	_, err = taskCLI(t, "start", task.ID)
	requireActionError(t, err, "already queued")
	if err := s.Tx(func(c *store.Conn) error {
		if err := c.StartRun(current, "codex", "test-model", "session", current.Body, 0); err != nil {
			return err
		}
		return c.SetStatus(current, store.Working, "")
	}); err != nil {
		t.Fatal(err)
	}
	_, err = taskCLI(t, "done", task.ID, "--discard")
	requireActionError(t, err, "wait for the agent")
	_, err = taskCLI(t, "merge", task.ID)
	requireActionError(t, err, "wait for the agent")
	_, err = taskCLI(t, "archive", task.ID)
	requireActionError(t, err, "wait for the agent")
	_, err = taskCLI(t, "edit", task.ID, "--prompt", "Too late")
	requireActionError(t, err, "current turn")
	if out, err := taskCLI(t, "reply", task.ID, "--", "--literal follow-up"); err != nil || !strings.Contains(out, "Saved a reply") {
		t.Fatalf("reply: %q, %v", out, err)
	}
	if got, err := s.Task(task.ID); err != nil || got.Status != store.Working || got.Run.ID != current.Run.ID {
		t.Fatalf("reply interrupted an active turn: %+v, %v", got, err)
	}
	if err := s.Tx(func(c *store.Conn) error {
		if err := c.FinishRun(&current.Run, store.Completed, "Ready."); err != nil {
			return err
		}
		return c.SetStatus(current, store.Review, "")
	}); err != nil {
		t.Fatal(err)
	}
	other, err := s.CreateProject("other", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_, err = taskCLI(t, "edit", task.ID, "--project", other.ID, "--title", "Must not save")
	requireActionError(t, err, "project cannot change")
	_, err = taskCLI(t, "edit", task.ID, "--provider", "opencode")
	requireActionError(t, err, "can only move to claude, codex, grok")
	_, err = taskCLI(t, "edit", task.ID, "--provider", "")
	requireActionError(t, err, "needs a provider")
	if _, err := taskCLI(t, "edit", task.ID, "--permission-mode", "plan"); err != nil {
		t.Fatal(err)
	}
	if _, err := taskCLI(t, "reply", task.ID, "Next turn, please."); err != nil {
		t.Fatal(err)
	}
	got, err := s.Task(task.ID)
	if err != nil || got.Title != task.Title || got.Body != task.Body || got.ProjectID != p.ID ||
		got.Provider != "codex" || got.Status != store.Queued || got.Run.ID != current.Run.ID {
		t.Fatalf("follow-up state: %+v, %v", got, err)
	}
	if last, err := s.LastRequest(task.ID); err != nil || last != "Next turn, please." {
		t.Fatalf("latest request: %q, %v", last, err)
	}
}

func TestMovingAStartedTaskToAnotherAgent(t *testing.T) {
	s, p := taskStore(t)
	task, err := s.CreateTask(p.ID, "Search", "Add a search box.", "claude", "claude-opus-5-6", "high")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Tx(func(c *store.Conn) error {
		if err := c.StartRun(task, "claude", task.Model, "session", task.Body, 0); err != nil {
			return err
		}
		if err := c.FinishRun(&task.Run, store.Completed, "Added it."); err != nil {
			return err
		}
		return c.SetStatus(task, store.Review, "")
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := taskCLI(t, "edit", task.ID, "--provider", "codex"); err != nil {
		t.Fatal(err)
	}
	var choice string
	db, err := sql.Open("sqlite", filepath.Join(os.Getenv("BOTTLENECK_USER_DATA"), "bottleneck.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// JSON null tells the app that nothing was picked, so it never pays for a summary.
	if err := db.QueryRow(`SELECT json_type(data, '$.switchContext') FROM events WHERE task_id = ?
		AND kind = 'task.updated' ORDER BY id DESC LIMIT 1`, task.ID).Scan(&choice); err != nil || choice != "null" {
		t.Fatalf("switch choice: %q, %v", choice, err)
	}
	if _, err := taskCLI(t, "reply", task.ID, "Now add filters"); err != nil {
		t.Fatal(err)
	}
	got, err := s.Task(task.ID)
	if err != nil || got.Provider != "codex" || got.Model != "" || got.Status != store.Queued {
		t.Fatalf("queueing lost the new agent: %+v, %v", got, err)
	}
	var out strings.Builder
	if err := board.History(&out, s, task.ID); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"## First prompt\n\nAdd a search box.", "## Claude\n\nAdded it.", "## User\n\nNow add filters"} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("missing %q in:\n%s", want, out.String())
		}
	}
}

func gitTask(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %s (%v)", args, out, err)
	}
	return strings.TrimSpace(string(out))
}

type taskCheckout struct {
	s                     *store.Store
	db                    *sql.DB
	id, dir, base, branch string
}

func newTaskCheckout(t *testing.T) taskCheckout {
	t.Helper()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("GIT_AUTHOR_NAME", "Bottleneck Tests")
	t.Setenv("GIT_AUTHOR_EMAIL", "test@example.test")
	t.Setenv("GIT_COMMITTER_NAME", "Bottleneck Tests")
	t.Setenv("GIT_COMMITTER_EMAIL", "test@example.test")
	s, p := taskStore(t)
	gitTask(t, p.Path, "init", "-q", "-b", "main")
	gitTask(t, p.Path, "commit", "-q", "--allow-empty", "-m", "Seed")
	task, err := s.CreateTask(p.ID, "Work", "", "codex", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetStatus(task, store.Review, ""); err != nil {
		t.Fatal(err)
	}
	artifact := store.NewID()
	dir := filepath.Join(filepath.Dir(p.Path), "checkout")
	branch := "bottleneck/" + artifact
	gitTask(t, p.Path, "worktree", "add", "-q", "-b", branch, dir)
	gitDir := gitTask(t, dir, "rev-parse", "--absolute-git-dir")
	if err := os.WriteFile(filepath.Join(gitDir, "bottleneck-owner"), []byte(artifact), 0o600); err != nil {
		t.Fatal(err)
	}
	path, err := s.Path()
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if _, err := db.Exec(`INSERT INTO artifacts (id, task_id, kind, data, created_at, updated_at, device_id)
		VALUES (?, ?, 'worktree', json_object('branchName', ?, 'baseBranch', 'main', 'mergedCommit', NULL), 1, 1, ?)`,
		artifact, task.ID, branch, s.DeviceID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO artifact_device_local (artifact_id, device_id, worktree_path, updated_at)
		VALUES (?, ?, ?, 1)`, artifact, s.DeviceID, dir); err != nil {
		t.Fatal(err)
	}
	if err := s.SetMeta("worktree-git-dir:"+artifact, gitDir); err != nil {
		t.Fatal(err)
	}
	return taskCheckout{s: s, db: db, id: task.ID, dir: dir, base: p.Path, branch: branch}
}

func putTaskFile(t *testing.T, dir, contents string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, "change.txt"), []byte(contents), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestDoneRefusesToDiscardWithoutAnExplicitFlag(t *testing.T) {
	for _, committed := range []bool{false, true} {
		name := "uncommitted"
		if committed {
			name = "committed"
		}
		t.Run(name, func(t *testing.T) {
			w := newTaskCheckout(t)
			putTaskFile(t, w.dir, "task's work")
			if committed {
				gitTask(t, w.dir, "add", "change.txt")
				gitTask(t, w.dir, "commit", "-qm", "Task changes")
			}
			tip := gitTask(t, w.dir, "rev-parse", "HEAD")
			out, err := taskCLI(t, "done", w.id, "--discard=false")
			requireActionError(t, err, "--discard")
			path := filepath.Join(w.dir, "change.txt")
			content, readErr := os.ReadFile(path)
			task, loadErr := w.s.Task(w.id)
			if out != "" || string(content) != "task's work" || readErr != nil || loadErr != nil ||
				task.Status != store.Review || gitTask(t, w.base, "rev-parse", w.branch) != tip {
				t.Fatalf("refusal changed the work or the card: %q, %v, %+v, %v", content, readErr, task, loadErr)
			}
			gitTask(t, w.base, "worktree", "lock", w.dir)
			_, err = taskCLI(t, "done", w.id, "--discard")
			requireActionError(t, err, "locked")
			if task, err := w.s.Task(w.id); err != nil || task.Status != store.Review {
				t.Fatalf("failed cleanup changed the task: %+v, %v", task, err)
			}
			gitTask(t, w.base, "worktree", "unlock", w.dir)
			out, err = taskCLI(t, "done", w.id, "--discard")
			if err != nil || !strings.Contains(out, "Marked") {
				t.Fatalf("done: %q, %v", out, err)
			}
			if _, err := os.Stat(w.dir); !os.IsNotExist(err) || gitTask(t, w.base, "branch", "--list", w.branch) != "" {
				t.Fatal("discard left the worktree or branch intact")
			}
			if task, err := w.s.Task(w.id); err != nil || task.Status != store.Done {
				t.Fatalf("done: %+v, %v", task, err)
			}
		})
	}
}

func TestMergeAndFinishTask(t *testing.T) {
	w := newTaskCheckout(t)
	putTaskFile(t, w.dir, "task's work")
	out, err := taskCLI(t, "merge", w.id, "--message", "fix: land task changes")
	if err != nil || !strings.Contains(out, "into main") {
		t.Fatalf("merge: %q, %v", out, err)
	}
	if got := gitTask(t, w.base, "log", "-1", "--format=%s"); got != "fix: land task changes" {
		t.Fatalf("commit subject: %q", got)
	}
	var shown bytes.Buffer
	if err := board.Show(&shown, w.s, w.id); err != nil || !strings.Contains(shown.String(), "merged into main") {
		t.Fatalf("task detail: %s (%v)", &shown, err)
	}
	if _, err := taskCLI(t, "done", w.id); err != nil {
		t.Fatal(err)
	}
	if task, err := w.s.Task(w.id); err != nil || task.Status != store.Done {
		t.Fatalf("done after merge: %+v, %v", task, err)
	}
}

func TestMergeConflictLeavesWorkIntact(t *testing.T) {
	w := newTaskCheckout(t)
	putTaskFile(t, w.dir, "task's side")
	putTaskFile(t, w.base, "user's side")
	gitTask(t, w.base, "add", "change.txt")
	gitTask(t, w.base, "commit", "-qm", "User's changes")
	target := gitTask(t, w.base, "rev-parse", "HEAD")
	out, err := taskCLI(t, "merge", w.id)
	requireActionError(t, err, "conflicts in change.txt")
	if out != "" || gitTask(t, w.base, "rev-parse", "HEAD") != target ||
		gitTask(t, w.dir, "show", w.branch+":change.txt") != "task's side" ||
		gitTask(t, w.dir, "status", "--porcelain") != "" {
		t.Fatal("failed merge changed the target or left conflict markers in the worktree")
	}
	if task, err := w.s.Task(w.id); err != nil || task.Status != store.Review {
		t.Fatalf("conflict changed task status: %+v, %v", task, err)
	}
}

func TestMergeReportsFailedCheckWithoutLanding(t *testing.T) {
	w := newTaskCheckout(t)
	t.Setenv("SHELL", "/bin/sh")
	task, err := w.s.Task(w.id)
	if err != nil {
		t.Fatal(err)
	}
	_, err = w.db.Exec(`INSERT INTO settings (id, scope, project_id, key, value, created_at, updated_at, device_id)
		VALUES (?, 'project', ?, 'execution.worktree', json_object('checkCommand', ?), 1, 1, ?)`,
		store.NewID(), task.ProjectID, "echo verification failed; exit 1", w.s.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	putTaskFile(t, w.dir, "task's work")
	target := gitTask(t, w.base, "rev-parse", "HEAD")
	out, err := taskCLI(t, "merge", w.id)
	requireActionError(t, err, "verification failed")
	if out != "" || gitTask(t, w.base, "rev-parse", "HEAD") != target ||
		gitTask(t, w.dir, "show", w.branch+":change.txt") != "task's work" {
		t.Fatal("failed verification changed the target or lost the work")
	}
}
