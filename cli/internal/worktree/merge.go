package worktree

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"syscall"
	"time"
	"unicode"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

// Merging follows the desktop app's rules (merge in its execution/workspaces.ts):
// save the task's work, bring in the target, run the project's check, then add
// the result to the target as one commit.

const attempts = 5

// NeedsAgent stops a merge that the task's agent can fix.
type NeedsAgent struct {
	Summary string
	// Reply tells the agent what to do.
	Reply string
	// Output is what a failed check printed. Empty for conflicts.
	Output string
}

func (e *NeedsAgent) Error() string { return e.Summary }

// EditsInTheWay stops a merge until the user decides about uncommitted edits, in
// the target's folder, to files the task also changes.
type EditsInTheWay struct {
	Summary string
	// Conflict means the edits and the task change the same lines, so only the
	// agent or the user can combine them.
	Conflict bool
	// Files are the edited files, by worktree, for Choice.Combine.
	Files map[string][]string
}

func (e *EditsInTheWay) Error() string { return e.Summary }

// Choice is what the user decided about what can stop a merge.
type Choice struct {
	// Resolve leaves conflicts in the files for the agent. Otherwise the merge is undone.
	Resolve bool
	// Combine has files whose uncommitted edits can stay, uncommitted and
	// unchecked, beside the merged changes.
	Combine map[string][]string
	// Reconcile adds the edits to the task's branch for its agent. The merge then
	// stops with NeedsAgent.
	Reconcile bool
}

// Open lists the worktrees with work that hasn't merged. Extra directories come
// first, because the project folder usually depends on them.
func Open(list []store.Worktree) []store.Worktree {
	var open []store.Worktree
	for _, w := range list {
		if !w.Merged {
			open = append(open, w)
		}
	}
	sort.SliceStable(open, func(a, b int) bool { return open[a].Extra && !open[b].Extra })
	return open
}

// Merge lands a task's changes and removes its worktrees. It returns the
// branches it changed, or none when they had everything already.
func Merge(s *store.Store, taskID, message string, choice Choice) (into []string, err error) {
	task, err := s.Task(taskID)
	if err != nil {
		return nil, err
	}
	if task == nil {
		return nil, errors.New("this task was deleted")
	}
	m := &merger{s: s, task: task, status: task.Status, message: message, choice: choice}
	err = m.merge()
	if err != nil {
		text := err.Error()
		var agent *NeedsAgent
		var edits *EditsInTheWay
		if !errors.As(err, &agent) && !errors.As(err, &edits) {
			text = "Could not merge: " + text
		}
		if len(m.landed) > 0 {
			text = "Merged into " + strings.Join(m.landed, " and ") + ". " + text
		}
		s.Tx(func(c *store.Conn) error { return c.AddEvent(taskID, "", "workspace.merge_failed", text, nil) })
	}
	return m.landed, err
}

type merger struct {
	s       *store.Store
	task    *store.Task
	status  string
	message string
	choice  Choice
	landed  []string
}

type part struct {
	store.Worktree
	target string // The target's commit it was merged with.
	tip    string // The task commit prepared for checks and landing.
}

