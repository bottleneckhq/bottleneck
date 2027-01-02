package store

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestIDsIncrease(t *testing.T) {
	last := ""
	for range 10000 {
		id := NewID()
		if id <= last || len(id) != 36 || id[14] != '7' {
			t.Fatalf("%s after %s", id, last)
		}
		last = id
	}
}

func TestTasksSortByLastUpdate(t *testing.T) {
	s, err := OpenPath(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	project, err := s.CreateProject("repo", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	// Titles give the expected order: updated time, then created time, then ID.
	for _, row := range []struct {
		title            string
		created, updated int
	}{{"4", 1, 5}, {"1", 1, 9}, {"3", 2, 5}, {"2", 3, 5}} {
		task, err := s.CreateTask(project.ID, row.title, "", "", "", "")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.db.Exec("UPDATE tasks SET created_at = ?, updated_at = ? WHERE id = ?", row.created, row.updated, task.ID); err != nil {
			t.Fatal(err)
		}
	}
	tasks, err := s.Tasks(0)
	if err != nil {
		t.Fatal(err)
	}
	order := ""
	for _, task := range tasks {
		order += task.Title
	}
	if order != "1234" {
		t.Errorf("got %s", order)
	}
}

func TestOnlyTheConversationMovesATask(t *testing.T) {
	s, err := OpenPath(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	project, err := s.CreateProject("repo", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	task, err := s.CreateTask(project.ID, "Old", "A prompt", "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec("UPDATE tasks SET updated_at = 5 WHERE id = ?", task.ID); err != nil {
		t.Fatal(err)
	}
	task.UpdatedAt = 5
	start := now()
	check := func(step string, err error, moved bool) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		saved, err := s.Task(task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if saved.UpdatedAt != task.UpdatedAt || (saved.UpdatedAt >= start) != moved {
			t.Errorf("%s: updated at %d", step, saved.UpdatedAt)
		}
		var logged int64
		if err := s.db.QueryRow("SELECT changed_at FROM change_log WHERE entity = 'task' ORDER BY rowid DESC LIMIT 1").Scan(&logged); err != nil {
			t.Fatal(err)
		}
		if logged < start {
			t.Errorf("%s: logged at %d", step, logged)
		}
	}
	task.Title = "Renamed"
	check("edit", s.Edit(task), false)
	check("assign", s.Assign(task, "codex"), false)
	check("done", s.SetStatus(task, Done, ""), false)
	check("reopened", s.SetStatus(task, Review, ""), false)
	task.Body = "Not a draft"
	check("body", s.Edit(task), false)
	check("draft", s.SetStatus(task, Draft, ""), false)
	task.Body = "Another prompt"
	check("prompt", s.Edit(task), true)
	for _, step := range [][2]string{{Queued, ""}, {Working, ""}, {NeedsYou, Approval}, {Working, ""}, {Review, ""}} {
		if _, err := s.db.Exec("UPDATE tasks SET updated_at = 5 WHERE id = ?", task.ID); err != nil {
			t.Fatal(err)
		}
		task.UpdatedAt = 5
		check(step[0], s.SetStatus(task, step[0], step[1]), true)
	}
	if _, err := s.db.Exec("UPDATE tasks SET updated_at = 5 WHERE id = ?", task.ID); err != nil {
		t.Fatal(err)
	}
	task.UpdatedAt = 5
	check("touch", s.Touch(task), true)
}

func TestTasksLeavesOutTheAgentConversation(t *testing.T) {
	s, err := OpenPath(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	project, err := s.CreateProject("app", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, title := range []string{"Task", "Bottleneck agent"} {
		if _, err := s.CreateTask(project.ID, title, "", "", "", ""); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.db.Exec(`UPDATE tasks SET extra = '{"conversation":{}}' WHERE title = 'Bottleneck agent'`); err != nil {
		t.Fatal(err)
	}
	tasks, err := s.Tasks(-1)
	if err != nil {
		t.Fatal(err)
	}
	if len(tasks) != 1 || tasks[0].Title != "Task" {
		t.Errorf("got %v", tasks)
	}
}

func TestStatusChangesClearTheBoardColumn(t *testing.T) {
	s, err := OpenPath(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	project, err := s.CreateProject("repo", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	task, err := s.CreateTask(project.ID, "Task", "", "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetStatus(task, NeedsYou, Question); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`UPDATE tasks SET extra = '{"placement":{"columnId":"c","status":"needs_input"},"epicId":"e"}'`); err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct{ status, reason, extra string }{
		// Only the reason changed, so the card stays where the user put it.
		{NeedsYou, Approval, `{"placement":{"columnId":"c","status":"needs_input"},"epicId":"e"}`},
		{Working, "", `{"epicId":"e"}`},
	} {
		if err := s.SetStatus(task, step.status, step.reason); err != nil {
			t.Fatal(err)
		}
		var extra string
		if err := s.db.QueryRow("SELECT extra FROM tasks").Scan(&extra); err != nil {
			t.Fatal(err)
		}
		if extra != step.extra {
			t.Errorf("%s: got %s, want %s", step.status, extra, step.extra)
		}
	}
}

func TestNewerDatabases(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.db")
	s, err := OpenPath(path)
	if err != nil {
		t.Fatal(err)
	}
	id := s.DeviceID
	if _, err := s.db.Exec("INSERT INTO schema_migrations VALUES (12, 'future', 'x', 1)"); err != nil {
		t.Fatal(err)
	}
	s.Close()
	if s, err = OpenPath(path); err != nil {
		t.Fatalf("an added migration should be fine: %v", err)
	}
	if s.DeviceID != id {
		t.Error("the device ID changed")
	}
	s.SetMeta(minMigrationKey, "12")
	s.Close()
	if s, err = OpenPath(path); err == nil {
		s.Close()
		t.Error("expected to be told to update")
	}
}

func TestDoesNotStrandOldData(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("BOTTLENECK_USER_DATA", "")
	config, _ := os.UserConfigDir()
	old := filepath.Join(config, "Bottleneck")
	os.MkdirAll(old, 0o755)
	os.WriteFile(filepath.Join(old, "bottleneck.db"), nil, 0o600)
	if _, err := Open(); !errors.Is(err, ErrMoveNeeded) {
		t.Fatalf("got %v", err)
	}
}

func TestEpicsAreSeparateFromTasks(t *testing.T) {
	s, err := OpenPath(filepath.Join(t.TempDir(), "epics.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	project, err := s.General()
	if err != nil {
		t.Fatal(err)
	}
	epic := NewID()
	if _, err := s.db.Exec(`INSERT INTO epics (id, project_id, title, body, created_at, updated_at, device_id, extra)
		VALUES (?, ?, 'Epic', 'Goal', 1, 1, ?, '{"branch":"epic/checkout"}')`, epic, project.ID, s.DeviceID); err != nil {
		t.Fatal(err)
	}
	child, err := s.CreateTask(project.ID, "Child", "Work", "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateTask(project.ID, "Other", "Work", "", "", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`UPDATE tasks SET extra = json_object('epicId', ?) WHERE id = ?`, epic, child.ID); err != nil {
		t.Fatal(err)
	}
	found, err := s.Epic(epic)
	if err != nil || found == nil || *found != (Epic{epic, project.ID, project.Name, "Epic", "Goal", "epic/checkout"}) {
		t.Fatalf("epic: %v, %v", found, err)
	}
	if missing, err := s.Epic(child.ID); err != nil || missing != nil {
		t.Errorf("a task was read as an epic: %v, %v", missing, err)
	}
	if task, err := s.Task(epic); err != nil || task != nil {
		t.Errorf("an epic was read as a task: %v, %v", task, err)
	}
	if tasks, err := s.Tasks(0); err != nil || len(tasks) != 2 {
		t.Errorf("expected only the two tasks, got %v, %v", tasks, err)
	}
	if err := s.SetStatus(child, Done, ""); err != nil {
		t.Fatal(err)
	}
	// Finished tasks stay in the list.
	members, err := s.EpicTasks(epic)
	if err != nil || len(members) != 1 || members[0].ID != child.ID || members[0].EpicID != epic {
		t.Errorf("epic tasks: %v, %v", members, err)
	}
}

func TestTasksNameUnfinishedPrerequisites(t *testing.T) {
	s, err := OpenPath(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	project, err := s.General()
	if err != nil {
		t.Fatal(err)
	}
	create := func(title string) *Task {
		t.Helper()
		task, err := s.CreateTask(project.ID, title, "", "", "", "")
		if err != nil {
			t.Fatal(err)
		}
		return task
	}
	first, last := create("Schema"), create("Screen")
	if _, err := s.db.Exec(`UPDATE tasks SET extra = json_object('dependsOn', json_array(?, 'archived')) WHERE id = ?`, first.ID, last.ID); err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct{ status, want string }{{Draft, "Schema"}, {Review, "Schema"}, {Done, ""}} {
		if err := s.SetStatus(first, step.status, ""); err != nil {
			t.Fatal(err)
		}
		got, err := s.Task(last.ID)
		if err != nil || got == nil || got.WaitingFor != step.want {
			t.Errorf("%s: got %+v, %v", step.status, got, err)
		}
	}
	other, err := s.CreateProject("other", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	last.ProjectID = other.ID
	if err := s.Edit(last); err != nil {
		t.Fatal(err)
	}
	var extra string
	if err := s.db.QueryRow("SELECT extra FROM tasks WHERE id = ?", last.ID).Scan(&extra); err != nil || extra != "{}" {
		t.Errorf("a moved task kept its prerequisites: %s, %v", extra, err)
	}
}

func TestArchiveTaskKeepsItsNoteAndLayout(t *testing.T) {
	s, err := OpenPath(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	project, err := s.General()
	if err != nil {
		t.Fatal(err)
	}
	var tasks []*Task
	for _, title := range []string{"Archived", "Kept"} {
		task, err := s.CreateTask(project.ID, title, "", "", "", "")
		if err != nil {
			t.Fatal(err)
		}
		tasks = append(tasks, task)
		for _, key := range []string{"ui.taskWorkspace.", "mod.bottleneck.notes:task."} {
			if _, err := s.db.Exec(`INSERT INTO settings (id, scope, project_id, key, value, created_at, updated_at, device_id)
				VALUES (?, 'app', NULL, ?, '"Secret"', 1, 1, ?)`, NewID(), key+task.ID, s.DeviceID); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := s.Tx(func(c *Conn) error { return c.ArchiveTask(tasks[0]) }); err != nil {
		t.Fatal(err)
	}
	for _, task := range tasks {
		var left int
		if err := s.db.QueryRow(`SELECT COUNT(*) FROM settings WHERE key LIKE '%' || ? AND value LIKE '%Secret%' AND deleted_at IS NULL`,
			task.ID).Scan(&left); err != nil || left != 2 {
			t.Errorf("%s has %d settings, want 2: %v", task.Title, left, err)
		}
	}
	var logged int
	err = s.db.QueryRow(`SELECT COUNT(*) FROM events e JOIN change_log c ON c.entity = 'event' AND c.entity_id = e.id
		WHERE e.task_id = ? AND e.kind = 'task.archived'`, tasks[0].ID).Scan(&logged)
	if err != nil || logged != 1 {
		t.Errorf("expected one logged archive event, got %d: %v", logged, err)
	}
}

func TestPausedQuestionReadsWhatTheAppSaved(t *testing.T) {
	s, err := OpenPath(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	project, err := s.CreateProject("app", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	task, err := s.CreateTask(project.ID, "Task", "", "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`INSERT INTO settings (id, scope, project_id, key, value, created_at, updated_at, device_id)
		VALUES (?, 'project', ?, ?, 'null', 1, 1, ?)`, NewID(), project.ID, "tasks."+task.ID+".pausedQuestion", s.DeviceID); err != nil {
		t.Fatal(err)
	}
	for value, want := range map[string]string{
		"null": "",
		`{"request":{"questions":[{"question":"Which?","options":[{"label":"A"},{"label":"B"}]},{"question":"Why?","options":[]}]}}`: "Which? (A / B)\nWhy?",
	} {
		if _, err := s.db.Exec("UPDATE settings SET value = ?", value); err != nil {
			t.Fatal(err)
		}
		if got, err := s.PausedQuestion(task); err != nil || got != want {
			t.Errorf("got %q, %v; want %q", got, err, want)
		}
	}
}

func TestProjectNamedRefusesToGuess(t *testing.T) {
	s, err := OpenPath(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var ids []string
	for _, name := range []string{"app", "twin", "Twin"} {
		p, err := s.CreateProject(name, t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, p.ID)
	}
	for name, want := range map[string]string{"APP": ids[0], ids[2]: ids[2], "twin": "", "ap": ""} {
		if got, err := s.ProjectNamed(name); got.ID != want || (err == nil) != (want != "") {
			t.Errorf("%s gave %v, %v", name, got, err)
		}
	}
}

func TestNewProjectsCopyTheDefaults(t *testing.T) {
	s, err := OpenPath(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	const defaults = `{"enabled":true,"conventionalCommits":true}`
	if _, err := s.db.Exec(`INSERT INTO settings (id, scope, key, value, created_at, updated_at, device_id)
		VALUES (?, 'app', 'projects.defaults', ?, 1, 1, ?)`, NewID(), defaults, s.DeviceID); err != nil {
		t.Fatal(err)
	}
	project, err := s.CreateProject("app", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var got string
	if err := s.db.QueryRow(`SELECT value FROM settings WHERE scope = 'project' AND project_id = ?
		AND key = 'execution.worktree'`, project.ID).Scan(&got); err != nil || got != defaults {
		t.Errorf("got %q, %v; want %q", got, err, defaults)
	}
}
