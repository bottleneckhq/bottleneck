package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
	"github.com/bottleneckhq/bottleneck/cli/internal/track"
	"github.com/bottleneckhq/bottleneck/cli/internal/worktree"
)

var referencePattern = regexp.MustCompile(`(?i)^bottleneck-(task|epic)#([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$`)

// recordID reads a task or epic argument: a bare ID, or a reference of that kind.
func recordID(kind, argument string) (string, error) {
	match := referencePattern.FindStringSubmatch(argument)
	if match == nil {
		return argument, nil
	}
	if found := strings.ToLower(match[1]); found != kind {
		return "", fmt.Errorf("that is a reference to a Bottleneck %s. Read it with bottleneck %ss", found, found)
	}
	return strings.ToLower(match[2]), nil
}

func taskCommand(command string, args []string, input *os.File, output io.Writer) error {
	flags := commandFlags(command)
	var changes taskEdit
	var subject *string
	var discard bool
	switch command {
	case "edit":
		stringOption(flags, "title", &changes.title)
		stringOption(flags, "prompt", &changes.prompt)
		stringOption(flags, "project", &changes.project)
		stringOption(flags, "epic", &changes.epic)
		changes.options.flags(flags)
	case "merge":
		stringOption(flags, "message", &subject)
	case "done":
		flags.BoolVar(&discard, "discard", false, "")
	}
	words, err := parseFlags(flags, args)
	if err != nil {
		return err
	}
	if len(words) == 0 || words[0] == "" || command != "reply" && len(words) != 1 {
		return fmt.Errorf("use bottleneck %s with one task ID from bottleneck tasks", command)
	}
	var reply string
	if command == "reply" {
		reply = strings.Join(words[1:], " ")
		if info, err := input.Stat(); len(words) == 1 && err == nil && info.Mode()&os.ModeCharDevice == 0 {
			body, err := io.ReadAll(io.LimitReader(input, 32<<20))
			if err != nil {
				return err
			}
			reply = string(body)
		}
		reply = strings.TrimSpace(reply)
		if reply == "" {
			return errors.New("enter a reply before sending")
		}
	}
	if subject != nil && *subject == "" {
		return errors.New("enter a commit message")
	}

	id, err := recordID("task", words[0])
	if err != nil {
		return err
	}
	s, err := store.Open()
	if err != nil {
		return err
	}
	defer s.Close()
	t, err := requireTask(&s.Conn, id)
	if err != nil {
		return err
	}
	lock, err := lockTask(t.ID)
	if err != nil {
		return err
	}
	defer lock.Close()
	switch command {
	case "edit":
		return changes.save(s, id, output)
	case "start", "reply":
		return requestTurn(s, id, reply, output)
	case "merge":
		return mergeTask(s, id, subject, output)
	case "done":
		return finishTask(s, id, discard, output)
	case "archive":
		return archiveTask(s, id, output)
	}
	return fmt.Errorf("unknown task command %q", command)
}

func archiveTask(s *store.Store, id string, output io.Writer) error {
	var task *store.Task
	err := s.Tx(func(c *store.Conn) (err error) {
		task, err = requireTask(c, id)
		if err != nil {
			return err
		}
		if agent.TaskOpen(id) || task.Run.SessionID != "" && track.SessionAlive(c, task.Run.Provider, task.Run.SessionID) {
			return errors.New("this session is open in a terminal. Close it before archiving the task")
		}
		return c.ArchiveTask(task)
	})
	if err == nil {
		fmt.Fprintf(output, "Archived “%s”.\n", task.Title)
	}
	return err
}

// Keep two CLI invocations from changing the same task while Git is running.
// Closing the file releases the lock even if the CLI is interrupted.
func lockTask(id string) (*os.File, error) {
	dir, err := store.Dir()
	if err != nil {
		return nil, err
	}
	dir = filepath.Join(dir, "cli-locks")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(dir, filepath.Base(id)+".lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, errors.New("another Bottleneck command is acting on this task. Try again when it finishes")
		}
		return nil, err
	}
	return f, nil
}

func requireTask(c *store.Conn, id string) (*store.Task, error) {
	t, err := c.Task(id)
	if err == nil && t == nil {
		err = fmt.Errorf("no task has the ID %q", id)
	}
	return t, err
}

// switchProviders can take over a started task. The desktop app has the same list.
var switchProviders = []string{"claude", "codex", "grok"}

type taskEdit struct {
	title, prompt, project *string
	epic                   *string // Empty takes the task out of its epic.
	options                taskOptions
}

