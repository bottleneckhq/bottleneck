// Package agent starts coding agents and connects their hooks to Bottleneck.
package agent

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Providers are the agents the CLI can run and track.
var Providers = []string{"claude", "codex"}

func Name(provider string) string {
	switch provider {
	case "claude":
		return "Claude"
	case "codex":
		return "Codex"
	case "opencode":
		return "OpenCode"
	case "":
		return "No agent"
	}
	return strings.ToUpper(provider[:1]) + provider[1:]
}

type hook struct{ event, matcher string }

// Tools that ask the user something. PostToolUse covers every tool, because the
// next finished tool is how we learn that a permission request was answered.
func hooks(provider string) []hook {
	list := []hook{
		{"SessionStart", ""}, {"UserPromptSubmit", ""}, {"PermissionRequest", ""},
		{"PostToolUse", ""}, {"Stop", ""}, {"Interrupt", ""}, {"SessionEnd", ""},
	}
	if provider == "claude" {
		return append(list, hook{"PreToolUse", "AskUserQuestion|ExitPlanMode"},
			hook{"PostToolUseFailure", ""}, hook{"StopFailure", ""})
	}
	return append(list, hook{"PreToolUse", "request_user_input.*"})
}

// executable is the path hooks call. It stays the same across upgrades, because
// Codex asks the user to trust a hook again whenever its command changes.
func executable() (string, error) {
	path, err := os.Executable()
	if err != nil {
		return "", err
	}
	if installed, err := exec.LookPath("bottleneck"); err == nil {
		a, errA := os.Stat(installed)
		b, errB := os.Stat(path)
		if errA == nil && errB == nil && os.SameFile(a, b) {
			return filepath.Abs(installed)
		}
	}
	return path, nil
}

// command does nothing, successfully, once the CLI has been removed.
func command(provider string) (string, error) {
	path, err := executable()
	if err != nil {
		return "", err
	}
	quoted := "'" + strings.ReplaceAll(path, "'", `'\''`) + "'"
	return fmt.Sprintf("[ ! -x %s ] || %s hook %s", quoted, quoted, provider), nil
}

func ours(group json.RawMessage, provider string) bool {
	var g struct{ Hooks []struct{ Command string } }
	if json.Unmarshal(group, &g) != nil {
		return false
	}
	for _, h := range g.Hooks {
		if strings.HasPrefix(h.Command, "[ ! -x '") && strings.HasSuffix(h.Command, "' hook "+provider) {
			return true
		}
	}
	return false
}

func group(provider, matcher string) (json.RawMessage, error) {
	cmd, err := command(provider)
	if err != nil {
		return nil, err
	}
	var g struct {
		Matcher string           `json:"matcher,omitempty"`
		Hooks   []map[string]any `json:"hooks"`
	}
	g.Matcher = matcher
	// Codex allows its closing hook at most three seconds.
	g.Hooks = []map[string]any{{"type": "command", "command": cmd, "timeout": 3}}
	return encode(g)
}

func encode(v any) (json.RawMessage, error) {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	err := e.Encode(v)
	return bytes.TrimSpace(b.Bytes()), err
}

// SettingsPath is the user-level file each agent reads hooks from.
func SettingsPath(provider string) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	if provider == "claude" {
		if dir := os.Getenv("CLAUDE_CONFIG_DIR"); dir != "" {
			return filepath.Join(dir, "settings.json"), nil
		}
		return filepath.Join(home, ".claude", "settings.json"), nil
	}
	if dir := os.Getenv("CODEX_HOME"); dir != "" {
		return filepath.Join(dir, "hooks.json"), nil
	}
	return filepath.Join(home, ".codex", "hooks.json"), nil
}

// object is a JSON object that keeps its key order, so we don't rearrange the
// user's settings file.
type object struct {
	keys   []string
	values map[string]json.RawMessage
}

func (o *object) UnmarshalJSON(data []byte) error {
	o.values = map[string]json.RawMessage{}
	d := json.NewDecoder(bytes.NewReader(data))
	if t, err := d.Token(); err != nil || t != json.Delim('{') {
		return errors.New("expected a JSON object")
	}
	for d.More() {
		key, err := d.Token()
		if err != nil {
			return err
		}
		var value json.RawMessage
		if err := d.Decode(&value); err != nil {
			return err
		}
		o.set(key.(string), value)
	}
	return nil
}

func (o object) MarshalJSON() ([]byte, error) {
	var b bytes.Buffer
	b.WriteByte('{')
	for i, key := range o.keys {
		if i > 0 {
			b.WriteByte(',')
		}
		name, err := encode(key)
		if err != nil {
			return nil, err
		}
		b.Write(name)
		b.WriteByte(':')
		b.Write(o.values[key])
	}
	b.WriteByte('}')
	return b.Bytes(), nil
}

func (o *object) set(key string, value json.RawMessage) {
	if _, ok := o.values[key]; !ok {
		o.keys = append(o.keys, key)
	}
	o.values[key] = value
}

func (o *object) remove(key string) {
	delete(o.values, key)
	for i, k := range o.keys {
		if k == key {
			o.keys = append(o.keys[:i], o.keys[i+1:]...)
			return
		}
	}
}

