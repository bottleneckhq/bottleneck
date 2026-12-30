// Package board is the interactive terminal board.
package board

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
	"github.com/bottleneckhq/bottleneck/cli/internal/track"
	"github.com/bottleneckhq/bottleneck/cli/internal/worktree"
)

const finishedShown = 20

type column struct {
	title string
	tasks []store.Task
}

type model struct {
	store *store.Store
	tmux  *agent.Tmux
	home  string // The project for the folder the board was opened in.

	columns  []column
	projects []store.Project
	open     map[string]bool
	opened   map[string]time.Time
	filter   string // A project ID, or "" for every project.
	counts   map[string]activity
	picker   *projectPicker
	search   *taskSearch

	col           int
	selected      string // A task ID, so the selection follows its card.
	preview       string
	message       string
	failed        bool
	question      *question
	merge         *mergeForm
	merging       map[string]bool
	width, height int
	ticks         int
	form          *form
	agents        agentChoices
	standard      *form // What a new task would run with, shown in the title bar.
	usage         map[string]accountUsage
	tokens        tokenUsage
	startKey      string // The key that last started a task from the composer.

	settings    *settingsModal
	themes      themeLibrary
	themeStyles boardStyles
}

type (
	tick     struct{}
	returned struct{ err error }
	cleaned  struct {
		title   string
		removed int
		err     error
	}
)

// Run shows the board until the user quits.
func Run(s *store.Store, folder string) error {
	tmux, err := agent.NewTmux()
	if err != nil {
		return err
	}
	home, err := track.ProjectFor(s, folder)
	if err != nil {
		return err
	}
	m := &model{store: s, tmux: tmux, home: home.ID, merging: map[string]bool{}, width: 80, height: 24}
	if tmux == nil {
		m.message = "tmux isn't installed, so agents stop when you leave them. Install it to keep them running."
	}
	if err := m.load(); err != nil {
		return err
	}
	m.selectFirst()
	library, themeErr := readThemes(&s.Conn)
	m.setThemes(library)
	m.check(themeErr)
	defer m.closeSettings()
	_, err = tea.NewProgram(m, tea.WithAltScreen(), tea.WithMouseCellMotion()).Run()
	return err
}

func next() tea.Cmd {
	return tea.Tick(time.Second, func(time.Time) tea.Msg { return tick{} })
}

func (m *model) Init() tea.Cmd { return tea.Batch(next(), m.checkAgent()) }

func (m *model) load() error {
	if m.ticks%5 == 0 {
		if err := track.Reconcile(m.store); err != nil {
			return err
		}
	}
	if m.tmux != nil {
		m.opened = m.tmux.Open()
		m.open = map[string]bool{}
		for id := range m.opened {
			m.open[id] = true
		}
	}
	tasks, err := m.store.Tasks(finishedShown)
	if err != nil {
		return err
	}
	blocked := false
	for _, t := range tasks {
		if t.Status == store.Draft && t.Run.ID == "" && m.open[t.ID] && time.Since(m.opened[t.ID]) > agent.StartTime {
			if err := track.Blocked(m.store, t.ID); err != nil {
				return err
			}
			blocked = true
		}
	}
	if blocked {
		if tasks, err = m.store.Tasks(finishedShown); err != nil {
			return err
		}
	}
	if m.projects, err = m.store.Projects(); err != nil {
		return err
	}
	if err := m.loadStandard(); err != nil {
		return err
	}
	m.columns = arrange(tasks, m.filter)
	m.counts = countActivity(tasks)
	if m.search != nil {
		if err := m.loadSearch(); err != nil {
			return err
		}
	}
	return m.loadPreview()
}

var (
	columnNames = [...]string{"To do", "Working", "Needs you", "Review", "Done"}
	columnOf    = map[string]int{store.Draft: 0, store.Queued: 0, store.Working: 1, store.NeedsYou: 2, store.Review: 3, store.Done: 4}
)

// arrange splits tasks into columns, keeping the store's order: most recently
// updated first, as in the desktop app.
func arrange(tasks []store.Task, project string) []column {
	columns := make([]column, len(columnNames))
	for i, name := range columnNames {
		columns[i].title = strings.ToUpper(name)
	}
	for _, t := range tasks {
		if project == "" || t.ProjectID == project {
			c := &columns[columnOf[t.Status]]
			c.tasks = append(c.tasks, t)
		}
	}
	return columns
}

