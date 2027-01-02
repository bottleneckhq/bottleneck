package worktree

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

// Git versions differ in how they report HEAD, and tests only run one of them.
func TestGuard(t *testing.T) {
	zero, parent := strings.Repeat("0", 40), strings.Repeat("1", 40)
	commit, other := strings.Repeat("2", 40), strings.Repeat("3", 40)
	branch := parent + " " + commit + " refs/heads/main"
	for name, c := range map[string]struct {
		lines []string
		pass  bool
	}{
		"HEAD with its old value":       {[]string{parent + " " + commit + " HEAD", branch}, true},
		"HEAD without an old value":     {[]string{zero + " " + commit + " HEAD", branch}, true},
		"no HEAD":                       {[]string{branch}, true},
		"a detached HEAD":               {[]string{zero + " " + commit + " HEAD"}, false},
		"another branch":                {[]string{zero + " " + commit + " HEAD", parent + " " + commit + " refs/heads/other"}, false},
		"a moved branch":                {[]string{zero + " " + commit + " HEAD", other + " " + commit + " refs/heads/main"}, false},
		"a branch without an old value": {[]string{zero + " " + commit + " refs/heads/main"}, false},
		"another old value for HEAD":    {[]string{other + " " + commit + " HEAD", branch}, false},
		"another new value for HEAD":    {[]string{zero + " " + other + " HEAD", branch}, false},
	} {
		cmd := exec.Command("sh", "-c", guard, "guard", "prepared")
		cmd.Stdin = strings.NewReader(strings.Join(c.lines, "\n") + "\n")
		cmd.Env = append(os.Environ(), "BOTTLENECK_LAND_REF=refs/heads/main",
			"BOTTLENECK_LAND_PARENT="+parent, "BOTTLENECK_LAND_COMMIT="+commit)
		if err := cmd.Run(); (err == nil) != c.pass {
			t.Errorf("%s: pass = %v, want %v", name, err == nil, c.pass)
		}
	}
}
