// Package track turns agent hook events into task changes.
package track

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

// Event is the part of a Claude Code or Codex hook payload we use. Both agents
// share these names.
type Event struct {
	Provider string `json:"-"`
	// Task is set when Bottleneck's board started the agent.
	Task string `json:"-"`
	PID  int    `json:"-"`

	Name      string          `json:"hook_event_name"`
	SessionID string          `json:"session_id"`
	CWD       string          `json:"cwd"`
	Model     string          `json:"model"`
	Prompt    string          `json:"prompt"`
	PromptID  string          `json:"prompt_id"` // Claude Code
	TurnID    string          `json:"turn_id"`   // Codex
	Tool      string          `json:"tool_name"`
	Input     json.RawMessage `json:"tool_input"`
	Message   string          `json:"last_assistant_message"`
	Error     string          `json:"error"`
	Mode      string          `json:"permission_mode"`
}

// session is what we remember between a session's hooks. It stays on this computer.
type session struct {
	Task  string `json:"task"`
	PID   int    `json:"pid,omitempty"`
	Turn  string `json:"turn,omitempty"`
	CWD   string `json:"cwd,omitempty"`
	Tree  string `json:"tree,omitempty"`
	Asked bool   `json:"asked,omitempty"`
}

func sessionKey(provider, id string) string { return "cli.session." + provider + "." + id }

func load(c *store.Conn, provider, id string) (session, error) {
	var s session
	value, err := c.Meta(sessionKey(provider, id))
	if err == nil && value != "" {
		err = json.Unmarshal([]byte(value), &s)
	}
	return s, err
}

func (s session) save(c *store.Conn, provider, id string) error {
	value, err := json.Marshal(s)
	if err != nil {
		return err
	}
	return c.SetMeta(sessionKey(provider, id), string(value))
}

// SessionAlive reports whether an agent process still has this session open.
func SessionAlive(c *store.Conn, provider, id string) bool {
	s, err := load(c, provider, id)
	return err == nil && s.PID > 0 && alive(s.PID)
}

func alive(pid int) bool {
	err := syscall.Kill(pid, 0)
	return err == nil || err == syscall.EPERM
}

// asks matches the tools that stop to ask the user something. Codex's keeps
// going after it asks, so the question is remembered until the turn ends.
var asks = regexp.MustCompile(`^(AskUserQuestion|ExitPlanMode|request_user_input.*)$`)

// Handle applies one hook event.
func Handle(s *store.Store, e Event) error {
	if e.SessionID == "" {
		return nil
	}
	// Look at files before taking the database's write lock.
	var place *location
	var tree string
	switch e.Name {
	case "UserPromptSubmit":
		place = locate(e.CWD)
		tree = snapshot(e.CWD)
	case "Stop":
		if state, err := load(&s.Conn, e.Provider, e.SessionID); err == nil && state.CWD != "" {
			tree = snapshot(state.CWD)
		}
	}
	return s.Tx(func(c *store.Conn) error {
		state, err := load(c, e.Provider, e.SessionID)
		if err != nil {
			return err
		}
		if e.Name == "SessionStart" {
			if e.Task != "" {
				state.Task = e.Task
			}
			if state.Task == "" {
				return nil // It gets a card with its first prompt.
			}
			state.PID = e.PID
			return state.save(c, e.Provider, e.SessionID)
		}
		task, err := find(c, e, state)
		if err != nil {
			return err
		}
		if e.Name == "UserPromptSubmit" {
			return prompt(c, e, state, task, place, tree)
		}
		if task == nil || !task.Run.External || !task.Run.Active() || task.Run.SessionID != e.SessionID {
			return nil
		}
		if e.Name == "SessionEnd" && e.PID > 0 {
			// The session can be open twice. Closing the idle copy doesn't end the other's turn.
			if pid, err := c.Process(task.Run); err != nil || pid > 0 && pid != e.PID {
				return err
			}
		}
		if err := followMode(c, e, task); err != nil {
			return err
		}
		return progress(c, e, state, task, tree)
	})
}

// followMode keeps a chosen permission mode up to date when the user changes it
// in Claude, so reopening an approved plan doesn't go back to planning.
func followMode(c *store.Conn, e Event, task *store.Task) error {
	mode := e.Mode
	if mode == "default" {
		mode = "manual"
	}
	if e.Provider != "claude" || agent.ModeOptions(e.Provider, mode) == nil {
		return nil
	}
	saved, err := c.Mode(task, e.Provider)
	// Leave tasks alone if they weren't started in a mode from here, such as full access.
	if err != nil || saved == mode || agent.ModeOptions(e.Provider, saved) == nil {
		return err
	}
	return c.SetMode(task, e.Provider, mode)
}

