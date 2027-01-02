export {
  API_COMPATIBILITY,
  API_VERSION,
  API_VERSION_HEADER,
  CLIENT_VERSION_HEADER,
} from "./version.js";

export {
  MAX_ATTACHMENTS,
  MAX_PREREQUISITES,
  operations,
  switchContextSchema,
} from "./operations.js";
export { citationSchema, MAX_CITATIONS } from "./citations.js";
export type { Citation } from "./citations.js";
export { diffCommentSchema, MAX_COMMENTS } from "./comments.js";
export type { DiffComment, DiffLine } from "./comments.js";
export type { OperationName, Operations, SwitchContext } from "./operations.js";
export type { ExecutionQuestion, ExecutionState, QuestionAnswers } from "./execution.js";
export type {
  DiffComparison,
  ProjectDiff,
  ProjectDiffFile,
  ProjectDiffOptions,
  TaskBranchConflicts,
  TaskBranches,
  TaskChanges,
  TaskDiff,
  TaskDiffFile,
  TaskDiffOptions,
  WorkspaceState,
} from "./workspace.js";

export { eventsNotificationSchema, eventsSubscriptionSchema } from "./subscription.js";
export type { EventsNotification, EventsSubscription } from "./subscription.js";

export { createClient } from "./client.js";
export type {
  ApiRequest,
  ApiRequestHeaders,
  CreateClientOptions,
  BottleneckClient,
  Transport,
} from "./client.js";
