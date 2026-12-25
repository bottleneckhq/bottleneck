package board

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/x/ansi"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

func TestTitleBar(t *testing.T) {
	tasks := []store.Task{{ID: "a", Status: store.Working}, {ID: "b", Status: store.NeedsYou}, {ID: "c", Status: store.Review}}
	m := &model{columns: arrange(tasks, ""), height: 24, standard: &form{provider: "claude", model: "opus", effort: "high"}}
	at := func(width int) string {
		m.width = width
		line, _, _ := strings.Cut(ansi.Strip(m.View()), "\n")
		return line
	}
	if got := at(120); !strings.HasPrefix(got, " )( bottleneck   Claude opus high  Checking usage…  ") || !strings.HasSuffix(got, "  1 working  2 waiting   All projects ") || ansi.StringWidth(got) != 120 {
		t.Errorf("got %q", got)
	}

	session, week := time.Now().Add(time.Hour), time.Now().Add(72*time.Hour)
	m.usage = map[string]accountUsage{}
	m.afterUsage(usageLoaded{provider: "claude", usage: agent.Usage{Session: agent.Window{Percent: 78.1, Resets: session}, Week: agent.Window{Percent: 21, Resets: week}}})
	m.afterUsage(usageLoaded{provider: "claude", err: errors.New("offline")}) // Keeps the last usage.
	for _, c := range []struct {
		width int
		left  string
	}{
		{120, " )( bottleneck   Claude opus high  78% " + session.Format("3:04 PM") + " · 21% " + week.Format("Mon 3:04 PM") + "  "},
		{90, " )( bottleneck   Claude opus high  78% · 21%  "},
		{80, " )( bottleneck   Claude opus  78% · 21%  "},
		{74, " )( bottleneck   Claude  78% · 21%  "},
		{52, " )( bottleneck  "},
		{40, " )(  "},
		{24, " )(  "},
	} {
		if got := at(c.width); !strings.HasPrefix(got, c.left) || !strings.HasSuffix(got, " All projects ") || ansi.StringWidth(got) != c.width {
			t.Errorf("at %d: %q", c.width, got)
		}
	}

	// A limit that has started over says nothing about what's used now.
	m.afterUsage(usageLoaded{provider: "claude", usage: agent.Usage{Session: agent.Window{Percent: 78, Resets: time.Now().Add(-time.Minute)}}})
	if got := at(120); !strings.Contains(got, "Usage unavailable") {
		t.Errorf("got %q", got)
	}
}

func TestTitleBarFollowsTheComposersChoice(t *testing.T) {
	m := composer(t)
	m.width = 140
	press(m, "#codex", "enter", "esc")
	if err := m.load(); err != nil {
		t.Fatal(err)
	}
	if m.standard == nil || m.standard.provider != "codex" {
		t.Fatalf("standard = %+v", m.standard)
	}
	if view := ansi.Strip(m.View()); !strings.Contains(strings.Split(view, "\n")[0], "bottleneck   Codex") {
		t.Errorf("unexpected title bar:\n%s", view)
	}
}
