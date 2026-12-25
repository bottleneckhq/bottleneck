package board

import (
	"cmp"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
)

// tokenRanges are the desktop app's. The first is in hours, the rest in days.
var tokenRanges = []struct {
	label string
	days  int
}{{"24h", 0}, {"7d", 7}, {"30d", 30}, {"90d", 90}}

const (
	usualRange   = 2
	longestRange = 3
)

// rangeStart returns when a range begins. It ends with the current hour or day.
func rangeStart(choice int, now time.Time) time.Time {
	now = now.Local()
	if days := tokenRanges[choice].days; days > 0 {
		// By calendar day, since a day can be 23 or 25 hours long.
		return time.Date(now.Year(), now.Month(), now.Day()-days+1, 0, 0, 0, 0, time.Local)
	}
	hour := now.Add(-time.Duration(now.Minute())*time.Minute - time.Duration(now.Second())*time.Second - time.Duration(now.Nanosecond()))
	return hour.Add(-23 * time.Hour)
}

// tokenUsage holds the longest range's responses, so changing the range doesn't
// read the logs again.
type tokenUsage struct {
	reader     agent.TokenReader
	entries    []agent.TokenEntry
	unreadable []string
	loading    bool
	loaded     bool
	total      tokenTotal
}

type tokensLoaded struct {
	entries    []agent.TokenEntry
	unreadable []string
}

// tokenTotal adds up the responses in one range.
type tokenTotal struct {
	agent.TokenEntry
	sessions int
	models   []modelTokens // Largest first.
}

type modelTokens struct {
	provider, model string
	tokens          int64
}

func totalTokens(entries []agent.TokenEntry, since time.Time) tokenTotal {
	var total tokenTotal
	sessions := map[[2]string]bool{}
	models := map[[2]string]int64{}
	for _, e := range entries {
		if e.At.Before(since) || e.Tokens() == 0 {
			continue
		}
		total.Input += e.Input
		total.CacheRead += e.CacheRead
		total.CacheWrite += e.CacheWrite
		total.Output += e.Output
		sessions[[2]string{e.Provider, e.Session}] = true
		models[[2]string{e.Provider, e.Model}] += e.Tokens()
	}
	total.sessions = len(sessions)
	for key, tokens := range models {
		total.models = append(total.models, modelTokens{key[0], key[1], tokens})
	}
	slices.SortFunc(total.models, func(a, b modelTokens) int {
		return cmp.Or(cmp.Compare(b.tokens, a.tokens), cmp.Compare(a.model, b.model), cmp.Compare(a.provider, b.provider))
	})
	return total
}

func (m *model) openUsage() tea.Cmd {
	f := m.settings
	f.page, f.offset, f.tokens, f.message = usagePage, 0, usualRange, ""
	m.countTokens()
	return tea.Batch(m.checkAgent(), m.readTokens())
}

// readTokens reads the logs again. Only one read runs at a time.
func (m *model) readTokens() tea.Cmd {
	if m.tokens.loading {
		return nil
	}
	m.tokens.loading = true
	reader := &m.tokens.reader
	return func() tea.Msg {
		entries, unreadable := reader.Read(rangeStart(longestRange, time.Now()))
		return tokensLoaded{entries, unreadable}
	}
}

func (m *model) afterTokens(msg tokensLoaded) {
	t := &m.tokens
	t.entries, t.unreadable, t.loading, t.loaded = msg.entries, msg.unreadable, false, true
	if m.settings != nil && m.settings.page == usagePage {
		m.countTokens()
	}
}

func (m *model) countTokens() {
	m.tokens.total = totalTokens(m.tokens.entries, rangeStart(m.settings.tokens, time.Now()))
}

func (m *model) usageKey(key string) {
	f := m.settings
	width, height, _ := m.modalSize()
	last := func() int { return max(0, len(m.usageLines(m.styles(), width))-usageRows(height)) }
	switch key {
	case "left", "h":
		f.tokens = max(0, f.tokens-1)
		m.countTokens()
	case "right", "l":
		f.tokens = min(len(tokenRanges)-1, f.tokens+1)
		m.countTokens()
	case "up", "k":
		f.offset = max(0, min(f.offset, last())-1)
	case "down", "j":
		f.offset = min(last(), f.offset+1)
	}
}

// usageRows leaves room for the heading, a blank line, and the keys.
func usageRows(height int) int { return max(1, height-3) }

