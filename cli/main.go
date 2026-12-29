// Bottleneck tracks the work your coding agents do and shows what needs you.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/bottleneckhq/bottleneck/cli/internal/agent"
	"github.com/bottleneckhq/bottleneck/cli/internal/board"
	"github.com/bottleneckhq/bottleneck/cli/internal/store"
	"github.com/bottleneckhq/bottleneck/cli/internal/track"
)

// version is set when a release is built.
var version = "dev"

func usage() string {
	var modes []string
	for _, provider := range agent.TaskProviders {
		modes = append(modes, "  "+provider+": "+strings.Join(agent.TaskModes(provider), ", "))
	}
	return `Bottleneck shows what your coding agents need from you.

  bottleneck                      Open the board
  bottleneck status               List your open tasks
  bottleneck tasks [id]           Describe your open tasks, or one task, for an agent to read
  bottleneck epics [id]           List epics, or show one epic's notes and all its tasks
  bottleneck add [prompt]         Add a task to To do. It also reads the prompt from stdin
  bottleneck models <provider>    List model IDs and effort choices from an installed provider
  bottleneck edit <id> [flags]    Edit a task's title, prompt, project, epic, or agent settings
  bottleneck start <id>           Queue a draft to run in the desktop app
  bottleneck reply <id> [text]     Send a follow-up through the desktop app (or read it from stdin)
  bottleneck merge <id>           Merge the task's work. Use --message to set the commit subject
  bottleneck done <id>            Mark a task done. --discard permanently deletes unmerged work
  bottleneck archive <id>         Remove a task from the board and keep its history and files
  bottleneck install [agent]      Track Claude Code and Codex sessions from any terminal
  bottleneck uninstall [agent]    Stop tracking them. Your tasks are kept
  bottleneck version              Show the version

tasks, epics, add and edit take --project <name>. add uses the current folder's project without it.
add and edit take --epic <title or id>. add then uses the epic's project unless you pass --project.
edit --epic "" takes a task out of its epic.
add and edit take --title, --provider, --model, --effort and --permission-mode.
edit takes --prompt <text> to replace the original prompt.
Task arguments accept a UUID or a Bottleneck reference (bottleneck-task#<uuid>).
tasks <id> --history shows every message in the task instead of the latest.
epics accepts an epic's UUID or reference (bottleneck-epic#<uuid>).
Use bottleneck models <provider> or the desktop agent picker for model and effort choices.
Permission modes use the desktop app's IDs:
` + strings.Join(modes, "\n") + `
Choose the least-permissive mode that lets the task finish without repeated prompts.
fullAccess runs without a sandbox or prompts and must be selected explicitly.
OpenCode requires an explicit openCodeNative choice to start without a sandbox.

agent is claude or codex. Leave it out for both. bn is short for bottleneck.
`
}

func main() {
	args := os.Args[1:]
	if len(args) == 0 {
		args = []string{"board"}
	}
	var err error
	switch args[0] {
	case "board":
		err = openBoard()
	case "status":
		err = status()
	case "tasks":
		err = tasks(args[1:])
	case "epics":
		err = epics(args[1:], os.Stdout)
	case "add":
		err = add(args[1:], os.Stdin, os.Stdout)
	case "models":
		err = listModels(args[1:], os.Stdout)
	case "edit", "start", "reply", "merge", "done", "archive":
		err = taskCommand(args[0], args[1:], os.Stdin, os.Stdout)
	case "install", "uninstall":
		err = install(args[0] == "install", args[1:])
	case "hook":
		// Agents show or act on a hook's output and exit code, so stay silent.
		hook(args[1:])
	case "version", "--version", "-v":
		fmt.Println("bottleneck", version)
	case "help", "--help", "-h":
		fmt.Print(usage())
	default:
		fmt.Fprintf(os.Stderr, "Unknown command: %s\n\n%s", args[0], usage())
		os.Exit(2)
	}
	if errors.Is(err, flag.ErrHelp) {
		fmt.Print(usage())
		return
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "Bottleneck:", err)
		os.Exit(1)
	}
}

func openBoard() error {
	s, err := store.Open()
	if err != nil {
		return err
	}
	defer s.Close()
	folder, err := os.Getwd()
	if err != nil {
		return err
	}
	return board.Run(s, folder)
}

func hook(args []string) {
	// The desktop app sets this for agents it runs, because it tracks them itself.
	if len(args) != 1 || !slices.Contains(agent.Providers, args[0]) || os.Getenv("BOTTLENECK_HOOKS") == "off" {
		return
	}
	// Never hold up an agent, even if something here gets stuck.
	time.AfterFunc(2500*time.Millisecond, func() { os.Exit(0) })
	if err := handle(args[0]); err != nil {
		track.LogError(fmt.Errorf("%s %s: %w", time.Now().Format(time.RFC3339), args[0], err))
	}
}

