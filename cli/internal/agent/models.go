package agent

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"
)

// Model is one choice an installed agent offers the signed-in account.
type Model struct {
	ID, Label string
	Default   bool
	Efforts   []string
	// DefaultEffort is empty when the agent doesn't say.
	DefaultEffort string
	Alias         string // A shorter name the agent also accepts, such as "opus".
}

// Models asks an installed agent which models it offers, the same way the
// desktop app does. No session is created and no prompt is sent.
func Models(provider string) (models []Model, err error) {
	var list func(*conversation) ([]Model, error)
	switch provider {
	case "codex":
		list = codexModels
	case "claude":
		list = claudeModels
	case "grok":
		list = grokModels
	case "antigravity", "opencode":
		return commandModels(provider)
	default:
		return nil, fmt.Errorf("no model catalog for provider %q", provider)
	}
	err = converse(provider, func(c *conversation) (err error) {
		if models, err = list(c); err == nil && len(models) == 0 {
			err = errors.New("no models were reported")
		}
		if err != nil {
			err = fmt.Errorf("couldn't list %s models: %w", Name(provider), err)
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	return models, nil
}

// converse runs an installed agent for as long as talk asks it questions.
func converse(provider string, talk func(*conversation) error) error {
	path, err := exec.LookPath(provider)
	if err != nil {
		return fmt.Errorf("%s isn't installed, or isn't on your PATH", Name(provider))
	}
	args := []string{"app-server", "--stdio"}
	switch provider {
	case "claude":
		args = []string{"--safe-mode", "--print", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json",
			"--no-session-persistence", "--strict-mcp-config"}
	case "grok":
		args = []string{"agent", "--no-leader", "stdio"}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Dir, _ = os.UserHomeDir()
	cmd.Env = append(environment(), "BOTTLENECK_HOOKS=off")
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = time.Second
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	lines := bufio.NewScanner(out)
	lines.Buffer(nil, 4<<20)
	err = talk(&conversation{in, lines})
	in.Close()
	cancel()
	cmd.Wait()
	return err
}

// conversation exchanges JSON lines with an agent.
type conversation struct {
	in  io.Writer
	out *bufio.Scanner
}

// ask sends a message and reads replies into reply until done accepts one.
func (c *conversation) ask(message string, reply any, done func() bool) error {
	if _, err := io.WriteString(c.in, message+"\n"); err != nil {
		return err
	}
	for c.out.Scan() {
		if json.Unmarshal(c.out.Bytes(), reply) == nil && done() {
			return nil
		}
	}
	if err := c.out.Err(); err != nil {
		return err
	}
	return errors.New("it closed without answering. Check that it's up to date and signed in")
}

func claudeModels(c *conversation) ([]Model, error) {
	var reply struct {
		Type     string
		Response struct {
			Subtype  string
			Response struct {
				Models []struct {
					Value, ResolvedModel, DisplayName string
					SupportedEffortLevels             []string
				}
			}
		}
	}
	err := c.ask(`{"type":"control_request","request_id":"bottleneck_models","request":{"subtype":"initialize"}}`, &reply,
		func() bool { return reply.Type == "control_response" })
	if err != nil {
		return nil, err
	}
	if reply.Response.Subtype != "success" {
		return nil, errors.New("the request was rejected")
	}
	var models []Model
	standard := ""
	for _, m := range reply.Response.Response.Models {
		// Exact versions, so a saved choice doesn't change when an alias moves.
		id := m.ResolvedModel
		if id == "" {
			id = m.Value
		}
		if strings.HasSuffix(m.Value, "[1m]") && !strings.HasSuffix(id, "[1m]") {
			id += "[1m]"
		}
		if m.Value == "default" {
			standard = id // Repeats another entry.
			continue
		}
		if id != "" && !slices.ContainsFunc(models, func(o Model) bool { return o.ID == id }) {
			models = append(models, Model{ID: id, Alias: m.Value, Label: label(m.DisplayName, id), Efforts: m.SupportedEffortLevels})
		}
	}
	for i := range models {
		models[i].Default = models[i].ID == standard
	}
	return models, nil
}

func codexModels(c *conversation) ([]Model, error) {
	var hello struct {
		ID    *int
		Error *struct{}
	}
	if err := c.ask(`{"id":0,"method":"initialize","params":{"clientInfo":{"name":"bottleneck","version":"0.0.0"}}}`, &hello,
		func() bool { return hello.ID != nil && *hello.ID == 0 }); err != nil {
		return nil, err
	}
	if hello.Error != nil {
		return nil, errors.New("the request was rejected")
	}
	if _, err := io.WriteString(c.in, `{"method":"initialized"}`+"\n"); err != nil {
		return nil, err
	}
	var models []Model
	cursor := ""
	for page := 1; page <= 20; page++ {
		params := map[string]any{"limit": 100, "includeHidden": false}
		if cursor != "" {
			params["cursor"] = cursor
		}
		request, err := json.Marshal(map[string]any{"id": page, "method": "model/list", "params": params})
		if err != nil {
			return nil, err
		}
		type answer struct {
			ID     *int
			Error  *struct{}
			Result struct {
				Data []struct {
					Model, DisplayName        string
					Hidden, IsDefault         bool
					SupportedReasoningEfforts []struct{ ReasoningEffort string }
					DefaultReasoningEffort    string
				}
				NextCursor string
			}
		}
		var line json.RawMessage
		var reply answer
		if err := c.ask(string(request), &line, func() bool {
			reply = answer{}
			return json.Unmarshal(line, &reply) == nil && reply.ID != nil && *reply.ID == page
		}); err != nil {
			return nil, err
		}
		if reply.Error != nil {
			return nil, errors.New("the request was rejected")
		}
		for _, m := range reply.Result.Data {
			if m.Hidden || m.Model == "" {
				continue
			}
			model := Model{ID: m.Model, Label: label(m.DisplayName, m.Model), Default: m.IsDefault, DefaultEffort: m.DefaultReasoningEffort}
			for _, e := range m.SupportedReasoningEfforts {
				model.Efforts = append(model.Efforts, e.ReasoningEffort)
			}
			models = append(models, model)
		}
		if cursor = reply.Result.NextCursor; cursor == "" {
			break
		}
	}
	return models, nil
}

func grokModels(c *conversation) ([]Model, error) {
	var reply struct {
		ID     *int
		Error  *struct{}
		Result struct {
			Meta struct {
				ModelState struct {
					CurrentModelID  string
					AvailableModels []struct {
						ModelID, Name string
						Meta          struct {
							SupportsReasoningEffort *bool
							ReasoningEfforts        []struct {
								Value   string
								Default bool
							}
						} `json:"_meta"`
					}
				}
			} `json:"_meta"`
		}
	}
	if err := c.ask(`{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"bottleneck","version":"0.0.0"}}}`, &reply,
		func() bool { return reply.ID != nil && *reply.ID == 0 }); err != nil {
		return nil, err
	}
	if reply.Error != nil {
		return nil, errors.New("the request was rejected")
	}
	state := reply.Result.Meta.ModelState
	var models []Model
	for _, m := range state.AvailableModels {
		if m.ModelID == "" {
			continue
		}
		model := Model{ID: m.ModelID, Label: label(m.Name, m.ModelID), Default: m.ModelID == state.CurrentModelID}
		if m.Meta.SupportsReasoningEffort == nil || *m.Meta.SupportsReasoningEffort {
			for _, effort := range m.Meta.ReasoningEfforts {
				model.Efforts = append(model.Efforts, effort.Value)
				if effort.Default {
					model.DefaultEffort = effort.Value
				}
			}
		}
		models = append(models, model)
	}
	return models, nil
}

var openCodeModelID = regexp.MustCompile(`^[^\s/]+/\S+$`)

// These agents expose model IDs through a CLI command. Their catalogs have no
// separate effort choices.
func commandModels(provider string) ([]Model, error) {
	name, args := "agy", []string{"models"}
	if provider == "opencode" {
		name, args = "opencode", []string{"models", "--standalone"}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir, _ = os.UserHomeDir()
	cmd.Env = append(environment(), "BOTTLENECK_HOOKS=off")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("couldn't list %s models: %w", Name(provider), err)
	}
	var models []Model
	lines := bufio.NewScanner(io.LimitReader(stdout, 1_000_000))
	for lines.Scan() {
		line := strings.TrimSpace(lines.Text())
		id, title, _ := strings.Cut(line, "\t")
		id, title = strings.TrimSpace(id), strings.TrimSpace(title)
		if provider == "opencode" && openCodeModelID.MatchString(line) {
			models = append(models, Model{ID: line, Label: strings.Replace(line, "/", " / ", 1)})
		} else if provider == "antigravity" && id != "" && title != "" {
			models = append(models, Model{ID: id, Label: title})
		}
	}
	stdout.Close()
	if err := cmd.Wait(); err != nil {
		return nil, fmt.Errorf("couldn't list %s models using %s %s: %w", Name(provider), name, strings.Join(args, " "), err)
	}
	if err := lines.Err(); err != nil {
		return nil, fmt.Errorf("couldn't read %s models: %w", Name(provider), err)
	}
	if len(models) == 0 {
		return nil, fmt.Errorf("%s reported no models. Check that it's up to date and signed in", Name(provider))
	}
	return models, nil
}

func label(name, id string) string {
	if name = strings.TrimSpace(name); name != "" {
		return name
	}
	return id
}
