package board

import (
	"slices"
	"strings"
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

func TestRankTasksByID(t *testing.T) {
	id := "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"
	tasks := []store.Task{
		{ID: "0190ffff-0000-7000-8000-000000000000", Title: "Other task"},
		{ID: "mention", Title: "Follow up", Body: "After bottleneck-task#" + id},
		{ID: id, Title: "Wanted"},
	}
	found := func(search string) (ids []string) {
		for _, task := range rankTasks(tasks, search) {
			ids = append(ids, task.ID)
		}
		return ids
	}
	for _, search := range []string{id, " " + strings.ToUpper(id) + " ", "bottleneck-task#" + id} {
		if got := found(search); !slices.Equal(got, []string{id, "mention"}) {
			t.Errorf("%q found %v", search, got)
		}
	}
	for _, search := range []string{"0190a1b2", "2e3f4a5b"} {
		if got := found(search); len(got) == 0 || got[0] != id {
			t.Errorf("%q found %v", search, got)
		}
	}
	tasks = []store.Task{tasks[0], tasks[2]}
	if got := found("3f4a5b"); len(got) != 0 {
		t.Errorf("a short part found %v", got)
	}
}