func (m *merger) merge() error {
	all, err := m.s.Worktrees(m.task.ID)
	if err != nil {
		return err
	}
	waiting := Open(all)
	partly := len(waiting) < len(all)
	if len(waiting) == 0 {
		return errors.New("this task has no worktree to merge")
	}
	for _, w := range waiting {
		if !w.Ready {
			return errors.New("the desktop app is still setting up this task's worktree")
		}
		if _, err := os.Stat(w.Path); err != nil {
			return fmt.Errorf("the task's worktree folder is missing%s. Its work is still on the branch %s", w.In(), w.Branch)
		}
	}
	if err := m.unchanged(); err != nil {
		return err
	}
	open := conflicts{}
	for _, w := range waiting {
		files, err := m.save(w)
		if err != nil {
			return err
		}
		open.add(w, files)
	}
	if len(open) > 0 {
		return open.problem()
	}

	for range attempts {
		var changed, same []part
		for _, w := range waiting {
			target, files, err := mergeTarget(w)
			if err != nil {
				return err
			}
			if len(files) > 0 {
				open.add(w, files)
				// It started from the task's saved commit, so undoing it loses nothing.
				if !m.choice.Resolve {
					if _, err := git(slow, w.Path, "merge", "--abort"); err != nil {
						return err
					}
				}
				continue
			}
			p := part{w, target, commit(w.Path, ref(w.Branch))}
			if p.tip == "" {
				return fmt.Errorf("could not read the task branch %s", w.Branch)
			}
			if hasChanges(w.Path, p.tip, target) {
				changed = append(changed, p)
			} else {
				same = append(same, p)
			}
		}
		if len(open) > 0 {
			return open.problem()
		}
		if err := m.edits(changed); err != nil {
			return err
		}
		// Every worktree has its merged result now, so a check can use the others.
		for _, p := range changed {
			if err := m.check(p.Worktree); err != nil {
				return err
			}
		}
		if len(changed) > 1 {
			if err := m.edits(changed); err != nil {
				return err
			}
		}
		for _, w := range append(changed, same...) {
			head, _ := line(w.Path, "symbolic-ref", "--quiet", "HEAD")
			if head != ref(w.Branch) || commit(w.Path, head) != w.tip || dirty(w.Path, w.Copied...) {
				return fmt.Errorf("the task's worktree changed during the merge%s. Check its files and merge again", w.In())
			}
		}
		moved := false
		for _, p := range changed {
			if err := m.unchanged(); err != nil {
				return err
			}
			id, err := m.land(p)
			if err != nil {
				return err
			}
			// Another task or a commit of yours got there first, so include it and check again.
			if moved = id == ""; moved {
				break
			}
			if err := m.s.Tx(func(c *store.Conn) error {
				if err := c.SetMerged(p.Worktree, id); err != nil {
					return err
				}
				return c.AddEvent(m.task.ID, "", "workspace.merged", fmt.Sprintf("Merged%s into %s as %s", p.In(), p.Base, id[:8]),
					map[string]any{"artifactId": p.ID, "commit": id})
			}); err != nil {
				return err
			}
			m.landed = append(m.landed, p.Base)
			for i, w := range waiting {
				if w.ID == p.ID {
					waiting = append(waiting[:i:i], waiting[i+1:]...)
					break
				}
			}
		}
		if !moved {
			return m.finish(same, partly || len(m.landed) > 0)
		}
	}
	return fmt.Errorf("%s kept changing during the merge. Try again", waiting[0].Base)
}

// unchanged stops the merge if the task was picked up again in the meantime.
func (m *merger) unchanged() error {
	task, err := m.s.Task(m.task.ID)
	if err != nil {
		return err
	}
	if task == nil || task.Status != m.status || task.Run.Active() || task.Status == store.Queued {
		return errors.New("the task changed while it was merging")
	}
	return nil
}

// finish records directories that had nothing to land. Landed changes wait in
// review for the user to verify; with none, the task is done.
func (m *merger) finish(same []part, changed bool) error {
	err := m.s.Tx(func(c *store.Conn) error {
		for _, p := range same {
			if err := c.SetMerged(p.Worktree, p.target); err != nil {
				return err
			}
			if !changed && !p.Extra {
				if err := c.AddEvent(m.task.ID, "", "workspace.merged", "Nothing to merge into "+p.Base,
					map[string]any{"artifactId": p.ID, "commit": p.target}); err != nil {
					return err
				}
			}
		}
		task, err := c.Task(m.task.ID)
		if err != nil || task == nil || task.Status != m.status || task.Status == store.Done {
			return err
		}
		if changed {
			return c.SetStatus(task, store.Review, "")
		}
		return c.SetStatus(task, store.Done, "")
	})
	if err != nil {
		return err
	}
	// The work is safe now. Marking the task done, or the desktop app, retries this.
	list, err := m.s.Worktrees(m.task.ID)
	if err != nil {
		return err
	}
	for _, w := range list {
		if w.Merged && remove(w, false) == nil {
			m.s.Tx(func(c *store.Conn) error { return c.WorktreeRemoved(w) })
		}
	}
	return nil
}

