package worktree

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

const (
	quick = 5 * time.Second
	slow  = 10 * time.Minute // Big folders take a while to check out or delete.
)

// call is one Git command.
type call struct {
	dir     string
	timeout time.Duration
	env     []string
	stdin   string
}

// try runs Git and returns its exit code. Failing to run it at all is an error.
func (c call) try(args ...string) (out, problem string, code int, err error) {
	ctx, cancel := context.WithTimeout(context.Background(), c.timeout)
	defer cancel()
	// Our own commits skip hooks and signing, so neither can block saving a task's work.
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", "core.hooksPath=/dev/null",
		"-c", "commit.gpgSign=false", "-c", "merge.conflictStyle=merge"}, args...)...)
	cmd.Dir = c.dir
	// A Git hook that launched Bottleneck must not redirect these commands.
	for _, entry := range os.Environ() {
		switch name, _, _ := strings.Cut(entry, "="); name {
		case "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX":
		default:
			cmd.Env = append(cmd.Env, entry)
		}
	}
	cmd.Env = append(append(cmd.Env, "GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0", "GIT_EDITOR=true", "LC_ALL=C"), c.env...)
	cmd.Stdin = strings.NewReader(c.stdin)
	var stdout, stderr strings.Builder
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err = cmd.Run()
	if ctx.Err() != nil {
		return "", "", -1, errors.New("Git took too long and was stopped")
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		err = nil
	}
	return stdout.String(), strings.TrimSpace(stderr.String()), cmd.ProcessState.ExitCode(), err
}

func (c call) run(args ...string) (string, error) {
	out, problem, code, err := c.try(args...)
	if err == nil && code != 0 {
		if problem == "" {
			problem = strings.TrimSpace(out)
		}
		if problem == "" {
			problem = fmt.Sprintf("Git failed (%d)", code)
		}
		err = errors.New(problem)
	}
	return out, err
}

func git(timeout time.Duration, dir string, args ...string) (string, error) {
	return call{dir: dir, timeout: timeout}.run(args...)
}

// line runs a quick command that prints one value.
func line(dir string, args ...string) (string, error) {
	out, err := git(quick, dir, args...)
	return strings.TrimSpace(out), err
}

// ok reports whether a command succeeds.
func ok(dir string, args ...string) bool {
	_, _, code, err := call{dir: dir, timeout: slow}.try(args...)
	return err == nil && code == 0
}

// commit resolves a name to a commit, or "" when there is none.
func commit(dir, name string) string {
	id, err := line(dir, "rev-parse", "--verify", "--quiet", name+"^{commit}")
	if err != nil {
		return ""
	}
	return id
}

func fields(out string) []string {
	return strings.FieldsFunc(out, func(r rune) bool { return r == 0 })
}
