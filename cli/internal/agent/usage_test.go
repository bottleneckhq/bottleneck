package agent

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestClaudeUsage(t *testing.T) {
	fake(t, "claude", `read -r request
case "$request" in *get_usage*) echo '{"type":"control_response","response":{"subtype":"success","response":{"rate_limits":{"five_hour":{"utilization":78.5,"resets_at":"2026-12-24T05:30:00+00:00"},"seven_day":null}}}}';; esac
`)
	got, err := AccountUsage("claude")
	if err != nil || got.Session.Percent != 78.5 || !got.Session.Resets.Equal(time.Date(2026, 12, 24, 5, 30, 0, 0, time.UTC)) || got.Week != (Window{}) {
		t.Errorf("got %+v, %v", got, err)
	}
	fake(t, "claude", "exit 1\n")
	if _, err := AccountUsage("claude"); err == nil {
		t.Error("expected an error")
	}
}

func TestCodexUsageIsTheLatestReport(t *testing.T) {
	folder, now := t.TempDir(), time.Now()
	if _, err := codexUsage(folder, now); err == nil {
		t.Error("expected an error without any reports")
	}
	report := func(age time.Duration, percent int) string {
		return fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":%d,"window_minutes":300,"resets_at":%d},"secondary":{"used_percent":9,"window_minutes":10080,"resets_at":%d}}}}`+"\n",
			now.Add(-age).UTC().Format(time.RFC3339Nano), percent, now.Add(time.Hour).Unix(), now.Add(48*time.Hour).Unix())
	}
	for name, log := range map[string]struct {
		text    string
		changed time.Duration
	}{
		// Changed last, but its report is older.
		"a.jsonl":     {report(3*time.Hour, 10) + "not JSON \"rate_limits\"\n", 0},
		"day/b.jsonl": {report(2*time.Hour, 20) + report(time.Hour, 30), time.Hour},
		"c.jsonl":     {report(4*time.Hour, 40), 4 * time.Hour},
		// A blocked turn has no windows, so it replaces none.
		"d.jsonl": {fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":null,"secondary":null}}}`+"\n",
			now.Add(-time.Minute).UTC().Format(time.RFC3339Nano)), 0},
	} {
		path := filepath.Join(folder, name)
		os.MkdirAll(filepath.Dir(path), 0o755)
		if err := os.WriteFile(path, []byte(log.text), 0o644); err != nil {
			t.Fatal(err)
		}
		os.Chtimes(path, now, now.Add(-log.changed))
	}
	got, err := codexUsage(folder, now)
	if err != nil || got.Session.Percent != 30 || got.Week.Percent != 9 || got.Week.Resets.Unix() != now.Add(48*time.Hour).Unix() {
		t.Errorf("got %+v, %v", got, err)
	}

	blocked := fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","rate_limits":{"rate_limit_reached_type":"workspace_member_credits_depleted"}}}`+"\n",
		now.UTC().Format(time.RFC3339Nano))
	if err := os.WriteFile(filepath.Join(folder, "e.jsonl"), []byte(blocked), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err = codexUsage(folder, now)
	if err != nil || got.Session.Percent != 100 || got.Week.Percent != 9 {
		t.Errorf("blocked: got %+v, %v", got, err)
	}
}
