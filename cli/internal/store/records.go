package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// GeneralID is the built-in project for work outside a repository.
const GeneralID = "01a15bc1-f400-7529-9f16-c16b4dcfff07"

const (
	Draft     = "draft"
	Queued    = "queued"
	Working   = "working"
	NeedsYou  = "needs_input"
	Review    = "pending_approval"
	Done      = "done"
	Question  = "question"
	Approval  = "permission"
	SignIn    = "auth"
	Running   = "running"
	Exited    = "exited"
	Completed = "completed"
	Failed    = "error"
	Cancelled = "cancelled"
	Crashed   = "crashed"
)

type Project struct {
	ID, Name, Path string
}

type Task struct {
	EpicID                                              string // Empty when the task isn't in an epic.
	ID, ProjectID, Project, Title, Body, Status, Reason string
	// Model and Effort belong to Provider. They're empty to use the agent's own default.
	Provider, Model, Effort string
	PermissionMode          string // Explicit mode for Provider, read from task settings.
	CreatedAt, UpdatedAt    int64
	// Forked tasks start from another conversation, which only the desktop app can copy.
	Forked bool
	// WaitingFor names the unfinished tasks this one depends on. The desktop app sets what it needs.
	WaitingFor string
	// The latest run; empty when the task never started.
	Run Run
}

// Epic is a titled collection of tasks in one project. The desktop app edits them.
type Epic struct {
	ID, ProjectID, Project, Title, Body string
	Branch                              string // The branch its tasks start from and merge into. Empty without one.
}

type Run struct {
	ID, TaskID, Provider, SessionID, Status string
	// External runs belong to a session outside the desktop app.
	External  bool
	UpdatedAt int64
}

func (r Run) Active() bool { return r.ID != "" && r.Status != Exited }

