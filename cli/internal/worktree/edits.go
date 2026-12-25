package worktree

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// editsCommit names a commit of uncommitted edits. Once one is merged into a
// task's branch, the edits it holds are part of the task, so landing the task
// over them loses nothing. The desktop app looks for the same name.
const editsCommit = "Bottleneck: uncommitted edits"

// edits is how landing deals with uncommitted edits to files it also changes. It
// matches the desktop app's LandingPlan in execution/git.ts.
type edits struct {
	folder string
	// undecided are the files the user has to decide about. It is empty when the
	// landed files already have all the edits. With a conflict, there is nothing
	// to carry.
	undecided []string
	conflict  bool
	commit    string // Has the edits on top of the target, for mergeInto.
	files     []edit // The edited files, merged with the landed changes.
	// `update-index --index-info` input that stages the landed, or the original, versions.
	landed, original string
}

type edit struct {
	path                   string
	before, merged         []byte
	beforeMode, mergedMode os.FileMode
}

// plan tests whether folder, which has the target checked out, can move from
// parent to head, the commit with the merged result. Git refuses when a file it
// must update has uncommitted edits, even to other lines, so those are merged
// here. It fails if anything else is in the way, and changes nothing there. It
// returns nil when Git can update the folder by itself.
func plan(folder, target, parent, head string) (*edits, error) {
	tree, err := line(folder, "rev-parse", head+"^{tree}")
	if err != nil {
		return nil, err
	}
	update := []string{"read-tree", "--dry-run", "-m", "-u", parent, tree}
	// Files whose times changed but not their contents would otherwise look edited.
	ok(folder, "update-index", "-q", "--refresh")
	_, blocked := git(slow, folder, update...)
	if blocked == nil {
		return nil, nil
	}
	refused := func(reason error) error {
		return fmt.Errorf("Git can't update %s in %s: %w", target, folder, reason)
	}

	// Each entry is ":<old mode> <new mode> <old id> <new id> <status>", then its path.
	out, err := git(slow, folder, "diff-tree", "-r", "--raw", "-z", "--no-renames", parent, tree)
	if err != nil {
		return nil, err
	}
	changes := map[string][]string{}
	for raw := fields(out); len(raw) > 1; raw = raw[2:] {
		changes[raw[1]] = strings.Fields(raw[0][1:])
	}
	changedHere := func(args ...string) ([]string, error) {
		out, err := git(slow, folder, append(args, "--name-only", "-z")...)
		return slices.DeleteFunc(fields(out), func(path string) bool { return changes[path] == nil }), err
	}
	staged, err := changedHere("diff-index", "--cached", "--no-renames", parent)
	if err != nil {
		return nil, err
	}
	if len(staged) > 0 {
		return nil, fmt.Errorf("%s in %s has staged changes, and this task changes it too. Commit or unstage them, then merge again", strings.Join(staged, ", "), folder)
	}
	// Git restores a file that is only missing, so that is never in the way.
	edited, err := changedHere("diff-files", "--diff-filter=d")
	if err != nil {
		return nil, err
	}
	// A new file that the landed changes also add is an edit too. Ignored files stay in the way.
	out, err = git(slow, folder, "ls-files", "--others", "--exclude-standard", "-z")
	if err != nil {
		return nil, err
	}
	for _, path := range fields(out) {
		if changes[path] != nil {
			edited = append(edited, path)
		}
	}
	if len(edited) == 0 {
		return nil, refused(blocked)
	}

	scratch, err := os.MkdirTemp("", "bottleneck-git-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(scratch)
	e := &edits{folder: folder}
	for _, path := range edited {
		info, err := os.Lstat(filepath.Join(folder, path))
		if err != nil || !info.Mode().IsRegular() {
			return nil, refused(blocked)
		}
		before, err := os.ReadFile(filepath.Join(folder, path))
		if err != nil {
			return nil, err
		}
		e.files = append(e.files, edit{path: path, before: before, beforeMode: info.Mode().Perm()})
		c := changes[path]
		e.original += c[0] + " " + c[2] + "\t" + path + "\x00"
		e.landed += c[1] + " " + c[3] + "\t" + path + "\x00"
	}
	index := call{dir: folder, timeout: slow, env: []string{"GIT_INDEX_FILE=" + filepath.Join(scratch, "index")},
		stdin: strings.Join(edited, "\x00") + "\x00"}
	if _, err := index.run("read-tree", parent); err != nil {
		return nil, err
	}
	if _, err := index.run("update-index", "--add", "-z", "--stdin"); err != nil {
		return nil, err
	}
	mine, err := index.run("write-tree")
	if err != nil {
		return nil, err
	}
	// Edits the task's branch already has are where both sides start from.
	known, err := line(folder, "rev-list", "--topo-order", "-n", "1", "--grep=^"+editsCommit+"$", parent+".."+head)
	if err != nil {
		return nil, err
	}
	parents := []string{"-p", parent}
	if known != "" {
		parents = append(parents, "-p", known)
	}
	var sides [2]string
	for i, id := range []string{strings.TrimSpace(mine), tree} {
		if sides[i], err = line(folder, append([]string{"commit-tree", id, "-m", editsCommit}, parents...)...); err != nil {
			return nil, err
		}
	}
	out, _, code, err := call{dir: folder, timeout: slow}.try("merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", sides[0], sides[1])
	if err != nil {
		return nil, err
	}
	result := fields(out)
	if code == 1 && len(result) > 1 {
		return &edits{folder: folder, undecided: result[1:], conflict: true, commit: sides[0]}, nil
	}
	// Git before 2.38 can't merge without a worktree.
	if code != 0 || len(result) == 0 {
		return nil, refused(blocked)
	}
	merged := result[0]
	e.commit = sides[0]
	// Git can follow a rename and move the edits to a file that isn't theirs.
	if out, err = git(slow, folder, "diff-tree", "-r", "--name-only", "-z", "--no-renames", tree, merged); err != nil {
		return nil, err
	}
	for _, path := range fields(out) {
		if !slices.Contains(edited, path) {
			return nil, refused(blocked)
		}
	}
	e.undecided = fields(out)
	if _, err := index.run("read-tree", merged); err != nil {
		return nil, err
	}
	output := filepath.Join(scratch, "merged")
	if _, err := index.run("checkout-index", "-z", "--stdin", "--prefix="+output+"/"); err != nil {
		return nil, err
	}
	for i := range e.files {
		f := &e.files[i]
		path := filepath.Join(output, f.path)
		info, err := os.Lstat(path)
		if err != nil {
			return nil, err
		}
		if f.merged, err = os.ReadFile(path); err != nil {
			return nil, err
		}
		f.mergedMode = info.Mode().Perm()
	}

	// With those files out of the way, nothing else may be.
	current, err := line(folder, "rev-parse", "--git-path", "index")
	if err != nil {
		return nil, err
	}
	if !filepath.IsAbs(current) {
		current = filepath.Join(folder, current)
	}
	copied, err := os.ReadFile(current)
	if err != nil {
		return nil, err
	}
	next := filepath.Join(scratch, "next")
	if err := os.WriteFile(next, copied, 0o600); err != nil {
		return nil, err
	}
	rest := call{dir: folder, timeout: slow, env: []string{"GIT_INDEX_FILE=" + next}, stdin: e.landed}
	if _, err := rest.run("update-index", "-z", "--index-info"); err != nil {
		return nil, err
	}
	if _, err := rest.run(update...); err != nil {
		return nil, refused(err)
	}
	return e, nil
}

// carry puts merged edits in place while land moves the branch, leaving them
// uncommitted. Git keeps a file whose index entry already matches the new
// commit. Everything is undone unless land returns a commit.
func (e *edits) carry(land func() (string, error)) (id string, err error) {
	stage := func(entries string) error {
		_, err := call{dir: e.folder, timeout: slow, stdin: entries}.run("update-index", "-z", "--index-info")
		return err
	}
	var written []edit
	defer func() {
		if id != "" {
			return
		}
		for _, f := range written {
			path := filepath.Join(e.folder, f.path)
			if now, readErr := os.ReadFile(path); readErr == nil && bytes.Equal(now, f.merged) {
				err = errors.Join(err, replace(path, f.before, f.beforeMode))
			}
		}
		if len(written) == len(e.files) {
			err = errors.Join(err, stage(e.original))
		}
	}()
	for _, f := range e.files {
		path := filepath.Join(e.folder, f.path)
		// Someone may still be working here, so never replace an edit the merge didn't include.
		if now, err := os.ReadFile(path); err != nil {
			return "", err
		} else if !bytes.Equal(now, f.before) {
			return "", fmt.Errorf("%s in %s changed during the merge. Merge again", f.path, e.folder)
		}
		if err := replace(path, f.merged, f.mergedMode); err != nil {
			return "", errors.Join(err, replace(path, f.before, f.beforeMode))
		}
		written = append(written, f)
	}
	if err := stage(e.landed); err != nil {
		return "", err
	}
	return land()
}

func replace(path string, content []byte, mode os.FileMode) error {
	if err := os.WriteFile(path, content, mode); err != nil {
		return err
	}
	return os.Chmod(path, mode)
}
