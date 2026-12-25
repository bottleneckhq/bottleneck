package agent

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// Window is how much of an account limit is used, and when it starts over.
type Window struct {
	Percent float64
	Resets  time.Time
}

// Usage is an account's session and weekly limits. A limit that isn't reported is zero.
type Usage struct{ Session, Week Window }

// AccountUsage reads the signed-in account's limits, the same way the desktop
// app does. No session is created and no prompt is sent.
func AccountUsage(provider string) (Usage, error) {
	if provider == "codex" {
		return codexUsage(filepath.Join(configDir("CODEX_HOME", ".codex"), "sessions"), time.Now())
	}
	var usage Usage
	err := converse(provider, func(c *conversation) (err error) {
		usage, err = claudeUsage(c)
		return err
	})
	return usage, err
}

func claudeUsage(c *conversation) (Usage, error) {
	type limit struct {
		Utilization float64
		Resets      time.Time `json:"resets_at"`
	}
	var reply struct {
		Type     string
		Response struct {
			Subtype  string
			Response struct {
				Limits struct {
					Session *limit `json:"five_hour"`
					Week    *limit `json:"seven_day"`
				} `json:"rate_limits"`
			}
		}
	}
	// skip_behaviors avoids a scan of recent transcripts that only feeds usage advice.
	err := c.ask(`{"type":"control_request","request_id":"bottleneck_usage","request":{"subtype":"get_usage","skip_behaviors":true}}`, &reply,
		func() bool { return reply.Type == "control_response" })
	if err != nil {
		return Usage{}, err
	}
	if reply.Response.Subtype != "success" {
		return Usage{}, errors.New("the request was rejected")
	}
	var usage Usage
	if l := reply.Response.Response.Limits.Session; l != nil {
		usage.Session = Window{l.Utilization, l.Resets}
	}
	if l := reply.Response.Response.Limits.Week; l != nil {
		usage.Week = Window{l.Utilization, l.Resets}
	}
	return usage, nil
}

// codexUsage finds the latest limits Codex recorded in its session logs.
func codexUsage(folder string, now time.Time) (Usage, error) {
	type log struct {
		path    string
		changed time.Time
	}
	var logs []log
	oldest := now.Add(-7 * 24 * time.Hour)
	filepath.WalkDir(folder, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || !entry.Type().IsRegular() || !strings.HasSuffix(path, ".jsonl") {
			return nil // A session can disappear during the scan.
		}
		if info, err := entry.Info(); err == nil && info.ModTime().After(oldest) {
			logs = append(logs, log{path, info.ModTime()})
		}
		return nil
	})
	slices.SortFunc(logs, func(a, b log) int { return b.changed.Compare(a.changed) })
	var usage Usage
	latest := oldest
	for _, l := range logs {
		// A log can't hold a report newer than its last change.
		if l.changed.Before(latest) {
			break
		}
		if found, at := codexReport(l.path, now); at.After(latest) {
			usage, latest = found, at
		}
	}
	if latest.Equal(oldest) {
		return Usage{}, errors.New("no recent Codex usage was recorded")
	}
	return usage, nil
}

// codexReport reads the last limits in one session log.
func codexReport(path string, now time.Time) (usage Usage, at time.Time) {
	file, err := os.Open(path)
	if err != nil {
		return usage, at
	}
	defer file.Close()
	type limit struct {
		Percent float64 `json:"used_percent"`
		Minutes int     `json:"window_minutes"`
		Resets  int64   `json:"resets_at"`
	}
	lines := bufio.NewReader(file)
	for {
		line, err := lines.ReadBytes('\n')
		if bytes.Contains(line, []byte(`"rate_limits"`)) {
			var report struct {
				Timestamp time.Time
				Type      string
				Payload   struct {
					Type   string
					Limits *struct{ Primary, Secondary *limit } `json:"rate_limits"`
				}
			}
			if json.Unmarshal(line, &report) == nil && report.Type == "event_msg" && report.Payload.Type == "token_count" &&
				report.Payload.Limits != nil && !report.Timestamp.Before(at) && !report.Timestamp.After(now) {
				usage, at = Usage{}, report.Timestamp
				for _, l := range []*limit{report.Payload.Limits.Primary, report.Payload.Limits.Secondary} {
					switch {
					case l == nil:
					case l.Minutes == 5*60:
						usage.Session = Window{l.Percent, time.Unix(l.Resets, 0)}
					case l.Minutes == 7*24*60:
						usage.Week = Window{l.Percent, time.Unix(l.Resets, 0)}
					}
				}
			}
		}
		if err != nil {
			return usage, at
		}
	}
}