func (m *model) loadPreview() error {
	m.preview = ""
	t := m.current()
	if t == nil {
		return nil
	}
	if m.blocked(*t) {
		m.preview = "The agent can't start until you answer it, for example to trust this folder or sign in. Press enter to open it."
		return nil
	}
	text, err := m.store.LastMessage(t.ID)
	if text == "" {
		text = t.Body
	}
	m.preview = text
	return err
}

// blocked reports whether a task's agent is waiting at a screen before its first prompt.
func (m *model) blocked(t store.Task) bool {
	return t.Status == store.NeedsYou && t.Run.ID == "" && m.open[t.ID]
}

// current returns the selected task, moving to its column if the card moved.
func (m *model) current() *store.Task {
	for c := range m.columns {
		for i := range m.columns[c].tasks {
			if m.columns[c].tasks[i].ID == m.selected {
				m.col = c
				return &m.columns[c].tasks[i]
			}
		}
	}
	return nil
}

func (m *model) row() int {
	for i, t := range m.columns[m.col].tasks {
		if t.ID == m.selected {
			return i
		}
	}
	return 0
}

func (m *model) selectRow(row int) {
	tasks := m.columns[m.col].tasks
	m.selected = ""
	if len(tasks) > 0 {
		m.selected = tasks[min(max(row, 0), len(tasks)-1)].ID
	}
	m.check(m.loadPreview())
}

// selectFirst starts on what needs the user.
func (m *model) selectFirst() {
	for _, c := range []int{2, 3, 1, 0, 4} {
		if len(m.columns[c].tasks) > 0 {
			m.col = c
			m.selectRow(0)
			return
		}
	}
	m.col = 0
	m.selectRow(0)
}

func (m *model) say(format string, args ...any) {
	m.message, m.failed = fmt.Sprintf(format, args...), false
}

func (m *model) check(err error) bool {
	if err != nil {
		m.message, m.failed = err.Error(), true
	}
	return err == nil
}

func (m *model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := decodeKey(msg).(type) {
	case submitKey:
		if q := m.question; q != nil && q.title != "" {
			return m, nil
		}
		if m.form != nil {
			m.rememberStartKey(string(msg))
			return m, m.submit(true)
		}
		return m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	case modelsLoaded:
		m.agents.loaded(msg)
	case usageLoaded:
		m.afterUsage(msg)
		return m, nil
	case tokensLoaded:
		m.afterTokens(msg)
		return m, nil
	case tea.WindowSizeMsg:
		m.width, m.height = msg.Width, msg.Height
		if m.form != nil {
			m.form.resize(m.width, m.height)
		}
		if m.merge != nil {
			m.merge.resize(m.width)
		}
		if m.settings != nil && m.settings.page == describeThemePage {
			m.resizeInput(&m.settings.input)
		}
		if m.picker != nil {
			m.resizeInput(&m.picker.input)
		}
		if m.search != nil {
			m.resizeInput(&m.search.input)
		}
	case themeResult:
		m.afterTheme(msg)
		return m, nil
	case tick:
		m.ticks++
		m.check(m.load())
		if m.form != nil {
			m.keepForm(false)
		}
		return m, tea.Batch(next(), m.checkAgent())
	case returned:
		m.ticks = 0
		if m.check(m.load()) && msg.err != nil {
			var exit *exec.ExitError
			if !errors.As(msg.err, &exit) {
				m.check(msg.err)
			}
		}
		return m, tea.EnableMouseCellMotion
	case merged:
		return m, m.afterMerge(msg)
	case resolving:
		return m, m.afterResolving(msg)
	case cleaned:
		switch {
		case msg.err != nil:
			m.check(fmt.Errorf("“%s” is done, but its worktree wasn't deleted: %w", msg.title, msg.err))
		case msg.removed > 0:
			m.say("Marked “%s” done and deleted its worktree.", msg.title)
		}
	case tea.MouseMsg:
		if m.search != nil {
			return m, m.searchMouse(msg)
		}
		if m.question != nil || m.merge != nil || m.settings != nil || m.picker != nil {
			return m, nil
		}
		if m.form == nil && msg.Action == tea.MouseActionPress {
			return m, m.click(msg)
		}
	case tea.KeyMsg:
		if msg.String() == "ctrl+c" {
			if m.form != nil {
				m.keepForm(true)
				return m, m.closeForm(tea.Quit)
			}
			return m, tea.Quit
		}
		if m.settings != nil {
			return m, m.settingsKey(msg)
		}
		if m.picker != nil {
			return m, m.pickerKey(msg)
		}
		if m.search != nil {
			return m, m.searchKey(msg)
		}
		if m.form != nil {
			return m, m.formKey(msg)
		}
		if m.merge != nil {
			return m, m.mergeKey(msg)
		}
		return m, m.key(msg.String())
	default:
		if f := m.settings; f != nil && f.page == describeThemePage && f.request == nil {
			var cmd tea.Cmd
			f.input, cmd = f.input.Update(msg)
			return m, cmd
		}
		if m.picker != nil {
			return m, m.updatePicker(msg)
		}
		if m.search != nil {
			return m, m.updateSearch(msg)
		}
		if m.form != nil {
			return m, m.form.update(msg)
		}
		if m.merge != nil {
			var cmd tea.Cmd
			m.merge.input, cmd = m.merge.input.Update(msg)
			return m, cmd
		}
	}
	return m, nil
}

