package track

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

func git(dir string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	// Never take Git's index lock while an agent may be using it.
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=0")
	out, err := cmd.Output()
	return string(out), err
}

// location is a folder and, inside Git, the main checkout it belongs to.
type location struct {
	dir, repo string
}

func locate(dir string) *location {
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		dir = real
	}
	l := &location{dir: dir}
	out, err := git(dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir")
	if err != nil {
		return l
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	l.repo = lines[0]
	// A linked worktree belongs to the project of its main checkout.
	if len(lines) == 2 && filepath.Base(lines[1]) == ".git" {
		l.repo = filepath.Dir(lines[1])
	}
	if real, err := filepath.EvalSymlinks(l.repo); err == nil {
		l.repo = real
	}
	return l
}

func inside(dir, parent string) bool {
	rel, err := filepath.Rel(parent, dir)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, "../")
}

// match finds the project for this folder: the closest one that contains it,
// else the one for its repository. General only matches exactly nothing else.
func (l *location) match(projects []store.Project) *store.Project {
	var best *store.Project
	for i, p := range projects {
		if p.Path == "" || p.ID == store.GeneralID {
			continue
		}
		if (inside(l.dir, p.Path) || p.Path == l.repo) && (best == nil || len(p.Path) > len(best.Path)) {
			// A repository nested in another project's folder is its own project.
			if l.repo != "" && !inside(p.Path, l.repo) {
				continue
			}
			best = &projects[i]
		}
	}
	return best
}

func (l *location) project(c *store.Conn) (store.Project, error) {
	projects, err := c.Projects()
	if err != nil {
		return store.Project{}, err
	}
	if p := l.match(projects); p != nil {
		return *p, nil
	}
	if l.repo == "" {
		return c.General()
	}
	return c.CreateProject(filepath.Base(l.repo), l.repo)
}

// ProjectFor returns the project for a folder, creating one for a new Git repository.
func ProjectFor(s *store.Store, dir string) (store.Project, error) {
	var p store.Project
	err := WithProjectFor(s, dir, func(_ *store.Conn, project store.Project) error {
		p = project
		return nil
	})
	return p, err
}

// WithProjectFor lets a caller use or create the local project in its own write.
func WithProjectFor(s *store.Store, dir string, work func(*store.Conn, store.Project) error) error {
	l := locate(dir)
	return s.Tx(func(c *store.Conn) error {
		project, err := l.project(c)
		if err != nil {
			return err
		}
		return work(c, project)
	})
}

// snapshot identifies the state of a repository's files, so two of them show
// whether anything changed in between. It is empty outside Git.
func snapshot(dir string) string {
	root, err := git(dir, "rev-parse", "--show-toplevel")
	if err != nil {
		return ""
	}
	root = strings.TrimSpace(root)
	head, _ := git(root, "rev-parse", "HEAD")
	status, err := git(root, "status", "--porcelain", "-z", "-uall", "--no-renames")
	if err != nil {
		return ""
	}
	sum := sha256.New()
	fmt.Fprint(sum, head, status)
	for i, entry := range strings.Split(status, "\x00") {
		if len(entry) < 4 || i >= 5000 {
			continue
		}
		// An already changed file can change again without its status moving.
		if info, err := os.Lstat(filepath.Join(root, entry[3:])); err == nil {
			fmt.Fprint(sum, info.Size(), info.ModTime().UnixNano())
		}
	}
	return hex.EncodeToString(sum.Sum(nil))
}
