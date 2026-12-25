package agent

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Config is what an agent's own settings choose when a task doesn't.
type Config struct {
	Model, Effort string
	efforts       map[string]string // By model ID, over Effort.
}

// EffortFor is the configured effort for a model, or "" when none is set.
func (c Config) EffortFor(model string) string {
	if e := c.efforts[strings.TrimSuffix(model, "[1m]")]; e != "" {
		return e
	}
	return c.Effort
}

// Configured reads the settings an agent would use in a project's folder. It
// only reads the usual files, and skips any it can't understand.
func Configured(provider, folder string) Config {
	if provider == "codex" {
		return codexConfig()
	}
	return claudeConfig(folder)
}

// configDir is where an agent keeps its user settings.
func configDir(variable, name string) string {
	if dir := os.Getenv(variable); dir != "" {
		return dir
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, name)
}

func claudeConfig(folder string) Config {
	var c Config
	c.efforts = map[string]string{}
	paths := []string{filepath.Join(configDir("CLAUDE_CONFIG_DIR", ".claude"), "settings.json")}
	if folder != "" {
		paths = append(paths, filepath.Join(folder, ".claude", "settings.json"), filepath.Join(folder, ".claude", "settings.local.json"))
	}
	// Later files win.
	for _, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var s struct {
			Model, EffortLevel string
			ModelSettings      map[string]struct{ EffortLevel string }
		}
		if json.Unmarshal(data, &s) != nil {
			continue
		}
		if s.Model != "" {
			c.Model = s.Model
		}
		if s.EffortLevel != "" {
			c.Effort = s.EffortLevel
		}
		for model, settings := range s.ModelSettings {
			c.efforts[model] = settings.EffortLevel
		}
	}
	if model := os.Getenv("ANTHROPIC_MODEL"); model != "" {
		c.Model = model
	}
	if effort := os.Getenv("CLAUDE_CODE_EFFORT_LEVEL"); effort != "" {
		c.Effort, c.efforts = effort, nil
	}
	return c
}

var codexSetting = regexp.MustCompile(`^\s*(model|model_reasoning_effort)\s*=\s*["']([^"']*)["']`)

func codexConfig() Config {
	var c Config
	data, err := os.ReadFile(filepath.Join(configDir("CODEX_HOME", ".codex"), "config.toml"))
	if err != nil {
		return c
	}
	for _, line := range strings.Split(string(data), "\n") {
		// The settings we want come before the first table.
		if strings.HasPrefix(strings.TrimSpace(line), "[") {
			break
		}
		switch match := codexSetting.FindStringSubmatch(line); {
		case match == nil:
		case match[1] == "model":
			c.Model = match[2]
		default:
			c.Effort = match[2]
		}
	}
	return c
}