func (m *model) key(key string) tea.Cmd {
	if q := m.question; q != nil {
		for _, a := range q.answers {
			if a.key == key {
				m.question = nil
				return a.do()
			}
		}
		if q.title == "" || key == "esc" {
			m.question = nil
		}
		return nil
	}
	switch key {
	case "?":
		m.settings = &settingsModal{}
		return nil
	case "q":
		if len(m.merging) > 0 {
			m.say("Still merging. Quit when it's finished.")
			return nil
		}
		return tea.Quit
	case "left", "h":
		m.col = max(m.col-1, 0)
		m.selectRow(0)
	case "right", "l":
		m.col = min(m.col+1, len(m.columns)-1)
		m.selectRow(0)
	case "up", "k":
		m.selectRow(m.row() - 1)
	case "down", "j":
		m.selectRow(m.row() + 1)
	case "ctrl+u":
		m.selectRow(m.row() - m.rows())
	case "ctrl+d":
		m.selectRow(m.row() + m.rows())
	case "n", "i":
		return m.openForm(nil)
	case "p":
		return m.openPicker()
	case "ctrl+k":
		return m.openSearch()
	}
	t := m.current()
	if t == nil {
		return nil
	}
	if m.merging[t.ID] && strings.Contains(" enter s a d m delete backspace ", " "+key+" ") {
		m.say("Still merging “%s”.", t.Title)
		return nil
	}
	switch key {
	case "m":
		return m.askMerge(t)
	case "enter":
		return m.enter(t)
	case "s":
		m.startTask(t)
	case "a":
		m.changeAgent(t)
	case "d":
		return m.finishTask(t, false)
	case "delete", "backspace":
		id := t.ID
		m.question = &question{
			title:   "Archive task? " + clean(t.Title),
			text:    "This removes the task from the board and keeps its history and files.",
			answers: []answer{{"enter", "archive", func() tea.Cmd { m.archiveTask(id); return nil }}},
		}
	}
	return nil
}

// enter edits a task that hasn't started, and otherwise opens its agent.
func (m *model) enter(t *store.Task) tea.Cmd {
	if m.editable(t) {
		return m.openForm(t)
	}
	return m.openTask(t)
}