func (c *Conn) Projects() ([]Project, error) {
	rows, err := c.q.Query(`SELECT p.id, p.name, COALESCE(l.repo_path, '') FROM projects p
		LEFT JOIN project_device_local l ON l.project_id = p.id AND l.device_id = ?
		WHERE p.deleted_at IS NULL ORDER BY p.id = ? DESC, p.name COLLATE NOCASE`, c.DeviceID, GeneralID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []Project
	for rows.Next() {
		var p Project
		if err := rows.Scan(&p.ID, &p.Name, &p.Path); err != nil {
			return nil, err
		}
		list = append(list, p)
	}
	return list, rows.Err()
}

// ProjectNamed finds a project by its name or ID.
func (c *Conn) ProjectNamed(name string) (Project, error) {
	list, err := c.Projects()
	if err != nil {
		return Project{}, err
	}
	var found []Project
	var names []string
	for _, p := range list {
		if p.ID == name {
			return p, nil
		}
		if strings.EqualFold(p.Name, name) {
			found = append(found, p)
		}
		names = append(names, p.Name)
	}
	switch len(found) {
	case 1:
		return found[0], nil
	case 0:
		return Project{}, fmt.Errorf("no project is named %q. Your projects: %s", name, strings.Join(names, ", "))
	}
	var ids []string
	for _, p := range found {
		ids = append(ids, p.ID+" ("+p.Path+")")
	}
	return Project{}, fmt.Errorf("more than one project is named %q. Use an ID: %s", name, strings.Join(ids, ", "))
}

// General returns the built-in project, creating it when the desktop app hasn't.
func (c *Conn) General() (Project, error) {
	list, err := c.Projects()
	if err != nil {
		return Project{}, err
	}
	for _, p := range list {
		if p.ID == GeneralID && p.Path != "" {
			return p, nil
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return Project{}, err
	}
	path := filepath.Join(home, ".bottleneck", "app")
	if err := os.MkdirAll(path, 0o755); err != nil {
		return Project{}, err
	}
	return c.saveProject(Project{GeneralID, "General", path})
}

// CreateProject adds a project for a Git repository, with the user's defaults for new projects.
func (c *Conn) CreateProject(name, path string) (Project, error) {
	p, err := c.saveProject(Project{NewID(), name, path})
	if err != nil {
		return p, err
	}
	// The desktop app's defaults for new projects, from Settings → Projects.
	defaults, err := c.Setting("projects.defaults")
	if err != nil || defaults == "" {
		return p, err
	}
	return p, c.setTaskSetting(p.ID, "execution.worktree", defaults)
}

func (c *Conn) saveProject(p Project) (Project, error) {
	at := now()
	if _, err := c.q.Exec(`INSERT INTO projects (id, name, default_branch, created_at, updated_at, device_id)
		VALUES (?, ?, NULL, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET deleted_at = NULL, updated_at = MAX(excluded.updated_at, projects.updated_at + 1)`,
		p.ID, p.Name, at, at, c.DeviceID); err != nil {
		return p, err
	}
	if _, err := c.q.Exec(`INSERT INTO project_device_local (project_id, device_id, repo_path, updated_at)
		VALUES (?, ?, ?, ?) ON CONFLICT(project_id, device_id) DO NOTHING`, p.ID, c.DeviceID, p.Path, at); err != nil {
		return p, err
	}
	return p, c.log("project", p.ID, at)
}

const runColumns = `COALESCE(r.id, ''), COALESCE(r.provider, ''), COALESCE(r.session_id, ''), COALESCE(r.status, ''),
	COALESCE(json_extract(r.extra, '$.origin') = 'external', 0), COALESCE(r.updated_at, 0)`

const taskQuery = `SELECT t.id, t.project_id, p.name, t.title, t.body, t.status, COALESCE(t.needs_input_reason, ''),
	COALESCE(t.provider, ''), COALESCE(t.model, ''), COALESCE(t.effort_level, ''),
	COALESCE((SELECT json_extract(s.value, '$.mode') FROM settings s WHERE s.scope = 'project'
		AND COALESCE(s.project_id, '') = t.project_id AND s.key = 'tasks.' || t.id || '.permissionMode'
		AND s.deleted_at IS NULL AND json_extract(s.value, '$.provider') = t.provider
		AND json_type(s.value, '$.mode') = 'text'), ''),
	t.created_at, t.updated_at, COALESCE(json_extract(t.extra, '$.epicId'), ''), json_type(t.extra, '$.forkedFrom') IS NOT NULL,
	COALESCE((SELECT group_concat(d.title, ', ') FROM tasks d WHERE d.deleted_at IS NULL AND d.status != 'done'
		AND d.id IN (SELECT value FROM json_each(t.extra, '$.dependsOn'))), ''), ` + runColumns + `
	FROM tasks t JOIN projects p ON p.id = t.project_id
	LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE task_id = t.id AND deleted_at IS NULL
		AND NOT (runs.status = 'exited' AND EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id AND e.run_id = runs.id
			AND e.kind = 'run.started' AND json_extract(e.data, '$.separate') = 1))
		ORDER BY created_at DESC, id DESC LIMIT 1)
	WHERE t.deleted_at IS NULL`

func scanTask(row interface{ Scan(...any) error }) (Task, error) {
	var t Task
	err := row.Scan(&t.ID, &t.ProjectID, &t.Project, &t.Title, &t.Body, &t.Status, &t.Reason, &t.Provider, &t.Model, &t.Effort,
		&t.PermissionMode, &t.CreatedAt, &t.UpdatedAt, &t.EpicID, &t.Forked, &t.WaitingFor,
		&t.Run.ID, &t.Run.Provider, &t.Run.SessionID, &t.Run.Status, &t.Run.External, &t.Run.UpdatedAt)
	t.Run.TaskID = t.ID
	return t, err
}

// Tasks lists every open task, plus the most recently finished ones. It leaves out the desktop
// app's agent conversation, which is saved as a marked task.
func (c *Conn) Tasks(finished int) ([]Task, error) {
	return c.tasks(` AND json_type(t.extra, '$.conversation') IS NULL AND (t.status != 'done' OR t.id IN (SELECT id FROM tasks
		WHERE status = 'done' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT ?))`, finished)
}

// tasks lists the tasks matching a filter, the most recently active first.
func (c *Conn) tasks(filter string, args ...any) ([]Task, error) {
	rows, err := c.q.Query(taskQuery+filter+" ORDER BY t.updated_at DESC, t.created_at DESC, t.id DESC", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []Task
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, t)
	}
	return list, rows.Err()
}

// Task returns nil when the task doesn't exist or is archived or deleted.
func (c *Conn) Task(id string) (*Task, error) {
	return optional(scanTask(c.q.QueryRow(taskQuery+" AND t.id = ?", id)))
}

// Epic returns nil when the epic doesn't exist.
func (c *Conn) Epic(id string) (*Epic, error) {
	list, err := c.epics(" AND e.id = ?", id)
	if err != nil || len(list) == 0 {
		return nil, err
	}
	return &list[0], nil
}

// Epics lists every epic, oldest first. A project ID limits it to one project.
func (c *Conn) Epics(project string) ([]Epic, error) {
	return c.epics(" AND ?1 IN ('', e.project_id) AND p.deleted_at IS NULL", project)
}

func (c *Conn) epics(filter string, args ...any) ([]Epic, error) {
	rows, err := c.q.Query(`SELECT e.id, e.project_id, p.name, e.title, e.body, COALESCE(json_extract(e.extra, '$.branch'), '')
		FROM epics e JOIN projects p ON p.id = e.project_id WHERE e.deleted_at IS NULL`+filter+" ORDER BY e.created_at, e.id", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []Epic
	for rows.Next() {
		var e Epic
		if err := rows.Scan(&e.ID, &e.ProjectID, &e.Project, &e.Title, &e.Body, &e.Branch); err != nil {
			return nil, err
		}
		list = append(list, e)
	}
	return list, rows.Err()
}

// EpicNamed finds an epic by its title or ID. A project ID limits it to one project.
func (c *Conn) EpicNamed(name, project string) (*Epic, error) {
	list, err := c.Epics("")
	if err != nil {
		return nil, err
	}
	var found []Epic
	var titles, ids []string
	for _, e := range list {
		inside := project == "" || e.ProjectID == project
		if strings.EqualFold(e.ID, name) {
			if !inside {
				return nil, fmt.Errorf("the epic “%s” belongs to the project %s. A task and its epic must share a project", e.Title, e.Project)
			}
			return &e, nil
		}
		if !inside {
			continue
		}
		if strings.EqualFold(e.Title, name) {
			found = append(found, e)
			ids = append(ids, e.ID+" ("+e.Project+")")
		}
		titles = append(titles, e.Title)
	}
	switch {
	case len(found) == 1:
		return &found[0], nil
	case len(found) > 1:
		return nil, fmt.Errorf("more than one epic is titled %q. Use an ID: %s", name, strings.Join(ids, ", "))
	case len(titles) == 0:
		return nil, fmt.Errorf("no epic is titled %q, and there are none to choose from. Create one in the desktop app", name)
	}
	return nil, fmt.Errorf("no epic is titled %q. Choices: %s", name, strings.Join(titles, ", "))
}

// EpicTasks lists every task in an epic, including all the finished ones.
func (c *Conn) EpicTasks(id string) ([]Task, error) {
	return c.tasks(" AND json_extract(t.extra, '$.epicId') = ?", id)
}

// TaskForSession finds the task whose run used this agent session.
func (c *Conn) TaskForSession(provider, session string) (*Task, error) {
	return optional(scanTask(c.q.QueryRow(taskQuery+` AND t.id = (SELECT task_id FROM runs
		WHERE provider = ? AND session_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1)`, provider, session)))
}

func optional(t Task, err error) (*Task, error) {
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

func (c *Conn) CreateTask(projectID, title, body, provider, model, effort string) (*Task, error) {
	at, id := now(), NewID()
	if _, err := c.q.Exec(`INSERT INTO tasks (id, project_id, title, body, status, provider, model, effort_level, created_at, updated_at, device_id)
		VALUES (?, ?, ?, ?, 'draft', NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), ?, ?, ?)`, id, projectID, title, body, provider, model, effort, at, at, c.DeviceID); err != nil {
		return nil, err
	}
	if err := c.log("task", id, at); err != nil {
		return nil, err
	}
	if err := c.AddEvent(id, "", "task.created", "Task created", nil); err != nil {
		return nil, err
	}
	return c.Task(id)
}

// ArchiveTask records the same tombstone and event as the desktop app. Call it in a transaction.
func (c *Conn) ArchiveTask(t *Task) error {
	active, err := c.HasActiveRun(t.ID)
	if err != nil {
		return err
	}
	if active || t.Status == Queued {
		return errors.New("wait for the agent to finish, or stop it, before archiving the task")
	}
	at := max(now(), t.UpdatedAt+1)
	err = c.q.QueryRow(`UPDATE tasks SET deleted_at = ?1, updated_at = updated_at + 1
		WHERE id = ?2 AND deleted_at IS NULL RETURNING deleted_at`, at, t.ID).Scan(&at)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := c.log("task", t.ID, at); err != nil {
		return err
	}
	return c.AddEvent(t.ID, "", "task.archived", "Task archived", nil)
}

// TaskArchived distinguishes an archive from a legacy deletion during worktree cleanup.
func (c *Conn) TaskArchived(id string) (bool, error) {
	var archived bool
	err := c.q.QueryRow(`SELECT EXISTS (SELECT 1 FROM events
		WHERE task_id = ? AND kind = 'task.archived' AND deleted_at IS NULL)`, id).Scan(&archived)
	return archived, err
}

func (c *Conn) HasActiveRun(id string) (bool, error) {
	var active bool
	err := c.q.QueryRow(`SELECT EXISTS (SELECT 1 FROM runs
		WHERE task_id = ? AND status != 'exited' AND deleted_at IS NULL)`, id).Scan(&active)
	return active, err
}

// prompt is what a draft will send. Its title stands in for an empty body.
func (t Task) prompt() string {
	if strings.TrimSpace(t.Body) != "" {
		return t.Body
	}
	return t.Title
}

// converses tells whether a status change is part of the task's conversation: a
// run that was requested, started, or ended, or an agent asking for something.
// Without a reason, a person moved the task to Needs input. The desktop app's
// continuesConversation must match.
func converses(from, to, reason string) bool {
	return to == Queued || to == Working || from == Working || reason != ""
}

// Touch brings a task's time to now for a message or run that leaves its status
// alone. Other changes add 1 ms, so the task keeps its place.
func (c *Conn) Touch(t *Task) error {
	at := max(now(), t.UpdatedAt+1)
	if _, err := c.q.Exec("UPDATE tasks SET updated_at = ? WHERE id = ?", at, t.ID); err != nil {
		return err
	}
	t.UpdatedAt = at
	return c.log("task", t.ID, at)
}

// SetStatus moves a task. It does nothing when the task is already there.
func (c *Conn) SetStatus(t *Task, status, reason string) error {
	return c.setStatus(t, status, reason, false)
}

func (c *Conn) setStatus(t *Task, status, reason string, assigned bool) error {
	if t.Status == status && t.Reason == reason {
		return nil
	}
	at := t.UpdatedAt + 1
	if converses(t.Status, status, reason) {
		at = max(now(), at)
	}
	// The desktop app's board column was chosen for the old status, so its board places the card again.
	if _, err := c.q.Exec(`UPDATE tasks SET status = ?1, needs_input_reason = NULLIF(?2, ''), updated_at = ?3,
		extra = CASE WHEN status = ?1 THEN extra ELSE json_remove(extra, '$.placement') END WHERE id = ?4`,
		status, reason, at, t.ID); err != nil {
		return err
	}
	if err := c.log("task", t.ID, max(now(), at)); err != nil {
		return err
	}
	data := map[string]any{"from": t.Status, "to": status, "needsInputReason": nil}
	if reason != "" {
		data["needsInputReason"] = reason
	}
	if assigned {
		data["agentAssigned"] = true
	}
	t.Status, t.Reason, t.UpdatedAt = status, reason, at
	return c.AddEvent(t.ID, "", "task.status_changed", "Moved to "+strings.ReplaceAll(status, "_", " "), data)
}

// Assign records which agent a task uses. The previous agent's model and effort don't carry over.
func (c *Conn) Assign(t *Task, provider string) error {
	if t.Provider == provider {
		return nil
	}
	at := t.UpdatedAt + 1 // Not activity, so the task keeps its place.
	if _, err := c.q.Exec("UPDATE tasks SET provider = ?, model = NULL, effort_level = NULL, updated_at = ? WHERE id = ?", provider, at, t.ID); err != nil {
		return err
	}
	fields := []string{"provider"}
	if t.Model != "" {
		fields = append(fields, "model")
	}
	if t.Effort != "" {
		fields = append(fields, "effortLevel")
	}
	t.Provider, t.Model, t.Effort, t.UpdatedAt = provider, "", "", at
	t.PermissionMode = ""
	if err := c.log("task", t.ID, max(now(), at)); err != nil {
		return err
	}
	return c.AddEvent(t.ID, "", "task.updated", "Task updated", map[string]any{"fields": fields})
}

// Edit saves changes to what a task will run. The caller adds the event, once
// it's done editing.
func (c *Conn) Edit(t *Task) error {
	saved, err := c.Task(t.ID)
	if err != nil {
		return err
	}
	at := t.UpdatedAt + 1
	// Only a draft's prompt is part of the conversation.
	if saved != nil && saved.Status == Draft && saved.prompt() != t.prompt() {
		at = max(now(), at)
	}
	// Tasks it depends on stay behind in the other project.
	if saved != nil && saved.ProjectID != t.ProjectID {
		if _, err := c.q.Exec("UPDATE tasks SET extra = json_remove(extra, '$.dependsOn') WHERE id = ?", t.ID); err != nil {
			return err
		}
		t.WaitingFor = ""
	}
	if _, err := c.q.Exec(`UPDATE tasks SET project_id = ?, title = ?, body = ?, provider = NULLIF(?, ''), model = NULLIF(?, ''),
		effort_level = NULLIF(?, ''), updated_at = ? WHERE id = ?`, t.ProjectID, t.Title, t.Body, t.Provider, t.Model, t.Effort, at, t.ID); err != nil {
		return err
	}
	t.UpdatedAt = at
	return c.log("task", t.ID, max(now(), at))
}

func modeKey(taskID string) string { return "tasks." + taskID + ".permissionMode" }

type savedMode struct {
	Provider string `json:"provider"`
	Mode     string `json:"mode"`
}

// Mode is the permission mode chosen for a task, here or in the desktop app. It's
// "" when there isn't one for this agent.
func (c *Conn) Mode(t *Task, provider string) (string, error) {
	var value string
	err := c.q.QueryRow("SELECT value FROM settings WHERE scope = 'project' AND project_id = ? AND key = ? AND deleted_at IS NULL",
		t.ProjectID, modeKey(t.ID)).Scan(&value)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	var saved savedMode
	if json.Unmarshal([]byte(value), &saved) != nil || saved.Provider != provider {
		return "", nil
	}
	return saved.Mode, nil
}

// SetMode saves a task's permission mode where the desktop app keeps it.
func (c *Conn) SetMode(t *Task, provider, mode string) error {
	value := "null"
	if mode != "" {
		encoded, err := json.Marshal(savedMode{provider, mode})
		if err != nil {
			return err
		}
		value = string(encoded)
	}
	if err := c.setTaskSetting(t.ProjectID, modeKey(t.ID), value); err != nil {
		return err
	}
	t.PermissionMode = ""
	if provider == t.Provider {
		t.PermissionMode = mode
	}
	return nil
}

func (c *Conn) setTaskSetting(project, key, value string) error {
	at := now()
	var id string
	if err := c.q.QueryRow(`INSERT INTO settings (id, scope, project_id, key, value, created_at, updated_at, device_id)
		VALUES (?, 'project', ?, ?, ?, ?, ?, ?)
		ON CONFLICT(scope, COALESCE(project_id, ''), key) DO UPDATE SET value = excluded.value, deleted_at = NULL,
			updated_at = MAX(excluded.updated_at, settings.updated_at + 1)
		RETURNING id, updated_at`, NewID(), project, key, value, at, at, c.DeviceID).Scan(&id, &at); err != nil {
		return err
	}
	return c.log("setting", id, at)
}

func (c *Conn) AddEvent(taskID, runID, kind, message string, data map[string]any) error {
	if data == nil {
		data = map[string]any{}
	}
	encoded, err := json.Marshal(data)
	if err != nil {
		return err
	}
	at, id := now(), NewID()
	if _, err := c.q.Exec(`INSERT INTO events (id, task_id, run_id, kind, message, data, created_at, updated_at, device_id)
		VALUES (?, ?, NULLIF(?, ''), ?, ?, ?, ?, ?, ?)`, id, taskID, runID, kind, message, string(encoded), at, at, c.DeviceID); err != nil {
		return err
	}
	return c.log("event", id, at)
}

func processKey(runID string) string { return "execution.process." + runID }

// Process is the agent process recorded for a run, or 0.
func (c *Conn) Process(r Run) (int, error) {
	value, err := c.Meta(processKey(r.ID))
	pid, _ := strconv.Atoi(value)
	return pid, err
}

// StartRun records a turn in a session that Bottleneck's desktop app doesn't own.
func (c *Conn) StartRun(t *Task, provider, model, session, prompt string, pid int) error {
	if model == "" {
		model = "cli-default"
	}
	continuation := t.Run.ID != ""
	at, id := now(), NewID()
	if _, err := c.q.Exec(`INSERT INTO runs (id, task_id, provider, model, effort, session_id, started_at, status, created_at, updated_at, device_id, extra)
		VALUES (?, ?, ?, ?, '{"level":null,"maxTurns":null,"maxCostUsd":null,"maxTokens":null}', ?, ?, 'running', ?, ?, ?, '{"origin":"external"}')`,
		id, t.ID, provider, model, session, at, at, at, c.DeviceID); err != nil {
		return err
	}
	if err := c.log("run", id, at); err != nil {
		return err
	}
	if pid > 0 {
		if err := c.SetMeta(processKey(id), strconv.Itoa(pid)); err != nil {
			return err
		}
	}
	t.Run = Run{ID: id, TaskID: t.ID, Provider: provider, SessionID: session, Status: Running, External: true}
	return c.AddEvent(t.ID, id, "run.started", "Started in a terminal",
		map[string]any{"continuation": continuation, "prompt": prompt, "agentAssigned": true})
}

// SetRunStatus switches a live run between running and waiting for the user.
func (c *Conn) SetRunStatus(r *Run, status string) error {
	if r.Status == status {
		return nil
	}
	at := now()
	if _, err := c.q.Exec("UPDATE runs SET status = ?, updated_at = MAX(?, updated_at + 1) WHERE id = ?", status, at, r.ID); err != nil {
		return err
	}
	r.Status = status
	return c.log("run", r.ID, at)
}

// FinishRun ends a turn. message is the agent's last reply, or why it stopped.
func (c *Conn) FinishRun(r *Run, reason, message string) error {
	at := now()
	if _, err := c.q.Exec(`UPDATE runs SET status = 'exited', exit_reason = ?, finished_at = MAX(?, started_at),
		updated_at = MAX(?, updated_at + 1) WHERE id = ?`, reason, at, at, r.ID); err != nil {
		return err
	}
	r.Status = Exited
	if err := c.log("run", r.ID, at); err != nil {
		return err
	}
	if err := c.DeleteMeta(processKey(r.ID)); err != nil {
		return err
	}
	return c.AddEvent(r.TaskID, r.ID, "run.exited", message, nil)
}

// ActiveExternal lists live outside runs on this computer with their process IDs.
func (c *Conn) ActiveExternal() (map[string]int, error) {
	rows, err := c.q.Query(`SELECT r.task_id, COALESCE(CAST(m.value AS INTEGER), 0) FROM runs r
		LEFT JOIN meta m ON m.key = 'execution.process.' || r.id
		WHERE r.status != 'exited' AND r.deleted_at IS NULL AND r.device_id = ? AND json_extract(r.extra, '$.origin') = 'external'`, c.DeviceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := map[string]int{}
	for rows.Next() {
		var id string
		var pid int
		if err := rows.Scan(&id, &pid); err != nil {
			return nil, err
		}
		list[id] = pid
	}
	return list, rows.Err()
}

// LastMessage is what the agent most recently said or asked.
func (c *Conn) LastMessage(taskID string) (string, error) {
	var message string
	err := c.q.QueryRow(`SELECT message FROM events WHERE task_id = ? AND deleted_at IS NULL AND message != ''
		AND kind IN ('agent.message', 'agent.question', 'run.exited') ORDER BY id DESC LIMIT 1`, taskID).Scan(&message)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return message, err
}

func anyOpen(list []Worktree) bool {
	for _, w := range list {
		if !w.Merged {
			return true
		}
	}
	return false
}

// Folder is where a task's agent works: its worktree if it has one, else the project folder.
func (c *Conn) Folder(t *Task) (string, error) {
	list, err := c.Worktrees(t.ID)
	if err != nil {
		return "", err
	}
	// One that merged is still used while the task's other directories wait to.
	if len(list) > 0 && !list[0].Extra && !(list[0].Merged && !anyOpen(list)) {
		folder := list[0].Folder()
		if info, err := os.Stat(folder); err == nil && info.IsDir() {
			return folder, nil
		}
	}
	var path string
	err = c.q.QueryRow(`SELECT l.worktree_path FROM artifacts a JOIN artifact_device_local l ON l.artifact_id = a.id AND l.device_id = ?
		WHERE a.task_id = ? AND a.kind = 'worktree' AND l.source_path IS NULL LIMIT 1`, c.DeviceID, t.ID).Scan(&path)
	if err == nil {
		// Falling back to the project folder would edit files the user kept separate.
		return "", errors.New("this task's worktree was removed. Reply in the desktop app to continue it in a new one")
	} else if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	err = c.q.QueryRow("SELECT repo_path FROM project_device_local WHERE project_id = ? AND device_id = ?", t.ProjectID, c.DeviceID).Scan(&path)
	if errors.Is(err, sql.ErrNoRows) {
		return "", errors.New("this project has no folder on this computer")
	}
	return path, err
}
