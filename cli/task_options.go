package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"slices"
	"strings"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

type taskOptions struct {
	provider, model, effort, mode *string
}

func stringOption(flags *flag.FlagSet, name string, dest **string) {
	flags.Func(name, "", func(value string) error {
		trimmed := strings.TrimSpace(value)
		*dest = &trimmed
		return nil
	})
}

func (o *taskOptions) flags(flags *flag.FlagSet) {
	stringOption(flags, "provider", &o.provider)
	stringOption(flags, "model", &o.model)
	stringOption(flags, "effort", &o.effort)
	stringOption(flags, "permission-mode", &o.mode)
}

func (o taskOptions) validateAdd() error {
	for _, option := range []struct {
		name  string
		value *string
	}{{"provider", o.provider}, {"model", o.model}, {"effort", o.effort}, {"permission-mode", o.mode}} {
		if option.value != nil && *option.value == "" {
			return fmt.Errorf("--%s needs a value. See bottleneck add --help", option.name)
		}
	}
	if o.provider != nil && *o.provider == "custom" {
		return fmt.Errorf("Bottleneck can't run the custom provider. Use %s", strings.Join(agent.TaskProviders, ", "))
	}
	return nil
}

func (o taskOptions) apply(c *store.Conn, t *store.Task, folder string) error {
	if o.provider != nil && *o.provider != t.Provider {
		if *o.provider != "" && *o.provider != "custom" && !slices.Contains(agent.TaskProviders, *o.provider) {
			return fmt.Errorf("unknown provider %q. Use %s", *o.provider, strings.Join(agent.TaskProviders, ", "))
		}
		t.Provider, t.Model, t.Effort = *o.provider, "", ""
	}
	if o.model != nil {
		if t.Model != *o.model {
			t.Effort = ""
		}
		t.Model = *o.model
	}
	if o.effort != nil {
		t.Effort = *o.effort
	}
	checkModel := o.model != nil && t.Model != "" || o.effort != nil && t.Effort != ""
	if !checkModel && o.mode == nil {
		return nil
	}

	provider, model, _, err := c.TaskAgent(*t)
	if err != nil {
		return err
	}
	if o.mode != nil && *o.mode != "" && !slices.Contains(agent.TaskModes(provider), *o.mode) {
		return fmt.Errorf("permission mode %q is unavailable for %s. See bottleneck add --help for native modes",
			*o.mode, provider)
	}
	if checkModel {
		models, err := agent.Models(provider)
		if err != nil {
			return err
		}
		if model == "" && slices.Contains(agent.Providers, provider) {
			model = agent.Configured(provider, folder).Model
		}
		i := slices.IndexFunc(models, func(m agent.Model) bool {
			if model == "" || model == "default" {
				return m.Default
			}
			return m.ID == model || m.Alias == model
		})
		if i < 0 && provider == "codex" && model != "" {
			// Accept the short name people use for GPT models, and save the native ID.
			i = slices.IndexFunc(models, func(m agent.Model) bool { return m.ID == "gpt-"+model })
		}
		if i < 0 {
			if model == "" {
				return fmt.Errorf("%s did not report a default model. Pass --model with a choice from bottleneck models %s", provider, provider)
			}
			return fmt.Errorf("model %q is unavailable for %s. See bottleneck models %s for choices", model, provider, provider)
		}
		chosen := models[i]
		if t.Effort != "" && !slices.Contains(chosen.Efforts, t.Effort) {
			if len(chosen.Efforts) == 0 {
				return fmt.Errorf("model %q for %s has no separate effort choices. Omit --effort", chosen.ID, provider)
			}
			return fmt.Errorf("effort %q is unavailable for %s. Choices: %s", t.Effort, chosen.ID, strings.Join(chosen.Efforts, ", "))
		}
		if o.model != nil && t.Model != "" || o.model == nil && o.effort != nil && t.Effort != "" && t.Model == "" {
			// An explicit effort belongs to the model it was checked against.
			t.Model = chosen.ID
		}
	}
	if t.Provider == "" && (checkModel || o.mode != nil && *o.mode != "") {
		// These choices belong to the provider they were validated for.
		t.Provider = provider
	}
	return nil
}

func listModels(args []string, w io.Writer) error {
	if len(args) == 1 && (args[0] == "--help" || args[0] == "-h") {
		return flag.ErrHelp
	}
	if len(args) != 1 || !slices.Contains(agent.TaskProviders, args[0]) {
		return fmt.Errorf("use bottleneck models <provider>. Providers: %s", strings.Join(agent.TaskProviders, ", "))
	}
	models, err := agent.Models(args[0])
	if err != nil {
		return err
	}
	for _, model := range models {
		id := model.ID
		if model.Default {
			id += " (default)"
		}
		efforts := "no separate effort choices"
		if len(model.Efforts) > 0 {
			efforts = strings.Join(model.Efforts, ", ")
		}
		fmt.Fprintf(w, "%s\t%s\n", id, efforts)
	}
	return nil
}

// Older desktop dispatchers can fall back to Full Access if every sandboxed
// mode was hidden in Settings. Save the native safe default in that case.
func safeTaskDefault(c *store.Conn, t store.Task) (provider, mode string, err error) {
	var visibility struct{ DisabledModes map[string][]string }
	raw, err := c.Setting("agent.visibility")
	if err != nil || json.Unmarshal([]byte(raw), &visibility) != nil || len(visibility.DisabledModes) == 0 {
		return "", "", err
	}
	provider, _, _, err = c.TaskAgent(t)
	if err != nil {
		return "", "", err
	}
	modes := agent.TaskModes(provider)
	if len(modes) < 2 || modes[len(modes)-1] != "fullAccess" {
		return "", "", nil
	}
	hidden := visibility.DisabledModes[provider]
	if slices.Contains(hidden, "fullAccess") {
		return "", "", nil
	}
	for _, mode := range modes[:len(modes)-1] {
		if !slices.Contains(hidden, mode) {
			return "", "", nil
		}
	}
	return provider, modes[0], nil
}

func printTaskOptions(w io.Writer, t store.Task, mode *string) {
	var settings []string
	for _, item := range []struct{ label, value string }{
		{"provider", t.Provider}, {"model", t.Model}, {"effort", t.Effort},
	} {
		if item.value != "" {
			settings = append(settings, item.label+" "+item.value)
		}
	}
	if mode != nil && *mode != "" {
		settings = append(settings, "permission mode "+agent.DescribeMode(*mode))
	}
	if len(settings) > 0 {
		fmt.Fprintln(w, strings.Join(settings, ", "))
	}
}
