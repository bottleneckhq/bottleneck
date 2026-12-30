import type { TokenUsage } from "#schema";

import type { RepositoryAccess } from "../../shared/execution.js";
import type { PromptImage } from "../services/attachments.js";
import type { ExecutionQuestion, ExecutionState, QuestionAnswers } from "#api";

export interface PermissionRequest {
  key: string;
  kind: "tool" | "permission" | "question";
  title: string;
  detail: string;
  canAllow: boolean;
  /** Answerable native questions; omit when the provider's question cannot be answered. */
  questions?: ExecutionQuestion[];
  /** For a plan review: the mode each approving option starts, keyed by its label. */
  planModes?: Record<string, string>;
}
export interface PermissionDecision {
  decision: "allow" | "deny";
  note?: string;
  /** Validated answers for every question; set only when a question was answered. */
  answers?: QuestionAnswers;
}
export interface SessionPermissions {
  ready(mode: string, sandboxEnabled: boolean): void;
  modes(modes: ExecutionState["modes"]): void;
  ask(request: PermissionRequest): Promise<PermissionDecision>;
  expire(key: string): void;
  /** Saves the mode chosen when approving a plan and queues its implementation turn. */
  approvePlan(mode: string): void;
}

export interface SessionRequest {
  cwd: string;
  extraDirectories: string[];
  executable?: string;
  model: string | null;
  effort: string | null;
  sandbox: RepositoryAccess;
  permissionMode?: string;
  permissions?: SessionPermissions;
  prompt: string;
  /** Added to the system prompt. Only Claude and Codex take it at launch. */
  instructions?: string;
  /** False turns off the memory Claude and Codex keep themselves, for a run that has its own. */
  providerMemory?: false;
  /** Images sent with this turn's prompt, delivered through the provider's native image input. */
  images?: PromptImage[];
  /** Continue this exact provider session; never use the CLI's most recent session. */
  resumeSessionId?: string;
  /**
   * Copies `resumeSessionId` into a new session that ends here, instead of continuing it: a Claude
   * message or a Codex turn. See `findForkPoint`.
   */
  forkAt?: string;
  /** Copies `resumeSessionId` as it is now, even in the middle of a turn, instead of continuing it. */
  copySession?: boolean;
  /**
   * Answers a side question while the task's own turn may be running in the same folder. It can
   * read files but not change them, and nobody is there to answer its requests.
   */
  aside?: boolean;
  /** Invoke native compaction on the recorded session instead of starting a prompt turn. */
  compact?: boolean;
  /**
   * This turn's reply lists draft tasks for Bottleneck to create, so it is kept at any reasonable
   * length. `optional` when the user may have asked for something else since.
   */
  proposal?: "required" | "optional";
  /** Refuses every tool, for a turn that only writes text. Only Claude enforces it. */
  noTools?: boolean;
}

export interface CacheObservation {
  model: string | null;
  contextTokens: number;
  reads: number | null;
  writes: number | null;
  lifetimeMs: number | null;
}
export interface SessionEvent {
  cache?: CacheObservation | null;
  kind: string;
  message: string;
  sessionId?: string;
  /** The exact model behind an alias; later turns keep it so they can reuse its prompt cache. */
  model?: string;
  tokens?: TokenUsage;
  costUsd?: number;
  context?: { used: number; limit: number } | null;
}

export interface SessionResult {
  ok: boolean;
  cancelled: boolean;
  message: string;
}

export interface SessionHandle {
  cancel(): void;
  done: Promise<SessionResult>;
  processId?: number;
  /** Applies only after native acknowledgement. Unsupported changes must reject. */
  setMode?(mode: string): Promise<void>;
}

export interface AgentAdapter {
  start(request: SessionRequest, onEvent: (event: SessionEvent) => void): SessionHandle;
}
