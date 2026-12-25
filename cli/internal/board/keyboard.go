package board

import (
	"os"
	"reflect"
	"regexp"
	"slices"
	"strconv"

	tea "github.com/charmbracelet/bubbletea"
)

// Terminals normally send the same byte for enter, ctrl+enter, and cmd+enter.
// The kitty keyboard protocol, which most current terminals support, tells them
// apart. It's only on while the composer is open, and terminals without it
// ignore these sequences.
const (
	distinctKeys = "\x1b[>1u"
	usualKeys    = "\x1b[<u"
)

// submitKey is the name of a key that starts a task and that some terminals
// can't send.
type submitKey string

const (
	ctrlEnter submitKey = "ctrl+enter"
	cmdEnter  submitKey = "cmd+enter"
	anyStart            = "ctrl+r" // Works in every terminal.
)

// startKeyName is separate for each terminal, because they send different keys.
func startKeyName() string { return "cli.startKey." + os.Getenv("TERM_PROGRAM") }

// loadStartKey finds which key to show in the composer. Terminals can say they
// support a key and still not send it, so only one that has worked is shown.
func (m *model) loadStartKey() {
	key, err := m.store.Meta(startKeyName())
	m.check(err)
	if m.startKey = anyStart; slices.Contains([]submitKey{ctrlEnter, cmdEnter}, submitKey(key)) {
		m.startKey = key
	}
}

func (m *model) rememberStartKey(key string) {
	if key != m.startKey && m.check(m.store.SetMeta(startKeyName(), key)) {
		m.startKey = key
	}
}

func toTerminal(sequence string) tea.Cmd {
	return func() tea.Msg {
		os.Stdout.WriteString(sequence)
		return nil
	}
}

var (
	distinctKey = regexp.MustCompile(`^\x1b\[(\d+)(?::\d*)*(?:;(\d+)(?::\d+)?)?([uABCDFH])$`)
	arrows      = map[string]tea.KeyType{"A": tea.KeyUp, "B": tea.KeyDown, "C": tea.KeyRight, "D": tea.KeyLeft, "F": tea.KeyEnd, "H": tea.KeyHome}
)

// decodeKey turns the protocol's sequences into the usual key messages. Bubble
// Tea v1 doesn't know them and passes them on in an unexported []byte type.
func decodeKey(msg tea.Msg) tea.Msg {
	v := reflect.ValueOf(msg)
	if v.Kind() != reflect.Slice || v.Type().Elem().Kind() != reflect.Uint8 {
		return msg
	}
	match := distinctKey.FindStringSubmatch(string(v.Bytes()))
	if match == nil {
		return msg
	}
	code, _ := strconv.Atoi(match[1])
	held, _ := strconv.Atoi(match[2])
	held = max(held-1, 0) // Bits: 1 shift, 2 alt, 4 ctrl, 8 cmd. Caps and num lock are above.
	shift, alt, ctrl, cmd := held&1 != 0, held&2 != 0, held&4 != 0, held&8 != 0
	if match[3] != "u" {
		return tea.KeyMsg{Type: arrows[match[3]], Alt: alt}
	}
	const keypadEnter = 57414
	switch {
	case (code == '\r' || code == keypadEnter) && cmd:
		return cmdEnter
	case (code == '\r' || code == keypadEnter) && ctrl:
		return ctrlEnter
	case code == '\r' || code == keypadEnter:
		return tea.KeyMsg{Type: tea.KeyEnter, Alt: alt}
	case code == '\t' && shift:
		return tea.KeyMsg{Type: tea.KeyShiftTab}
	case code == 's' && cmd:
		return tea.KeyMsg{Type: tea.KeyCtrlS}
	case cmd || code > 127:
		return msg // Not a shortcut here. cmd+c mustn't quit like ctrl+c.
	case code == '\t' || code == 27 || code == 127:
		return tea.KeyMsg{Type: tea.KeyType(code), Alt: alt || ctrl && code == 127}
	case ctrl && code >= '@':
		return tea.KeyMsg{Type: tea.KeyType(code & 0x1f), Alt: alt}
	case code >= ' ' && !ctrl:
		return tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{rune(code)}, Alt: alt}
	}
	return msg
}
