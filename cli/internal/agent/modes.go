package agent

// Mode is a permission mode a new task can start in. IDs match the desktop app's.
type Mode struct{ ID, Label string }

// TaskProviders lists the agents the desktop app can run.
var TaskProviders = []string{"codex", "claude", "grok", "antigravity", "opencode"}

// TaskModes lists the native mode IDs accepted by the desktop dispatcher, in
// default order. An installed agent can further restrict availability.
func TaskModes(provider string) []string {
	switch provider {
	case "codex":
		return []string{"default", "plan", "auto_review", "fullAccess"}
	case "claude":
		return []string{"manual", "acceptEdits", "plan", "auto", "bypassPermissions", "fullAccess"}
	case "grok":
		return []string{"default", "plan", "auto", "bypassPermissions", "fullAccess"}
	case "antigravity":
		return []string{"default", "accept-edits", "plan", "fullAccess"}
	case "opencode":
		return []string{"openCodeNative"}
	}
	return nil
}

// Modes lists the choices besides the agent's own default. The app's Full
// Access and Bypass permissions aren't: its sandbox doesn't cover agents opened here.
func Modes(provider string) []Mode {
	switch provider {
	case "claude":
		return []Mode{{"acceptEdits", "Accept edits"}, {"plan", "Plan mode"}, {"auto", "Auto"}}
	case "codex":
		return []Mode{{"auto_review", "Approve for me"}} // Its plan mode has no launch option.
	}
	return nil
}

// ModeOptions returns nil for modes that can't be used here, which leaves the
// agent on its own default.
func ModeOptions(provider, mode string) []string {
	switch provider + " " + mode {
	case "claude manual", "claude acceptEdits", "claude plan", "claude auto":
		return []string{"--permission-mode", mode}
	case "codex auto_review":
		return []string{"--approve-for-me"}
	}
	return nil
}

// DescribeMode calls out modes that permit unrestricted execution.
func DescribeMode(mode string) string {
	if mode == "fullAccess" {
		return mode + " (Full Access, no sandbox or prompts)"
	}
	if mode == "openCodeNative" {
		return mode + " (no sandbox)"
	}
	return mode
}