func find(c *store.Conn, e Event, state session) (*store.Task, error) {
	for _, id := range []string{e.Task, state.Task} {
		if id == "" {
			continue
		}
		if task, err := c.Task(id); task != nil || err != nil {
			return task, err
		}
	}
	return c.TaskForSession(e.Provider, e.SessionID)
}

func prompt(c *store.Conn, e Event, state session, task *store.Task, place *location, tree string) error {
	turn := e.PromptID + e.TurnID
	if task != nil && task.Run.Active() && !task.Run.External {
		// The user continued the desktop app's turn here. The app stops its agent when it sees this.
		if err := c.FinishRun(&task.Run, store.Cancelled, "Continued in a terminal."); err != nil {
			return err
		}
	}
	if task != nil && task.Run.Active() {
		if turn != "" && turn == state.Turn {
			return nil // The same hook is installed twice.
		}
		if task.Run.SessionID == e.SessionID {
			// Sent while the agent was working, so it's part of the same turn.
			if err := c.AddEvent(task.ID, task.Run.ID, "user.message", e.Prompt, nil); err != nil {
				return err
			}
			state.Turn, state.Asked = turn, false
			if err := state.save(c, e.Provider, e.SessionID); err != nil {
				return err
			}
			if err := resume(c, task); err != nil {
				return err
			}
			return c.Touch(task)
		}
		if err := c.FinishRun(&task.Run, store.Cancelled, "Continued in another session."); err != nil {
			return err
		}
	}
	if task == nil {
		if strings.TrimSpace(e.Prompt) == "" {
			return nil
		}
		project, err := place.project(c)
		if err != nil {
			return err
		}
		title, body := Split(e.Prompt)
		if task, err = c.CreateTask(project.ID, title, body, e.Provider, "", ""); err != nil {
			return err
		}
	} else if task.Run.ID != "" {
		// Before run.started, so the desktop app doesn't see it as an unsent reply.
		if err := c.AddEvent(task.ID, "", "user.message", e.Prompt, nil); err != nil {
			return err
		}
	}
	if err := c.Assign(task, e.Provider); err != nil {
		return err
	}
	// The next desktop reply should use the model that actually ran in Codex.
	if e.Provider == "codex" && e.Model != "" && e.Model != "cli-default" && e.Model != task.Model {
		task.Model = e.Model
		if err := c.Edit(task); err != nil {
			return err
		}
		if err := c.AddEvent(task.ID, "", "task.updated", "Task model recorded", map[string]any{
			"fields": []string{"model"},
		}); err != nil {
			return err
		}
	}
	if err := c.StartRun(task, e.Provider, e.Model, e.SessionID, e.Prompt, e.PID); err != nil {
		return err
	}
	if err := c.SetStatus(task, store.Working, ""); err != nil {
		return err
	}
	// It may already be working, when this continues another turn.
	if err := c.Touch(task); err != nil {
		return err
	}
	state = session{Task: task.ID, PID: e.PID, Turn: turn, CWD: e.CWD, Tree: tree}
	return state.save(c, e.Provider, e.SessionID)
}

func progress(c *store.Conn, e Event, state session, task *store.Task, tree string) error {
	switch e.Name {
	case "PreToolUse", "PermissionRequest":
		if !asks.MatchString(e.Tool) {
			if e.Name == "PreToolUse" {
				return nil
			}
			return wait(c, task, store.Approval)
		}
		if state.Asked {
			return nil
		}
		state.Asked = true
		if err := state.save(c, e.Provider, e.SessionID); err != nil {
			return err
		}
		if question := questionText(e); question != "" {
			if err := c.AddEvent(task.ID, task.Run.ID, "agent.question", question, nil); err != nil {
				return err
			}
		}
		return wait(c, task, store.Question)

	case "PostToolUse", "PostToolUseFailure":
		if strings.HasPrefix(e.Tool, "request_user_input") {
			return nil // Codex reports this as soon as it asks, not when you answer.
		}
		if asks.MatchString(e.Tool) {
			state.Asked = false
			if err := state.save(c, e.Provider, e.SessionID); err != nil {
				return err
			}
		}
		if state.Asked {
			return nil
		}
		return resume(c, task)

	case "Stop":
		status, reason := store.NeedsYou, store.Question
		if !state.Asked && !endsWithQuestion(e.Message) && tree != state.Tree {
			status, reason = store.Review, ""
		}
		return finish(c, task, store.Completed, e.Message, status, reason)

	case "StopFailure":
		reason := store.Question
		if regexp.MustCompile(`(?i)auth|log ?in|sign in|401`).MatchString(e.Error + e.Message) {
			reason = store.SignIn
		}
		return finish(c, task, store.Failed, first(e.Message, e.Error, "The agent stopped because of an error."), store.NeedsYou, reason)

	case "Interrupt":
		return finish(c, task, store.Cancelled, "You interrupted the agent.", store.NeedsYou, store.Question)

	case "SessionEnd":
		return finish(c, task, store.Cancelled, "The session was closed before the agent finished.", store.NeedsYou, store.Question)
	}
	return nil
}