// prepare works out how to open a task's agent, or why it can't be opened here.
func (m *model) prepare(t *store.Task) (folder string, args []string, err error) {
	if t.Status == store.Queued {
		return "", nil, errors.New("the desktop app is about to start this task. Open it once it's working")
	}
	if t.Run.Active() && t.Run.SessionID == "" {
		return "", nil, errors.New("the agent is still starting. Try again in a moment")
	}
	if t.Forked && t.Run.SessionID == "" {
		return "", nil, errors.New("start this fork in the desktop app, which gives it the conversation it came from")
	}
	provider := t.Provider
	if t.Run.Provider != "" {
		if provider != "" && provider != t.Run.Provider {
			return "", nil, fmt.Errorf("this task is moving from %s to %s. Continue it in the desktop app, which hands over its context",
				agent.Name(t.Run.Provider), agent.Name(provider))
		}
		provider = t.Run.Provider
	}
	if provider == "" {
		provider = agent.Providers[0]
	}
	if provider != "claude" && provider != "codex" {
		return "", nil, fmt.Errorf("the board can't open %s yet. Use the desktop app for this task", agent.Name(provider))
	}
	if folder, err = m.store.Folder(t); err != nil {
		return "", nil, err
	}
	if info, statErr := os.Stat(folder); statErr != nil || !info.IsDir() {
		return "", nil, fmt.Errorf("the project folder is missing: %s", folder)
	}
	mode, err := m.store.Mode(t, provider)
	if err != nil {
		return "", nil, err
	}
	args, err = agent.Command(t, provider, mode)
	return folder, args, err
}

// behind reports whether the desktop app has continued a task since its agent
// was opened here, so the open agent is missing those turns.
func (m *model) behind(t *store.Task) bool {
	// tmux only knows the second it opened.
	return m.open[t.ID] && t.Run.ID != "" && !t.Run.External && t.Run.UpdatedAt >= m.opened[t.ID].Add(time.Second).UnixMilli()
}

func (m *model) openTask(t *store.Task) tea.Cmd {
	done := func(err error) tea.Msg { return returned{err} }
	behind := m.behind(t)
	if m.open[t.ID] && !behind {
		return tea.ExecProcess(m.tmux.Attach(t.ID), done)
	}
	// Codex lets one process write to a session. Say who has it, instead of
	// opening an agent that fails on the first reply.
	if !behind && t.Run.Provider == "codex" && t.Run.SessionID != "" {
		if holder := agent.CodexHolder(t.Run.SessionID); holder != "" {
			m.check(fmt.Errorf("this session is open in %s. Close it there, then press enter again", holder))
			return nil
		}
	}
	folder, args, err := m.prepare(t)
	if !m.check(err) {
		return nil
	}
	if behind {
		m.tmux.Close(t.ID)
	}
	m.message = ""
	if m.tmux == nil {
		return tea.ExecProcess(agent.Direct(t.ID, folder, args), done)
	}
	if !m.check(m.tmux.Start(t, folder, args, m.width, m.height)) {
		return nil
	}
	return tea.ExecProcess(m.tmux.Attach(t.ID), done)
}

func (m *model) startTask(t *store.Task) {
	if m.queueDesktopDraft(t) {
		return
	}
	if m.tmux == nil {
		how := "Press enter to open the agent instead"
		if m.editable(t) {
			how = "Press enter, then ctrl+r, to start it here"
		}
		m.check(errors.New("starting in the background needs tmux. " + how))
		return
	}
	if m.open[t.ID] {
		m.say("The agent is already open. Press enter to go to it.")
		return
	}
	if t.Run.Active() {
		m.say("The agent is already working. Press enter to open it.")
		return
	}
	folder, args, err := m.prepare(t)
	if m.check(err) && m.check(m.tmux.Start(t, folder, args, m.width, m.height)) {
		m.say("Started “%s” in the background.", t.Title)
		m.check(m.load())
	}
}

// Some modes depend on the desktop app's sandbox and permission handler, and only
// it can copy the conversation a fork starts from.
func (m *model) queueDesktopDraft(t *store.Task) bool {
	needsMode := t.PermissionMode != "" && len(agent.ModeOptions(t.Provider, t.PermissionMode)) == 0
	if !m.editable(t) || !needsMode && !t.Forked {
		return false
	}
	if m.check(m.store.Tx(func(c *store.Conn) error {
		current, err := c.Task(t.ID)
		if err != nil {
			return err
		}
		if current == nil || *current != *t {
			return errors.New("the task changed while preparing to start it. Try again")
		}
		if err := c.HasLocalProject(current); err != nil {
			return err
		}
		return c.Queue(current)
	})) {
		m.say("Queued “%s” to start in the Bottleneck desktop app.", t.Title)
		m.check(m.load())
	}
	return true
}