// save commits what the task has done so far. It returns files with unresolved conflicts.
func (m *merger) save(w store.Worktree) ([]string, error) {
	if w.GitDir != "" {
		at, err := line(w.Path, "rev-parse", "--absolute-git-dir")
		owner, readErr := os.ReadFile(filepath.Join(w.GitDir, "bottleneck-owner"))
		if err != nil || at != w.GitDir || readErr != nil || string(owner) != w.ID {
			return nil, fmt.Errorf("the folder is no longer this task's worktree: %s", w.Path)
		}
	}
	request, err := m.s.LastRequest(m.task.ID)
	if err != nil {
		return nil, err
	}
	message := firstLine(request)
	if message == "" {
		message = m.task.Title
	}
	files, err := commitAll(w, clip(message, 100))
	if err != nil || len(files) > 0 {
		return files, err
	}
	head, previous := commit(w.Path, "HEAD"), ""
	if previous, err = m.s.WorktreeCommit(w); err != nil || head == previous {
		return nil, err
	}
	base := ref(w.Base)
	if commit(w.Path, base) == "" {
		base = w.BaseCommit
	}
	return nil, m.s.Tx(func(c *store.Conn) error {
		return c.AddEvent(w.TaskID, "", "workspace.committed", "Saved changes to "+w.Branch+w.In(),
			map[string]any{"artifactId": w.ID, "commit": head, "changes": hasChanges(w.Path, head, base)})
	})
}

// hasChanges ignores how the changes were committed.
func hasChanges(path, tip, base string) bool {
	return !ok(path, "diff", "--quiet", base+"..."+tip, "--")
}

func commitAll(w store.Worktree, message string) (unresolvedFiles []string, err error) {
	dir := w.Path
	if head, _ := line(dir, "symbolic-ref", "--quiet", "HEAD"); head != ref(w.Branch) {
		return nil, fmt.Errorf("the task's worktree is not on its branch. Check out %s there, then try again", w.Branch)
	}
	merging := commit(dir, "MERGE_HEAD") != "" || commit(dir, "CHERRY_PICK_HEAD") != ""
	if merging {
		if files, err := unresolved(dir); err != nil || len(files) > 0 {
			return files, err
		}
	}
	if len(w.Copied) == 0 {
		if _, err := git(slow, dir, "add", "--all"); err != nil {
			return nil, err
		}
	} else {
		tracked, status := []string{"ls-files", "-z", "--"}, []string{"status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", "."}
		for _, path := range w.Copied {
			tracked, status = append(tracked, ":(top,literal)"+path), append(status, ":(top,literal,exclude)"+path)
		}
		out, err := git(slow, dir, tracked...)
		if err != nil {
			return nil, err
		}
		if out != "" {
			return nil, fmt.Errorf("files copied into the worktree are in the Git index. Remove them from it first: %s", strings.Join(fields(out), ", "))
		}
		if out, err = git(slow, dir, status...); err != nil {
			return nil, err
		}
		var paths strings.Builder
		for _, entry := range fields(out) {
			paths.WriteString(entry[3:] + "\x00")
		}
		if paths.Len() > 0 {
			add := call{dir: dir, timeout: slow, stdin: paths.String()}
			if _, err := add.run("--literal-pathspecs", "add", "--all", "--pathspec-from-file=-", "--pathspec-file-nul"); err != nil {
				return nil, err
			}
		}
	}
	if merging || !ok(dir, "diff", "--cached", "--quiet") {
		_, err = git(slow, dir, "commit", "--no-verify", "--allow-empty", "-m", message)
	}
	return nil, err
}

var marker = regexp.MustCompile(`(?m)^(<{2,}|>{2,})( |\r?$)`)

// unresolved lists conflicted files nobody has edited, or that still have markers.
func unresolved(dir string) ([]string, error) {
	files, err := unmergedFiles(dir)
	if err != nil || len(files) == 0 {
		return nil, err
	}
	// Git keeps its own first result, so an untouched file can be told from a resolved one.
	tree, err := line(dir, "rev-parse", "--verify", "--quiet", "AUTO_MERGE^{tree}")
	if err != nil {
		return files, nil
	}
	out, err := git(slow, dir, "diff", "--name-only", "-z", tree, "--")
	if err != nil {
		return nil, err
	}
	edited := map[string]bool{}
	for _, file := range fields(out) {
		edited[file] = true
	}
	var found []string
	for _, file := range files {
		path := filepath.Join(dir, file)
		if edited[file] {
			info, err := os.Lstat(path)
			if err != nil || !info.Mode().IsRegular() {
				continue
			}
			text, err := os.ReadFile(path)
			if err != nil {
				return nil, err
			}
			if !marker.Match(text) {
				continue
			}
		}
		found = append(found, file)
	}
	return found, nil
}

func unmergedFiles(dir string) ([]string, error) {
	out, err := git(slow, dir, "diff", "--name-only", "--diff-filter=U", "-z")
	return fields(out), err
}

