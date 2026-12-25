import type { Commit } from "./history";

interface Track {
  id: string;
  color: number;
}

interface Path {
  from: number;
  to: number;
  color: number;
}

interface GraphRow {
  lane: number;
  color: number;
  through: Path[];
  parents: Path[];
  incoming: boolean;
}

/** Tracks pending parents from one row to the next in Git's children-before-parents order. */
export function layoutGraph(commits: Commit[], hasMore: boolean) {
  const visibleIds = new Set(commits.map(({ id }) => id));
  const lanes: Array<Track | null> = [];
  let nextColor = 0;
  let width = 1;

  function freeLane(start: number) {
    const free = lanes.indexOf(null, start);
    return free === -1 ? lanes.length : free;
  }

  const rows = commits.map(({ id, parents }): GraphRow => {
    const existing = lanes.findIndex((track) => track?.id === id);
    const lane = existing === -1 ? freeLane(0) : existing;
    const color = lanes[lane]?.color ?? nextColor++;
    const through = lanes.flatMap((track, column) =>
      track && column !== lane ? [{ from: column, to: column, color: track.color }] : [],
    );
    lanes[lane] = null;

    const connections: Path[] = [];
    for (const parent of new Set(parents)) {
      if (!hasMore && !visibleIds.has(parent)) continue;
      let to = lanes.findIndex((track) => track?.id === parent);
      if (to === -1) {
        to = connections.length === 0 ? lane : freeLane(lane + 1);
        lanes[to] = { id: parent, color: connections.length === 0 ? color : nextColor++ };
      }
      connections.push({ from: lane, to, color: lanes[to]!.color });
    }

    width = Math.max(width, lanes.length);
    while (lanes.length && lanes.at(-1) === null) lanes.pop();
    return { lane, color, through, parents: connections, incoming: existing !== -1 };
  });
  return { rows, width };
}