func (m *model) changeAgent(t *store.Task) {
	if t.Run.ID != "" || t.Status == store.Queued || m.open[t.ID] {
		m.check(errors.New("change a started task's agent in the desktop app or with bottleneck edit --provider"))
		return
	}
	to := agent.Providers[0]
	for i, p := range agent.Providers {
		if p == t.Provider {
			to = agent.Providers[(i+1)%len(agent.Providers)]
		}
	}
	id := t.ID
	if m.check(m.store.Tx(func(c *store.Conn) error {
		task, err := c.Task(id)
		if err != nil || task == nil || task.Run.ID != "" {
			return err
		}
		return c.Assign(task, to)
	})) {
		m.check(m.load())
	}
}

// withTask reads a task again before acting on it.
func (m *model) withTask(id string, do func(*store.Task) tea.Cmd) tea.Cmd {
	t, err := m.store.Task(id)
	if !m.check(err) || t == nil {
		return nil
	}
	return do(t)
}

// finishTask marks a task done and closes its idle agent, which frees its
// memory. Opening the card again resumes the session. Its worktrees and branches
// are deleted, after asking if that would lose work.
func (m *model) finishTask(t *store.Task, confirmed bool) tea.Cmd {
	id, title := t.ID, t.Title
	worktrees, err := m.store.Worktrees(id)
	if !m.check(err) {
		return nil
	}
	busy := t.Run.Active() || t.Status == store.Queued
	if t.Status != store.Done && !busy && !confirmed && worktree.Unmerged(worktrees) {
		m.message = ""
		m.question = &question{
			text: "This task has unmerged changes. Merge them first, or finish without merging, which deletes its worktree and branch and loses the changes?",
			answers: []answer{
				{"m", "merge", func() tea.Cmd { return m.withTask(id, m.askMerge) }},
				{"y", "delete and finish", func() tea.Cmd {
					return m.withTask(id, func(t *store.Task) tea.Cmd { return m.finishTask(t, true) })
				}},
			},
		}
		return nil
	}
	err = m.store.Tx(func(c *store.Conn) error {
		task, err := c.Task(id)
		if err != nil || task == nil {
			return err
		}
		if busy = task.Run.Active() || task.Status == store.Queued; busy {
			return nil
		}
		return c.Finish(task)
	})
	switch {
	case !m.check(err):
	case busy:
		m.check(errors.New("the agent is in the middle of a turn. Answer or stop it before marking the task done"))
	default:
		if m.open[id] {
			m.tmux.Close(id)
		}
		m.refreshSelection()
		m.say("Marked “%s” done.", title)
		if len(worktrees) > 0 {
			return func() tea.Msg {
				removed, err := worktree.Clean(m.store, id)
				return cleaned{title: title, removed: removed, err: err}
			}
		}
	}
	return nil
}

func (m *model) archiveTask(id string) {
	open := m.tmux != nil && !m.tmux.Open()[id].IsZero()
	var task *store.Task
	err := m.store.Tx(func(c *store.Conn) error {
		var err error
		task, err = c.Task(id)
		if err != nil || task == nil {
			return err
		}
		if !open && task.Run.SessionID != "" && track.SessionAlive(c, task.Run.Provider, task.Run.SessionID) {
			return errors.New("this session is open in another terminal. Close it there before archiving the task")
		}
		return c.ArchiveTask(task)
	})
	if !m.check(err) || task == nil {
		return
	}
	m.say("Archived “%s”.", task.Title)
	if open {
		err = m.tmux.Close(id)
	}
	m.refreshSelection()
	if err != nil && !m.tmux.Open()[id].IsZero() {
		m.check(fmt.Errorf("archived “%s”, but its agent couldn't be closed: %w", task.Title, err))
	}
}

// refreshSelection keeps the board at the same row after a card is moved or removed.
func (m *model) refreshSelection() {
	col, row := m.col, m.row()
	if !m.check(m.load()) {
		return
	}
	if m.col = col; len(m.columns[col].tasks) > 0 {
		m.selectRow(row)
	} else {
		m.selectFirst()
	}
}