func handle(provider string) error {
	input, err := io.ReadAll(io.LimitReader(os.Stdin, 32<<20))
	if err != nil {
		return err
	}
	event := track.Event{Provider: provider, Task: os.Getenv(agent.TaskVar)}
	if err := json.Unmarshal(input, &event); err != nil {
		return err
	}
	// Finding the agent's process is slow, and only these events need it. The
	// others change nothing unless this session already has a card.
	if slices.Contains([]string{"SessionStart", "UserPromptSubmit", "SessionEnd"}, event.Name) {
		skip := false
		// Tests set this, because they can run inside an agent themselves.
		if event.PID, skip = track.Owner(provider); skip && os.Getenv("BOTTLENECK_ALLOW_NESTED") == "" {
			return nil
		}
	}
	s, err := store.Open()
	if err != nil {
		return err
	}
	defer s.Close()
	return track.Handle(s, event)
}

func status() error {
	s, err := store.Open()
	if err != nil {
		return err
	}
	defer s.Close()
	if err := track.Reconcile(s); err != nil {
		return err
	}
	return board.Print(os.Stdout, s)
}

func tasks(args []string) error {
	var project string
	var history bool
	flags := commandFlags("tasks")
	flags.StringVar(&project, "project", "", "")
	flags.BoolVar(&history, "history", false, "")
	ids, err := parseFlags(flags, args)
	if err != nil {
		return err
	}
	if len(ids) > 1 || len(ids) == 1 && project != "" {
		return errors.New("use one task ID, or --project <name>")
	}
	if history && len(ids) == 0 {
		return errors.New("use --history with one task ID")
	}
	s, err := store.Open()
	if err != nil {
		return err
	}
	defer s.Close()
	// An agent's sandbox can block writing, but the board is still worth reading.
	if err := track.Reconcile(s); err != nil && !store.WriteBlocked(err) {
		return err
	}
	if len(ids) == 1 {
		id, err := recordID("task", ids[0])
		if err != nil {
			return err
		}
		if history {
			return board.History(os.Stdout, s, id)
		}
		return board.Show(os.Stdout, s, id)
	}
	if project != "" {
		p, err := s.ProjectNamed(project)
		if err != nil {
			return err
		}
		project = p.ID
	}
	return board.Brief(os.Stdout, s, project)
}

// epics lists epics, or describes one and every task in it. Epics are edited in the desktop app.
func epics(args []string, output io.Writer) error {
	var project string
	ids, err := parse("epics", args, map[string]*string{"project": &project})
	if err != nil {
		return err
	}
	if len(ids) > 1 || len(ids) == 1 && (ids[0] == "" || project != "") {
		return errors.New("use one epic ID, or --project <name>")
	}
	var id string
	if len(ids) == 1 {
		if id, err = recordID("epic", ids[0]); err != nil {
			return err
		}
	}
	s, err := store.Open()
	if err != nil {
		return err
	}
	defer s.Close()
	if err := track.Reconcile(s); err != nil && !store.WriteBlocked(err) {
		return err
	}
	if id != "" {
		return board.ShowEpic(output, s, id)
	}
	if project != "" {
		p, err := s.ProjectNamed(project)
		if err != nil {
			return err
		}
		project = p.ID
	}
	return board.Epics(output, s, project)
}

// findEpic reads an --epic value: a title, an ID, or a reference.
func findEpic(c *store.Conn, value, project string) (*store.Epic, error) {
	name, err := recordID("epic", value)
	if err != nil {
		return nil, err
	}
	return c.EpicNamed(name, project)
}

// add files a task without starting it.
func add(args []string, input *os.File, output io.Writer) error {
	var name, title string
	var epicName *string
	var options taskOptions
	flags := commandFlags("add")
	flags.StringVar(&name, "project", "", "")
	flags.StringVar(&title, "title", "", "")
	stringOption(flags, "epic", &epicName)
	options.flags(flags)
	words, err := parseFlags(flags, args)
	if err != nil {
		return err
	}
	if err := options.validateAdd(); err != nil {
		return err
	}
	if epicName != nil && *epicName == "" {
		return errors.New("--epic needs a value. See bottleneck epics for choices")
	}
	prompt := strings.Join(words, " ")
	if info, err := input.Stat(); len(words) == 0 && err == nil && info.Mode()&os.ModeCharDevice == 0 {
		body, err := io.ReadAll(io.LimitReader(input, 32<<20))
		if err != nil {
			return err
		}
		prompt = string(body)
	}
	prompt, title = strings.TrimSpace(prompt), strings.Join(strings.Fields(title), " ")
	if prompt == "" && title == "" {
		return errors.New("write what you want done, as in: bottleneck add \"Fix the login page\"")
	}
	body := prompt
	if title == "" {
		title, body = track.Split(prompt)
	}
	task, epic, err := file(name, title, body, epicName, options)
	if store.WriteBlocked(err) {
		return fmt.Errorf("nothing was added, because your tasks can't be changed from here. An agent in a sandbox has to run this outside it (%w)", err)
	}
	if err != nil {
		return err
	}
	fmt.Fprintf(output, "Added “%s” to To do in %s. It won't run until you start it.\nid %s\n", task.Title, task.Project, task.ID)
	if epic != nil {
		fmt.Fprintf(output, "epic “%s”\n", epic.Title)
	}
	printTaskOptions(output, *task, &task.PermissionMode)
	return nil
}

