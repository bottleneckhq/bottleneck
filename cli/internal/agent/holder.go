package agent

import (
	"os/exec"
	"path/filepath"
	"strings"
)

// CodexHolder names the program that has a Codex session open for writing, or
// returns "" when none does or we can't tell.
func CodexHolder(session string) string {
	hooks, err := SettingsPath("codex")
	if err != nil {
		return ""
	}
	// Sessions are saved by date: sessions/2026/01/31/rollout-<time>-<id>.jsonl.
	files, _ := filepath.Glob(filepath.Join(filepath.Dir(hooks), "sessions", "*", "*", "*", "rollout-*-"+session+".jsonl"))
	if len(files) == 0 {
		return ""
	}
	// -F prints one field a line: p is a process, then a is how it opened the file.
	out, _ := exec.Command("lsof", append([]string{"-Fpa", "--"}, files...)...).Output()
	pid := ""
	for _, line := range strings.Split(string(out), "\n") {
		if id, ok := strings.CutPrefix(line, "p"); ok {
			pid = id
		} else if line == "aw" || line == "au" {
			args, _ := exec.Command("ps", "-o", "args=", "-p", pid).Output()
			if strings.Contains(string(args), "ChatGPT.app") && strings.Contains(string(args), "app-server") {
				return "the ChatGPT app"
			}
			return "another Codex window"
		}
	}
	return ""
}
