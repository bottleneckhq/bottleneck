package agent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const existing = `{
  "theme": "dark",
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "say done && echo <ok>"
          }
        ]
      }
    ]
  },
  "model": "opus"
}
`

func settings(t *testing.T, provider, content string) string {
	dir := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", dir)
	t.Setenv("CODEX_HOME", dir)
	path, err := SettingsPath(provider)
	if err != nil {
		t.Fatal(err)
	}
	if content != "" {
		if err := os.WriteFile(path, []byte(content), 0o640); err != nil {
			t.Fatal(err)
		}
	}
	return path
}

func set(t *testing.T, provider string, install bool) string {
	t.Helper()
	backup, err := SetInstalled(provider, install)
	if err != nil {
		t.Fatal(err)
	}
	return backup
}

func read(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestInstallKeepsOtherSettings(t *testing.T) {
	path := settings(t, "claude", existing)
	if Installed("claude") {
		t.Fatal("reported as installed too early")
	}
	backup := set(t, "claude", true)
	if read(t, backup) != existing {
		t.Error("the backup differs from the original")
	}
	installed := read(t, path)
	if !Installed("claude") || !strings.Contains(installed, "say done && echo <ok>") {
		t.Errorf("unexpected settings:\n%s", installed)
	}
	if backup := set(t, "claude", true); backup != "" || read(t, path) != installed {
		t.Error("installing twice changed the file")
	}
	set(t, "claude", false)
	if got := read(t, path); got != existing {
		t.Errorf("uninstalling didn't restore the file:\n%s", got)
	}
}

func TestInstallCreatesAndFollowsLinks(t *testing.T) {
	settings(t, "codex", "")
	set(t, "codex", true)
	if !Installed("codex") {
		t.Error("hooks weren't created")
	}
	path := settings(t, "claude", "")
	real := filepath.Join(t.TempDir(), "dotfiles.json")
	os.WriteFile(real, []byte("{}"), 0o600)
	if err := os.Symlink(real, path); err != nil {
		t.Fatal(err)
	}
	set(t, "claude", true)
	if info, _ := os.Lstat(path); info.Mode()&os.ModeSymlink == 0 {
		t.Error("replaced a linked settings file")
	}
}

func TestLeavesUnreadableSettingsAlone(t *testing.T) {
	broken := "{ // a comment\n}"
	path := settings(t, "claude", broken)
	if _, err := SetInstalled("claude", true); err == nil {
		t.Error("expected an error")
	}
	if read(t, path) != broken {
		t.Error("changed a file it couldn't read")
	}
}