func wait(c *store.Conn, task *store.Task, reason string) error {
	if err := c.SetRunStatus(&task.Run, store.NeedsYou); err != nil {
		return err
	}
	if err := c.SetStatus(task, store.NeedsYou, reason); err != nil {
		return err
	}
	return c.Touch(task)
}

func resume(c *store.Conn, task *store.Task) error {
	if err := c.SetRunStatus(&task.Run, store.Running); err != nil {
		return err
	}
	return c.SetStatus(task, store.Working, "")
}

func finish(c *store.Conn, task *store.Task, exit, message, status, reason string) error {
	if err := c.FinishRun(&task.Run, exit, message); err != nil {
		return err
	}
	if err := c.SetStatus(task, status, reason); err != nil {
		return err
	}
	return c.Touch(task)
}

// Blocked marks a task whose agent is open but hasn't sent its first prompt. It's
// stopped at a screen that comes before hooks run, such as folder trust or sign-in.
func Blocked(s *store.Store, id string) error {
	return s.Tx(func(c *store.Conn) error {
		task, err := c.Task(id)
		// The prompt may have just arrived.
		if err != nil || task == nil || task.Status != store.Draft || task.Run.ID != "" {
			return err
		}
		return c.SetStatus(task, store.NeedsYou, store.Question)
	})
}

// Reconcile finds agents that died without telling us.
func Reconcile(s *store.Store) error {
	active, err := s.ActiveExternal()
	if err != nil {
		return err
	}
	for id, pid := range active {
		if pid == 0 || alive(pid) {
			continue
		}
		if err := s.Tx(func(c *store.Conn) error {
			task, err := c.Task(id)
			if err != nil || task == nil || !task.Run.Active() || !task.Run.External {
				return err
			}
			return finish(c, task, store.Crashed, "The agent closed before it finished.", store.NeedsYou, store.Question)
		}); err != nil {
			return err
		}
	}
	return nil
}

// questionText reads the question from either agent's question tool.
func questionText(e Event) string {
	var input struct {
		Questions []struct{ Question, Title string } `json:"questions"`
	}
	if json.Unmarshal(e.Input, &input) != nil {
		return ""
	}
	var list []string
	for _, q := range input.Questions {
		if text := first(q.Question, q.Title); text != "" {
			list = append(list, text)
		}
	}
	if len(list) == 0 && e.Tool == "ExitPlanMode" {
		return "The plan is ready for your approval."
	}
	return strings.Join(list, "\n")
}

// endsWithQuestion checks the last line, ignoring closing Markdown and quotes.
func endsWithQuestion(message string) bool {
	return strings.HasSuffix(strings.TrimRight(message, " \t\r\n*_`\"')”’"), "?")
}

// Split makes a card title from a prompt. The body keeps the full prompt when
// the title doesn't.
func Split(prompt string) (title, body string) {
	prompt = strings.TrimSpace(prompt)
	line, _, _ := strings.Cut(prompt, "\n")
	line = strings.TrimSpace(line)
	if letters := []rune(line); len(letters) > 80 {
		line = strings.TrimSpace(string(letters[:79])) + "…"
	}
	if line == prompt {
		return line, ""
	}
	return line, prompt
}

func first(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

// LogError keeps hook problems out of the agent's screen.
func LogError(err error) {
	dir, dirErr := store.Dir()
	if dirErr != nil {
		return
	}
	path := filepath.Join(dir, "hook-errors.log")
	if info, statErr := os.Stat(path); statErr == nil && info.Size() > 256<<10 {
		os.Remove(path)
	}
	if f, openErr := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); openErr == nil {
		defer f.Close()
		f.WriteString(err.Error() + "\n")
	}
}
