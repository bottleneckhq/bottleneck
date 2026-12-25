package board

import (
	"fmt"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
)

const usageAge = time.Minute // As often as the desktop app checks.

// accountUsage is the last usage read for an agent. It's kept when a later
// check fails, until its limits reset.
type accountUsage struct {
	agent.Usage
	loading bool
	checked time.Time
}

type usageLoaded struct {
	provider string
	usage    agent.Usage
	err      error
}

// loadStandard works out what a new task would run with.
func (m *model) loadStandard() error {
	// The composer can hold a task's own permission mode, which reading the
	// settings again would replace.
	if m.form != nil || len(m.projects) == 0 {
		return nil
	}
	f, err := m.newForm()
	if err != nil {
		return err
	}
	m.restoreChoice(f)
	f.readConfig()
	m.standard = f
	return nil
}

// checkAgent reads the default agent's models once, and its usage when that's old.
// Settings shows every agent's usage.
func (m *model) checkAgent() tea.Cmd {
	var cmds []tea.Cmd
	if m.standard != nil {
		p := m.standard.provider
		if m.agents.failed[p] == nil {
			cmds = append(cmds, m.agents.load(p))
		}
		cmds = append(cmds, m.checkUsage(p))
	}
	if m.settings != nil && m.settings.page == usagePage {
		for _, p := range m.agents.providers {
			cmds = append(cmds, m.checkUsage(p))
		}
	}
	return tea.Batch(cmds...)
}

func (m *model) checkUsage(provider string) tea.Cmd {
	u := m.usage[provider]
	if u.loading || time.Since(u.checked) < usageAge {
		return nil
	}
	if m.usage == nil {
		m.usage = map[string]accountUsage{}
	}
	u.loading = true
	m.usage[provider] = u
	return func() tea.Msg {
		usage, err := agent.AccountUsage(provider)
		return usageLoaded{provider, usage, err}
	}
}

func (m *model) afterUsage(msg usageLoaded) {
	u := m.usage[msg.provider]
	u.loading, u.checked = false, time.Now()
	if msg.err == nil {
		u.Usage = msg.usage
	}
	m.usage[msg.provider] = u
}

// titleBar follows the desktop app's: the default agent and its usage beside the
// name, then the task counts and the project filter on the right.
func (m *model) titleBar(s boardStyles) string {
	// A filtered board is marked, so hidden projects aren't forgotten.
	project, projectStyle := allProjects, s.muted
	for _, p := range m.projects {
		if p.ID == m.filter {
			project, projectStyle = clean(p.Name), s.mark
		}
	}
	right := projectStyle.Render(ansi.Truncate(project, max(m.width/4, len(allProjects)), "…")) + " "
	counted := right
	if n := len(m.columns[2].tasks) + len(m.columns[3].tasks); n > 0 {
		counted = lipgloss.NewStyle().Foreground(s.status[2]).Render(fmt.Sprintf("%d waiting", n)) + "   " + counted
	}
	if n := len(m.columns[1].tasks); n > 0 {
		counted = lipgloss.NewStyle().Foreground(s.status[1]).Render(fmt.Sprintf("%d working", n)) + "  " + counted
	}

	logo := " " + s.mark.Render(")(")
	brand := logo + " " + s.bold.Render("bottleneck")
	// Each choice leaves out more than the one before, to fit a narrower window.
	var choices [][2]string
	if f := m.standard; f != nil {
		name := s.bold.Render(agent.Name(f.provider))
		model, effort := f.running(&m.agents)
		model, effort = " "+s.text.Render(clean(model)), " "+s.muted.Render(clean(effort))
		usage := "  " + m.usageView(s, f.provider, false)
		choices = [][2]string{
			{brand + "   " + name + model + effort + "  " + m.usageView(s, f.provider, true), counted},
			{brand + "   " + name + model + effort + usage, counted},
			{brand + "   " + name + model + usage, counted},
			{brand + "   " + name + usage, counted},
		}
	}
	choices = append(choices, [2]string{brand, counted}, [2]string{logo, counted}, [2]string{logo, right})
	for _, c := range choices {
		if gap := m.width - ansi.StringWidth(c[0]) - ansi.StringWidth(c[1]); gap >= 2 {
			return c[0] + strings.Repeat(" ", gap) + c[1]
		}
	}
	return logo + " " + right
}

type limit struct {
	agent.Window
	label string
	reset string // When it starts over, in local time.
}

// limits returns the session limit, then the weekly one. A limit that has
// started over says nothing about what's used now, so it's left out.
func (u accountUsage) limits() []limit {
	var limits []limit
	for _, l := range []struct {
		agent.Window
		label, layout string
	}{{u.Session, "Session", "3:04 PM"}, {u.Week, "Week", "Mon 3:04 PM"}} {
		if l.Resets.After(time.Now()) {
			l.Percent = min(l.Percent, 100)
			limits = append(limits, limit{l.Window, l.label, l.Resets.Local().Format(l.layout)})
		}
	}
	return limits
}

// missing says why there are no limits to show.
func (u accountUsage) missing() string {
	if u.checked.IsZero() {
		return "Checking usage…"
	}
	return "Usage unavailable"
}

// style stands out more as the limit gets closer.
func (l limit) style(s boardStyles) lipgloss.Style {
	if l.Percent >= 70 {
		return s.notice.Bold(l.Percent >= 90)
	}
	return s.muted
}

// usageView shows an agent's limits on one line.
func (m *model) usageView(s boardStyles, provider string, resets bool) string {
	u := m.usage[provider]
	var parts []string
	for _, l := range u.limits() {
		part := l.style(s).Render(fmt.Sprintf("%.0f%%", l.Percent))
		if resets {
			part += " " + s.muted.Render(l.reset)
		}
		parts = append(parts, part)
	}
	if len(parts) == 0 {
		return s.muted.Render(u.missing())
	}
	return strings.Join(parts, s.muted.Render(" · "))
}