func (e taskEdit) save(s *store.Store, id string, output io.Writer) error {
	o := e.options
	if e.title == nil && e.prompt == nil && e.project == nil && e.epic == nil &&
		o.provider == nil && o.model == nil && o.effort == nil && o.mode == nil {
		return errors.New("specify at least one field to edit. See bottleneck edit --help")
	}
	before, err := requireTask(&s.Conn, id)
	if err != nil {
		return err
	}
	next := *before
	if e.title != nil {
		next.Title = strings.Join(strings.Fields(*e.title), " ")
		if next.Title == "" {
			return errors.New("a task needs a title")
		}
	}
	if e.prompt != nil {
		next.Body = *e.prompt
	} else if before.Body == "" && next.Title != before.Title {
		// Older CLI drafts store their full prompt in the title.
		next.Body = before.Title
	}
	if e.project != nil {
		project, err := s.ProjectNamed(*e.project)
		if err != nil {
			return err
		}
		next.ProjectID, next.Project = project.ID, project.Name
	}
	epicID := before.EpicID
	if e.epic != nil {
		epicID = ""
		if *e.epic != "" {
			epic, err := findEpic(&s.Conn, *e.epic, next.ProjectID)
			if err != nil {
				return err
			}
			epicID = epic.ID
		}
	}
	last, err := s.LastProvider(id)
	if err != nil {
		return err
	}
	if next.ProjectID != before.ProjectID {
		if before.EpicID != "" && e.epic == nil {
			return errors.New("remove this task from its epic before moving it, or pass --epic with one in the new project")
		}
		if last != "" {
			return errors.New("the project cannot change after a task has started")
		}
	}
	if last != "" && o.provider != nil && *o.provider != last {
		if *o.provider == "" {
			return errors.New("a started task needs a provider")
		}
		if !slices.Contains(switchProviders, *o.provider) {
			return fmt.Errorf("a started task can only move to %s", strings.Join(switchProviders, ", "))
		}
	}

	// Discovery can take time. Verify the task is still the same in the write
	// transaction before applying any of the validated fields.
	var folder string
	if o.model != nil || o.effort != nil {
		if project, err := s.ProjectNamed(next.ProjectID); err == nil {
			folder = project.Path
		}
	}
	if err := o.apply(&s.Conn, &next, folder); err != nil {
		return err
	}
	var fields []string
	if err := s.Tx(func(c *store.Conn) error {
		current, err := requireTask(c, id)
		if err != nil {
			return err
		}
		if *current != *before {
			return errors.New("the task changed while preparing the edit. Try again")
		}
		active, err := c.HasActiveRun(id)
		if err != nil {
			return err
		}
		preferences := next.ProjectID != before.ProjectID || next.Provider != before.Provider ||
			next.Model != before.Model || next.Effort != before.Effort || o.mode != nil
		if preferences && (active || current.Status == store.Working || current.Status == store.Queued && last != "" || agent.TaskOpen(id)) {
			return errors.New("wait for the current turn to finish before changing task settings")
		}
		if e.prompt != nil && (current.Status == store.Working || current.Status == store.Queued || active || agent.TaskOpen(id)) {
			return errors.New("wait for the current turn to finish before editing the prompt")
		}
		for _, field := range []struct{ name, old, new string }{
			{"title", before.Title, next.Title}, {"body", before.Body, next.Body},
			{"projectId", before.ProjectID, next.ProjectID}, {"provider", before.Provider, next.Provider},
			{"model", before.Model, next.Model}, {"effortLevel", before.Effort, next.Effort},
		} {
			if field.old != field.new {
				fields = append(fields, field.name)
			}
		}
		if next.ProjectID != before.ProjectID {
			if _, err := c.ProjectNamed(next.ProjectID); err != nil {
				return err
			}
			if err := c.MoveTaskSettings(id, before.ProjectID, next.ProjectID); err != nil {
				return err
			}
		}
		if o.mode != nil {
			saved, err := c.Mode(&next, next.Provider)
			if err != nil {
				return err
			}
			if saved != *o.mode {
				if err := c.SetMode(&next, next.Provider, *o.mode); err != nil {
					return err
				}
				fields = append(fields, "permissionMode")
			}
		}
		if len(fields) > 0 {
			if err := c.Edit(&next); err != nil {
				return err
			}
			data := map[string]any{"fields": fields}
			if last != "" && (next.Provider != before.Provider || next.Model != before.Model) {
				// Replaces what was picked in the app for an earlier change. Without a choice,
				// a new model resumes the session and a new agent gets recent messages.
				data["switchContext"] = nil
			}
			if err := c.AddEvent(id, "", "task.updated", "Task updated", data); err != nil {
				return err
			}
		}
		if epicID != before.EpicID {
			fields = append(fields, "epic")
			return c.SetEpic(&next, epicID)
		}
		return nil
	}); err != nil {
		return err
	}
	if len(fields) == 0 {
		fmt.Fprintf(output, "“%s” already has those values.\n", next.Title)
	} else {
		fmt.Fprintf(output, "Updated “%s” in %s (%s).\n", next.Title, next.Project, strings.Join(fields, ", "))
		printTaskOptions(output, next, o.mode)
	}
	return nil
}

