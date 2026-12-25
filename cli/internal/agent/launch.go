package agent

import (
	"crypto/rand"
	_ "embed"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

// TaskVar tells our hooks which card an agent was opened from.
const TaskVar = "BOTTLENECK_TASK"

//go:embed tmux.conf
var tmuxConfig []byte

// Command builds the agent command for a task: resuming its session, or
// starting one with the task's prompt. mode is its permission mode, if it has one.
func Command(t *store.Task, provider, mode string) ([]string, error) {
	path, err := exec.LookPath(provider)
	if err != nil {
		return nil, fmt.Errorf("%s isn't installed, or isn't on your PATH", Name(provider))
	}
	options, err := launchOptions(provider)
	if err != nil {
		return nil, err
	}
	args := append([]string{path}, options...)
	// Codex's shared background server runs hooks without our card's variable,
	// which would give a task started here a second card.
	if provider == "codex" && supports(path, "--no-daemon") {
		args = append(args, "--no-daemon")
	}
	if t.Provider == provider {
		args = append(args, modelOptions(t)...)
	}
	args = append(args, ModeOptions(provider, mode)...)
	if t.Run.SessionID != "" {
		if t.Run.Provider != provider {
			return nil, fmt.Errorf("this task already has a %s session", Name(t.Run.Provider))
		}
		if provider == "codex" {
			return append(args, "resume", t.Run.SessionID), nil
		}
		return append(args, "--resume", t.Run.SessionID), nil
	}
	if provider == "claude" {
		args = append(args, "--session-id", newSession())
	}
	return append(args, "--", prompt(t)), nil
}

// supports reports whether this version of an agent has an option.
func supports(path, option string) bool {
	out, err := exec.Command(path, "--help").Output()
	return err == nil && strings.Contains(string(out), option)
}

func modelOptions(t *store.Task) (options []string) {
	if t.Model != "" {
		options = append(options, "--model", t.Model)
	}
	if t.Effort != "" && t.Provider == "codex" {
		options = append(options, "-c", fmt.Sprintf("model_reasoning_effort=%q", t.Effort))
	} else if t.Effort != "" {
		options = append(options, "--effort", t.Effort)
	}
	return options
}

// prompt is the task's body. The title only labels the card, except for tasks
// whose short prompt is kept only in the title.
func prompt(t *store.Task) string {
	if strings.TrimSpace(t.Body) == "" {
		return t.Title
	}
	return t.Body
}

func newSession() string {
	var b [16]byte
	rand.Read(b[:])
	b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// environment drops markers that would make an agent think it runs inside
// another agent, or inside the user's own tmux.
func environment() []string {
	var env []string
	for _, entry := range os.Environ() {
		name, _, _ := strings.Cut(entry, "=")
		switch {
		case name == "TMUX", name == "TMUX_PANE", name == TaskVar, name == "CLAUDECODE", name == "CLAUDE_PID",
			name == "CLAUDE_CODE_ENTRYPOINT", name == "CLAUDE_CODE_SESSION_ID", name == "CLAUDE_CODE_CHILD_SESSION",
			strings.HasPrefix(name, "CLAUDE_CODE_MESSAGING_"):
			continue
		}
		env = append(env, entry)
	}
	return env
}

// Direct runs an agent in this terminal, for computers without tmux.
func Direct(taskID, folder string, args []string) *exec.Cmd {
	cmd := exec.Command(args[0], args[1:]...)
	cmd.Dir = folder
	cmd.Env = append(environment(), TaskVar+"="+taskID)
	return cmd
}

// Tmux runs agents in a private tmux server, apart from the user's own.
type Tmux struct{ path, config, socket string }

// NewTmux returns nil when tmux isn't installed.
func NewTmux() (*Tmux, error) {
	path, err := exec.LookPath("tmux")
	if err != nil {
		return nil, nil
	}
	dir, err := store.Dir()
	if err != nil {
		return nil, err
	}
	config := filepath.Join(dir, "tmux.conf")
	if err := os.WriteFile(config, tmuxConfig, 0o600); err != nil {
		return nil, err
	}
	return &Tmux{path, config, tmuxSocket()}, nil
}

func tmuxSocket() string {
	socket := os.Getenv("BOTTLENECK_TMUX_SOCKET")
	if socket == "" {
		socket = "bottleneck"
	}
	return socket
}

func (t *Tmux) command(args ...string) *exec.Cmd {
	cmd := exec.Command(t.path, append([]string{"-L", t.socket, "-f", t.config}, args...)...)
	cmd.Env = environment()
	return cmd
}

func sessionName(taskID string) string { return "task-" + taskID }

// TaskOpen checks for a terminal board session without starting a tmux server.
func TaskOpen(taskID string) bool {
	cmd := exec.Command("tmux", "-L", tmuxSocket(), "has-session", "-t", "="+sessionName(taskID))
	cmd.Env = environment()
	return cmd.Run() == nil
}

// Start opens an agent in the background.
func (t *Tmux) Start(task *store.Task, folder string, args []string, width, height int) error {
	all := []string{
		"new-session", "-d", "-s", sessionName(task.ID), "-c", folder,
		"-x", fmt.Sprint(max(width, 40)), "-y", fmt.Sprint(max(height, 10)),
		"-e", TaskVar + "=" + task.ID, "-e", "PATH=" + os.Getenv("PATH"),
	}
	out, err := t.command(append(all, args...)...).CombinedOutput()
	if err != nil {
		return errors.New("couldn't start the agent in tmux: " + strings.TrimSpace(string(out)))
	}
	// Shown in the bar under the agent. '#' would start a tmux format.
	t.command("set-option", "-t", "="+sessionName(task.ID)+":", "@title", strings.ReplaceAll(task.Title, "#", "##")).Run()
	return nil
}

// Attach shows a running agent full screen until it exits or the user leaves.
func (t *Tmux) Attach(taskID string) *exec.Cmd {
	return t.command("attach-session", "-t", "="+sessionName(taskID))
}

// StartTime is plenty for an agent to load and send its first prompt.
const StartTime = 5 * time.Second

// Open lists the tasks with an agent open and when each one opened.
func (t *Tmux) Open() map[string]time.Time {
	open := map[string]time.Time{}
	out, err := t.command("list-sessions", "-F", "#{session_name} #{session_created}").Output()
	if err != nil {
		return open // No server is running, so nothing is open.
	}
	for _, line := range strings.Split(string(out), "\n") {
		name, created, _ := strings.Cut(line, " ")
		if id, ok := strings.CutPrefix(name, "task-"); ok {
			at, err := strconv.ParseInt(created, 10, 64)
			if err != nil {
				at = time.Now().Unix()
			}
			open[id] = time.Unix(at, 0)
		}
	}
	return open
}

func (t *Tmux) Close(taskID string) error {
	return t.command("kill-session", "-t", "="+sessionName(taskID)).Run()
}
