import { useEffect, useState, type ComponentProps } from "react";

import { folderName } from "../board/workspace-display";
import { ModHost } from "./ModHost";

export function CodeDiffHost({
  projectId,
  paneData,
  ...props
}: ComponentProps<typeof ModHost> & { projectId?: string | undefined }) {
  const [folder, setFolder] = useState<{ projectId: string; name: string }>();
  // A comparison opened by another mod already has its own pane data.
  const taskProjectId = props.active && paneData === undefined ? projectId : undefined;
  useEffect(() => {
    if (!taskProjectId) return;
    let current = true;
    void window.bottleneck.projectPaths(taskProjectId).then(
      (paths) => {
        if (current)
          setFolder({ projectId: taskProjectId, name: paths ? folderName(paths.repoPath) : "" });
      },
      () => {
        if (current) setFolder(undefined);
      },
    );
    return () => {
      current = false;
    };
  }, [taskProjectId]);

  const name = folder?.projectId === projectId ? folder?.name : undefined;
  const data =
    paneData ?? (name ? JSON.stringify({ kind: "task", projectFolder: name }) : undefined);
  return <ModHost {...props} paneData={data} />;
}