func file(name, title, body string, epicName *string, options taskOptions) (*store.Task, *store.Epic, error) {
	s, err := store.Open()
	if err != nil {
		return nil, nil, err
	}
	defer s.Close()
	var task *store.Task
	var epic *store.Epic
	if epicName != nil {
		var project store.Project
		if name != "" {
			if project, err = s.ProjectNamed(name); err != nil {
				return nil, nil, err
			}
		}
		if epic, err = findEpic(&s.Conn, *epicName, project.ID); err != nil {
			return nil, nil, err
		}
		name = epic.ProjectID
	}
	create := func(c *store.Conn, settings store.Task) (err error) {
		mode := options.mode
		if mode == nil {
			provider, safeMode, err := safeTaskDefault(c, settings)
			if err != nil {
				return err
			}
			if safeMode != "" {
				settings.Provider, mode = provider, &safeMode
			}
		}
		task, err = c.CreateTask(settings.ProjectID, title, body, settings.Provider, settings.Model, settings.Effort)
		if err == nil && mode != nil {
			err = c.SetMode(task, task.Provider, *mode)
		}
		if err == nil && epic != nil {
			err = c.SetEpic(task, epic.ID)
		}
		return err
	}
	if name == "" {
		folder, err := os.Getwd()
		if err != nil {
			return nil, nil, err
		}
		err = track.WithProjectFor(s, folder, func(c *store.Conn, p store.Project) error {
			settings := store.Task{ProjectID: p.ID}
			if err := options.apply(c, &settings, p.Path); err != nil {
				return err
			}
			return create(c, settings)
		})
		return task, epic, err
	}
	project, err := s.ProjectNamed(name)
	if err != nil {
		return nil, nil, err
	}
	settings := store.Task{ProjectID: project.ID}
	if err := options.apply(&s.Conn, &settings, project.Path); err != nil {
		return nil, nil, err
	}
	err = s.Tx(func(c *store.Conn) error {
		if _, err := c.ProjectNamed(project.ID); err != nil {
			return err
		}
		return create(c, settings)
	})
	return task, epic, err
}

// parse reads flags anywhere among the words, so one after the prompt isn't taken for text.
func parse(command string, args []string, values map[string]*string) (words []string, err error) {
	flags := commandFlags(command)
	for name, value := range values {
		flags.StringVar(value, name, "", "")
	}
	return parseFlags(flags, args)
}

func commandFlags(command string) *flag.FlagSet {
	flags := flag.NewFlagSet(command, flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	return flags
}

func parseFlags(flags *flag.FlagSet, args []string) (words []string, err error) {
	for len(args) > 0 {
		if args[0] == "--" {
			return append(words, args[1:]...), nil
		}
		if args[0] == "-" || !strings.HasPrefix(args[0], "-") {
			words, args = append(words, args[0]), args[1:]
			continue
		}
		// Parse one flag at a time so a following -- still ends flag parsing.
		name, _, hasValue := strings.Cut(strings.TrimLeft(args[0], "-"), "=")
		n := 1
		if f := flags.Lookup(name); f != nil && !hasValue {
			if b, ok := f.Value.(interface{ IsBoolFlag() bool }); !ok || !b.IsBoolFlag() {
				n = min(len(args), 2)
			}
		}
		if err := flags.Parse(args[:n]); err != nil {
			return nil, err
		}
		args = args[n:]
	}
	return words, nil
}

func install(add bool, providers []string) error {
	if len(providers) == 0 {
		providers = agent.Providers
	}
	for _, p := range providers {
		if !slices.Contains(agent.Providers, p) {
			return fmt.Errorf("%q isn't supported. Use claude or codex", p)
		}
	}
	for _, p := range providers {
		path, err := agent.SettingsPath(p)
		if err != nil {
			return err
		}
		backup, err := agent.SetInstalled(p, add)
		if err != nil {
			return err
		}
		if add {
			fmt.Printf("Tracking %s sessions. Hooks added to %s\n", agent.Name(p), path)
		} else {
			fmt.Printf("Stopped tracking %s sessions. Hooks removed from %s\n", agent.Name(p), path)
		}
		if backup != "" {
			fmt.Println("  Your previous settings are saved in", backup)
		}
		if add && p == "codex" {
			fmt.Println("  Codex will ask you to trust these hooks the next time it starts.")
		}
	}
	if add {
		fmt.Println("Sessions that are already open need a restart.")
	}
	return nil
}
