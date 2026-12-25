package board

import (
	"encoding/json"
	"strings"
)

// draftKey keeps the composer's unsent task on this computer.
const draftKey = "cli.composer"

// draft is what the composer brings back. A project the user didn't pick is left
// out, so it keeps following the board.
type draft struct {
	Text    string `json:"text,omitempty"`
	Project string `json:"project,omitempty"`
}

func (m *model) restoreDraft(f *form) {
	raw, err := m.store.Meta(draftKey)
	if !m.check(err) {
		return
	}
	var d draft
	// One that can't be read is the same as none.
	if json.Unmarshal([]byte(raw), &d) != nil {
		return
	}
	f.saved = raw
	f.input.SetValue(d.Text)
	for i, p := range f.projects {
		if p.ID == d.Project {
			f.project = i
		}
	}
	f.pickedProject = d.Project != "" && d.Text == ""
}

// saveDraft stores the composer if it changed. It runs while the composer is
// open too, because closing the terminal ends the board without warning.
func (m *model) saveDraft() {
	f := m.form
	var d draft
	d.Text = f.input.Value()
	if strings.TrimSpace(d.Text) == "" {
		d.Text = ""
	}
	// A prompt stays with the project it was written for.
	if d.Text != "" || f.pickedProject {
		d.Project = f.projects[f.project].ID
	}
	var raw string
	if d != (draft{}) {
		encoded, err := json.Marshal(d)
		if !m.check(err) {
			return
		}
		raw = string(encoded)
	}
	if raw == f.saved {
		return
	}
	var err error
	if raw == "" {
		err = m.store.DeleteMeta(draftKey)
	} else {
		err = m.store.SetMeta(draftKey, raw)
	}
	if m.check(err) {
		f.saved = raw
	}
}
