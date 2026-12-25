package agent

import (
	"bufio"
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// TokenEntry is one model response, with each token in exactly one of the four counts.
type TokenEntry struct {
	// The same response can be copied into another session's log, and counts once.
	ID                                   string
	Provider, Session, Model             string
	At                                   time.Time
	Input, CacheRead, CacheWrite, Output int64
}

// Tokens is everything the response processed.
func (e TokenEntry) Tokens() int64 { return e.Input + e.CacheRead + e.CacheWrite + e.Output }

// TokenReader reads the session logs agents keep on this device, following the
// same rules as the desktop app so the totals match. It never writes to them.
// Its zero value is ready to use, by one caller at a time.
type TokenReader struct {
	parsed map[string]parsedLog // So another read parses only the logs that changed.
}

type parsedLog struct {
	size    int64
	changed time.Time
	entries []TokenEntry
}

// Read returns the responses since a time, and the agents whose logs exist but
// couldn't be read.
func (r *TokenReader) Read(since time.Time) (entries []TokenEntry, unreadable []string) {
	seen := map[string]bool{}
	for _, source := range []struct {
		provider string
		read     func() ([]TokenEntry, error)
	}{
		{"claude", func() ([]TokenEntry, error) {
			return r.logs(filepath.Join(configDir("CLAUDE_CONFIG_DIR", ".claude"), "projects"), since, claudeTokens)
		}},
		{"codex", func() ([]TokenEntry, error) {
			return r.logs(filepath.Join(configDir("CODEX_HOME", ".codex"), "sessions"), since, codexTokens)
		}},
		{"opencode", func() ([]TokenEntry, error) {
			return openCodeTokens(filepath.Join(configDir("XDG_DATA_HOME", ".local/share"), "opencode", "opencode.db"), since)
		}},
	} {
		found, err := source.read()
		// An agent that was never used here has no logs, which isn't a failure.
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			unreadable = append(unreadable, source.provider)
			continue
		}
		for _, e := range found {
			if !e.At.Before(since) && !seen[e.ID] {
				seen[e.ID] = true
				entries = append(entries, e)
			}
		}
	}
	return entries, unreadable
}

func (r *TokenReader) logs(folder string, since time.Time, parse func(io.Reader) ([]TokenEntry, error)) ([]TokenEntry, error) {
	folder, err := filepath.EvalSymlinks(folder) // WalkDir doesn't follow a linked folder.
	if err != nil {
		return nil, err
	}
	var entries []TokenEntry
	err = filepath.WalkDir(folder, func(path string, file fs.DirEntry, err error) error {
		if err == nil && file.Type().IsRegular() && strings.HasSuffix(path, ".jsonl") {
			var found []TokenEntry
			found, err = r.log(path, file, since, parse)
			entries = append(entries, found...)
		}
		if errors.Is(err, fs.ErrNotExist) {
			return nil // An agent can delete an old session during the scan.
		}
		return err
	})
	return entries, err
}

func (r *TokenReader) log(path string, file fs.DirEntry, since time.Time, parse func(io.Reader) ([]TokenEntry, error)) ([]TokenEntry, error) {
	info, err := file.Info()
	if err != nil || info.ModTime().Before(since) {
		return nil, err
	}
	if l, ok := r.parsed[path]; ok && l.size == info.Size() && l.changed.Equal(info.ModTime()) {
		return l.entries, nil
	}
	log, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer log.Close()
	entries, err := parse(log)
	if err != nil {
		return nil, err
	}
	if r.parsed == nil {
		r.parsed = map[string]parsedLog{}
	}
	r.parsed[path] = parsedLog{info.Size(), info.ModTime(), entries}
	return entries, nil
}

