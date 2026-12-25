package agent

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

var tokensAt = time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)

func claudeLine(id, model string) string {
	return fmt.Sprintf(`{"type":"assistant","timestamp":"2026-12-20T10:00:00.000Z","sessionId":"session-1","requestId":"req-%s","message":{"id":%q,"model":%q,"usage":{"input_tokens":2,"cache_read_input_tokens":100,"cache_creation_input_tokens":30,"output_tokens":5}}}`+"\n", id, id, model)
}

func TestClaudeTokensCountAResponseOnce(t *testing.T) {
	log := `{"type":"user","message":{"content":"text mentioning \"usage\""}}` + "\n" +
		claudeLine("a", "claude-opus-5-6") +
		// Later lines hold the final count.
		strings.Replace(claudeLine("a", "claude-opus-5-6"), `"output_tokens":5`, `"output_tokens":9`, 1) +
		claudeLine("b", "<synthetic>") + `{"usage": partial`
	got, err := claudeTokens(strings.NewReader(log))
	want := []TokenEntry{{ID: "claude:a:req-a", Provider: "claude", Session: "session-1", Model: "claude-opus-5-6", At: tokensAt, Input: 2, CacheRead: 100, CacheWrite: 30, Output: 9}}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v, %v", got, err)
	}
}

func TestCodexTokensSkipRepeatedReports(t *testing.T) {
	count := func(total, written int) string {
		return fmt.Sprintf(`{"type":"event_msg","timestamp":"2026-12-20T10:00:00Z","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":%d},"last_token_usage":{"input_tokens":100,"cached_input_tokens":80,"cache_write_input_tokens":%d,"output_tokens":7}}}}`+"\n", total, written)
	}
	got, err := codexTokens(strings.NewReader(
		`{"type":"session_meta","payload":{"id":"thread-1"}}` + "\n" +
			`{"type":"turn_context","payload":{"model":"gpt-6.2-sol"}}` + "\n" +
			`{"type":"event_msg","timestamp":"2026-12-20T10:00:00Z","payload":{"type":"token_count","info":null}}` + "\n" +
			count(107, 0) + count(107, 0) +
			`{"type":"turn_context","payload":{"model":"gpt-6-luna"}}` + "\n" + count(214, 5)))
	if err != nil || len(got) != 2 {
		t.Fatalf("got %+v, %v", got, err)
	}
	if e := got[0]; e.Session != "thread-1" || e.Model != "gpt-6.2-sol" || e.Input != 20 || e.CacheRead != 80 || e.Output != 7 {
		t.Errorf("got %+v", e)
	}
	if e := got[1]; e.Model != "gpt-6-luna" || e.Input != 15 || e.CacheWrite != 5 {
		t.Errorf("got %+v", e)
	}
}

func TestTokenReader(t *testing.T) {
	root := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(root, "claude"))
	t.Setenv("CODEX_HOME", filepath.Join(root, "codex")) // Never used, which isn't an error.
	t.Setenv("XDG_DATA_HOME", filepath.Join(root, "data"))
	write := func(name, text string) {
		t.Helper()
		path := filepath.Join(root, name)
		os.MkdirAll(filepath.Dir(path), 0o755)
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	a, b := claudeLine("a", "claude-opus-5-6"), claudeLine("b", "claude-opus-5-6")
	write("claude/projects/repo/session-1.jsonl", a)
	write("claude/projects/repo/session-1/subagents/agent.jsonl", a+b)
	database := filepath.Join(root, "data", "opencode", "opencode.db")
	os.MkdirAll(filepath.Dir(database), 0o755)
	db, err := sql.Open("sqlite", database)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE session_v2 (id TEXT, parent_id TEXT);
		CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);
		INSERT INTO session_v2 VALUES ('parent', NULL), ('child', 'parent');
		INSERT INTO session_message VALUES ('m1', 'child', 'assistant', ?, '{"model":{"id":"big-pickle"},"tokens":{"input":10,"output":3,"reasoning":4,"cache":{"read":6,"write":0}}}')`,
		tokensAt.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	db.Close()

	var reader TokenReader
	read := func(since time.Time) (ids, unreadable []string) {
		entries, unreadable := reader.Read(since)
		for _, e := range entries {
			ids = append(ids, e.ID)
			if e.Provider == "opencode" && (e.Session != "parent" || e.Tokens() != 23 || e.Output != 7) {
				t.Errorf("got %+v", e)
			}
		}
		slices.Sort(ids)
		return ids, unreadable
	}
	if ids, unreadable := read(tokensAt); !slices.Equal(ids, []string{"claude:a:req-a", "claude:b:req-b", "opencode:m1"}) || unreadable != nil {
		t.Errorf("got %v, unreadable %v", ids, unreadable)
	}
	if ids, _ := read(tokensAt.Add(time.Second)); ids != nil {
		t.Errorf("got %v from before the range", ids)
	}

	write("claude/projects/repo/session-1.jsonl", a+claudeLine("c", "claude-opus-5-6"))
	write("data/opencode/opencode.db", "not a database")
	if ids, unreadable := read(tokensAt); !slices.Equal(ids, []string{"claude:a:req-a", "claude:b:req-b", "claude:c:req-c"}) || !slices.Equal(unreadable, []string{"opencode"}) {
		t.Errorf("got %v, unreadable %v", ids, unreadable)
	}
}
