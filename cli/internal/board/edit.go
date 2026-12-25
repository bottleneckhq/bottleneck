package board

import (
	"errors"
	"slices"
	"strings"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
	"github.com/bottleneckhq/bottleneck/cli/internal/track"
)

// edit is the task open in the composer, when it isn't a new one.
type edit struct {
	id      string
	saved   values   // As the task was last read or written.
	changed []string // The fields to report when editing ends.
}

// values is what the composer can change about a task.
type values struct {
	text, project, provider, model, effort, mode string
}

// editable reports whether a task's prompt is still unsent, so it can be changed.
func (m *model) editable(t *store.Task) bool {
	return t.Status == store.Draft && t.Run.ID == "" && !m.open[t.ID]
}

func (m *model) values(f *form) values {
	return values{f.input.Value(), f.projects[f.project].ID, f.provider, f.model, f.effort, m.formMode(f).ID}
}

func (m *model) formMode(f *form) agent.Mode {
	mode := m.agents.mode(f.provider)
	if f.edit == nil || mode.ID != "" {
		return mode
	}
	if id := m.agents.modes[f.provider]; slices.Contains(agent.TaskModes(f.provider), id) {
		label := accessLabel(id)
		if label == "" {
			label = id
		}
		return agent.Mode{ID: id, Label: label}
	}
	return mode
}

// restoreTask fills the composer with a task that hasn't started.
func (m *model) restoreTask(f *form, t *store.Task) {
	f.provider, f.model, f.effort = t.Provider, t.Model, t.Effort
	if f.provider == "" {
		f.provider = agent.Providers[0]
	}
	f.project = slices.IndexFunc(f.projects, func(p store.Project) bool { return p.ID == t.ProjectID })
	if f.project < 0 {
		// Its project was deleted. Saving mustn't move the task.
		f.project = len(f.projects)
		f.projects = append(slices.Clip(f.projects), store.Project{ID: t.ProjectID, Name: t.Project})
	}
	text := t.Body
	if strings.TrimSpace(text) == "" {
		text = t.Title
	}
	f.input.SetValue(text)
	mode, err := m.store.Mode(t, f.provider)
	m.check(err)
	// Show the task's saved mode. Only an explicit selection updates the preference.
	m.agents.modes[f.provider] = mode
	f.edit = &edit{id: t.ID}
	f.edit.saved = m.values(f)
}

// saveEdit writes what changed in the composer to its task. done records the
// change in the task's history, once, when editing ends.
func (m *model) saveEdit(done bool) bool {
	f := m.form
	e := f.edit
	now := m.values(f)
	if strings.TrimSpace(now.text) == "" {
		now.text = e.saved.text // A task can't be left without a prompt.
	}
	if now == e.saved && (!done || len(e.changed) == 0) {
		return true
	}
	changed := slices.Clone(e.changed)
	err := m.store.Tx(func(c *store.Conn) error {
		if now != e.saved {
			task, err := c.Task(e.id)
			if err != nil {
				return err
			}
			if task == nil || !m.editable(task) {
				return errors.New("this task has started or been removed, so your changes weren't saved")
			}
			before := *task
			// Only what changed here, to keep edits made elsewhere to the rest.
			if now.text != e.saved.text {
				title, body := track.Split(now.text)
				// A title that was written separately from the prompt stays.
				if first, _ := track.Split(task.Body); strings.TrimSpace(task.Body) != "" && first != task.Title {
					title, body = task.Title, strings.TrimSpace(now.text)
				}
				task.Title, task.Body = title, body
			}
			if now.project != e.saved.project {
				task.ProjectID = now.project
			}
			if now.provider != e.saved.provider || now.model != e.saved.model || now.effort != e.saved.effort {
				task.Provider, task.Model, task.Effort = now.provider, now.model, now.effort
			}
			if *task != before {
				if err := c.Edit(task); err != nil {
					return err
				}
			}
			// Modes are kept by project and agent, so moving either one moves it.
			moved := now.project != e.saved.project || now.provider != e.saved.provider
			if now.mode != e.saved.mode && !moved || moved && now.mode != "" {
				if err := c.SetMode(task, now.provider, now.mode); err != nil {
					return err
				}
			}
			for _, field := range []struct {
				name    string
				changed bool
			}{
				{"title", task.Title != before.Title},
				{"body", task.Body != before.Body},
				{"projectId", task.ProjectID != before.ProjectID},
				{"provider", task.Provider != before.Provider},
				{"model", task.Model != before.Model},
				{"effortLevel", task.Effort != before.Effort},
			} {
				if field.changed && !slices.Contains(changed, field.name) {
					changed = append(changed, field.name)
				}
			}
		}
		if done && len(changed) > 0 {
			return c.AddEvent(e.id, "", "task.updated", "Task updated", map[string]any{"fields": changed})
		}
		return nil
	})
	if !m.check(err) {
		return false
	}
	e.saved, e.changed = now, changed
	if done {
		e.changed = nil
	}
	m.check(m.load())
	return true
}
