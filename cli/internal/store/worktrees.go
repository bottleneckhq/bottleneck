package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
)

// Worktree is one of the Git worktrees the desktop app made for a task.
type Worktree struct {
	ID, TaskID, Path, Branch, Base string
	// Directory names the extra directory it was made from; empty for the project folder.
	Directory string
	Extra     bool
	// Origin is the original folder it was made from.
	Origin string
	// GitDir is its registration inside the repository. Older worktrees don't have one saved.
	GitDir string
	// Prefix is the original folder's place inside its repository, where agents and checks run.
	Prefix string
	// Copied lists files copied from the original folder, which are never part of the changes.
	Copied     []string
	BaseCommit string
	// Ready is false while the desktop app is still setting it up.
	Ready bool
	// Check must succeed before merging. Empty runs nothing.
	ConventionalCommits bool
	Check               string
	Merged              bool
	// Discarded means its task was finished without merging it.
	Discarded bool
	cleaned   bool
}

// Worktrees lists the task's newest worktree on this computer for each original
// folder, leaving out those already removed.
func (c *Conn) Worktrees(taskID string) ([]Worktree, error) {
	return c.worktrees(taskID, false)
}

// WorktreeHistory includes the task's merged worktrees after cleanup, so an
// agent can still see which branch received the work.
func (c *Conn) WorktreeHistory(taskID string) ([]Worktree, error) {
	return c.worktrees(taskID, true)
}

