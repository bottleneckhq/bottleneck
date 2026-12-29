import type { BoardColumn, BoardLayout } from "#schema";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { StatusBadge } from "./StatusBadge";
import type { WorkflowRoute } from "./board-workflow";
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
const laneSpacing = 8;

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

function wirePath(
  from: number,
  to: number,
  nodeWidth: number,
  top: number,
): { path: string; label: Point } {
  const clearance = 5;
  const center = (index: number) => inset + nodeWidth / 2 + index * (nodeWidth + gap);
  const start = center(from);
  const end = center(to);
  const middle = (start + end) / 2;
  if (to === from + 1) {
    const y = top + nodeHeight / 2;
    const edge = nodeWidth / 2 + clearance;
    return {
      path: `M ${start + edge} ${y} H ${end - edge}`,
      label: { x: middle, y: y - 8 },
    };
  }

  // Use opposite sides of the row for forward moves and returns.
  const forward = to > from;
  const y = forward ? top - clearance : top + nodeHeight + clearance;
  const span = 10 + Math.abs(from - to) * laneSpacing;
  const lane = forward ? y - span : y + span;
  const offset = forward ? 10 : -10;
  return {
    path: `M ${start + offset} ${y} V ${lane} H ${end - offset} V ${y}`,
    label: { x: middle, y: forward ? lane - 4 : lane + 24 },
  };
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
  const { columns } = layout;
  const wires = useMemo(() => groupWires(routes), [routes]);
  const canvas = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const heading = useId();
  const marker = useId();
  const indices = new Map(columns.map(({ id }, index) => [id, index]));
  const spans = wires.map(({ from, to }) => indices.get(to)! - indices.get(from)!);
  const forward = Math.max(...spans, 0);
  const backward = -Math.min(...spans, 0);
  const top = forward > 1 ? 44 + forward * laneSpacing : 18;
  const spacing = (columns.length - 1) * gap + inset * 2;
  const minWidth = columns.length * 104 + spacing;
  const nodeWidth = (Math.max(minWidth, width) - spacing) / columns.length;
  const height = top + nodeHeight + (backward > 0 ? 44 + backward * laneSpacing : 18);
  const emphasized = ({ from, to }: Wire) => from === selected || to === selected;

  useLayoutEffect(() => {
    const graph = canvas.current!;
    const measure = () => setWidth(graph.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(graph);
    return () => observer.disconnect();
  }, []);

  function node(column: BoardColumn) {
    return (
      <button
        key={column.id}
        type="button"
        className={styles.node}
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
            gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`,
            gridTemplateRows: `${nodeHeight}px`,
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
                const start = indices.get(from)!;
                const end = indices.get(to)!;
                const active = emphasized(wire);
                const { path, label } = wirePath(start, end, nodeWidth, top);
                const text = diagramLabel(labels);
                return (
                  <g key={`${from}:${to}`} data-kind={kind} data-active={active}>
                    <path d={path} markerEnd={`url(#${marker})`} />
                    {(active || end === start + 1) && (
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
          {columns.map(node)}
        </div>
      </div>
    </section>
  );
}
