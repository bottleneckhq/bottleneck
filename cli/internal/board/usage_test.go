package board

import (
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
)

func TestRangeStart(t *testing.T) {
	now := time.Date(2026, 12, 23, 15, 40, 12, 5, time.Local)
	for choice, want := range []time.Time{
		time.Date(2026, 12, 22, 16, 0, 0, 0, time.Local),
		time.Date(2026, 12, 17, 0, 0, 0, 0, time.Local),
		time.Date(2026, 11, 24, 0, 0, 0, 0, time.Local),
		time.Date(2026, 9, 25, 0, 0, 0, 0, time.Local),
	} {
		if got := rangeStart(choice, now); !got.Equal(want) {
			t.Errorf("%s: got %v, want %v", tokenRanges[choice].label, got, want)
		}
	}
}

func TestCompact(t *testing.T) {
	for count, want := range map[int64]string{0: "0", 999: "999", 1000: "1K", 1234: "1.23K", 999_499: "999K", 999_950: "1M", 412_300_000: "412M", 5_600_000_000: "5.6B"} {
		if got := compact(count); got != want {
			t.Errorf("compact(%d) = %q, want %q", count, got, want)
		}
	}
}

func TestUsageSettings(t *testing.T) {
	m := &model{columns: arrange(nil, ""), width: 90, height: 24, standard: &form{provider: "claude"}}
	m.agents = agentChoices{providers: []string{"claude", "codex"}, loading: map[string]bool{"claude": true}}
	key := func(k tea.KeyMsg) { m.Update(k) }
	view := func() string { return ansi.Strip(m.View()) }
	expect := func(wants ...string) {
		t.Helper()
		for _, want := range wants {
			if got := view(); !strings.Contains(got, want) {
				t.Fatalf("%q is missing:\n%s", want, got)
			}
		}
	}

	m.checkAgent()
	if m.usage["codex"].loading {
		t.Error("checked an agent that isn't shown")
	}
	key(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("?")})
	key(tea.KeyMsg{Type: tea.KeyDown})
	expect("▌ Usage")
	key(tea.KeyMsg{Type: tea.KeyEnter})
	expect("Settings / Usage", "Checking usage…", "Reading session logs…", "[30d]")
	if !m.usage["codex"].loading || !m.tokens.loading {
		t.Error("opening Usage didn't check every agent and read the logs")
	}
	if m.readTokens() != nil {
		t.Error("started a second read")
	}

	now := time.Now()
	week := now.Add(72 * time.Hour)
	m.Update(usageLoaded{provider: "claude", usage: agent.Usage{
		Session: agent.Window{Percent: 40, Resets: now.Add(-time.Minute)}, // Already started over.
		Week:    agent.Window{Percent: 78, Resets: week}}})
	m.Update(tokensLoaded{unreadable: []string{"opencode"}, entries: []agent.TokenEntry{
		{Provider: "codex", Session: "1", Model: "gpt-6.2-sol", At: now, Input: 1000},
		{Provider: "claude", Session: "1", Model: "claude-opus-5-6", At: now, CacheRead: 2000, Output: 1000},
		{Provider: "claude", Session: "2", Model: "claude-opus-5-6", At: now.AddDate(0, 0, -60), Input: 6000},
		{Provider: "claude", Session: "3", Model: "empty", At: now},
	}})
	expect("Week      78%  ████████░░  "+week.Format("Mon 3:04 PM"), "Couldn't read OpenCode's logs",
		"4K processed · 2 sessions", "2K cached · 1K uncached", "claude-opus-5-6      3K   75.0%", "gpt-6.2-sol          1K   25.0%")
	if got := view(); strings.Contains(got, "Session   40%") || strings.Contains(got, "empty") {
		t.Errorf("showed an expired limit or a model without usage:\n%s", got)
	}
	key(tea.KeyMsg{Type: tea.KeyRight})
	expect("[90d]", "10K processed · 3 sessions")

	// A small window scrolls to the last model, and no further.
	m.Update(tea.WindowSizeMsg{Width: 38, Height: 14})
	for range 30 {
		key(tea.KeyMsg{Type: tea.KeyDown})
	}
	expect("gpt-6.2-sol", "10.0%")
	key(tea.KeyMsg{Type: tea.KeyEsc})
	expect("Help", "▌ Usage")
	key(tea.KeyMsg{Type: tea.KeyEsc})
	if m.settings != nil {
		t.Error("Help didn't close")
	}
}

func TestHelpScrollsPastTheSettings(t *testing.T) {
	m := &model{columns: arrange(nil, ""), width: 90, settings: &settingsModal{}}
	for _, height := range []int{12, 14, 24} {
		m.height, m.settings = height, &settingsModal{}
		for range 30 {
			m.Update(tea.KeyMsg{Type: tea.KeyDown})
		}
		if view := ansi.Strip(m.View()); !strings.Contains(view, "Quit the board") {
			t.Errorf("at %d rows, the last shortcut can't be reached:\n%s", height, view)
		}
		for range 30 {
			m.Update(tea.KeyMsg{Type: tea.KeyUp})
		}
		if m.settings.row != 0 || m.settings.offset != 0 {
			t.Errorf("at %d rows, didn't return to Theme", height)
		}
	}
}