func (c *Conn) worktrees(taskID string, includeMerged bool) ([]Worktree, error) {
	rows, err := c.q.Query(`SELECT a.id, a.task_id, l.worktree_path, json_extract(a.data, '$.branchName'), json_extract(a.data, '$.baseBranch'),
		COALESCE(json_extract(a.data, '$.directory'), ''), l.source_path IS NOT NULL, COALESCE(l.source_path, p.repo_path, ''), COALESCE(m.value, ''),
		json_extract(a.data, '$.mergedCommit') IS NOT NULL,
		EXISTS (SELECT 1 FROM events e WHERE e.task_id = a.task_id AND e.kind = 'workspace.discarded'
			AND e.deleted_at IS NULL AND json_extract(e.data, '$.artifactId') = a.id),
		m.value IS NOT NULL AND m.value = '',
		COALESCE((SELECT e.data FROM events e WHERE e.task_id = a.task_id
			AND e.kind IN ('workspace.created', 'workspace.staged', 'workspace.restored') AND e.deleted_at IS NULL
			AND json_extract(e.data, '$.artifactId') = a.id ORDER BY e.id DESC LIMIT 1), '{}'),
		COALESCE((SELECT value FROM settings WHERE scope = 'project' AND key = 'execution.worktree' AND deleted_at IS NULL
			AND project_id = (SELECT project_id FROM tasks WHERE id = a.task_id)), '{}')
		FROM artifacts a
		JOIN artifact_device_local l ON l.artifact_id = a.id AND l.device_id = ?1
		LEFT JOIN meta m ON m.key = 'worktree-git-dir:' || a.id
		-- The task can have moved to another project since.
		LEFT JOIN project_device_local p ON p.device_id = ?1 AND p.project_id = COALESCE(
			(SELECT json_extract(e.data, '$.projectId') FROM events e WHERE e.task_id = a.task_id
				AND e.kind IN ('workspace.created', 'workspace.staged', 'workspace.restored') AND e.deleted_at IS NULL
				AND json_extract(e.data, '$.artifactId') = a.id ORDER BY e.id DESC LIMIT 1),
			(SELECT project_id FROM tasks WHERE id = a.task_id))
		WHERE a.kind = 'worktree' AND a.deleted_at IS NULL AND a.task_id = ?2
		AND a.id = (SELECT MAX(b.id) FROM artifacts b JOIN artifact_device_local k ON k.artifact_id = b.id AND k.device_id = ?1
			WHERE b.kind = 'worktree' AND b.deleted_at IS NULL AND b.task_id = a.task_id AND k.source_path IS l.source_path)
		ORDER BY l.source_path IS NOT NULL, a.id`, c.DeviceID, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []Worktree
	for rows.Next() {
		var w Worktree
		var made, config string
		if err := rows.Scan(&w.ID, &w.TaskID, &w.Path, &w.Branch, &w.Base, &w.Directory, &w.Extra, &w.Origin, &w.GitDir,
			&w.Merged, &w.Discarded, &w.cleaned, &made, &config); err != nil {
			return nil, err
		}
		w.describe(made, config)
		if !w.cleaned || includeMerged && w.Merged {
			list = append(list, w)
		}
	}
	return list, rows.Err()
}

// Finish marks a task done. Its unmerged worktrees are marked for removal in the
// same step, so the desktop app can finish the job if this program is stopped.
func (c *Conn) Finish(t *Task) error {
	if t.Status == Done {
		return nil
	}
	list, err := c.Worktrees(t.ID)
	if err != nil {
		return err
	}
	if err := c.SetStatus(t, Done, ""); err != nil {
		return err
	}
	for _, w := range list {
		if w.Merged {
			continue
		}
		if err := c.AddEvent(t.ID, "", "workspace.discarded", "Discarding "+w.Branch+w.In()+" without merging",
			map[string]any{"artifactId": w.ID}); err != nil {
			return err
		}
	}
	return nil
}

// WorktreeRemoved records that a worktree's folder and branch are gone.
func (c *Conn) WorktreeRemoved(w Worktree) error {
	at := now()
	var updated int64
	err := c.q.QueryRow(`UPDATE artifacts SET deleted_at = ?1, updated_at = MAX(?1, updated_at + 1)
		WHERE id = ?2 AND deleted_at IS NULL AND json_extract(data, '$.mergedCommit') IS NULL RETURNING updated_at`, at, w.ID).Scan(&updated)
	key := "worktree-git-dir:" + w.ID
	if errors.Is(err, sql.ErrNoRows) {
		if !w.Merged {
			return nil // The desktop app got there first.
		}
		// Merged ones stay on record. An empty value says the folder was removed.
		return c.SetMeta(key, "")
	}
	if err != nil {
		return err
	}
	if err := c.DeleteMeta(key); err != nil {
		return err
	}
	return c.log("artifact", w.ID, updated)
}

// describe fills in what the app recorded when it made the worktree, and the
// project's worktree settings.
func (w *Worktree) describe(made, config string) {
	var event struct {
		Prefix, BaseCommit string
		Preparing          bool
		Copied             *[]string
	}
	json.Unmarshal([]byte(made), &event)
	type setup struct {
		CheckCommand string
		CopyFiles    []string
	}
	var project struct {
		setup
		ConventionalCommits bool
		Directories         map[string]setup
	}
	json.Unmarshal([]byte(config), &project)
	w.ConventionalCommits = project.ConventionalCommits
	chosen := project.setup
	if w.Directory != "" {
		chosen = project.Directories[w.Directory]
	}
	w.Prefix, w.BaseCommit, w.Ready, w.Check = event.Prefix, event.BaseCommit, !event.Preparing, strings.TrimSpace(chosen.CheckCommand)
	// Older worktrees didn't record what was copied. Protect the configured files.
	copied := chosen.CopyFiles
	if event.Copied != nil {
		copied = *event.Copied
	}
	for _, file := range copied {
		if file = strings.TrimSpace(file); file != "" {
			w.Copied = append(w.Copied, filepath.ToSlash(filepath.Join(w.Prefix, file)))
		}
	}
}

// Folder is where work in the worktree happens.
func (w Worktree) Folder() string { return filepath.Join(w.Path, w.Prefix) }

// In names an extra directory in a message. The project folder needs no name.
func (w Worktree) In() string {
	if w.Directory == "" {
		return ""
	}
	return " in " + w.Directory
}

// WorktreeCommit is the last commit recorded for a worktree.
func (c *Conn) WorktreeCommit(w Worktree) (string, error) {
	var id sql.NullString
	err := c.q.QueryRow(`SELECT json_extract(data, '$.commit') FROM events WHERE task_id = ? AND deleted_at IS NULL
		AND kind IN ('workspace.committed', 'workspace.moved') AND json_extract(data, '$.artifactId') = ? ORDER BY id DESC LIMIT 1`,
		w.TaskID, w.ID).Scan(&id)
	if err != nil && !errors.Is(err, sql.ErrNoRows) || id.String != "" {
		return id.String, err
	}
	return w.BaseCommit, nil
}

// SetMerged records the commit a worktree's changes landed in.
func (c *Conn) SetMerged(w Worktree, commit string) error {
	var updated int64
	err := c.q.QueryRow(`UPDATE artifacts SET data = json_set(data, '$.mergedCommit', ?), updated_at = MAX(?, updated_at + 1)
		WHERE id = ? AND deleted_at IS NULL RETURNING updated_at`, commit, now(), w.ID).Scan(&updated)
	if err != nil {
		return err
	}
	return c.log("artifact", w.ID, updated)
}

// LastRequest is the last thing the user asked for after the first prompt.
func (c *Conn) LastRequest(taskID string) (string, error) {
	return c.text(`SELECT message FROM events WHERE task_id = ? AND kind = 'user.message' AND deleted_at IS NULL
		ORDER BY id DESC LIMIT 1`, taskID)
}

// PausedQuestion is the question the desktop app is holding for a task, with its choices.
// It's "" when there isn't one.
func (c *Conn) PausedQuestion(t *Task) (string, error) {
	value, err := c.text(`SELECT value FROM settings WHERE scope = 'project' AND project_id = ? AND key = ? AND deleted_at IS NULL`,
		t.ProjectID, "tasks."+t.ID+".pausedQuestion")
	if err != nil || value == "" {
		return "", err
	}
	var saved struct {
		Request struct {
			Questions []struct {
				Question string
				Options  []struct{ Label string }
			}
		}
	}
	// The app owns this value, so one it can't read is the same as none.
	if json.Unmarshal([]byte(value), &saved) != nil {
		return "", nil
	}
	var list []string
	for _, q := range saved.Request.Questions {
		var labels []string
		for _, o := range q.Options {
			labels = append(labels, o.Label)
		}
		if len(labels) > 0 {
			q.Question += " (" + strings.Join(labels, " / ") + ")"
		}
		list = append(list, q.Question)
	}
	return strings.Join(list, "\n"), nil
}

// NamedCommit prefers subjects from user-driven turns over merge recovery turns.
func (c *Conn) NamedCommit(taskID, since string) (string, error) {
	return c.text(`SELECT json_extract(exited.data, '$.commitMessage') AS message
		FROM events AS exited
		LEFT JOIN events AS started ON started.run_id = exited.run_id
		  AND started.kind = 'run.started' AND started.deleted_at IS NULL
		LEFT JOIN events AS last_reply ON last_reply.id = (
		  SELECT max(id) FROM events WHERE task_id = ?1 AND kind = 'user.message'
		    AND run_id IS NULL AND deleted_at IS NULL AND id > ?2 AND id < started.id
		)
		WHERE exited.task_id = ?1 AND exited.kind = 'run.exited'
		  AND exited.deleted_at IS NULL AND exited.id > ?2
		  AND json_extract(exited.data, '$.commitMessage') IS NOT NULL
		ORDER BY CASE WHEN json_extract(last_reply.data, '$.fromBottleneck') = 1
		  AND NOT EXISTS (
		    SELECT 1 FROM events AS reply
		    WHERE reply.task_id = ?1 AND reply.kind = 'user.message'
		      AND reply.run_id IS NULL AND reply.deleted_at IS NULL
		      AND reply.id <= last_reply.id
		      AND coalesce(json_extract(reply.data, '$.fromBottleneck'), 0) = 0
		      AND reply.id > coalesce((
		        SELECT max(id) FROM events WHERE task_id = ?1 AND kind = 'run.started'
				 AND deleted_at IS NULL AND id > ?2 AND id < last_reply.id
		      ), ?2)
		  ) THEN 1 ELSE 0 END, exited.id DESC LIMIT 1`, taskID, since)
}

func (c *Conn) text(query string, args ...any) (string, error) {
	var value string
	err := c.q.QueryRow(query, args...).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return value, err
}
