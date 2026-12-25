package board

import (
	"encoding/json"
	"os/exec"
	"regexp"
	"slices"
	"strings"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

// agentChoices is what # can suggest. It's kept while the board is open, so
// models are only listed once.
type agentChoices struct {
	providers []string // Installed, and not hidden in the desktop app.
	hidden    map[string][]string
	models    map[string][]agent.Model
	loading   map[string]bool
	failed    map[string]error

	modes       map[string]string // The permission mode last picked for each agent.
	hiddenModes map[string][]string
}

type modelsLoaded struct {
	provider string
	models   []agent.Model
	err      error
}

// agentSettings reads the desktop app's default agent and hidden choices. Values
// it can't read count as unset, as they do in the app.
func (m *model) agentSettings() (provider, model, effort string, err error) {
	var defaults struct{ Provider, Model, EffortLevel string }
	var visibility struct {
		DisabledProviders []string
		DisabledModels    map[string][]string
		DisabledModes     map[string][]string
	}
	for key, value := range map[string]any{"agent.defaults": &defaults, "agent.visibility": &visibility} {
		raw, err := m.store.Setting(key)
		if err != nil {
			return "", "", "", err
		}
		json.Unmarshal([]byte(raw), value)
	}
	if m.agents.models == nil {
		m.agents = agentChoices{models: map[string][]agent.Model{}, loading: map[string]bool{}, failed: map[string]error{}}
	}
	modes, err := readModes(&m.store.Conn)
	if err != nil {
		return "", "", "", err
	}
	m.agents.modes = modes
	m.agents.hiddenModes = visibility.DisabledModes
	m.agents.hidden, m.agents.providers = visibility.DisabledModels, nil
	for _, p := range agent.Providers {
		if _, err := exec.LookPath(p); err == nil && !slices.Contains(visibility.DisabledProviders, p) {
			m.agents.providers = append(m.agents.providers, p)
		}
	}
	if slices.Contains(agent.Providers, defaults.Provider) {
		return defaults.Provider, defaults.Model, defaults.EffortLevel, nil
	}
	return agent.Providers[0], "", "", nil
}

// modesKey keeps the composer's permission modes. The desktop app has its own,
// because one that's fine in its sandbox may not be here.
const modesKey = "cli.permissionModes"

func readModes(c *store.Conn) (map[string]string, error) {
	raw, err := c.Meta(modesKey)
	var modes map[string]string
	if json.Unmarshal([]byte(raw), &modes) != nil || modes == nil {
		modes = make(map[string]string)
	}
	return modes, err
}

// mode is the permission mode a new task starts in. The zero mode is the agent's default.
func (a *agentChoices) mode(provider string) agent.Mode {
	for _, mode := range agent.Modes(provider) {
		if mode.ID == a.modes[provider] && !slices.Contains(a.hiddenModes[provider], mode.ID) {
			return mode
		}
	}
	return agent.Mode{}
}

func (m *model) nextMode(provider string) {
	list := []string{""}
	for _, mode := range agent.Modes(provider) {
		if !slices.Contains(m.agents.hiddenModes[provider], mode.ID) {
			list = append(list, mode.ID)
		}
	}
	if len(list) == 1 {
		return
	}
	at := slices.Index(list, m.agents.mode(provider).ID)
	mode := list[(at+1)%len(list)]
	if m.check(m.store.Tx(func(c *store.Conn) error {
		// The form can hold task-specific modes or be open in another terminal.
		// Save only the preference the user just picked.
		modes, err := readModes(c)
		if err != nil {
			return err
		}
		modes[provider] = mode
		raw, err := json.Marshal(modes)
		if err != nil {
			return err
		}
		return c.SetMeta(modesKey, string(raw))
	})) {
		m.agents.modes[provider] = mode
	}
}

func (a *agentChoices) load(providers ...string) tea.Cmd {
	var cmds []tea.Cmd
	for _, p := range providers {
		if a.models[p] != nil || a.loading[p] {
			continue
		}
		a.loading[p] = true
		delete(a.failed, p)
		cmds = append(cmds, func() tea.Msg {
			models, err := agent.Models(p)
			return modelsLoaded{p, models, err}
		})
	}
	return tea.Batch(cmds...)
}

func (a *agentChoices) loaded(msg modelsLoaded) {
	delete(a.loading, msg.provider)
	if msg.err != nil {
		a.failed[msg.provider] = msg.err
		return
	}
	a.models[msg.provider] = msg.models
}

// model finds a model, or the agent's default one when id is empty or unlisted.
func (a *agentChoices) model(provider, id string) (agent.Model, bool) {
	for _, match := range []func(agent.Model) bool{
		func(m agent.Model) bool { return m.ID == id },
		func(m agent.Model) bool { return id != "" && m.Alias == id },
		func(m agent.Model) bool { return m.Default },
	} {
		if i := slices.IndexFunc(a.models[provider], match); i >= 0 {
			return a.models[provider][i], true
		}
	}
	return agent.Model{}, false
}

// choiceKey keeps the last agent and model, and the effort picked for each model.
const choiceKey = "cli.agentChoice"

type choice struct {
	Provider string            `json:"provider"`
	Model    string            `json:"model,omitempty"`
	Effort   string            `json:"effort,omitempty"`
	Efforts  map[string]string `json:"efforts,omitempty"`
}

func readChoice(c *store.Conn) (choice, error) {
	raw, err := c.Meta(choiceKey)
	var saved choice
	// One that can't be read is the same as none.
	if json.Unmarshal([]byte(raw), &saved) != nil || !slices.Contains(agent.Providers, saved.Provider) {
		return choice{}, err
	}
	return saved, err
}

func (m *model) restoreChoice(f *form) {
	saved, err := readChoice(&m.store.Conn)
	if m.check(err) && saved.Provider != "" {
		f.provider, f.model, f.effort = saved.Provider, saved.Model, saved.Effort
	}
}

func (m *model) applyOption(f *form, picked option) {
	beforeProvider, beforeModel := f.provider, f.model
	before, _ := f.resolvedModel(&m.agents)
	beforeKey := beforeProvider + "/" + before.ID
	f.apply(picked, &m.agents)
	f.readConfig()
	if picked.kind == "project" || f.edit != nil {
		return
	}

	current, known := f.resolvedModel(&m.agents)
	key := f.provider + "/" + current.ID
	if picked.kind != "effort" && key != beforeKey {
		f.effort = ""
	}
	effort := f.effort
	if m.check(m.store.Tx(func(c *store.Conn) error {
		saved, err := readChoice(c)
		if err != nil {
			return err
		}
		if saved.Efforts == nil {
			saved.Efforts = make(map[string]string)
			// Older versions kept only one effort alongside the last model choice.
			if saved.Effort != "" {
				legacyKey := saved.Provider + "/" + saved.Model
				if saved.Provider == beforeProvider && saved.Model == beforeModel {
					legacyKey = beforeKey
				}
				saved.Efforts[legacyKey] = saved.Effort
			}
		}
		if picked.kind == "effort" {
			saved.Efforts[key] = effort
		} else if remembered := saved.Efforts[key]; remembered != "" && (!known || slices.Contains(current.Efforts, remembered)) {
			effort = remembered
		}
		saved.Provider, saved.Model, saved.Effort = f.provider, f.model, effort
		raw, err := json.Marshal(saved)
		if err != nil {
			return err
		}
		return c.SetMeta(choiceKey, string(raw))
	})) {
		f.effort = effort
	}
}

// readConfig reads what the agent's own settings choose in the current project.
func (f *form) readConfig() {
	f.config = agent.Configured(f.provider, f.projects[f.project].Path)
}

// modelID is the model a task would run: the picked one, or the configured one.
// It's empty when that's the agent's own default.
func (f *form) modelID() string {
	if f.model != "" {
		return f.model
	}
	return f.config.Model
}

// resolvedModel uses the exact ID for aliases and the default when there is no ID.
func (f *form) resolvedModel(a *agentChoices) (agent.Model, bool) {
	id := f.modelID()
	if found, ok := a.model(f.provider, id); ok && (id == "" || found.ID == id || found.Alias == id) {
		return found, true
	}
	return agent.Model{ID: id}, false
}

// running names the model and effort a task would run with.
func (f *form) running(a *agentChoices) (model, effort string) {
	found, ok := f.resolvedModel(a)
	model, effort = "default model", f.effort
	if ok {
		model = found.Label
	} else if found.ID != "" {
		model = found.ID
	}
	if effort == "" {
		effort = f.config.EffortFor(found.ID)
	}
	if effort == "" {
		effort = found.DefaultEffort
	}
	if effort == "" {
		effort = "default effort"
	}
	return model, effort
}

// query is the @ or # word being typed before the cursor.
type query struct {
	trigger byte
	text    string
	length  int // In characters, with the trigger.
}

// These follow the desktop app: project names can contain spaces, and neither
// trigger needs a space before it.
var shortcut = regexp.MustCompile(`(@[^@#\n]*|#[^\s@#]*)$`)

func findQuery(beforeCursor string) *query {
	token := shortcut.FindString(beforeCursor)
	if token == "" {
		return nil
	}
	return &query{token[0], strings.ToLower(strings.TrimSpace(token[1:])), len([]rune(token))}
}

type option struct {
	kind, label, detail string
	provider, value     string
}

func (f *form) options(a *agentChoices) []option {
	if f.query == nil {
		return nil
	}
	search := f.query.text
	var list []option
	if f.query.trigger == '@' {
		for _, p := range f.projects {
			if strings.Contains(strings.ToLower(p.Name), search) {
				list = append(list, option{kind: "project", label: clean(p.Name), detail: "Project", value: p.ID})
			}
		}
		return list
	}
	for _, p := range a.providers {
		list = append(list, option{"agent", agent.Name(p), "Agent", p, p})
	}
	for _, p := range a.providers {
		for _, m := range a.models[p] {
			if !slices.Contains(a.hidden[p], m.ID) {
				list = append(list, option{"model", clean(m.Label), "Model · " + agent.Name(p), p, m.ID})
			}
		}
	}
	current, _ := a.model(f.provider, f.modelID())
	for _, e := range current.Efforts {
		list = append(list, option{"effort", clean(e), "Effort", f.provider, e})
	}
	// Exact matches first, then prefixes, so #high picks high over xhigh.
	var ranked [3][]option
	for _, o := range list {
		if search == "agent" || search == "model" || search == "effort" {
			if o.kind == search && (search != "model" || o.provider == f.provider) {
				ranked[0] = append(ranked[0], o)
			}
			continue
		}
		rank := 3
		for _, text := range []string{o.label, o.value, o.kind} {
			switch text = strings.ToLower(text); {
			case text == search:
				rank = 0
			case strings.HasPrefix(text, search):
				rank = min(rank, 1)
			case strings.Contains(text, search):
				rank = min(rank, 2)
			}
		}
		if rank < 3 {
			ranked[rank] = append(ranked[rank], o)
		}
	}
	return slices.Concat(ranked[:]...)
}

// apply replaces the typed shortcut with the setting it names.
func (f *form) apply(o option, a *agentChoices) {
	for range f.query.length {
		f.input, _ = f.input.Update(tea.KeyMsg{Type: tea.KeyBackspace})
	}
	f.query = nil
	switch o.kind {
	case "project":
		f.project = slices.IndexFunc(f.projects, func(p store.Project) bool { return p.ID == o.value })
		f.pickedProject = true
	case "effort":
		f.effort = o.value
	case "agent", "model":
		if o.provider != f.provider {
			f.provider, f.model, f.effort = o.provider, "", ""
		}
		if o.kind == "model" {
			f.model = o.value
			if m, _ := a.model(f.provider, f.model); !slices.Contains(m.Efforts, f.effort) {
				f.effort = ""
			}
		}
	}
}
