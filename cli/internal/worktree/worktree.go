// Package worktree removes the Git worktrees of finished or deleted tasks. It follows the
// desktop app's rules (removeRegisteredWorktree in its execution/git.ts).
package worktree

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

func ref(branch string) string { return "refs/heads/" + branch }

// Unmerged reports whether removing these worktrees could lose work: uncommitted
// changes, or commits the target branch doesn't have. When Git can't say, it could.
func Unmerged(list []store.Worktree) bool {
	for _, w := range list {
		if !w.Merged && unmerged(w) {
			return true
		}
	}
	return false
}

// WouldDiscard also protects new edits in a merged checkout awaiting cleanup.
func WouldDiscard(list []store.Worktree) bool {
	if Unmerged(list) {
		return true
	}
	for _, w := range list {
		if w.Merged {
			if _, err := os.Stat(w.Path); !errors.Is(err, fs.ErrNotExist) && dirty(w.Path) {
				return true
			}
		}
	}
	return false
}

func dirty(dir string, copiedPaths ...string) bool {
	args := []string{"status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none", "--"}
	for _, path := range copiedPaths {
		args = append(args, ":(top,literal,exclude)"+path)
	}
	out, err := git(quick, dir, args...)
	return err != nil || out != ""
}

func unmerged(w store.Worktree) bool {
	dir, tips := w.Path, []string{ref(w.Branch), "HEAD"}
	if _, err := os.Stat(w.Path); err != nil {
		dir, tips = w.Origin, tips[:1]
	} else if dirty(dir) {
		return true
	}
	out, err := git(quick, dir, append(append([]string{"rev-list", "--max-count=1"}, tips...), "^"+ref(w.Base), "--")...)
	return err != nil || out != ""
}

// Clean removes a legacy-deleted task's worktrees and branches, or a finished task's
// discarded and merged worktrees. It stops if the task is picked up again.
func Clean(s *store.Store, taskID string) (removed int, err error) {
	list, err := s.Worktrees(taskID)
	if err != nil {
		return 0, err
	}
	kept := false
	for _, merged := range []bool{false, true} {
		for _, w := range list {
			if w.Merged != merged {
				continue
			}
			task, err := s.Task(taskID)
			if err != nil {
				return removed, err
			}
			// The worktree artifact references a task row even after the task is tombstoned.
			deleted := task == nil
			if deleted {
				archived, err := s.TaskArchived(taskID)
				if archived || err != nil {
					return removed, err
				}
				active, err := s.HasActiveRun(taskID)
				if active || err != nil {
					return removed, err
				}
			} else {
				if task.Status != store.Done || task.Run.Active() {
					return removed, nil
				}
				// Merged worktrees stay until the task's other directories are settled too.
				if !w.Merged && !w.Discarded || w.Merged && kept {
					kept = true
					continue
				}
			}
			if err := remove(w, deleted || !w.Merged); err != nil {
				return removed, err
			}
			if err := s.Tx(func(c *store.Conn) error { return c.WorktreeRemoved(w) }); err != nil {
				return removed, err
			}
			removed++
		}
	}
	return removed, nil
}

type registration struct {
	path, branch string
	locked       bool
}

func registered(dir string) ([]registration, error) {
	out, err := git(quick, dir, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return nil, err
	}
	var list []registration
	for _, entry := range strings.Split(out, "\x00\x00") {
		if entry == "" {
			continue
		}
		var r registration
		for i, field := range strings.Split(entry, "\x00") {
			if i == 0 {
				r.path = strings.TrimPrefix(field, "worktree ")
			} else if name, ok := strings.CutPrefix(field, "branch "); ok {
				r.branch = name
			} else if field == "locked" || strings.HasPrefix(field, "locked ") {
				r.locked = true
			}
		}
		list = append(list, r)
	}
	return list, nil
}