// mergeTarget brings the target's latest commit into the task's branch.
func mergeTarget(w store.Worktree) (target string, conflicted []string, err error) {
	if target = commit(w.Path, ref(w.Base)); target == "" {
		return "", nil, fmt.Errorf("the branch %s no longer exists", w.Base)
	}
	conflicted, err = mergeInto(w.Path, target, "Merge "+w.Base)
	return target, conflicted, err
}

// mergeInto merges a commit into the task's branch. It returns files left with conflicts.
func mergeInto(dir, id, message string) ([]string, error) {
	_, err := git(slow, dir, "merge", "--ff", "--no-overwrite-ignore", "--no-autostash", "--no-edit", "--no-squash", "-m", message, id)
	if err == nil {
		return nil, nil
	}
	files, listErr := unmergedFiles(dir)
	if listErr != nil || len(files) == 0 {
		return nil, err
	}
	return files, nil
}

// Git has the refs locked when it runs this, so nothing can slip in between our
// checks and the update.
const guard = `#!/bin/sh
[ "$1" = prepared ] || exit 0
head=0
branch=0
while read -r old new ref; do
  case "$ref" in
    HEAD)
      head=1
      # Git 2.46 and 2.47 give no old value here. The branch's line has it.
      case "$old" in *[!0]*) ;; *) old=$BOTTLENECK_LAND_PARENT ;; esac ;;
    refs/heads/*)
      [ "$ref" = "$BOTTLENECK_LAND_REF" ] || exit 1
      branch=1 ;;
    *) continue ;;
  esac
  [ "$old" = "$BOTTLENECK_LAND_PARENT" ] && [ "$new" = "$BOTTLENECK_LAND_COMMIT" ] || exit 1
done
[ "$head" = 0 ] || [ "$branch" = 1 ]
`

// checkedOut is the folder that has a branch checked out, or "".
func checkedOut(dir, branch string) (string, error) {
	list, err := registered(dir)
	for _, r := range list {
		if _, statErr := os.Stat(r.path); r.branch == ref(branch) && statErr == nil {
			return r.path, nil
		}
	}
	return "", err
}

type found struct {
	part
	*edits
}

// edits stops the merge for uncommitted edits the user hasn't decided about. To
// reconcile them, it adds them to the task's branch and asks for the agent. It
// changes nothing in the target's folder, so every directory can be tested
// before any of them lands.
func (m *merger) edits(changed []part) error {
	var all, open []found
	for _, p := range changed {
		folder, err := checkedOut(p.Path, p.Base)
		if err != nil {
			return err
		}
		if folder == "" {
			continue
		}
		e, err := plan(folder, p.Base, p.target, p.tip)
		if err != nil {
			return err
		}
		if e == nil || len(e.undecided) == 0 {
			continue
		}
		all = append(all, found{p, e})
		if !m.combines(p, e) {
			open = append(open, found{p, e})
		}
	}
	if !m.choice.Reconcile {
		if len(open) == 0 {
			return nil
		}
		// Ask about all of them, because the answer replaces the last one.
		return inTheWay(all)
	}
	if len(all) == 0 {
		return errors.New("the uncommitted edits are gone. Merge again to review what's left")
	}
	if err := m.unchanged(); err != nil {
		return err
	}
	return reconcile(all)
}

// combines reports whether the user already decided about all of the edits.
// Ones made since are theirs to look at again.
func (m *merger) combines(p part, e *edits) bool {
	if len(e.undecided) == 0 {
		return true
	}
	return !e.conflict && !slices.ContainsFunc(e.undecided, func(path string) bool {
		return !slices.Contains(m.choice.Combine[p.ID], path)
	})
}

func inTheWay(all []found) error {
	stop := &EditsInTheWay{Files: map[string][]string{}}
	var names []string
	for _, f := range all {
		stop.Files[f.ID] = f.undecided
		stop.Conflict = stop.Conflict || f.conflict
		for _, path := range f.undecided {
			names = append(names, path+f.In())
		}
	}
	// The board has room for three lines.
	if more := len(names) - 3; more > 0 {
		names = append(names[:3], fmt.Sprintf("%d more", more))
	}
	stop.Summary = "This task changes files that have uncommitted edits in the target's folder: " + strings.Join(names, ", ") + "."
	return stop
}

