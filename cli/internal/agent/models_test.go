package agent

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

func fake(t *testing.T, name, script string) {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+":/usr/bin:/bin")
}

func TestModels(t *testing.T) {
	fake(t, "claude", `read -r _
echo 'a warning'
echo '{"type":"system"}'
echo '{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"default","resolvedModel":"claude-opus-5-6"},{"value":"opus","resolvedModel":"claude-opus-5-6","displayName":"Opus 5.6","supportedEffortLevels":["low","high"]},{"value":"sonnet[1m]","resolvedModel":"claude-sonnet-5-6"}]}}}'
`)
	got, err := Models("claude")
	want := []Model{
		{ID: "claude-opus-5-6", Label: "Opus 5.6", Alias: "opus", Default: true, Efforts: []string{"low", "high"}},
		{ID: "claude-sonnet-5-6[1m]", Label: "claude-sonnet-5-6[1m]", Alias: "sonnet[1m]"},
	}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("claude: %+v, %v", got, err)
	}

	fake(t, "codex", `read -r _
echo '{"id":0,"result":{}}'
read -r _
read -r _
echo '{"method":"account/updated","params":{}}'
echo '{"id":1,"result":{"data":[{"model":"a","displayName":"A","isDefault":true,"supportedReasoningEfforts":[{"reasoningEffort":"low"}],"defaultReasoningEffort":"low"},{"model":"b","hidden":true}],"nextCursor":"next"}}'
read -r page
case "$page" in *'"cursor":"next"'*) echo '{"id":2,"result":{"data":[{"model":"c"}],"nextCursor":null}}';; esac
`)
	got, err = Models("codex")
	want = []Model{{ID: "a", Label: "A", Default: true, Efforts: []string{"low"}, DefaultEffort: "low"}, {ID: "c", Label: "c"}}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("codex: %+v, %v", got, err)
	}

	fake(t, "codex", "exit 1\n")
	if _, err := Models("codex"); err == nil || !strings.Contains(err.Error(), "Codex") {
		t.Errorf("unhelpful error: %v", err)
	}
}

func TestDesktopProviderModels(t *testing.T) {
	fake(t, "grok", `read -r request
case "$request" in
  *'"method":"initialize"'*) echo '{"id":0,"result":{"_meta":{"modelState":{"currentModelId":"grok-test","availableModels":[{"modelId":"grok-test","_meta":{"reasoningEfforts":[{"value":"low","default":true}]}}]}}}}' ;;
esac
`)
	got, err := Models("grok")
	want := []Model{{ID: "grok-test", Label: "grok-test", Default: true, Efforts: []string{"low"}, DefaultEffort: "low"}}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("grok: %+v, %v", got, err)
	}
	fake(t, "agy", `test "$*" = models || exit 1
printf 'a-test\tAntigravity model\n'
`)
	got, err = Models("antigravity")
	want = []Model{{ID: "a-test", Label: "Antigravity model"}}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("antigravity: %+v, %v", got, err)
	}
	fake(t, "opencode", `test "$*" = 'models --standalone' || exit 1
printf 'Models for this account:\norg/model\n'
`)
	got, err = Models("opencode")
	want = []Model{{ID: "org/model", Label: "org / model"}}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("opencode: %+v, %v", got, err)
	}
}

func TestCommandUsesTheTasksModel(t *testing.T) {
	fake(t, "codex", "")
	task := &store.Task{Title: "Fix", Provider: "codex", Model: "gpt", Effort: "high"}
	args, err := Command(task, "codex", "auto_review")
	if err != nil {
		t.Fatal(err)
	}
	if i := slices.Index(args, "--model"); i < 0 || !slices.Equal(args[i:], []string{"--model", "gpt", "-c", `model_reasoning_effort="high"`, "--approve-for-me", "--", "Fix"}) {
		t.Errorf("got %q", args)
	}
	// A session keeps its own agent, which can't use another agent's model.
	task.Provider = "claude"
	if args, err = Command(task, "codex", "fullAccess"); err != nil || slices.Contains(args, "--model") || slices.Contains(args, "--approve-for-me") {
		t.Errorf("got %q, %v", args, err)
	}
}

func TestPromptLeavesOutTheTitle(t *testing.T) {
	for _, test := range []struct{ title, body, want string }{
		{"Fix search", "Fix search\n\nIt is slow.", "Fix search\n\nIt is slow."},
		{"My label", "Make search fast.", "Make search fast."},
		{"Fix search", "", "Fix search"},
	} {
		if got := prompt(&store.Task{Title: test.title, Body: test.body}); got != test.want {
			t.Errorf("prompt(%q, %q) = %q", test.title, test.body, got)
		}
	}
}

func TestCommandAvoidsCodexsBackgroundServer(t *testing.T) {
	task := &store.Task{Title: "Fix", Provider: "codex"}
	for help, want := range map[string]bool{"echo --no-daemon": true, "echo --help": false} {
		fake(t, "codex", help+"\n")
		args, err := Command(task, "codex", "")
		if err != nil || slices.Contains(args, "--no-daemon") != want {
			t.Errorf("%s: %v %v", help, args, err)
		}
	}
}