func requestTurn(s *store.Store, id, reply string, output io.Writer) error {
	var t *store.Task
	err := s.Tx(func(c *store.Conn) (err error) {
		t, err = requireTask(c, id)
		if err != nil {
			return err
		}
		if err := c.HasLocalProject(t); err != nil {
			return err
		}
		if reply != "" {
			return c.Reply(t, reply)
		}
		active, err := c.HasActiveRun(id)
		if err != nil {
			return err
		}
		if active || t.Status == store.Queued || t.Status == store.Working || agent.TaskOpen(id) {
			return errors.New("this task is already queued or running")
		}
		if t.Run.ID != "" || t.Status != store.Draft {
			return errors.New("start queues a new draft. Use bottleneck reply to continue an existing task")
		}
		if t.PermissionMode == "" {
			provider, mode, err := safeTaskDefault(c, *t)
			if err != nil {
				return err
			}
			if mode != "" {
				if err := c.SetMode(t, provider, mode); err != nil {
					return err
				}
			}
		}
		return c.Queue(t)
	})
	if err != nil {
		return err
	}
	if reply == "" {
		fmt.Fprintf(output, "Queued “%s” to start in the Bottleneck desktop app.\n", t.Title)
	} else {
		fmt.Fprintf(output, "Saved a reply to “%s” for the Bottleneck desktop app to send.\n", t.Title)
	}
	return nil
}

func idleTask(c *store.Conn, t *store.Task, action string) error {
	active, err := c.HasActiveRun(t.ID)
	if err != nil {
		return err
	}
	if active || t.Status == store.Queued || t.Status == store.Working {
		return fmt.Errorf("wait for the agent to finish, or stop it, before %s", action)
	}
	if agent.TaskOpen(t.ID) || t.Run.SessionID != "" && track.SessionAlive(c, t.Run.Provider, t.Run.SessionID) {
		return fmt.Errorf("this session is open in a terminal. Close it before %s", action)
	}
	return nil
}

func mergeTask(s *store.Store, id string, subject *string, output io.Writer) error {
	t, err := requireTask(&s.Conn, id)
	if err != nil {
		return err
	}
	if err := idleTask(&s.Conn, t, "merging"); err != nil {
		return err
	}
	list, err := s.Worktrees(id)
	if err != nil {
		return err
	}
	open := worktree.Open(list)
	if len(open) == 0 {
		return errors.New("this task has no worktree to merge")
	}
	if !worktree.Unmerged(list) {
		fmt.Fprintf(output, "Nothing to merge for “%s”.\n", t.Title)
		return nil
	}
	var message string
	if subject != nil {
		message = *subject
	} else if message, err = worktree.Message(s, t, open); err != nil {
		return err
	}
	into, err := worktree.Merge(s, id, worktree.OneLine(message), worktree.Choice{})
	if err != nil {
		var check *worktree.NeedsAgent
		if errors.As(err, &check) && check.Output != "" {
			err = fmt.Errorf("%w\n%s", err, check.Output)
		}
		if len(into) > 0 {
			return fmt.Errorf("merged “%s” into %s before the remaining merge failed: %w", t.Title, strings.Join(into, " and "), err)
		}
		return fmt.Errorf("couldn't merge “%s”: %w", t.Title, err)
	}
	if len(into) == 0 {
		fmt.Fprintf(output, "The work in “%s” was already integrated. Marked it done.\n", t.Title)
	} else {
		fmt.Fprintf(output, "Merged “%s” into %s.\n", t.Title, strings.Join(into, " and "))
	}
	return nil
}

func finishTask(s *store.Store, id string, discard bool, output io.Writer) error {
	var t *store.Task
	var alreadyDone bool
	err := s.Tx(func(c *store.Conn) (err error) {
		t, err = requireTask(c, id)
		if err != nil {
			return err
		}
		if err := idleTask(c, t, "marking the task done"); err != nil {
			return err
		}
		list, err := c.Worktrees(id)
		if err != nil {
			return err
		}
		if !discard && worktree.WouldDiscard(list) {
			return errors.New("this task has unmerged work. Merge it first, or pass --discard to permanently delete its worktree and branch")
		}
		if err := worktree.CheckCleanup(list); err != nil {
			return err
		}
		alreadyDone = t.Status == store.Done
		return c.Finish(t)
	})
	if err != nil {
		return err
	}
	removed, err := worktree.Clean(s, id)
	if err != nil {
		return fmt.Errorf("marked “%s” done, but worktree cleanup is pending: %w", t.Title, err)
	}
	if alreadyDone {
		fmt.Fprintf(output, "“%s” is already done.\n", t.Title)
	} else {
		fmt.Fprintf(output, "Marked “%s” done.\n", t.Title)
	}
	if removed > 0 {
		fmt.Fprintf(output, "Removed %d task worktree(s) and their branches.\n", removed)
	}
	return nil
}
