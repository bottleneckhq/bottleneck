package agent

import (
	"os"
	"path/filepath"
	"testing"
)

func TestConfigured(t *testing.T) {
	home, project := t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)
	for _, name := range []string{"CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTHROPIC_MODEL", "CLAUDE_CODE_EFFORT_LEVEL"} {
		t.Setenv(name, "")
	}
	write := func(dir, name, text string) {
		t.Helper()
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if c := Configured("claude", project); c.Model != "" || c.EffortFor("any") != "" {
		t.Errorf("no settings: %+v", c)
	}

	write(filepath.Join(home, ".claude"), "settings.json",
		`{"model":"sonnet","effortLevel":"low","modelSettings":{"claude-sonnet":{"effortLevel":"medium"}}}`)
	c := Configured("claude", project)
	if c.Model != "sonnet" || c.EffortFor("claude-sonnet[1m]") != "medium" || c.EffortFor("other") != "low" {
		t.Errorf("user settings: %+v", c)
	}
	write(filepath.Join(project, ".claude"), "settings.local.json", `{"model":"opus"}`)
	if c := Configured("claude", project); c.Model != "opus" || c.Effort != "low" {
		t.Errorf("project settings: %+v", c)
	}

	write(filepath.Join(home, ".codex"), "config.toml",
		"model = \"gpt\"\nmodel_reasoning_effort = 'high' # note\n[profiles.x]\nmodel = \"other\"\n")
	if c := Configured("codex", project); c.Model != "gpt" || c.EffortFor("gpt") != "high" {
		t.Errorf("codex: %+v", c)
	}
}
