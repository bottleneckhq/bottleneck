package track

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

type process struct {
	pid, parent int
	args        []string
}

// agent is the CLI this process runs, or "". npm installs run through Node.
func (p process) agent() string {
	for i, arg := range p.args {
		if i > 1 {
			break
		}
		name := filepath.Base(arg)
		if name == "claude" || name == "codex" {
			return name
		}
		if i == 0 && name != "node" {
			break
		}
	}
	return ""
}

// server spots `codex app-server`, which runs sessions for other programs, such
// as the codex terminal through its background daemon, or the ChatGPT app.
func (p process) server() bool {
	return p.agent() == "codex" && p.command() == "app-server"
}

// command is the agent's subcommand or prompt, the first argument that isn't an option.
func (p process) command() string {
	for i := 1; i < len(p.args); i++ {
		arg := p.args[i]
		if filepath.Base(arg) == p.agent() {
			continue
		}
		if !strings.HasPrefix(arg, "-") {
			return arg
		}
		if !strings.Contains(arg, "=") {
			i++ // Most options take a value.
		}
	}
	return ""
}

// Owner finds the agent process running this hook. skip is true for sessions
// that shouldn't get a card: scripted ones, and agents started by other agents.
// pid is 0 when there's no process that ends with the session.
func Owner(provider string) (pid int, skip bool) {
	out, err := exec.Command("ps", "-axo", "pid=,ppid=,args=").Output()
	if err != nil {
		return 0, false
	}
	all := map[int]process{}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 3 {
			continue
		}
		id, _ := strconv.Atoi(fields[0])
		parent, _ := strconv.Atoi(fields[1])
		all[id] = process{id, parent, fields[2:]}
	}
	return owner(provider, all, os.Getppid())
}

func owner(provider string, all map[int]process, from int) (pid int, skip bool) {
	child, shared := 0, false
	for p, ok := all[from]; ok && p.pid > 1; p, ok = all[p.parent] {
		name := p.agent()
		if name == "" {
			continue
		}
		if pid == 0 {
			if name != provider {
				continue
			}
			pid, child = p.pid, p.pid
			skip, shared = scripted(p), p.server()
			continue
		}
		// Codex's npm launcher is a Node process directly above the real one.
		if name == provider && all[child].parent == p.pid && filepath.Base(p.args[0]) == "node" {
			child = p.pid
			continue
		}
		// The daemon that keeps a server running isn't an agent using it.
		if shared && p.server() {
			continue
		}
		skip = true
		break
	}
	// A server outlives its sessions, so it can't show whether one is still open.
	if shared {
		pid = 0
	}
	return pid, skip
}

// scripted spots `claude -p` and `codex exec`, which have nobody to answer them.
func scripted(p process) bool {
	if p.agent() == "claude" {
		return os.Getenv("CLAUDE_CODE_ENTRYPOINT") == "sdk-cli"
	}
	command := p.command()
	return command == "exec" || command == "e" || command == "review"
}
