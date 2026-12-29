import type { BoardColumn, BoardLayout } from "#schema";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { StatusBadge } from "./StatusBadge";
import { workflowColumns, type WorkflowRoute } from "./board-workflow";
import styles from "./WorkflowMap.module.css";

export const arrivalLabels: Record<BoardColumn["arrival"]["action"], string> = {
  none: "Do nothing",
  run: "Run agent",
  finish: "Mark done",
  stop: "Stop agent",
};

const gap = 74;
const inset = 12;
const nodeHeight = 68;
const rowGap = 52;

interface Wire {
  from: string;
  to: string;
  kind: WorkflowRoute["kind"] | "both";
  labels: string[];
}

function groupWires(routes: readonly WorkflowRoute[]): Wire[] {
  const wires = new Map<string, Wire>();
  for (const { from, to, label: full, short, kind } of routes) {
    if (from === to) continue;
    const label = short ?? full;
    const key = `${from}:${to}`;
    const wire = wires.get(key);
    if (!wire) {
      wires.set(key, { from, to, kind, labels: [label] });
      continue;
    }
    if (wire.kind !== kind) wire.kind = "both";
    if (!wire.labels.includes(label)) wire.labels.push(label);
  }
  return [...wires.values()];
}

interface Point {
  x: number;
  y: number;
}

interface NodePosition extends Point {
  index: number;
  branch: boolean;
}

function wirePath(
  from: NodePosition,
  to: NodePosition,
  halfWidth: number,
  labels: readonly string[],
): { path: string; label?: Point | undefined } {
  const clearance = 5;
  const halfHeight = nodeHeight / 2 + clearance;
  if (!from.branch && !to.branch && to.index === from.index + 1) {
    return {
      path: `M ${from.x + halfWidth + clearance} ${from.y} H ${to.x - halfWidth - clearance}`,
      label: { x: (from.x + to.x) / 2, y: from.y - 8 },
    };
  }
  if (from.branch || to.branch) {
    const branch = from.branch ? from : to;
    const main = from.branch ? to : from;
    const reverse = from.branch;
    let points: Point[];
    let label: Point | undefined;
    if (branch.index === main.index) {
      const x = main.x + (reverse ? -12 : 0);
      points = [
        { x, y: main.y + halfHeight },
        { x, y: branch.y - halfHeight },
      ];
      if (!reverse) label = { x: x + 44, y: (main.y + branch.y) / 2 + 4 };
    } else {
      const direction = Math.sign(main.x - branch.x);
      const x = main.x + (reverse ? -8 : 8);
      const y = branch.y + (reverse ? 4 : -7);
      points = [
        { x, y: main.y + halfHeight },
        { x, y },
        { x: branch.x + direction * (halfWidth + clearance), y },
      ];
      if (reverse && labels[0] === "Reply") label = { x, y: y + 16 };
    }
    if (reverse) points.reverse();
    return {
      path: points.map(({ x, y }, index) => `${index ? "L" : "M"} ${x} ${y}`).join(" "),
      label,
    };
  }

  // Cross-column moves go above the nodes, leaving the ordinary path readable.
  const y = from.y - halfHeight;
  const lane = y - 10 - Math.abs(from.index - to.index) * 8;
  const direction = Math.sign(to.index - from.index);
  const start = from.x + direction * 10;
  const end = to.x - direction * 10;
  return { path: `M ${start} ${y} V ${lane} H ${end} V ${y}` };
}

function diagramLabel(labels: readonly string[]) {
  // The column for everything else that needs input also takes in the rules that lead to it.
  const text = labels.some((label) => label === "Agent needs input" || label === "Needs input")
    ? "Needs input"
    : labels.join(" / ");
  if (text.length <= 10 || text === "Reply / Retry") return [text];
  const space = text.lastIndexOf(" ", 10);
  if (space > 0 && text.length - space <= 11) return [text.slice(0, space), text.slice(space + 1)];
  return [`${text.slice(0, 9)}…`];
}