func (m *model) usageLines(s boardStyles, width int) []string {
	lines := append([]string{" " + s.bold.Render("Limits")}, m.limitLines(s, width)...)

	ranges := " " + s.bold.Render("Tokens")
	for i, r := range tokenRanges {
		if i == m.settings.tokens {
			ranges += " " + s.mark.Render("["+r.label+"]")
		} else {
			ranges += "  " + s.muted.Render(r.label) + " "
		}
	}
	lines = append(lines, "", ranges)

	t := &m.tokens
	if !t.loaded {
		return append(lines, " "+s.muted.Render("Reading session logs…"))
	}
	for _, p := range t.unreadable {
		lines = append(lines, " "+s.notice.Render("Couldn't read "+agent.Name(p)+"'s logs"))
	}
	all := t.total.Tokens()
	if all == 0 {
		return append(lines, " "+s.muted.Render("No usage recorded in this time"))
	}
	sessions := "sessions"
	if t.total.sessions == 1 {
		sessions = "session"
	}
	lines = append(lines, flow([]string{compact(all) + " processed", fmt.Sprintf("%d %s", t.total.sessions, sessions)}, width)...)
	for _, line := range flow([]string{
		compact(t.total.CacheRead) + " cached", compact(t.total.Input) + " uncached",
		compact(t.total.CacheWrite) + " cache writes", compact(t.total.Output) + " output",
	}, width) {
		lines = append(lines, s.muted.Render(line))
	}
	lines = append(lines, "")

	const numbers = 16 // A count, a share, and the spaces before them.
	names, longest := make([]string, len(t.total.models)), 0
	for i, model := range t.total.models {
		names[i] = ansi.Truncate(clean(model.model), max(1, width-numbers-2), "…")
		longest = max(longest, ansi.StringWidth(names[i]))
	}
	for i, model := range t.total.models {
		gap := strings.Repeat(" ", longest-ansi.StringWidth(names[i]))
		lines = append(lines, " "+names[i]+gap+fmt.Sprintf("  %6s", compact(model.tokens))+s.muted.Render(fmt.Sprintf("  %6s", share(model.tokens, all))))
	}
	return lines
}

func (m *model) limitLines(s boardStyles, width int) []string {
	if len(m.agents.providers) == 0 {
		return []string{" " + s.muted.Render("No Claude Code or Codex to check")}
	}
	const meter = 10
	wide := width >= 50
	var lines []string
	for _, p := range m.agents.providers {
		name := fmt.Sprintf(" %-6s", agent.Name(p))
		u := m.usage[p]
		limits := u.limits()
		if len(limits) == 0 {
			lines = append(lines, name+"  "+s.muted.Render(u.missing()))
			continue
		}
		if !wide {
			lines = append(lines, name)
			name = ""
		}
		for _, l := range limits {
			line := fmt.Sprintf("%s  %-7s  ", name, l.label) + l.style(s).Render(fmt.Sprintf("%3.0f%%", l.Percent)) + "  "
			if wide {
				used := min(max(int(l.Percent/100*meter+0.5), 0), meter)
				line += l.style(s).Render(strings.Repeat("█", used)) + s.divider.Render(strings.Repeat("░", meter-used)) + "  "
				name = strings.Repeat(" ", len(name))
			}
			lines = append(lines, line+s.muted.Render(l.reset))
		}
	}
	return lines
}

// flow joins parts with dots, starting a new line when the next one won't fit.
func flow(parts []string, width int) []string {
	lines := []string{" " + parts[0]}
	for _, part := range parts[1:] {
		last := &lines[len(lines)-1]
		if joined := *last + " · " + part; ansi.StringWidth(joined) <= width {
			*last = joined
		} else {
			lines = append(lines, " "+part)
		}
	}
	return lines
}

// compact shortens a count to three digits, like the desktop app.
func compact(count int64) string {
	if count < 1000 {
		return strconv.FormatInt(count, 10)
	}
	value, unit := float64(count), ""
	for _, unit = range []string{"K", "M", "B", "T"} {
		if value /= 1000; value < 999.5 {
			break
		}
	}
	return strconv.FormatFloat(value, 'g', 3, 64) + unit
}

func share(part, whole int64) string {
	percent := float64(part) / float64(whole) * 100
	if percent > 0 && percent < 0.1 {
		return "<0.1%"
	}
	return fmt.Sprintf("%.1f%%", percent)
}