// reconcile matches the desktop app's reconcile and editsReply.
func reconcile(all []found) error {
	var names, reply, conflicted []string
	for _, f := range all {
		files, err := mergeInto(f.Path, f.commit, "Merge uncommitted edits")
		if err != nil {
			return err
		}
		names = append(names, strings.Join(f.undecided, ", ")+f.In())
		where := ""
		if f.Directory != "" {
			where = " in `" + f.Path + "`"
		}
		reply = append(reply, fmt.Sprintf("Someone else has uncommitted edits to files this task also changes, in the folder that has `%s` checked out. Bottleneck merged those edits into this task's branch%s:\n\n- %s",
			f.Base, where, strings.Join(f.undecided, "\n- ")))
		if len(files) > 0 {
			conflicted = append(conflicted, fmt.Sprintf("These files have conflicts%s:\n\n- %s\n\n%s", where, strings.Join(files, "\n- "), resolveInstructions))
		}
	}
	reply = append(append(reply, conflicted...), "Keep what both sides intended. Check that the edits and this task's changes work together, including where one relies on code the other changed, and fix anything that doesn't. Work only in this task's folders; don't change the folder the edits came from. The edits become part of this task's commit.")
	return &NeedsAgent{
		Summary: fmt.Sprintf("The agent is combining uncommitted edits to %s with this task's changes.", strings.Join(names, "; ")),
		Reply:   strings.Join(reply, "\n\n"),
	}
}

// land adds the merged result to the target as one commit. It returns "" when
// the target has moved, so the caller can merge again.
func (m *merger) land(p part) (string, error) {
	target := ref(p.Base)
	if commit(p.Path, target) != p.target {
		return "", nil
	}
	tree, err := line(p.Path, "rev-parse", p.tip+"^{tree}")
	if err != nil {
		return "", err
	}
	id, err := line(p.Path, "commit-tree", tree, "-p", p.target, "-m", m.message)
	if err != nil {
		return "", err
	}
	folder, err := checkedOut(p.Path, p.Base)
	if err != nil {
		return "", err
	}
	if folder == "" {
		if !ok(p.Path, "update-ref", "-m", "bottleneck: merge task", target, id, p.target) {
			return "", nil
		}
		return id, nil
	}

	hooks, err := os.MkdirTemp("", "bottleneck-git-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(hooks)
	if err := os.WriteFile(filepath.Join(hooks, "reference-transaction"), []byte(guard), 0o700); err != nil {
		return "", err
	}
	if head, _ := line(folder, "symbolic-ref", "--quiet", "HEAD"); head != target || commit(folder, "HEAD") != p.target {
		return "", nil
	}
	edited, err := plan(folder, p.Base, p.target, p.tip)
	if err == nil && edited != nil && !m.combines(p, edited) {
		err = inTheWay([]found{{p, edited}})
	}
	if err != nil {
		if commit(p.Path, target) != p.target {
			return "", nil
		}
		return "", err
	}
	// Git updates the files there too, and refuses if that would overwrite local changes.
	advance := func() (string, error) {
		_, err := call{dir: folder, timeout: slow, env: []string{"BOTTLENECK_LAND_REF=" + target,
			"BOTTLENECK_LAND_PARENT=" + p.target, "BOTTLENECK_LAND_COMMIT=" + id}}.run(
			"-c", "core.hooksPath="+hooks, "merge", "--ff-only", "--no-overwrite-ignore", "--no-autostash", id)
		switch now := commit(p.Path, target); {
		case now == id:
			return id, nil
		case err != nil && now == p.target:
			return "", fmt.Errorf("Git could not update %s in %s: %w", p.Base, folder, err)
		}
		return "", nil
	}
	if edited != nil {
		return edited.carry(advance)
	}
	return advance()
}

// check runs the project's check command in a worktree.
func (m *merger) check(w store.Worktree) error {
	if w.Check == "" {
		return nil
	}
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/sh"
	}
	cmd := exec.Command(shell, "-l", "-c", w.Check)
	cmd.Dir = w.Folder()
	cmd.Env = append(os.Environ(), "BOTTLENECK_PROJECT_PATH="+w.Origin, "BOTTLENECK_WORKTREE_PATH="+w.Folder())
	if inTaskFolder(w) {
		cmd.Env = append(cmd.Env, "BOTTLENECK_TASK_PATH="+filepath.Dir(w.Path))
	}
	// Its own group, so a timeout stops everything it started.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = 3 * time.Second
	var output tail
	cmd.Stdout, cmd.Stderr = &output, &output
	if err := cmd.Start(); err != nil {
		return err
	}
	timer := time.AfterFunc(30*time.Minute, func() { syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) })
	err := cmd.Wait()
	timer.Stop()
	if changed := m.unchanged(); changed != nil {
		return changed
	}
	if err == nil {
		return nil
	}
	where, whose := w.In(), "this project's"
	if where != "" {
		whose = "its"
	}
	text := strings.TrimSpace(strings.ToValidUTF8(string(output), ""))
	if text == "" {
		text = err.Error()
	}
	return &NeedsAgent{
		Summary: fmt.Sprintf("The check%s failed after merging %s.", where, w.Base),
		Output:  text,
		Reply: fmt.Sprintf("Bottleneck merged the latest `%s` into this task's branch%s, then %s check failed. Fix the cause so it passes.\n\n```\n$ %s\n%s\n```",
			w.Base, where, whose, w.Check, text),
	}
}

