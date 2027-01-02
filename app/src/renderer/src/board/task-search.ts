import type { Epic, Task } from "#schema";

import { formatTaskReference, parseReference } from "../../../shared/task-references";
import { compareBoardTasks } from "./task-display";

// The CLI ranks the same way, in cli/internal/board/match.go. Change both together.

/** Words too common to make a task a match by themselves. */
const commonWords = new Set(
  "a an and are as at be but by can do does for from has have how i if in is it its me my not of on or our so that the then this to was we what when where which will with you".split(
    " ",
  ),
);
const wordPattern = /[\p{L}\p{N}]+/gu;
const vowel = /[aeiouy]/;
const collapse = (text: string) => text.trim().replace(/\s+/g, " ");

/** The word without a common English ending, so "switch", "switches", and "switching" are equal. */
export function stem(word: string): string {
  let result = word;
  if (/(ies|ied)$/.test(word) && word.length > 4) result = `${word.slice(0, -3)}y`;
  else
    for (const ending of ["ing", "ed", "es", "s", "e"]) {
      const rest = word.slice(0, -ending.length);
      if (!word.endsWith(ending) || rest.length < 3 || !vowel.test(rest)) continue;
      if (ending === "s" && rest.endsWith("s")) continue;
      result = rest;
      break;
    }
  // "running" and "run", or "called" and "call".
  return result.length > 3 && result.at(-1) === result.at(-2) ? result.slice(0, -1) : result;
}

/** Whether one missing, extra, changed, or swapped letter turns one word into the other. */
export function isTypo(a: string, b: string): boolean {
  if (a[0] !== b[0] || Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1)
    return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  const restA = a.slice(start);
  const restB = b.slice(start);
  return (
    restA.slice(1) === restB.slice(1) ||
    restA.slice(1) === restB ||
    restA === restB.slice(1) ||
    (restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2))
  );
}

/** How well a word in a task fits a word in the search: 3 for its start, 2 for its stem, 1 for a typo. */
function fit(wanted: string, word: string): number {
  if (word.startsWith(wanted)) return 3;
  // Endings and typos only change words of a few letters or more.
  if (wanted.length < 3 || word.length < 3) return 0;
  const [wantedStem, wordStem] = [stem(wanted), stem(word)];
  if (wantedStem === wordStem) return 2;
  return isTypo(wanted, word) || isTypo(wantedStem, wordStem) ? 1 : 0;
}

/** The fewest characters from either end of an ID that find it. Branch names end in eight. */
const shortestIdPart = 8;

interface Query {
  phrase: string;
  words: string[];
  /** What to look for in IDs. */
  id: string;
}

function parseQuery(query: string): Query {
  const phrase = collapse(query).toLowerCase();
  // A whole ID or copied link names one thing, so its pieces aren't words to look for.
  const linked = parseReference(phrase)?.id;
  if (linked || parseReference(formatTaskReference(phrase)))
    return { phrase, words: [], id: linked ?? phrase };
  const all = [...new Set(phrase.match(wordPattern))];
  const telling = all.filter((word) => !commonWords.has(word));
  return { phrase, words: telling.length ? telling : all, id: phrase };
}

const matchesId = (id: string, wanted: string) =>
  wanted.length >= shortestIdPart && (id.startsWith(wanted) || id.endsWith(wanted));

/** A word that can make a task a match when the others are missing. */
const isTelling = (word: string) => word.length >= 3 && !commonWords.has(word);

/** Remembers how each word fits, since tasks share most of their words. */
function fitter(wanted: string) {
  const known = new Map<string, number>();
  return (words: Set<string>) => {
    let best = 0;
    for (const word of words) {
      let value = known.get(word);
      if (value === undefined) known.set(word, (value = fit(wanted, word)));
      if (value > best) best = value;
      if (best === 3) break;
    }
    return best;
  };
}

/** Sorts first by kind of match, then by how well each word fits. 0 is no match. */
function score(
  phrase: string,
  words: { telling: boolean; best: ReturnType<typeof fitter> }[],
  titleText: string,
  bodyText: string,
): number {
  const title = collapse(titleText).toLowerCase();
  const body = collapse(bodyText).toLowerCase();
  const titleWords = new Set(title.match(wordPattern));
  const bodyWords = new Set(body.match(wordPattern));
  let total = 0;
  let found = 0;
  let telling = false;
  for (const word of words) {
    const value = Math.max(word.best(titleWords) * 2, word.best(bodyWords));
    if (!value) continue;
    total += value;
    found++;
    telling ||= word.telling;
  }
  let kind = 0;
  if (title.includes(phrase)) kind = 4;
  else if (body.includes(phrase)) kind = 3;
  else if (words.length && found === words.length) kind = 2;
  else if (telling) kind = 1;
  // No search has enough words to reach the next kind.
  return kind && kind * 1_000_000 + total;
}