// markedLines calls use with each line containing a marker, so the rest of a
// large log isn't decoded.
func markedLines(log io.Reader, use func([]byte), markers ...string) error {
	lines := bufio.NewReaderSize(log, 64<<10)
	for {
		line, err := lines.ReadBytes('\n')
		if slices.ContainsFunc(markers, func(m string) bool { return bytes.Contains(line, []byte(m)) }) {
			use(line)
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

// claudeTokens reads a Claude Code log, which has one line per content block,
// each repeating the response's usage.
func claudeTokens(log io.Reader) ([]TokenEntry, error) {
	var entries []TokenEntry
	index := map[string]int{}
	err := markedLines(log, func(data []byte) {
		var line struct {
			Type, Timestamp, SessionID, RequestID string
			Message                               struct {
				ID, Model string
				Usage     struct {
					Input      int64 `json:"input_tokens"`
					CacheRead  int64 `json:"cache_read_input_tokens"`
					CacheWrite int64 `json:"cache_creation_input_tokens"`
					Output     int64 `json:"output_tokens"`
				}
			}
		}
		// A session in progress can end with a partial line.
		if json.Unmarshal(data, &line) != nil || line.Type != "assistant" {
			return
		}
		at, err := time.Parse(time.RFC3339, line.Timestamp)
		// Claude Code writes its own notices as a "<synthetic>" model.
		if model := line.Message.Model; err != nil || model == "" || strings.HasPrefix(model, "<") {
			return
		}
		usage := line.Message.Usage
		e := TokenEntry{
			ID:       "claude:" + line.Message.ID + ":" + line.RequestID,
			Provider: "claude", Session: line.SessionID, Model: line.Message.Model, At: at,
			Input: max(0, usage.Input), CacheRead: max(0, usage.CacheRead), CacheWrite: max(0, usage.CacheWrite), Output: max(0, usage.Output),
		}
		if i, ok := index[e.ID]; ok {
			e.At = entries[i].At
			entries[i] = e
			return
		}
		index[e.ID] = len(entries)
		entries = append(entries, e)
	}, `"usage"`)
	return entries, err
}

// codexTokens reads a Codex log, which reports each response's usage beside the
// thread's running total.
func codexTokens(log io.Reader) ([]TokenEntry, error) {
	var entries []TokenEntry
	session, model, total := "", "unknown", int64(0)
	err := markedLines(log, func(data []byte) {
		var line struct {
			Type, Timestamp string
			Payload         struct {
				Type, ID, Model string
				Info            struct {
					Total struct {
						Tokens int64 `json:"total_tokens"`
					} `json:"total_token_usage"`
					Last struct {
						Input      int64 `json:"input_tokens"`
						CacheRead  int64 `json:"cached_input_tokens"`
						CacheWrite int64 `json:"cache_write_input_tokens"`
						Output     int64 `json:"output_tokens"`
					} `json:"last_token_usage"`
				}
			}
		}
		if json.Unmarshal(data, &line) != nil {
			return
		}
		p := line.Payload
		switch {
		case line.Type == "session_meta" && session == "":
			session = p.ID
		case line.Type == "turn_context" && p.Model != "":
			model = p.Model
		case line.Type == "event_msg" && p.Type == "token_count":
			at, err := time.Parse(time.RFC3339, line.Timestamp)
			// A limits update repeats the last response, leaving the total unchanged.
			if running := p.Info.Total.Tokens; err != nil || running <= 0 || running == total {
				return
			}
			total = p.Info.Total.Tokens
			// Codex counts cached tokens as part of the input.
			read, write := max(0, p.Info.Last.CacheRead), max(0, p.Info.Last.CacheWrite)
			entries = append(entries, TokenEntry{
				ID:       fmt.Sprintf("codex:%d:%d", at.UnixMilli(), total),
				Provider: "codex", Session: session, Model: model, At: at,
				Input: max(0, p.Info.Last.Input-read-write), CacheRead: read, CacheWrite: write, Output: max(0, p.Info.Last.Output),
			})
		}
	}, `"session_meta"`, `"turn_context"`, `"token_count"`)
	return entries, err
}

func openCodeTokens(path string, since time.Time) ([]TokenEntry, error) {
	if _, err := os.Stat(path); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", "file:"+strings.NewReplacer("%", "%25", "?", "%3f", "#", "%23").Replace(path)+"?mode=ro&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	defer db.Close()
	rows, err := db.Query(`SELECT m.id, COALESCE(s.parent_id, s.id), m.time_created, m.data
		FROM session_message m JOIN session_v2 s ON s.id = m.session_id
		WHERE m.type = 'assistant' AND m.time_created >= ?`, since.UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var entries []TokenEntry
	for rows.Next() {
		var id, session string
		var at int64
		var data []byte
		if err := rows.Scan(&id, &session, &at, &data); err != nil {
			return nil, err
		}
		var message struct {
			Model  struct{ ID string }
			Tokens struct {
				Input, Output, Reasoning int64
				Cache                    struct{ Read, Write int64 }
			}
		}
		if json.Unmarshal(data, &message) != nil {
			continue
		}
		if message.Model.ID == "" {
			message.Model.ID = "unknown"
		}
		t := message.Tokens
		entries = append(entries, TokenEntry{
			ID: "opencode:" + id, Provider: "opencode", Session: session, Model: message.Model.ID, At: time.UnixMilli(at),
			Input: max(0, t.Input), CacheRead: max(0, t.Cache.Read), CacheWrite: max(0, t.Cache.Write), Output: max(0, t.Output) + max(0, t.Reasoning),
		})
	}
	return entries, rows.Err()
}
