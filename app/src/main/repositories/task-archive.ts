/** The archive event distinguishes an archived task from a legacy deletion. */
export function taskArchived(taskIdColumn: string): string {
  return `EXISTS (SELECT 1 FROM events archive WHERE archive.task_id = ${taskIdColumn}
    AND archive.kind = 'task.archived' AND archive.deleted_at IS NULL)`;
}