func readSettings(path string) (settings, events object, raw []byte, err error) {
	settings.values, events.values = map[string]json.RawMessage{}, map[string]json.RawMessage{}
	raw, err = os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return settings, events, nil, nil
	}
	if err != nil {
		return
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return
	}
	if err = json.Unmarshal(raw, &settings); err == nil && settings.values["hooks"] != nil {
		err = json.Unmarshal(settings.values["hooks"], &events)
	}
	if err != nil {
		err = fmt.Errorf("couldn't read %s, so it was left alone: %w", path, err)
	}
	return
}

// Installed reports whether every hook is in place with the current command.
func Installed(provider string) bool {
	path, err := SettingsPath(provider)
	if err != nil {
		return false
	}
	_, events, _, err := readSettings(path)
	if err != nil {
		return false
	}
	for _, h := range hooks(provider) {
		want, err := group(provider, h.matcher)
		if err != nil {
			return false
		}
		var groups []json.RawMessage
		json.Unmarshal(events.values[h.event], &groups)
		found := false
		for _, g := range groups {
			var compact bytes.Buffer
			found = found || json.Compact(&compact, g) == nil && bytes.Equal(compact.Bytes(), want)
		}
		if !found {
			return false
		}
	}
	return true
}

// SetInstalled adds or removes our hooks, keeping everything else in the file.
// It returns the backup it made, or "" when there was nothing to back up.
func SetInstalled(provider string, install bool) (backup string, err error) {
	path, err := SettingsPath(provider)
	if err != nil {
		return "", err
	}
	// Settings are often a link into a dotfiles folder. Edit the real file.
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	settings, events, raw, err := readSettings(path)
	if err != nil {
		return "", err
	}
	for _, event := range append([]string(nil), events.keys...) {
		var groups, kept []json.RawMessage
		if err := json.Unmarshal(events.values[event], &groups); err != nil {
			return "", fmt.Errorf("couldn't read the %s hooks in %s, so it was left alone", event, path)
		}
		for _, g := range groups {
			if !ours(g, provider) {
				kept = append(kept, g)
			}
		}
		if len(kept) == len(groups) {
			continue
		}
		if len(kept) == 0 {
			events.remove(event)
			continue
		}
		value, err := encode(kept)
		if err != nil {
			return "", err
		}
		events.set(event, value)
	}
	if install {
		for _, h := range hooks(provider) {
			var groups []json.RawMessage
			if value := events.values[h.event]; value != nil {
				json.Unmarshal(value, &groups)
			}
			g, err := group(provider, h.matcher)
			if err != nil {
				return "", err
			}
			value, err := encode(append(groups, g))
			if err != nil {
				return "", err
			}
			events.set(h.event, value)
		}
	}
	if len(events.keys) == 0 {
		settings.remove("hooks")
	} else {
		value, err := encode(events)
		if err != nil {
			return "", err
		}
		settings.set("hooks", value)
	}
	compact, err := encode(settings)
	if err != nil {
		return "", err
	}
	var next bytes.Buffer
	if err := json.Indent(&next, compact, "", "  "); err != nil {
		return "", err
	}
	next.WriteByte('\n')
	if bytes.Equal(next.Bytes(), raw) || (raw == nil && !install) {
		return "", nil
	}
	mode := fs.FileMode(0o600)
	if raw != nil {
		if info, err := os.Stat(path); err == nil {
			mode = info.Mode().Perm()
		}
		backup = path + ".before-bottleneck-" + time.Now().Format("20060102-150405")
		if err := os.WriteFile(backup, raw, mode); err != nil {
			return "", err
		}
	} else if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return "", err
	}
	// Write beside the file, then rename, so a failed write can't damage it.
	temporary := fmt.Sprintf("%s.%d.tmp", path, os.Getpid())
	if err := os.WriteFile(temporary, next.Bytes(), mode); err != nil {
		return "", err
	}
	if err := os.Rename(temporary, path); err != nil {
		os.Remove(temporary)
		return "", err
	}
	return backup, nil
}

// launchOptions passes the hooks for one session, for users who haven't
// installed them.
func launchOptions(provider string) ([]string, error) {
	if Installed(provider) {
		return nil, nil
	}
	if provider == "claude" {
		events := map[string][]json.RawMessage{}
		for _, h := range hooks(provider) {
			g, err := group(provider, h.matcher)
			if err != nil {
				return nil, err
			}
			events[h.event] = append(events[h.event], g)
		}
		value, err := encode(map[string]any{"hooks": events})
		return []string{"--settings", string(value)}, err
	}
	cmd, err := command(provider)
	if err != nil {
		return nil, err
	}
	quoted, err := encode(cmd) // A JSON string is also a valid TOML string.
	if err != nil {
		return nil, err
	}
	var options []string
	for _, h := range hooks(provider) {
		matcher := ""
		if h.matcher != "" {
			matcher = fmt.Sprintf("matcher=%q,", h.matcher)
		}
		options = append(options, "-c", fmt.Sprintf(`hooks.%s=[{%shooks=[{type="command",command=%s,timeout=3}]}]`, h.event, matcher, quoted))
	}
	return options, nil
}
