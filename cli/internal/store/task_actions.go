package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// LastProvider reads the provider of the latest run that actually started. A
// started task can be about to move to another one.
func (c *Conn) LastProvider(taskID string) (string, error) {
	return c.text(`SELECT provider FROM runs WHERE task_id = ? AND started_at IS NOT NULL
		AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`, taskID)
}

// Message is one entry in a task's conversation. Provider is empty when the user wrote it.
type Message struct {
	Kind, Provider, Text string
}

// History lists a task's conversation after its first prompt, oldest first. A
// finished turn is only its last reply, and one that stopped early has only its
// progress notes. The desktop app hands tasks to a new agent by the same rules.
func (c *Conn) History(taskID string) ([]Message, error) {
	rows, err := c.q.Query(`SELECT e.kind, COALESCE(r.provider, ''), COALESCE(e.message, '') FROM events e
		LEFT JOIN runs r ON r.id = e.run_id WHERE e.task_id = ? AND e.deleted_at IS NULL
		AND (e.kind IN ('user.message', 'user.answer', 'agent.handoff_summary')
			OR (e.kind = 'agent.message' AND r.exit_reason IS NOT 'completed')
			OR (e.kind = 'run.exited' AND r.exit_reason = 'completed'))
		ORDER BY e.id`, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []Message
	for rows.Next() {
		var m Message
		if err := rows.Scan(&m.Kind, &m.Provider, &m.Text); err != nil {
			return nil, err
		}
		if strings.HasPrefix(m.Kind, "user.") {
			m.Provider = "" // Typed in a terminal during a turn.
		}
		list = append(list, m)
	}
	return list, rows.Err()
}

// TaskAgent resolves the same defaults as the desktop app at first queue entry.
func (c *Conn) TaskAgent(t Task) (provider, model, effort string, err error) {
	type defaults struct {
		Provider, Model, EffortLevel string
	}
	read := func(scope, project string) (d defaults, err error) {
		value, err := c.text(`SELECT value FROM settings WHERE scope = ? AND COALESCE(project_id, '') = ?
			AND key = 'agent.defaults' AND deleted_at IS NULL`, scope, project)
		if err == nil {
			_ = json.Unmarshal([]byte(value), &d)
		}
		return d, err
	}
	project, err := read("project", t.ProjectID)
	if err != nil {
		return "", "", "", err
	}
	app, err := read("app", "")
	if err != nil {
		return "", "", "", err
	}
	first := func(values ...string) string {
		for _, value := range values {
			if trimmed := strings.TrimSpace(value); trimmed != "" {
				return trimmed
			}
		}
		return ""
	}
	provider = first(t.Provider, project.Provider, app.Provider, "codex")
	if project.Provider != "" && project.Provider != provider {
		project = defaults{}
	}
	if app.Provider != "" && app.Provider != provider {
		app = defaults{}
	}
	return provider, first(t.Model, project.Model, app.Model), first(t.Effort, project.EffortLevel, app.EffortLevel), nil
}

// Queue assigns the agent once and records the transition for the desktop dispatcher.
// The caller supplies the transaction used for the entire action.
func (c *Conn) Queue(t *Task) error {
	if t.Status == Queued {
		return nil
	}
	var assigned bool
	err := c.q.QueryRow(`SELECT EXISTS (SELECT 1 FROM events WHERE task_id = ?
		AND deleted_at IS NULL AND json_extract(data, '$.agentAssigned') = 1)`, t.ID).Scan(&assigned)
	if err != nil {
		return err
	}
	next := *t
	last, err := c.LastProvider(t.ID)
	if err != nil {
		return err
	}
	if last != "" {
		if next.Provider == "" {
			next.Provider = last
		}
	} else if !assigned {
		next.Provider, next.Model, next.Effort, err = c.TaskAgent(next)
		if err != nil {
			return err
		}
	}
	switch next.Provider {
	case "claude", "codex", "grok", "antigravity", "opencode":
	default:
		return fmt.Errorf("Bottleneck cannot run the %q provider", next.Provider)
	}
	if next.Provider == "opencode" {
		mode, err := c.Mode(t, next.Provider)
		if err != nil {
			return err
		}
		if mode != "openCodeNative" {
			return errors.New("OpenCode needs explicit permission to run without a sandbox. Set --permission-mode openCodeNative")
		}
	}
	if next.Provider != t.Provider || next.Model != t.Model || next.Effort != t.Effort {
		if err := c.Edit(&next); err != nil {
			return err
		}
	}
	if err := c.setStatus(&next, Queued, "", !assigned); err != nil {
		return err
	}
	*t = next
	return nil
}

// MoveTaskSettings carries the task's draft settings to its new project.
func (c *Conn) MoveTaskSettings(id, from, to string) error {
	for _, key := range []string{modeKey(id), "tasks." + id + ".execution", "tasks." + id + ".worktree"} {
		value, err := c.text(`SELECT value FROM settings WHERE scope = 'project' AND project_id = ?
			AND key = ? AND deleted_at IS NULL`, from, key)
		if err != nil {
			return err
		}
		if value != "" {
			if err := c.setTaskSetting(to, key, value); err != nil {
				return err
			}
		}
	}
	return nil
}

// Reply records the message for the desktop dispatcher. Replies to a busy task
// are picked up when its current turn finishes.
func (c *Conn) Reply(t *Task, message string) error {
	if t.Status == Draft {
		last, err := c.LastProvider(t.ID)
		if err != nil {
			return err
		}
		if last == "" {
			return errors.New("start this task before sending a follow-up")
		}
	}
	active, err := c.HasActiveRun(t.ID)
	if err != nil {
		return err
	}
	if !t.Run.External && (t.Status == NeedsYou || t.Status == Draft) {
		question, err := c.PausedQuestion(t)
		if err != nil {
			return err
		}
		if question != "" {
			return errors.New("answer this task's structured question in the desktop app")
		}
	}
	if t.Run.External && t.Run.Status == NeedsYou && !(t.Run.Provider == "codex" && t.Reason == Question) {
		// Match the board's handoff from a terminal stopped at a question or
		// permission request. A terminal that is still working keeps its turn.
		if err := c.FinishRun(&t.Run, Cancelled, "Continued in the desktop app."); err != nil {
			return err
		}
		active, err = c.HasActiveRun(t.ID)
		if err != nil {
			return err
		}
	}
	if err := c.AddEvent(t.ID, "", "user.message", message, nil); err != nil {
		return err
	}
	if active || t.Status == Working || t.Status == Queued {
		return c.Touch(t)
	}
	return c.Queue(t)
}

// HasLocalProject checks that this task can be picked up on this device.
func (c *Conn) HasLocalProject(t *Task) error {
	var path string
	err := c.q.QueryRow(`SELECT l.repo_path FROM project_device_local l JOIN projects p ON p.id = l.project_id
		WHERE p.deleted_at IS NULL AND l.project_id = ? AND l.device_id = ?`,
		t.ProjectID, c.DeviceID).Scan(&path)
	if errors.Is(err, sql.ErrNoRows) || err == nil && path == "" {
		return errors.New("this project has no folder on this computer")
	}
	return err
}
