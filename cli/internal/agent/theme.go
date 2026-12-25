package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// GenerateTheme requests data from an installed agent in a temporary directory
// with its interactive tools disabled. A theme never needs project context.
func GenerateTheme(ctx context.Context, provider, prompt, schema string) ([]byte, error) {
	path, err := exec.LookPath(provider)
	if err != nil {
		return nil, fmt.Errorf("%s isn't installed or isn't on your PATH", Name(provider))
	}
	dir, err := os.MkdirTemp("", "bottleneck-theme-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)

	var args []string
	switch provider {
	case "codex":
		schemaPath := filepath.Join(dir, "theme.json")
		if err := os.WriteFile(schemaPath, []byte(schema), 0o600); err != nil {
			return nil, err
		}
		args = []string{"exec", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config",
			"--sandbox", "read-only", "--disable", "shell_tool", "--disable", "hooks", "--disable", "apps",
			"--disable", "plugins", "-c", `web_search="disabled"`, "--output-schema", schemaPath, "-"}
	case "claude":
		args = []string{"--print", "--safe-mode", "--no-session-persistence", "--tools", "",
			"--strict-mcp-config", "--mcp-config", `{"mcpServers":{}}`, "--disallowedTools", "mcp__*",
			"--output-format", "json", "--json-schema", schema}
	default:
		return nil, errors.New("theme generation needs Claude Code or Codex")
	}

	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Dir = dir
	cmd.Env = append(environment(), "BOTTLENECK_HOOKS=off")
	cmd.Stdin = strings.NewReader(prompt)
	cmd.WaitDelay = time.Second
	output, err := cmd.Output()
	if ctx.Err() == context.DeadlineExceeded {
		return nil, fmt.Errorf("%s timed out while generating the theme", Name(provider))
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if provider == "claude" {
		var result struct {
			Output  json.RawMessage `json:"structured_output"`
			Result  string          `json:"result"`
			IsError bool            `json:"is_error"`
		}
		if json.Unmarshal(output, &result) == nil {
			if result.IsError && result.Result != "" {
				return nil, fmt.Errorf("%s: %s", Name(provider), result.Result)
			}
			if err == nil && !result.IsError {
				return result.Output, nil
			}
		}
	}
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			lines := strings.Split(strings.TrimSpace(string(exit.Stderr)), "\n")
			if last := strings.TrimSpace(lines[len(lines)-1]); last != "" {
				return nil, fmt.Errorf("%s: %s", Name(provider), last)
			}
		}
		return nil, fmt.Errorf("%s couldn't generate the theme: %w", Name(provider), err)
	}
	return output, nil
}