/**
 * Tasks matching the text in their ID, title, or prompt, best first: the ID, then the exact text,
 * then every word, then some of the words. Recent activity breaks ties, and orders every task when
 * the text is empty.
 */
export function searchTasks(tasks: readonly Task[], text: string): Task[] {
  return rankMatches(tasks, text, (task) => task.body);
}

type SearchResult = ({ kind: "task" } & Task) | ({ kind: "epic" } & Epic);

/**
 * Ranks task titles and prompts alongside epic titles, and finds either by ID. An empty query shows
 * recent tasks.
 */
export function searchBoard(tasks: readonly Task[], epics: readonly Epic[], text: string) {
  const results: SearchResult[] = tasks.map((task) => ({ ...task, kind: "task" }));
  if (text.trim()) for (const epic of epics) results.push({ ...epic, kind: "epic" });
  return rankMatches(results, text, (result) => (result.kind === "task" ? result.body : ""));
}

function rankMatches<T extends Pick<Task, "id" | "createdAt" | "updatedAt" | "title">>(
  items: readonly T[],
  text: string,
  bodyFor: (item: T) => string,
): T[] {
  const query = parseQuery(text);
  if (!query.phrase) return [...items].sort(compareBoardTasks);
  const words = query.words.map((word) => ({ telling: isTelling(word), best: fitter(word) }));
  return (
    items
      .map((item) => ({
        item,
        // An ID match comes before any match in the text.
        score: matchesId(item.id, query.id)
          ? Infinity
          : score(query.phrase, words, item.title, bodyFor(item)),
      }))
      .filter((match) => match.score > 0)
      // Subtracting two infinite scores gives NaN, which also falls through to the tiebreak.
      .sort((a, b) => b.score - a.score || compareBoardTasks(a.item, b.item))
      .map(({ item }) => item)
  );
}

export interface TextPart {
  text: string;
  match: boolean;
}

/** The text split around what the search matched in it. */
export function highlightMatches(text: string, search: string): TextPart[] {
  const { phrase, words } = parseQuery(search);
  const ranges: [start: number, end: number][] = [];
  const lower = text.toLowerCase();
  // Lowercasing a few letters changes their length, which would shift the positions.
  if (phrase && lower.length === text.length)
    for (let at = lower.indexOf(phrase); at >= 0; at = lower.indexOf(phrase, at + phrase.length))
      ranges.push([at, at + phrase.length]);
  if (!ranges.length)
    for (const { 0: word, index } of text.matchAll(wordPattern)) {
      let length = 0;
      for (const wanted of words) {
        if (words.length > 1 && !isTelling(wanted)) continue;
        const value = fit(wanted, word.toLowerCase());
        if (value) length = Math.max(length, value === 3 ? wanted.length : word.length);
      }
      if (length) ranges.push([index, index + length]);
    }
  const parts: TextPart[] = [];
  let end = 0;
  for (const [from, to] of ranges) {
    if (from > end) parts.push({ text: text.slice(end, from), match: false });
    parts.push({ text: text.slice(from, to), match: true });
    end = to;
  }
  if (end < text.length) parts.push({ text: text.slice(end), match: false });
  return parts;
}

/** The part of the prompt that matched, when nothing in the title shows why the task did. */
export function matchExcerpt(
  { title, body }: Pick<Task, "title" | "body">,
  search: string,
): TextPart[] | null {
  if (!search.trim() || highlightMatches(title, search).some((part) => part.match)) return null;
  const parts = highlightMatches(collapse(body), search);
  const first = parts.findIndex((part) => part.match);
  if (first < 0) return null;
  const before = parts[first - 1]?.text ?? "";
  // Start at a word a little before the match, so it isn't cut off at the end of the line.
  const lead = before.length > 40 ? `…${before.slice(-40).replace(/^\S*\s/, "")}` : before;
  const excerpt = lead ? [{ text: lead, match: false }] : [];
  let length = lead.length;
  for (const part of parts.slice(first)) {
    if (length >= 200) break;
    excerpt.push({ ...part, text: part.text.slice(0, 200 - length) });
    length += part.text.length;
  }
  return excerpt;
}
