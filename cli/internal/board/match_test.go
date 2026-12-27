package board

import (
	"slices"
	"testing"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

// The desktop app has the same cases, in app/src/renderer/src/board/task-search.test.ts.
func TestRankTasks(t *testing.T) {
	tasks := []store.Task{ // Most recently updated first, as the store lists them.
		{ID: "none", Title: "Dark theme"},
		{ID: "some", Title: "Model prices"},
		{ID: "every-body", Title: "Agents", Body: "Switching the model"},
		{ID: "exact-body", Title: "Agents", Body: "Plan model switching"},
		{ID: "exact-title", Title: "Model switching"},
		{ID: "every-title", Title: "Switching the model"},
	}
	ids := func(text string) (list []string) {
		for _, task := range rankTasks(tasks, text) {
			list = append(list, task.ID)
		}
		return list
	}
	if got := ids(" Model  switching "); !slices.Equal(got, []string{"exact-title", "exact-body", "every-title", "every-body", "some"}) {
		t.Errorf("ranked %q", got)
	}
	if got := ids("model changing"); !slices.Contains(got, "exact-title") {
		t.Errorf("one matching word found %q", got)
	}
	if got := ids("missing"); len(got) != 0 {
		t.Errorf("found %q", got)
	}
	if got := ids(" "); len(got) != len(tasks) || got[0] != "none" {
		t.Errorf("no search listed %q", got)
	}
}

func TestWordMatches(t *testing.T) {
	for _, c := range []struct {
		search, title string
		want          bool
	}{
		{"switch", "Model switching", true},
		{"switches", "Model switching", true},
		{"swiching", "Model switch", true},
		{"ogin", "Login", true},
		{"page log", "Login page", true},
		{"語", "日本語", true},
		{"c++", "Port to C++", true},
		{"a (b", "Dark theme", false},
		{"fix the x", "Move the xylophone", false},
	} {
		if got := len(rankTasks([]store.Task{{Title: c.title}}, c.search)) == 1; got != c.want {
			t.Errorf("%q in %q: %v", c.search, c.title, got)
		}
	}
	for word, want := range map[string]string{"switching": "switch", "changes": "chang", "changing": "chang", "running": "run",
		"calls": "cal", "call": "cal", "queries": "query", "process": "proces", "string": "string", "used": "used"} {
		if got := stem(word); got != want {
			t.Errorf("stem of %q is %q", word, got)
		}
	}
	for other, want := range map[string]bool{"serch": true, "seaarch": true, "seerch": true, "saerch": true, "searchs": true,
		"perch": false, "srhc": false, "research": false, "sea": false} {
		if got := isTypo("search", other); got != want {
			t.Errorf("typo %q: %v", other, got)
		}
	}
}
