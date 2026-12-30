package worktree

import (
	"database/sql"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

type world struct {
	t                  *testing.T
	s                  *store.Store
	db                 *sql.DB
	repo, path, branch string
	task               *store.Task
	id                 string
}

func run(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@t"}, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %s", args, out)
	}
	return strings.TrimSpace(string(out))
}

// newWorld has a task in review with a worktree, stored as the desktop app does.
func newWorld(t *testing.T) *world {
	t.Setenv("HOME", t.TempDir())
	file := filepath.Join(t.TempDir(), "bottleneck.db")
	s, err := store.OpenPath(file)
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", file)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close(); s.Close() })
	root, _ := filepath.EvalSymlinks(t.TempDir())
	w := &world{t: t, s: s, db: db, repo: filepath.Join(root, "repo")}
	os.Mkdir(w.repo, 0o755)
	run(t, w.repo, "init", "-q", "-b", "main")
	run(t, w.repo, "commit", "-q", "--allow-empty", "-m", "first")
	if err := s.Tx(func(c *store.Conn) error {
		p, err := c.CreateProject("repo", w.repo)
		if err != nil {
			return err
		}
		if w.task, err = c.CreateTask(p.ID, "Fix", "", "claude", "", ""); err != nil {
			return err
		}
		return c.SetStatus(w.task, store.Review, "")
	}); err != nil {
		t.Fatal(err)
	}
	w.id, w.path = w.add("null")
	w.branch = "bottleneck/" + w.id
	return w
}

