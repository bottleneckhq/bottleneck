import { GeneralIcon, ModIcon, TaskIcon, TaskListIcon } from "../board/icons";
import type { PaneContent } from "./layout";
import styles from "./Workspace.module.css";

/** The icon beside a content choice. `icon` is the SVG from a mod's manifest. */
export function PaneIcon({ kind, icon }: { kind: PaneContent["kind"]; icon?: string | undefined }) {
  if (kind === "browser") return <GeneralIcon />;
  if (kind === "task-list") return <TaskListIcon />;
  if (kind === "task") return <TaskIcon />;
  if (!icon) return <ModIcon />;
  // A mask never runs the SVG's scripts or loads its links, and takes the text color.
  return (
    <i
      className={styles.modIcon}
      style={{ maskImage: `url("data:image/svg+xml,${encodeURIComponent(icon)}")` }}
      aria-hidden="true"
    />
  );
}