// tail keeps the end of a command's output. It has to fit in a tmux command.
type tail []byte

func (t *tail) Write(p []byte) (int, error) {
	*t = append(*t, p...)
	if extra := len(*t) - 6000; extra > 0 {
		*t = append(tail(nil), (*t)[extra:]...)
	}
	return len(p), nil
}

const resolveInstructions = "Resolve each conflict and remove any markers. Bottleneck saves edited or deleted files. If the correct resolution leaves the merge result exactly as it is, that file must be explicitly staged."

type conflict struct {
	store.Worktree
	files []string
}

type conflicts []conflict

func (c *conflicts) add(w store.Worktree, files []string) {
	if len(files) > 0 {
		*c = append(*c, conflict{w, files})
	}
}

func (c conflicts) problem() error {
	var names, reply []string
	for _, w := range c {
		names = append(names, strings.Join(w.files, ", ")+w.In())
		where := ""
		if w.Directory != "" {
			where = " in `" + w.Path + "`"
		}
		reply = append(reply, fmt.Sprintf("Merging the latest `%s` into this task's branch%s caused conflicts in these files:\n\n- %s",
			w.Base, where, strings.Join(w.files, "\n- ")))
	}
	reply = append(reply, resolveInstructions)
	return &NeedsAgent{
		Summary: fmt.Sprintf("Merging %s conflicts in %s.", c[0].Base, strings.Join(names, "; ")),
		Reply:   strings.Join(reply, "\n\n"),
	}
}

const subjectLength = 72

var opener = regexp.MustCompile(`(?i)^(?:please|let['’]?s|(?:can|could) (?:you|we)|(?:we|you|i) (?:need|want|should)(?: to)?|(?:i|we)(?:['’]d| would) like(?: to)?)[\s,]+`)
var sentenceEnd = regexp.MustCompile(`[.!?]\s+\p{Lu}`)

// Message suggests a commit message: the agent's own, or one from the task's prompt.
func Message(s *store.Store, t *store.Task, open []store.Worktree) (string, error) {
	first := ""
	for _, w := range open {
		if first == "" || w.ID < first {
			first = w.ID
		}
	}
	if named, err := s.NamedCommit(t.ID, first); err != nil || named != "" {
		return named, err
	}
	text := t.Title
	start := strings.TrimSuffix(strings.TrimSuffix(text, "..."), "…")
	if line := firstLine(t.Body); start != text && strings.HasPrefix(line, start) {
		text = line
	}
	text = OneLine(text)
	if at := sentenceEnd.FindStringIndex(text); at != nil {
		text = text[:at[0]+1]
	}
	for opener.MatchString(text) {
		text = opener.ReplaceAllString(text, "")
	}
	if !strings.HasSuffix(text, "..") {
		text = strings.TrimSuffix(text, ".")
	}
	letters := []rune(text)
	if len(letters) == 0 {
		return OneLine(t.Title), nil
	}
	letters[0] = unicode.ToUpper(letters[0])
	if len(open) > 0 && open[0].ConventionalCommits {
		letters = append([]rune("chore: "), letters...)
	}
	if len(letters) <= subjectLength {
		return string(letters), nil
	}
	text = string(letters[:subjectLength-1])
	if at := strings.LastIndex(text, " "); at > 0 {
		text = text[:at]
	}
	return strings.TrimRight(text, " ,;:(–—-") + "…", nil
}

// OneLine puts a commit message on one line, no longer than the desktop app allows.
func OneLine(text string) string {
	return strings.TrimSpace(clip(strings.Join(strings.Fields(text), " "), 200))
}

func firstLine(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	return strings.TrimSpace(line)
}

func clip(text string, length int) string {
	if letters := []rune(text); len(letters) > length {
		return string(letters[:length-1]) + "…"
	}
	return text
}