export function WorkflowMap({
  layout,
  routes,
  selected,
  disabled,
  onSelect,
}: {
  layout: BoardLayout;
  routes: readonly WorkflowRoute[];
  selected: string;
  disabled: boolean;
  onSelect: (id: string) => void;
}) {
  const { main, input } = useMemo(() => workflowColumns(layout, routes), [layout, routes]);
  const wires = useMemo(() => groupWires(routes), [routes]);
  const canvas = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const heading = useId();
  const marker = useId();
  const inputIndex = main.findIndex(({ id }) => id === layout.landing.working);
  const indices = new Map(main.map(({ id }, index) => [id, index]));
  const spans = wires.map(({ from, to }) => {
    const start = indices.get(from);
    const end = indices.get(to);
    return start === undefined || end === undefined || end === start + 1
      ? 0
      : Math.abs(start - end);
  });
  const top = 30 + Math.max(...spans, 0) * 8;
  const minWidth = main.length * 104 + (main.length - 1) * gap + inset * 2;
  const nodeWidth = (Math.max(minWidth, width) - inset * 2 - (main.length - 1) * gap) / main.length;
  const height = top + nodeHeight + (input ? rowGap + nodeHeight : 0) + 18;
  const position = (id: string): NodePosition => {
    const branch = input?.id === id;
    const index = branch ? inputIndex : indices.get(id)!;
    return {
      index,
      branch,
      x: inset + nodeWidth / 2 + index * (nodeWidth + gap),
      y: top + nodeHeight / 2 + (branch ? rowGap + nodeHeight : 0),
    };
  };
  const emphasized = ({ from, to }: Wire) => from === selected || to === selected;

  useLayoutEffect(() => {
    const graph = canvas.current!;
    const measure = () => setWidth(graph.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(graph);
    return () => observer.disconnect();
  }, []);

  function node(column: BoardColumn, index: number, branch = false) {
    return (
      <button
        key={column.id}
        type="button"
        className={styles.node}
        style={{ gridColumn: index + 1, gridRow: branch ? 2 : 1 }}
        title={column.name || "Unnamed"}
        aria-label={`Edit ${column.name || "Unnamed"}`}
        aria-pressed={column.id === selected}
        disabled={disabled}
        onClick={() => onSelect(column.id)}
      >
        <StatusBadge status={column.tone} label={column.name || "Unnamed"} />
        <small>{arrivalLabels[column.arrival.action]}</small>
      </button>
    );
  }

  return (
    <section className={styles.map} aria-labelledby={heading}>
      <header>
        <h3 id={heading}>Workflow map</h3>
        <div className={styles.legend}>
          <span data-kind="automatic">Automatic</span>
          <span data-kind="manual">You act</span>
        </div>
      </header>
      <div className={styles.scroll}>
        <div
          ref={canvas}
          className={styles.canvas}
          style={{
            minWidth,
            height,
            padding: `${top}px ${inset}px 0`,
            columnGap: gap,
            rowGap,
            gridTemplateColumns: `repeat(${main.length}, minmax(0, 1fr))`,
            gridAutoRows: nodeHeight,
          }}
        >
          <svg className={styles.wires} aria-hidden="true">
            <defs>
              <marker
                id={marker}
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="8"
                markerHeight="8"
                markerUnits="userSpaceOnUse"
                orient="auto"
              >
                <path d="M 1 1 L 7 4 L 1 7" fill="none" stroke="context-stroke" />
              </marker>
            </defs>
            {[...wires]
              .sort((a, b) => Number(emphasized(a)) - Number(emphasized(b)))
              .map((wire) => {
                const { from, to, kind, labels } = wire;
                const { path, label } = wirePath(
                  position(from),
                  position(to),
                  nodeWidth / 2,
                  labels,
                );
                const text = diagramLabel(labels);
                return (
                  <g key={`${from}:${to}`} data-kind={kind} data-active={emphasized(wire)}>
                    <path d={path} markerEnd={`url(#${marker})`} />
                    {label && (
                      <text x={label.x} y={label.y - (text.length - 1) * 11}>
                        {text.map((line, index) => (
                          <tspan key={index} x={label.x} dy={index ? 11 : 0}>
                            {line}
                          </tspan>
                        ))}
                      </text>
                    )}
                  </g>
                );
              })}
          </svg>
          {main.map((column, index) => node(column, index))}
          {input && node(input, inputIndex, true)}
        </div>
      </div>
    </section>
  );
}