// canonical resolves links in a path whose last folders may be gone.
func canonical(path string) string {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return real
	}
	parent := filepath.Dir(path)
	if parent == path {
		return path
	}
	return filepath.Join(canonical(parent), filepath.Base(path))
}

// inTaskFolder is false for worktrees made before each task had its own folder.
func inTaskFolder(w store.Worktree) bool {
	return strings.HasSuffix(filepath.Base(filepath.Dir(w.Path)), "-"+w.TaskID[len(w.TaskID)-8:])
}

func remove(w store.Worktree, discard bool) error {
	main, path, entry, err := removal(w, discard, false)
	if err != nil || entry == nil && !discard {
		return err
	}
	tip, tipErr := git(quick, main, "rev-parse", "--verify", "--quiet", ref(w.Branch)+"^{commit}")
	if entry != nil {
		args := []string{"worktree", "remove"}
		if discard {
			args = append(args, "--force")
		}
		if _, err := git(slow, main, append(args, path)...); err != nil {
			return err
		}
	}
	// Fails while the task's other worktrees are in it, which must stay.
	if inTaskFolder(w) {
		os.Remove(filepath.Dir(path))
	}
	if tipErr != nil {
		return nil // The branch is already gone.
	}
	list, err := registered(main)
	if err != nil {
		return err
	}
	for _, r := range list {
		if r.branch == ref(w.Branch) {
			return nil // Someone has it checked out elsewhere.
		}
	}
	_, err = git(quick, main, "update-ref", "-d", ref(w.Branch), strings.TrimSpace(tip))
	return err
}

// CheckCleanup checks every checkout before finishing a task, so an unavailable
// or replaced checkout prevents the status change and any removals.
func CheckCleanup(list []store.Worktree) error {
	for _, w := range list {
		if !w.Ready {
			return errors.New("the desktop app is still setting up this task's worktree")
		}
		if _, _, _, err := removal(w, !w.Merged, true); err != nil {
			return err
		}
	}
	return nil
}

func removal(w store.Worktree, discard, preflight bool) (main, path string, entry *registration, err error) {
	dir := w.Origin
	if _, err := os.Stat(w.Path); err == nil && w.GitDir != "" {
		dir = w.Path
	}
	// Git lists the original checkout first.
	list, err := registered(dir)
	if err != nil {
		return "", "", nil, err
	}
	if len(list) == 0 {
		return "", "", nil, fmt.Errorf("couldn't find the repository for %s", w.Path)
	}
	main, path = list[0].path, filepath.Join(canonical(filepath.Dir(w.Path)), filepath.Base(w.Path))
	for i := range list[1:] {
		if list[i+1].path == path {
			entry = &list[i+1]
		}
	}
	if discard && preflight {
		for _, r := range list {
			if r.branch == ref(w.Branch) && r.path != path {
				return "", "", nil, fmt.Errorf("the task's branch is checked out at %s", r.path)
			}
		}
	}
	info, err := os.Lstat(path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return "", "", nil, err
	}
	present := err == nil
	if entry != nil || present {
		// A worktree proven to be the task's can have anything checked out.
		proven := discard && w.GitDir != ""
		ours := entry != nil && (proven || entry.branch == ref(w.Branch))
		if ours && present {
			ours = info.IsDir()
			if ours && w.GitDir != "" {
				at, err := git(quick, path, "rev-parse", "--absolute-git-dir")
				ours = err == nil && strings.TrimSpace(at) == w.GitDir
			}
		}
		if ours && w.GitDir != "" {
			owner, err := os.ReadFile(filepath.Join(w.GitDir, "bottleneck-owner"))
			ours = err == nil && string(owner) == w.ID
		}
		if !ours {
			return "", "", nil, fmt.Errorf("the folder is no longer this task's worktree, so it was left alone: %s", path)
		}
		if entry.locked {
			return "", "", nil, fmt.Errorf("this task's worktree is locked: %s", path)
		}
	}
	return main, path, entry, nil
}
