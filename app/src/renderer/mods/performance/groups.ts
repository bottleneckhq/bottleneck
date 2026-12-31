import type { operations } from "#api";
import type { z } from "zod";

export type Metrics = z.infer<(typeof operations)["system.metrics"]["output"]>;
export type Process = NonNullable<Metrics["processes"]>[number];
export type SortKey = "cpu" | "memory";

export interface Row {
  key: string;
  name: string;
  /** Null when no process in the row has a reading yet. */
  cpuPercent: number | null;
  memoryBytes: number;
  /** Set on a task's row. */
  taskId: string | null;
  processes: Process[];
}

function compare(sort: SortKey) {
  return (a: Row, b: Row) =>
    (sort === "cpu"
      ? (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1) || b.memoryBytes - a.memoryBytes
      : b.memoryBytes - a.memoryBytes) ||
    a.name.localeCompare(b.name) ||
    a.key.localeCompare(b.key);
}

const matches = (process: Process, query: string) =>
  process.name.toLowerCase().includes(query) || String(process.pid) === query;

/** One row for each process, heaviest first. */
export function processRows(processes: readonly Process[], sort: SortKey, filter = ""): Row[] {
  const query = filter.trim().toLowerCase();
  return processes
    .filter((process) => matches(process, query) || process.app?.toLowerCase().includes(query))
    .map((process) => ({
      key: `pid:${process.pid}`,
      name: process.name,
      cpuPercent: process.cpuPercent,
      memoryBytes: process.memoryBytes,
      taskId: null,
      processes: [process],
    }))
    .sort(compare(sort));
}

/**
 * One row for each task and app, heaviest first. Processes with neither are grouped by name.
 * A filter that matches only some of a row's processes lists those, but totals stay the row's.
 */
export function groupRows(
  processes: readonly Process[],
  titles: ReadonlyMap<string, string>,
  sort: SortKey,
  filter = "",
): Row[] {
  const groups = new Map<string, Row>();
  for (const process of processes) {
    const { taskId, app, name } = process;
    const key = taskId ? `task:${taskId}` : app ? `app:${app}` : `name:${name}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        name: taskId ? (titles.get(taskId) ?? "Task") : (app ?? name),
        cpuPercent: null,
        memoryBytes: 0,
        taskId,
        processes: [],
      };
      groups.set(key, group);
    }
    if (process.cpuPercent !== null)
      group.cpuPercent = (group.cpuPercent ?? 0) + process.cpuPercent;
    group.memoryBytes += process.memoryBytes;
    group.processes.push(process);
  }
  const query = filter.trim().toLowerCase();
  return [...groups.values()]
    .map((group) =>
      group.name.toLowerCase().includes(query)
        ? group
        : { ...group, processes: group.processes.filter((process) => matches(process, query)) },
    )
    .filter((group) => group.processes.length > 0)
    .sort(compare(sort));
}
