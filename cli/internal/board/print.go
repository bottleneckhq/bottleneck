package board

import (
	"fmt"
	"io"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

// Print lists open tasks as plain text, with what needs the user first.
func Print(w io.Writer, s *store.Store) error {
	tasks, err := s.Tasks(0)
	if err != nil {
		return err
	}
	if len(tasks) == 0 {
		_, err := fmt.Fprintln(w, "Nothing is waiting on you.")
		return err
	}
	m := &model{}
	table := tabwriter.NewWriter(w, 0, 0, 3, ' ', 0)
	columns := arrange(tasks, "")
	for _, c := range []int{2, 3, 1, 0} {
		for _, t := range columns[c].tasks {
			fmt.Fprintf(table, "%s\t%s\t%s\n", columns[c].title, clean(cardTitle(t)), m.detail(t))
		}
	}
	return table.Flush()
}

func (m *model) detail(t store.Task) string {
	var parts []string
	if hint, _ := m.hint(t); hint != "" {
		parts = append(parts, hint)
	}
	if name := taskAgent(t); name != "" {
		parts = append(parts, name)
	}
	if t.Status != store.Draft && t.Status != store.Queued {
		parts = append(parts, age(time.Since(time.UnixMilli(t.UpdatedAt))))
	}
	parts = append(parts, clean(t.Project))
	return strings.Join(parts, ", ")
}