// add makes a worktree, from the project folder unless given an extra directory.
func (w *world) add(source string) (id, path string) {
	w.t.Helper()
	id = store.NewID()
	path = filepath.Join(filepath.Dir(w.repo), "worktrees", "fix-"+w.task.ID[len(w.task.ID)-8:], id)
	run(w.t, w.repo, "worktree", "add", "-q", "-b", "bottleneck/"+id, path)
	gitDir := run(w.t, path, "rev-parse", "--absolute-git-dir")
	os.WriteFile(filepath.Join(gitDir, "bottleneck-owner"), []byte(id), 0o600)
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO artifacts (id, task_id, kind, data, created_at, updated_at, device_id)
			VALUES (?, ?, 'worktree', json_object('branchName', ?, 'baseBranch', 'main', 'mergedCommit', NULL), 1, 1, ?)`,
			[]any{id, w.task.ID, "bottleneck/" + id, w.s.DeviceID}},
		{`INSERT INTO artifact_device_local (artifact_id, device_id, worktree_path, source_path, updated_at) VALUES (?, ?, ?, NULLIF(?, 'null'), 1)`,
			[]any{id, w.s.DeviceID, path, source}},
	} {
		if _, err := w.db.Exec(q.sql, q.args...); err != nil {
			w.t.Fatal(err)
		}
	}
	w.s.SetMeta("worktree-git-dir:"+id, gitDir)
	return id, path
}

func (w *world) write(name string) {
	w.t.Helper()
	if err := os.WriteFile(filepath.Join(w.path, name), []byte("x"), 0o644); err != nil {
		w.t.Fatal(err)
	}
}

func (w *world) list() []store.Worktree {
	w.t.Helper()
	list, err := w.s.Worktrees(w.task.ID)
	if err != nil {
		w.t.Fatal(err)
	}
	return list
}

func (w *world) finish() error {
	w.t.Helper()
	if err := w.s.Tx(func(c *store.Conn) error { return c.Finish(w.task) }); err != nil {
		w.t.Fatal(err)
	}
	_, err := Clean(w.s, w.task.ID)
	return err
}

func (w *world) gone() bool {
	_, err := os.Stat(w.path)
	return err != nil && run(w.t, w.repo, "branch", "--list", w.branch) == ""
}

func TestUnmerged(t *testing.T) {
	w := newWorld(t)
	if Unmerged(w.list()) {
		t.Error("nothing has changed yet")
	}
	w.write("a.txt")
	if !Unmerged(w.list()) {
		t.Error("missed an uncommitted file")
	}
	run(t, w.path, "add", "-A")
	run(t, w.path, "commit", "-qm", "work")
	if !Unmerged(w.list()) {
		t.Error("missed a commit")
	}
	run(t, w.repo, "worktree", "remove", w.path)
	if !Unmerged(w.list()) {
		t.Error("missed a commit whose folder is gone")
	}
	run(t, w.repo, "merge", "-q", w.branch)
	if Unmerged(w.list()) {
		t.Error("the target has it now")
	}
	run(t, w.repo, "branch", "-m", "main", "renamed")
	if !Unmerged(w.list()) {
		t.Error("should ask when Git can't tell")
	}
}

func TestFinishingDeletesWorktree(t *testing.T) {
	for _, state := range []string{"unmerged work", "a detached HEAD", "another branch", "no folder"} {
		t.Run(state, func(t *testing.T) {
			w := newWorld(t)
			w.write("a.txt")
			switch state {
			case "a detached HEAD":
				run(t, w.path, "switch", "-q", "--detach")
			case "another branch":
				run(t, w.path, "switch", "-qc", "mine")
			case "no folder":
				os.RemoveAll(w.path)
				run(t, w.repo, "worktree", "prune")
			}
			if err := w.finish(); err != nil {
				t.Fatal(err)
			}
			if !w.gone() || len(w.list()) != 0 {
				t.Error("the worktree, branch, or record is still there")
			}
			if _, err := os.Stat(filepath.Dir(w.path)); err == nil {
				t.Error("left the task's empty folder")
			}
			if state == "another branch" && run(t, w.repo, "branch", "--list", "mine") == "" {
				t.Error("deleted a branch that isn't the task's")
			}
			if _, err := w.s.Folder(w.task); err == nil {
				t.Error("the task would continue in the project folder")
			}
		})
	}
}

func TestArchivedTaskKeepsItsWorktreeDuringCleanup(t *testing.T) {
	w := newWorld(t)
	w.write("uncommitted.txt")
	if err := w.s.Tx(func(c *store.Conn) error {
		return c.ArchiveTask(w.task)
	}); err != nil {
		t.Fatal(err)
	}
	removed, err := Clean(w.s, w.task.ID)
	if err != nil || removed != 0 || len(w.list()) != 1 {
		t.Fatalf("cleanup removed %d worktrees: %v", removed, err)
	}
	if data, err := os.ReadFile(filepath.Join(w.path, "uncommitted.txt")); err != nil || string(data) != "x" {
		t.Fatalf("uncommitted work was lost: %q, %v", data, err)
	}
	run(t, w.repo, "show-ref", "--verify", ref(w.branch))
}

func TestLegacyDeletedTaskCleanup(t *testing.T) {
	w := newWorld(t)
	w.write("uncommitted.txt")
	if _, err := w.db.Exec("UPDATE tasks SET deleted_at = updated_at WHERE id = ?", w.task.ID); err != nil {
		t.Fatal(err)
	}
	removed, err := Clean(w.s, w.task.ID)
	if err != nil || removed != 1 || !w.gone() || len(w.list()) != 0 {
		t.Fatalf("cleanup removed %d worktrees: %v", removed, err)
	}
}

func TestLeavesWhatIsNotTheTasks(t *testing.T) {
	w := newWorld(t)
	gitDir := run(t, w.path, "rev-parse", "--absolute-git-dir")
	os.WriteFile(filepath.Join(gitDir, "bottleneck-owner"), []byte("another"), 0o600)
	if err := w.finish(); err == nil || w.gone() || len(w.list()) != 1 {
		t.Errorf("expected it to be left alone, got %v", err)
	}
	// A second try works once the problem is fixed.
	os.WriteFile(filepath.Join(gitDir, "bottleneck-owner"), []byte(w.id), 0o600)
	if err := w.finish(); err != nil || !w.gone() {
		t.Errorf("retry failed: %v", err)
	}
}

func TestKeepsWorktreeOfReopenedAndOlderTasks(t *testing.T) {
	w := newWorld(t)
	// Finished before discarding existed, so nothing marks it.
	w.s.Tx(func(c *store.Conn) error { return c.SetStatus(w.task, store.Done, "") })
	if err := w.finish(); err != nil || w.gone() {
		t.Errorf("deleted an older task's worktree: %v", err)
	}
	w.s.Tx(func(c *store.Conn) error { return c.SetStatus(w.task, store.Review, "") })
	w.s.Tx(func(c *store.Conn) error { return c.Finish(w.task) })
	w.s.Tx(func(c *store.Conn) error { return c.SetStatus(w.task, store.NeedsYou, "") })
	if _, err := Clean(w.s, w.task.ID); err != nil || w.gone() {
		t.Errorf("deleted a reopened task's worktree: %v", err)
	}
}

func TestSeveralDirectories(t *testing.T) {
	w := newWorld(t)
	extra, path := w.add(w.repo + "/extra")
	os.Mkdir(filepath.Join(w.repo, "extra"), 0o755)
	// The extra directory was merged, but kept for the one that wasn't.
	w.db.Exec("UPDATE artifacts SET data = json_set(data, '$.mergedCommit', 'abc') WHERE id = ?", extra)
	if err := w.finish(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err == nil || !w.gone() || len(w.list()) != 0 {
		t.Error("a worktree is still there")
	}
	var kept int
	w.db.QueryRow("SELECT COUNT(*) FROM artifacts WHERE deleted_at IS NULL AND id = ?", extra).Scan(&kept)
	if value, _ := w.s.Meta("worktree-git-dir:" + extra); kept != 1 || value != "" {
		t.Error("a merged worktree should stay on record")
	}
}

func (w *world) config(check string) {
	w.t.Helper()
	if _, err := w.db.Exec(`INSERT INTO settings (id, scope, project_id, key, value, created_at, updated_at, device_id)
		VALUES (?, 'project', ?, 'execution.worktree', json_object('enabled', json('true'), 'checkCommand', ?), 1, 1, ?)`,
		store.NewID(), w.task.ProjectID, check, w.s.DeviceID); err != nil {
		w.t.Fatal(err)
	}
}

func (w *world) status() string {
	t, _ := w.s.Task(w.task.ID)
	return t.Status
}

func identity(t *testing.T) {
	for _, name := range []string{"GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"} {
		t.Setenv(name, "t@t")
	}
}

func TestMerge(t *testing.T) {
	identity(t)
	for _, checkedOut := range []bool{true, false} {
		w := newWorld(t)
		w.config("test -f a.txt")
		if !checkedOut {
			run(t, w.repo, "switch", "-qc", "elsewhere")
		}
		w.write("a.txt")
		into, err := Merge(w.s, w.task.ID, "Add a", Choice{})
		if err != nil || len(into) != 1 || into[0] != "main" {
			t.Fatalf("%v %v", into, err)
		}
		if log := run(t, w.repo, "log", "--format=%s", "main"); log != "Add a\nfirst" {
			t.Errorf("expected one commit, got %q", log)
		}
		if _, err := os.Stat(filepath.Join(w.repo, "a.txt")); (err == nil) != checkedOut {
			t.Error("the target's folder doesn't match what it has checked out")
		}
		if run(t, w.repo, "status", "--porcelain") != "" || !w.gone() || len(w.list()) != 0 || w.status() != store.Review {
			t.Errorf("not cleaned up, or in the wrong column: %s", w.status())
		}
	}
}

func TestMergeKeepsYourChanges(t *testing.T) {
	identity(t)
	w := newWorld(t)
	w.write("a.txt")
	os.WriteFile(filepath.Join(w.repo, "a.txt"), []byte("mine"), 0o644)
	if _, err := Merge(w.s, w.task.ID, "Add a", Choice{}); err == nil {
		t.Fatal("expected Git to refuse")
	} else if edits, ok := err.(*EditsInTheWay); !ok || !edits.Conflict {
		t.Fatalf("got error %v", err)
	}
	if text, _ := os.ReadFile(filepath.Join(w.repo, "a.txt")); string(text) != "mine" || w.gone() {
		t.Error("lost work")
	}
	os.Remove(filepath.Join(w.repo, "a.txt"))
	if _, err := Merge(w.s, w.task.ID, "Add a", Choice{}); err != nil {
		t.Errorf("should work once it's out of the way: %v", err)
	}
}

func TestMergeOverTheSameUntrackedFile(t *testing.T) {
	identity(t)
	w := newWorld(t)
	w.write("a.txt")
	text, _ := os.ReadFile(filepath.Join(w.path, "a.txt"))
	os.WriteFile(filepath.Join(w.repo, "a.txt"), text, 0o644)
	if _, err := Merge(w.s, w.task.ID, "Add a", Choice{}); err != nil {
		t.Fatal(err)
	}
	if now, _ := os.ReadFile(filepath.Join(w.repo, "a.txt")); string(now) != string(text) || run(t, w.repo, "status", "--porcelain") != "" {
		t.Errorf("got %q", now)
	}
}

func TestMergeAroundUncommittedEdits(t *testing.T) {
	identity(t)
	for _, c := range []struct {
		name, mine, want, problem string
		staged, ignored, conflict bool
	}{
		{name: "other lines", mine: "1\n2\n3\nmine\n", want: "task\n1\n2\n3\nmine\n"},
		{name: "same lines", mine: "mine\n", problem: "uncommitted edits in the target's folder: a.txt", conflict: true},
		{name: "staged", mine: "1\n2\n3\nmine\n", problem: "staged changes", staged: true},
		{name: "ignored file in the way", mine: "1\n2\n3\nmine\n", problem: "Git could not update", ignored: true},
	} {
		t.Run(c.name, func(t *testing.T) {
			w := newWorld(t)
			file := filepath.Join(w.repo, "a.txt")
			os.WriteFile(file, []byte("1\n2\n3\n"), 0o644)
			run(t, w.repo, "add", ".")
			run(t, w.repo, "commit", "-qm", "second")
			run(t, w.path, "merge", "-q", "main")
			os.WriteFile(filepath.Join(w.path, "a.txt"), []byte("task\n1\n2\n3\n"), 0o644)
			w.write("b.txt")
			os.WriteFile(file, []byte(c.mine), 0o644)
			if c.staged {
				run(t, w.repo, "add", "a.txt")
			}
			if c.ignored {
				os.WriteFile(filepath.Join(w.repo, ".git", "info", "exclude"), []byte("b.txt\n"), 0o644)
				run(t, w.path, "add", "-f", "b.txt")
				os.WriteFile(filepath.Join(w.repo, "b.txt"), []byte("local"), 0o644)
			}
			before := run(t, w.repo, "status", "--porcelain")
			_, err := Merge(w.s, w.task.ID, "Edit a", Choice{})
			if !c.staged {
				// Nothing lands until the user has decided.
				edits, ok := err.(*EditsInTheWay)
				if !ok || edits.Conflict != c.conflict || !slices.Equal(edits.Files[w.id], []string{"a.txt"}) {
					t.Fatalf("got error %v", err)
				}
				if text, _ := os.ReadFile(file); string(text) != c.mine || w.gone() {
					t.Fatal("merged without asking")
				}
				_, err = Merge(w.s, w.task.ID, "Edit a", Choice{Combine: edits.Files})
			}
			want := c.want
			if c.problem != "" {
				want = c.mine
				if err == nil || !strings.Contains(err.Error(), c.problem) {
					t.Errorf("got error %v", err)
				}
				if w.gone() || run(t, w.repo, "log", "-1", "--format=%s") != "second" {
					t.Error("the target moved")
				}
			} else if err != nil {
				t.Fatal(err)
			} else if run(t, w.repo, "show", "HEAD:a.txt") != "task\n1\n2\n3" {
				t.Error("the edits were committed")
			}
			if text, _ := os.ReadFile(file); string(text) != want {
				t.Errorf("got %q", text)
			}
			if after := run(t, w.repo, "status", "--porcelain"); after != before {
				t.Errorf("status was %q, now %q", before, after)
			}
		})
	}
}

func TestAgentReconcilesUncommittedEdits(t *testing.T) {
	identity(t)
	for _, c := range []struct {
		mine     string
		conflict bool
	}{{"mine\n2\n3\n", true}, {"1\n2\nmine\n", false}} {
		w := newWorld(t)
		file, copied := filepath.Join(w.repo, "a.txt"), filepath.Join(w.path, "a.txt")
		os.WriteFile(file, []byte("1\n2\n3\n"), 0o644)
		run(t, w.repo, "add", ".")
		run(t, w.repo, "commit", "-qm", "second")
		run(t, w.path, "merge", "-q", "main")
		os.WriteFile(copied, []byte("task\n2\n3\n"), 0o644)
		os.WriteFile(file, []byte(c.mine), 0o644)
		_, err := Merge(w.s, w.task.ID, "Edit a", Choice{Reconcile: true})
		stuck, ok := err.(*NeedsAgent)
		if !ok || !strings.Contains(stuck.Reply, "- a.txt") || strings.Contains(stuck.Reply, "have conflicts") != c.conflict {
			t.Fatalf("got error %v", err)
		}
		if text, _ := os.ReadFile(copied); !strings.Contains(string(text), "mine") {
			t.Errorf("the agent didn't get the edits: %q", text)
		}
		if text, _ := os.ReadFile(file); string(text) != c.mine {
			t.Error("changed the folder with the edits")
		}
		os.WriteFile(copied, []byte("both\n2\n3\n"), 0o644)
		// The task has the edits now, so there's nothing left to ask.
		if _, err := Merge(w.s, w.task.ID, "Edit a", Choice{}); err != nil {
			t.Fatal(err)
		}
		if text, _ := os.ReadFile(file); string(text) != "both\n2\n3\n" || run(t, w.repo, "status", "--porcelain") != "" {
			t.Errorf("got %q", text)
		}
		if log := run(t, w.repo, "log", "--format=%s"); log != "Edit a\nsecond\nfirst" {
			t.Errorf("got commits %q", log)
		}
	}
}

func TestFailedCheck(t *testing.T) {
	identity(t)
	w := newWorld(t)
	w.config("echo broken; exit 1")
	w.write("a.txt")
	_, err := Merge(w.s, w.task.ID, "Add a", Choice{})
	stuck, _ := err.(*NeedsAgent)
	if stuck == nil || !strings.Contains(stuck.Output, "broken") || !strings.Contains(stuck.Reply, "check failed") {
		t.Fatalf("got %v", err)
	}
	if run(t, w.repo, "log", "--format=%s", "main") != "first" || w.gone() || w.status() != store.Review {
		t.Error("the target or task changed")
	}
}

func TestCommitDuringCheckNeedsFreshCheck(t *testing.T) {
	identity(t)
	w := newWorld(t)
	w.config("if test -f late.txt; then git rev-parse HEAD > \"$BOTTLENECK_PROJECT_PATH/../checked\"; else echo late > late.txt && git add late.txt && git commit -m Late; fi")
	w.write("a.txt")

	_, err := Merge(w.s, w.task.ID, "Add a", Choice{})
	if err == nil || !strings.Contains(err.Error(), "worktree changed during the merge") {
		t.Fatalf("expected the merge to stop, got %v", err)
	}
	if log := run(t, w.repo, "log", "--format=%s", "main"); log != "first" {
		t.Fatalf("target changed: %s", log)
	}
	if tip := run(t, w.path, "log", "-1", "--format=%s"); tip != "Late" {
		t.Fatalf("lost the new commit: %s", tip)
	}
	tip := run(t, w.path, "rev-parse", "HEAD")
	if _, err := Merge(w.s, w.task.ID, "Add a", Choice{}); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(w.repo, "..", "checked")); err != nil || strings.TrimSpace(string(data)) != tip {
		t.Fatalf("expected a fresh check of %s, got %q, %v", tip, data, err)
	}
	if got := run(t, w.repo, "show", "main:late.txt"); got != "late" {
		t.Fatalf("missing checked change: %s", got)
	}
}

func TestCheckLeavesUncommittedChanges(t *testing.T) {
	identity(t)
	w := newWorld(t)
	w.config("echo late > late.txt")
	run(t, w.repo, "config", "status.showUntrackedFiles", "no")
	w.write("a.txt")

	_, err := Merge(w.s, w.task.ID, "Add a", Choice{})
	if err == nil || !strings.Contains(err.Error(), "worktree changed during the merge") {
		t.Fatalf("expected the merge to stop, got %v", err)
	}
	if log := run(t, w.repo, "log", "--format=%s", "main"); log != "first" {
		t.Fatalf("target changed: %s", log)
	}
	if data, err := os.ReadFile(filepath.Join(w.path, "late.txt")); err != nil || string(data) != "late\n" {
		t.Fatalf("uncommitted work was lost: %q, %v", data, err)
	}
}

func TestMergedCleanupKeepsNewEdits(t *testing.T) {
	w := newWorld(t)
	tree := w.list()[0]
	commit := run(t, w.repo, "rev-parse", "HEAD")
	if err := w.s.Tx(func(c *store.Conn) error { return c.SetMerged(tree, commit) }); err != nil {
		t.Fatal(err)
	}
	w.write("late.txt")
	if err := w.finish(); err == nil {
		t.Fatal("expected Git to refuse to remove a dirty worktree")
	}
	if data, err := os.ReadFile(filepath.Join(w.path, "late.txt")); err != nil || string(data) != "x" {
		t.Fatalf("uncommitted work was lost: %q, %v", data, err)
	}
	run(t, w.repo, "show-ref", "--verify", ref(w.branch))
}

func TestStopsWhenTaskIsPickedUpDuringCheck(t *testing.T) {
	identity(t)
	w := newWorld(t)
	w.config("sleep 1")
	w.write("a.txt")
	go func() {
		for i := 0; i < 100 && len(run(t, w.path, "log", "--format=%s")) < 8; i++ {
		}
		w.s.Tx(func(c *store.Conn) error {
			task, err := c.Task(w.task.ID)
			if err != nil {
				return err
			}
			return c.SetStatus(task, store.Working, "")
		})
	}()
	if _, err := Merge(w.s, w.task.ID, "Add a", Choice{}); err == nil || run(t, w.repo, "log", "--format=%s", "main") != "first" {
		t.Errorf("merged a task that was working again: %v", err)
	}
}

func TestConflicts(t *testing.T) {
	identity(t)
	w := newWorld(t)
	w.write("a.txt")
	os.WriteFile(filepath.Join(w.repo, "a.txt"), []byte("theirs"), 0o644)
	run(t, w.repo, "add", "-A")
	run(t, w.repo, "commit", "-qm", "theirs")

	_, err := Merge(w.s, w.task.ID, "Add a", Choice{})
	if _, ok := err.(*NeedsAgent); !ok || run(t, w.path, "status", "--porcelain") != "" {
		t.Fatalf("expected the merge to be undone: %v", err)
	}
	_, err = Merge(w.s, w.task.ID, "Add a", Choice{Resolve: true})
	if stuck, ok := err.(*NeedsAgent); !ok || !strings.Contains(stuck.Reply, "- a.txt") || !strings.Contains(run(t, w.path, "status", "--porcelain"), "AA a.txt") {
		t.Fatalf("expected conflicts to be left for the agent: %v", err)
	}
	// Trying again before they're resolved must not commit the markers.
	if _, err = Merge(w.s, w.task.ID, "Add a", Choice{}); err == nil {
		t.Fatal("merged unresolved conflicts")
	}
	w.write("a.txt")
	if _, err = Merge(w.s, w.task.ID, "Add a", Choice{}); err != nil {
		t.Fatal(err)
	}
	if text, _ := os.ReadFile(filepath.Join(w.repo, "a.txt")); string(text) != "x" {
		t.Errorf("got %q", text)
	}
}

func TestCopiedFilesStayOut(t *testing.T) {
	identity(t)
	w := newWorld(t)
	w.s.Tx(func(c *store.Conn) error {
		return c.AddEvent(w.task.ID, "", "workspace.created", "", map[string]any{
			"artifactId": w.id, "projectId": w.task.ProjectID, "copied": []string{".env"}})
	})
	w.write(".env")
	w.write("a.txt")
	if _, err := Merge(w.s, w.task.ID, "Add a", Choice{}); err != nil {
		t.Fatal(err)
	}
	if files := run(t, w.repo, "ls-files"); files != "a.txt" {
		t.Errorf("merged %q", files)
	}
}

func TestMessage(t *testing.T) {
	w := newWorld(t)
	for title, want := range map[string]string{
		"please fix the login bug. It fails on Safari": "Fix the login bug",
		"Can you add a button":                         "Add a button",
		strings.Repeat("word ", 30):                    "",
	} {
		got, err := Message(w.s, &store.Task{ID: w.task.ID, Title: title}, w.list())
		if err != nil || want != "" && got != want || len([]rune(got)) > 72 {
			t.Errorf("%q became %q (%v)", title, got, err)
		}
	}
	w.s.Tx(func(c *store.Conn) error {
		return c.AddEvent(w.task.ID, "", "run.exited", "", map[string]any{"commitMessage": "Named by the agent"})
	})
	if got, _ := Message(w.s, w.task, w.list()); got != "Named by the agent" {
		t.Errorf("got %q", got)
	}
}
