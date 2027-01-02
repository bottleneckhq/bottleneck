package board

import (
	"cmp"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/bottleneckhq/bottleneck/cli/internal/store"
)

// The desktop app ranks the same way, in app/src/renderer/src/board/task-search.ts.
// Change both together.

// commonWords can't make a task a match by themselves.
var commonWords = func() map[string]bool {
	words := map[string]bool{}
	for _, w := range strings.Fields("a an and are as at be but by can do does for from has have how i if in is it its me my not of on or our so that the then this to was we what when where which will with you") {
		words[w] = true
	}
	return words
}()

func collapse(text string) string { return strings.ToLower(strings.Join(strings.Fields(text), " ")) }

// uniqueWords returns the words in lowercase text, in order.
func uniqueWords(text string) []string {
	var list []string
	seen := map[string]bool{}
	for _, w := range strings.FieldsFunc(text, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) }) {
		if !seen[w] {
			seen[w] = true
			list = append(list, w)
		}
	}
	return list
}

// stem removes a common English ending, so "switch", "switches", and
// "switching" are equal.
func stem(word string) string {
	result := word
	if len(word) > 4 && (strings.HasSuffix(word, "ies") || strings.HasSuffix(word, "ied")) {
		result = word[:len(word)-3] + "y"
	} else {
		for _, ending := range []string{"ing", "ed", "es", "s", "e"} {
			rest, ok := strings.CutSuffix(word, ending)
			if !ok || utf8.RuneCountInString(rest) < 3 || !strings.ContainsAny(rest, "aeiouy") || ending == "s" && strings.HasSuffix(rest, "s") {
				continue
			}
			result = rest
			break
		}
	}
	// "running" and "run", or "called" and "call".
	if r := []rune(result); len(r) > 3 && r[len(r)-1] == r[len(r)-2] {
		result = string(r[:len(r)-1])
	}
	return result
}

// isTypo reports whether one missing, extra, changed, or swapped letter turns
// one word into the other.
func isTypo(first, second string) bool {
	a, b := []rune(first), []rune(second)
	if min(len(a), len(b)) < 5 || a[0] != b[0] || max(len(a), len(b))-min(len(a), len(b)) > 1 {
		return false
	}
	for len(a) > 0 && len(b) > 0 && a[0] == b[0] {
		a, b = a[1:], b[1:]
	}
	if len(a) == 0 || len(b) == 0 {
		return true
	}
	return slices.Equal(a[1:], b[1:]) || slices.Equal(a[1:], b) || slices.Equal(a, b[1:]) ||
		len(a) > 1 && len(b) > 1 && a[0] == b[1] && a[1] == b[0] && slices.Equal(a[2:], b[2:])
}

// wholeID matches a task ID, alone or in a copied link.
var wholeID = regexp.MustCompile(`^(?:bottleneck-(?:task|epic)#)?([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$`)

// shortestIDPart is the fewest characters from either end of an ID that find
// it. Branch names end in eight.
const shortestIDPart = 8

func matchesID(id, wanted string) bool {
	return len(wanted) >= shortestIDPart && (strings.HasPrefix(id, wanted) || strings.HasSuffix(id, wanted))
}

// taskQuery is a search split into words. A task with none of the telling
// words needs to match every word.
type taskQuery struct {
	phrase string
	words  []queryWord
	id     string // What to look for in IDs.
}

type queryWord struct {
	text, stem string
	telling    bool
	fits       map[string]int // Tasks share most of their words.
}

func parseQuery(text string) taskQuery {
	q := taskQuery{phrase: collapse(text)}
	q.id = q.phrase
	// A whole ID or copied link names one task, so its pieces aren't words to look for.
	if found := wholeID.FindStringSubmatch(q.phrase); found != nil {
		q.id = found[1]
		return q
	}
	all := uniqueWords(q.phrase)
	kept := slices.DeleteFunc(slices.Clone(all), func(w string) bool { return commonWords[w] })
	if len(kept) == 0 {
		kept = all
	}
	for _, w := range kept {
		q.words = append(q.words, queryWord{w, stem(w), utf8.RuneCountInString(w) >= 3 && !commonWords[w], map[string]int{}})
	}
	return q
}

// fit is 3 when the word starts with the wanted one, 2 for the same stem, 1 for
// a typo, and 0 for no match.
func (q queryWord) fit(word string) int {
	if strings.HasPrefix(word, q.text) {
		return 3
	}
	// Endings and typos only change words of a few letters or more.
	if utf8.RuneCountInString(q.text) < 3 || utf8.RuneCountInString(word) < 3 {
		return 0
	}
	other := stem(word)
	if q.stem == other {
		return 2
	}
	if isTypo(q.text, word) || isTypo(q.stem, other) {
		return 1
	}
	return 0
}

func (q queryWord) best(words []string) int {
	best := 0
	for _, w := range words {
		value, ok := q.fits[w]
		if !ok {
			value = q.fit(w)
			q.fits[w] = value
		}
		if best = max(best, value); best == 3 {
			break
		}
	}
	return best
}

// score sorts first by kind of match, then by how well each word fits. 0 is no match.
func (q taskQuery) score(t store.Task) int {
	// An ID match comes before any match in the text.
	if matchesID(t.ID, q.id) {
		return math.MaxInt
	}
	title, body := collapse(t.Title), collapse(t.Body)
	titleWords, bodyWords := uniqueWords(title), uniqueWords(body)
	total, found, telling := 0, 0, false
	for _, w := range q.words {
		if value := max(w.best(titleWords)*2, w.best(bodyWords)); value > 0 {
			total += value
			found++
			telling = telling || w.telling
		}
	}
	kind := 0
	switch {
	case strings.Contains(title, q.phrase):
		kind = 4
	case strings.Contains(body, q.phrase):
		kind = 3
	case len(q.words) > 0 && found == len(q.words):
		kind = 2
	case telling:
		kind = 1
	default:
		return 0
	}
	// No search has enough words to reach the next kind.
	return kind*1_000_000 + total
}

// rankTasks returns the tasks matching the text in their ID, title, or prompt,
// best first: the ID, then the exact text, then every word, then some of the words. Ties, and
// every task when the text is empty, keep their order.
func rankTasks(tasks []store.Task, text string) []store.Task {
	q := parseQuery(text)
	if q.phrase == "" {
		return tasks
	}
	type match struct {
		task  store.Task
		score int
	}
	var matches []match
	for _, t := range tasks {
		if score := q.score(t); score > 0 {
			matches = append(matches, match{t, score})
		}
	}
	slices.SortStableFunc(matches, func(a, b match) int { return cmp.Compare(b.score, a.score) })
	list := make([]store.Task, len(matches))
	for i, m := range matches {
		list[i] = m.task
	}
	return list
}
