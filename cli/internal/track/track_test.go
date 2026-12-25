package track

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

type world struct {
	t    *testing.T
	s    *store.Store
	repo string
}

func newWorld(t *testing.T) *world {
	t.Setenv("HOME", t.TempDir())
	s, err := store.OpenPath(filepath.Join(t.TempDir(), "bottleneck.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	repo, _ := filepath.EvalSymlinks(t.TempDir())
	w := &world{t, s, repo}
	w.git("init", "-q")
	w.write("a.txt", "one")
	w.git("add", "-A")
	w.git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first")
	return w
}

func (w *world) git(args ...string) {
	w.t.Helper()
	if out, err := exec.Command("git", append([]string{"-C", w.repo}, args...)...).CombinedOutput(); err != nil {
		w.t.Fatalf("git %v: %s", args, out)
	}
}

func (w *world) write(name, text string) {
	w.t.Helper()
	if err := os.WriteFile(filepath.Join(w.repo, name), []byte(text), 0o644); err != nil {
		w.t.Fatal(err)
	}
}

func (w *world) hook(e Event) {
	w.t.Helper()
	if e.Provider == "" {
		e.Provider = "claude"
	}
	if e.SessionID == "" {
		e.SessionID = "s1"
	}
	if e.CWD == "" {
		e.CWD = w.repo
	}
	if err := Handle(w.s, e); err != nil {
		w.t.Fatal(err)
	}
}

func (w *world) prompt(text, id string) {
	w.hook(Event{Name: "UserPromptSubmit", Prompt: text, PromptID: id})
}

func (w *world) tasks() []store.Task {
	w.t.Helper()
	list, err := w.s.Tasks(10)
	if err != nil {
		w.t.Fatal(err)
	}
	return list
}

func (w *world) expect(status, reason string) store.Task {
	w.t.Helper()
	list := w.tasks()
	if len(list) != 1 {
		w.t.Fatalf("got %d tasks, want 1", len(list))
	}
	if list[0].Status != status || list[0].Reason != reason {
		w.t.Fatalf("got %s/%s, want %s/%s", list[0].Status, list[0].Reason, status, reason)
	}
	return list[0]
}

func TestFinishedTurns(t *testing.T) {
	for _, c := range []struct {
		name, message string
		change        bool
		status        string
	}{
		{"changed files", "Fixed it.", true, store.Review},
		{"question with changes", "I fixed one. **Do the other too?**", true, store.NeedsYou},
		{"plain answer", "It's on line 4.", false, store.NeedsYou},
	} {
		t.Run(c.name, func(t *testing.T) {
			w := newWorld(t)
			w.prompt("Do it", "1")
			w.expect(store.Working, "")
			if c.change {
				w.write("a.txt", "two")
			}
			w.hook(Event{Name: "Stop", Message: c.message})
			reason := ""
			if c.status == store.NeedsYou {
				reason = store.Question
			}
			w.expect(c.status, reason)
		})
	}
}

func TestSeesEditsToFilesThatWereAlreadyChanged(t *testing.T) {
	w := newWorld(t)
	w.write("a.txt", "my own unsaved work")
	w.prompt("Do it", "1")
	w.write("a.txt", "the agent's edit too")
	w.hook(Event{Name: "Stop", Message: "Done."})
	w.expect(store.Review, "")
}

func TestClaudeQuestion(t *testing.T) {
	w := newWorld(t)
	w.prompt("Do it", "1")
	ask := Event{Name: "PreToolUse", Tool: "AskUserQuestion", Input: json.RawMessage(`{"questions":[{"question":"Red or blue?"}]}`)}
	w.hook(ask)
	ask.Name = "PermissionRequest" // Claude sends this for its question menu too.
	w.hook(ask)
	task := w.expect(store.NeedsYou, store.Question)
	if message, _ := w.s.LastMessage(task.ID); message != "Red or blue?" {
		t.Fatalf("got question %q", message)
	}
	ask.Name = "PostToolUse"
	w.hook(ask)
	w.expect(store.Working, "")
}

func TestCodexQuestionOutlastsItsTurn(t *testing.T) {
	w := newWorld(t)
	w.prompt("Do it", "1")
	ask := Event{Name: "PreToolUse", Tool: "request_user_input_async", Input: json.RawMessage(`{"questions":[{"title":"Red or blue?"}]}`)}
	w.hook(ask)
	ask.Name = "PostToolUse"
	w.hook(ask)
	w.write("b.txt", "made while waiting")
	w.hook(Event{Name: "PostToolUse", Tool: "Bash"})
	w.expect(store.NeedsYou, store.Question)
	w.hook(Event{Name: "Stop", Message: "I've sent the question."})
	w.expect(store.NeedsYou, store.Question)
	w.prompt("Red", "2")
	w.expect(store.Working, "")
}

func TestPermission(t *testing.T) {
	w := newWorld(t)
	w.prompt("Do it", "1")
	w.hook(Event{Name: "PermissionRequest", Tool: "Bash"})
	w.expect(store.NeedsYou, store.Approval)
	w.hook(Event{Name: "PostToolUse", Tool: "Bash"})
	w.expect(store.Working, "")
}

func TestInterruptAndClose(t *testing.T) {
	for _, name := range []string{"Interrupt", "SessionEnd", "StopFailure"} {
		w := newWorld(t)
		w.prompt("Do it", "1")
		w.hook(Event{Name: name})
		if task := w.expect(store.NeedsYou, store.Question); task.Run.Active() {
			t.Fatalf("%s left the run active", name)
		}
		w.hook(Event{Name: "Stop"}) // Late, and nothing is running.
		w.expect(store.NeedsYou, store.Question)
	}
}

func TestResumedSessionKeepsItsCard(t *testing.T) {
	w := newWorld(t)
	w.prompt("First", "1")
	w.hook(Event{Name: "Stop", Message: "Done."})
	w.hook(Event{Name: "SessionEnd"})
	w.prompt("Second", "2")
	w.prompt("Second", "2") // Installed twice.
	if task := w.expect(store.Working, ""); task.Title != "First" {
		t.Fatalf("got title %q", task.Title)
	}
}

func TestCardOpenedFromTheBoard(t *testing.T) {
	w := newWorld(t)
	project, err := ProjectFor(w.s, w.repo)
	if err != nil {
		t.Fatal(err)
	}
	task, err := w.s.CreateTask(project.ID, "From the board", "", "claude", "", "")
	if err != nil {
		t.Fatal(err)
	}
	w.hook(Event{Name: "SessionStart", Task: task.ID, PID: os.Getpid()})
	w.expect(store.Draft, "")
	if !SessionAlive(&w.s.Conn, "claude", "s1") {
		t.Fatal("the open session wasn't noticed")
	}
	w.hook(Event{Name: "UserPromptSubmit", Task: task.ID, Prompt: "From the board"})
	w.expect(store.Working, "")
	// Clearing the conversation starts a new session on the same card.
	w.hook(Event{Name: "SessionStart", Task: task.ID, SessionID: "s2"})
	w.hook(Event{Name: "UserPromptSubmit", Task: task.ID, SessionID: "s2", Prompt: "Again"})
	w.expect(store.Working, "")
}

func TestAgentStoppedBeforeItsFirstPrompt(t *testing.T) {
	w := newWorld(t)
	project, err := ProjectFor(w.s, w.repo)
	if err != nil {
		t.Fatal(err)
	}
	task, err := w.s.CreateTask(project.ID, "From the board", "", "claude", "", "")
	if err != nil {
		t.Fatal(err)
	}
	block := func() {
		t.Helper()
		if err := Blocked(w.s, task.ID); err != nil {
			t.Fatal(err)
		}
	}
	block()
	w.expect(store.NeedsYou, store.Question)
	w.hook(Event{Name: "UserPromptSubmit", Task: task.ID, Prompt: "From the board"})
	w.expect(store.Working, "")
	block() // The prompt arrived first.
	w.expect(store.Working, "")
}

func TestTakesOverTheAppsRunOnlyWithAPrompt(t *testing.T) {
	w := newWorld(t)
	w.prompt("Do it", "1")
	db, err := exec.LookPath("sqlite3")
	if err != nil {
		t.Skip("needs sqlite3")
	}
	path, _ := w.s.Path()
	if out, err := exec.Command(db, path, "UPDATE runs SET extra = '{}'").CombinedOutput(); err != nil {
		t.Fatal(string(out))
	}
	w.hook(Event{Name: "Stop", Message: "Done."})
	app := w.expect(store.Working, "").Run
	if !app.Active() || app.External {
		t.Fatal("changed a run the desktop app owns")
	}
	w.prompt("More", "2")
	if run := w.expect(store.Working, "").Run; !run.Active() || !run.External || run.ID == app.ID {
		t.Fatalf("the terminal's turn wasn't tracked: %+v", run)
	}
}

func TestClosingAnIdleCopyKeepsTheTurn(t *testing.T) {
	w := newWorld(t)
	w.hook(Event{Name: "UserPromptSubmit", Prompt: "Do it", PID: os.Getpid()})
	w.hook(Event{Name: "SessionStart", PID: os.Getppid()})
	w.hook(Event{Name: "SessionEnd", PID: os.Getppid()})
	w.expect(store.Working, "")
	w.hook(Event{Name: "SessionEnd", PID: os.Getpid()})
	w.expect(store.NeedsYou, store.Question)
}

func TestCrashedAgent(t *testing.T) {
	w := newWorld(t)
	gone := exec.Command("true")
	if err := gone.Run(); err != nil {
		t.Fatal(err)
	}
	w.hook(Event{Name: "UserPromptSubmit", Prompt: "Do it", PID: gone.Process.Pid})
	if err := Reconcile(w.s); err != nil {
		t.Fatal(err)
	}
	w.expect(store.NeedsYou, store.Question)
}

func TestProjects(t *testing.T) {
	w := newWorld(t)
	first, _ := ProjectFor(w.s, w.repo)
	if first.Name != filepath.Base(w.repo) {
		t.Fatalf("got project %q", first.Name)
	}
	sub := filepath.Join(w.repo, "deep", "folder")
	os.MkdirAll(sub, 0o755)
	tree := filepath.Join(t.TempDir(), "tree")
	w.git("worktree", "add", "-q", tree)
	for _, dir := range []string{sub, tree} {
		if p, err := ProjectFor(w.s, dir); err != nil || p.ID != first.ID {
			t.Errorf("%s went to %q (%v)", dir, p.Name, err)
		}
	}
	if p, _ := ProjectFor(w.s, t.TempDir()); p.ID != store.GeneralID {
		t.Errorf("a folder outside Git went to %q", p.Name)
	}
}

func TestOwner(t *testing.T) {
	t.Setenv("CLAUDE_CODE_ENTRYPOINT", "cli")
	all := map[int]process{
		10: {10, 1, []string{"/bin/zsh"}},
		11: {11, 10, []string{"claude", "fix this"}},
		12: {12, 11, []string{"/bin/sh", "-c", "hook"}},
		20: {20, 11, []string{"codex", "exec", "help"}},
		30: {30, 10, []string{"node", "/usr/local/bin/codex"}},
		31: {31, 30, []string{"/lib/vendor/codex", "-c", "a=b"}},
		40: {40, 10, []string{"codex", "-m", "gpt", "exec", "hi"}},
		// The background daemon, and the server it keeps running.
		50: {50, 1, []string{"/bin/codex", "app-server", "daemon", "pid-update-loop"}},
		51: {51, 50, []string{"/bin/codex", "app-server", "--listen", "unix://"}},
		// The desktop app's server.
		60: {60, 1, []string{"/Applications/ChatGPT.app/Contents/MacOS/ChatGPT"}},
		61: {61, 60, []string{"/bin/codex", "-c", "a=b", "app-server"}},
		// A server started by Claude.
		70: {70, 11, []string{"codex", "app-server"}},
	}
	for _, c := range []struct {
		provider  string
		from, pid int
		skip      bool
	}{
		{"claude", 12, 11, false},
		{"codex", 20, 20, true}, // Started by Claude.
		{"codex", 31, 31, false},
		{"codex", 40, 40, true}, // Scripted.
		{"codex", 51, 0, false},
		{"codex", 61, 0, false},
		{"codex", 70, 0, true},
	} {
		if pid, skip := owner(c.provider, all, c.from); pid != c.pid || skip != c.skip {
			t.Errorf("owner(%s, %d) = %d, %v", c.provider, c.from, pid, skip)
		}
	}
}

func TestSplit(t *testing.T) {
	if title, body := Split(" One line "); title != "One line" || body != "" {
		t.Errorf("got %q, %q", title, body)
	}
	if title, body := Split("Title\n\nMore"); title != "Title" || body != "Title\n\nMore" {
		t.Errorf("got %q, %q", title, body)
	}
}

func TestChosenModeFollowsTheSession(t *testing.T) {
	w := newWorld(t)
	w.prompt("Plan it", "1")
	task := w.tasks()[0]
	mode := func(reported, want string) {
		t.Helper()
		w.hook(Event{Name: "PostToolUse", Tool: "Read", Mode: reported})
		if got, err := w.s.Mode(&task, "claude"); got != want || err != nil {
			t.Errorf("after %s: %q, %v, want %q", reported, got, err, want)
		}
	}
	mode("plan", "") // None was chosen for this task.
	for _, step := range [][3]string{{"plan", "acceptEdits", "acceptEdits"}, {"plan", "default", "manual"},
		{"plan", "bypassPermissions", "plan"}, {"fullAccess", "default", "fullAccess"}} {
		if err := w.s.SetMode(&task, "claude", step[0]); err != nil {
			t.Fatal(err)
		}
		mode(step[1], step[2])
	}
}
