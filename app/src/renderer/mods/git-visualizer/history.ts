import type { ModClient } from "../sdk";

export interface Commit {
  id: string;
  parents: string[];
  author: string;
  date: Date;
  refs: string[];
  subject: string;
}

export const pageSize = 100;
export type HistoryView = "current" | "local" | "all";
const revisions: Record<HistoryView, string> = {
  current: "",
  local: "--branches ",
  all: "--all ",
};
const hash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const fields = "\x1f";
const record = "\x1e";
const end = "\0";

/** Reads the selected refs in topological order using fixed Git arguments for each view. */
export function historyCommand(offset: number, view: HistoryView) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid history offset.");
  const limit = pageSize + 1 + Number(offset > 0);
  return (
    `exec env LC_ALL=C GIT_ALLOW_PROTOCOL= git --no-pager log ${revisions[view]}--topo-order --decorate=full ` +
    "--no-color --no-notes --no-show-signature --encoding=UTF-8 -z " +
    `--max-count=${limit} --skip=${Math.max(0, offset - 1)} ` +
    "--format='tformat:%x1e%H%x1f%P%x1f%at%x1f%D%x1f%an%x1f%s' --\r"
  );
}

function refLabel(ref: string) {
  if (ref.startsWith("HEAD -> ")) return refLabel(ref.slice("HEAD -> ".length));
  return ref.replace(/^(?:tag: )?refs\/(?:heads|remotes|tags)\//, "");
}

export function parseHistory(output: string): Commit[] {
  // The shell may print a greeting, prompt and echoed command before Git's first record.
  const start = output.indexOf(record);
  if (start < 0) return [];
  const records = output.slice(start).split(end);
  if (records.pop() !== "") throw new Error("Git returned an incomplete commit history.");
  return records.map((row) => {
    const [id, parentIds, time, decorations, author, ...subject] = row.slice(1).split(fields);
    const parents = parentIds ? parentIds.split(" ") : [];
    if (
      !row.startsWith(record) ||
      !id ||
      !hash.test(id) ||
      !parents.every((parent) => hash.test(parent)) ||
      !time ||
      decorations === undefined ||
      author === undefined ||
      subject.length === 0
    ) {
      throw new Error("Git returned an unreadable commit history.");
    }
    return {
      id,
      parents,
      date: new Date(Number(time) * 1000),
      refs: [...new Set(decorations.split(", ").filter(Boolean).map(refLabel))],
      author,
      subject: subject.join(fields),
    };
  });
}

export async function readHistory(
  terminal: ModClient["terminal"],
  { projectId, directory }: { projectId: string; directory: string | null },
  offset: number,
  view: HistoryView,
  signal: AbortSignal,
): Promise<Commit[]> {
  const session = await terminal.open({
    projectId,
    ...(directory !== null && { directory }),
    cols: 500,
    rows: 24,
  });
  try {
    signal.throwIfAborted();
    await terminal.write(session, historyCommand(offset, view));
    const deadline = performance.now() + 15_000;
    let output = "";
    while (performance.now() < deadline) {
      signal.throwIfAborted();
      const chunk = await terminal.read(session);
      if (chunk.truncated || output.length + chunk.data.length > 1_000_000)
        throw new Error("Git history exceeded the read limit for this page.");
      output += chunk.data;
      if (chunk.exitCode !== null) {
        if (chunk.exitCode === 0) return parseHistory(output);
        if (output.includes("not a git repository"))
          throw new Error("This project folder is outside a Git repository.");
        if (view === "current" && output.includes("does not have any commits yet")) return [];
        if (chunk.exitCode === 127) throw new Error("Git could not start in the project shell.");
        throw new Error(`Git could not read this project's history (exit ${chunk.exitCode}).`);
      }
      if (!chunk.data) await new Promise((resolve) => setTimeout(resolve, 35));
    }
    throw new Error("Git took too long to return the commit history.");
  } finally {
    // An exited session is already removed by the host after its final read.
    await terminal.close(session).catch(() => {});
  }
}
