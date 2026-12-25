package agent

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestCodexHolder(t *testing.T) {
	if _, err := exec.LookPath("lsof"); err != nil {
		t.Skip("lsof isn't installed")
	}
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	dir := filepath.Join(home, "sessions", "2026", "01", "31")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "rollout-2026-01-31T10-00-00-abc.jsonl")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if got := CodexHolder("abc"); got != "another Codex window" {
		t.Errorf("held session: %q", got)
	}
	f.Close()
	if got := CodexHolder("abc"); got != "" {
		t.Errorf("closed session: %q", got)
	}
}
