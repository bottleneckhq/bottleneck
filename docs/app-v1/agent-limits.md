# Agent flow and limits

This describes the current implementation.

## Native modes and UI

Bottleneck uses native provider identifiers and explanations, not one shared
Plan/Manual/Auto/Always policy. The provider/model/effort line below the prompt or reply has a
clickable mode badge. Shift+Tab cycles enabled modes in the focused prompt,
reply, or mode button, including while autocomplete is open, and never moves
focus there. While task detail is open and no dialog is, Shift+Tab cycles that
task's modes wherever focus is. Presses made while modes load, a
change saves, or a running agent cannot switch yet are applied in order once a
switch can start; a status line gives the reason while waiting. After an
unsaved agent change, Shift+Tab cycles that agent's modes and the choice is
saved with the agent, before the task is queued or the reply is sent. Plain Tab,
reverse navigation outside the editors and task detail, composition, and other modifiers keep
their existing behavior. A held key does not cycle repeatedly.

| Provider | Implemented candidates                                                                          | Default |
| -------- | ----------------------------------------------------------------------------------------------- | ------- |
| Claude   | Manual, Accept edits, Plan, Auto, Bypass permissions, Full Access                               | Manual  |
| Codex    | Default, Plan, Approve for me, Full Access                                                      | Default |
| Grok     | Ask, Plan, Auto, Always approve, Full Access, limited to advertised modes when Grok reports any | Ask     |
| Antigravity | Ask, Accept edits, Plan, Full Access | Ask |
| OpenCode | OpenCode · No sandbox | Explicit choice per task |

These are candidate modes, not account-capability claims. Providers may reject
unsupported versions, account policies, or unavailable classifiers. When a Grok
session advertises modes, modes absent from it are disabled with a reason. Grok
1.0.70 and later advertise none; the mode is then set at launch by
`--permission-mode` and matching `session/new` `_meta.yoloMode`/`autoMode`,
with the sandbox still required outside Full Access. Custom execution is
unsupported.

Antigravity runs `agy acp --sandbox` on macOS only. Its mode is set through
`session/set_mode`, must be advertised, and is set again with the model on every
resume. Sandboxed commands cannot write to the project or use the network. Auto
and an always-approve mode are not offered, because Auto creates files outside
the project without asking and skipping permissions turns off the sandbox.

Full Access (`fullAccess`) is Bottleneck's own mode, available for Claude, Codex, Grok and Antigravity.
It runs without a sandbox, a folder boundary, or permission prompts, and keeps
the user's full environment. Questions from the agent still reach the user.
Claude runs as Bypass permissions with its sandbox and Bottleneck's file checks
off; Codex runs with `dangerFullAccess` and approval policy `never`; Grok runs
as always-approve with sandbox profile `off`; Antigravity runs with
`--dangerously-skip-permissions` and no `--sandbox`. Provider or organization policy,
deny rules, and hooks can still block actions, and a Claude or Codex run stops
if the provider does not confirm the mode. In a running Codex, Claude, Grok, or
Antigravity task with a recorded session, the mode menu can enter or leave
Full Access and continue. Bottleneck stops the provider, waits for it to exit,
saves the turn's worktree changes, and starts a new turn in the same session
with the selected policy and launch environment. Existing tool approvals expire
with the old run. Answer an outstanding question before switching. Shift+Tab
cycles within the current sandbox boundary while a task is running.
Grok fixes a session's sandbox when it is created, so it may refuse to resume
across this boundary. Bottleneck shows the provider error and keeps the recorded
session available to resume in its earlier mode.

The task's saved mode is distinct from an acknowledged live mode. Before a
provider acknowledges startup, the badge shows Loading. During a requested
change, the previous effective mode stays visible with a pending target.
Live mode-change failures preserve the confirmed state and show an inline
error. If a continuation fails at startup, the task shows the provider error
and the selected mode stays available to change. Inactive mode
changes never start an agent. Check **Default** beside a visible mode in
**Settings → Models → Modes** to use it for new prompts and drafts that have no
saved mode for that provider. It overrides the last-used mode in New task. OpenCode requires
a mode choice on each task. Choosing a mode in New task saves it on the created
draft for that provider without assigning the draft's agent. A mode
save failure leaves the task as a draft instead of queueing it under another
policy.

Codex changes active modes by interrupting the turn, waiting for completion,
and starting a continuation in the same thread with the new bounded policy.
Claude supports acknowledged changes between non-plan modes; entering/leaving
Plan requires stopping the turn and rebuilding its sandbox. Grok and Antigravity active changes
within the sandbox are disabled because this integration cannot confirm a new
policy for the current turn. The menu explains these restrictions.

Claude reports Auto support per model when Bottleneck connects. When it reports
none for the run's model, Auto is disabled with a reason for that run and for
idle tasks until the next Claude run or app restart.

Claude Plan keeps Claude's native tools, including questions, subagents, MCP
servers, and skills. When Claude calls `ExitPlanMode`, the plan appears in the
activity and the task asks a question: Approve with Manual, Accept edits,
Auto (when supported), Bypass permissions, or Full Access, or Keep planning. Typed text returns to Claude as plan
feedback. Approval saves the chosen mode, adds a "Plan approved" reply (instead of a
`user.answer` record, so the approval appears once), and
tells Claude to end the read-only turn; the reply then resumes the same session
in the chosen mode. Claude cannot enter Plan mode itself; the user switches it.

[`/delegate`](epics.md#splitting-a-plan-into-tasks) can take the place of approving a plan. Bottleneck
declines the plan, tells Claude to end its turn, and sends the request as the next reply in the same
mode. It doesn't add a "Plan approved" reply. During the turn that splits the work, `ExitPlanMode` is
refused, so Claude lists the tasks instead of asking for another approval.

A started task that [moves to another agent](data-architecture.md#switching-model-or-agent)
uses the new agent's default mode, or the one picked in the reply footer before sending. A
saved mode belongs to one provider, so Full Access never carries over. The optional summary
turn resumes the previous session read-only, with every tool call refused on Claude and the
read-only sandbox on Codex. It cannot ask for permission.

## Process and approval lifecycle

1. The dispatcher starts one owned provider process in the device-local
   project directory under existing global/project limits. Codex uses
   app-server stdio, Claude uses stream-JSON with host controls, and Grok uses
   ACP stdio with leader mode disabled. No SDK dependency was added.
   A Claude run ends on the result for Bottleneck's own prompt, matched by the
   uuid Claude echoes, once no background agents or workflows are running and
   no sends are queued; the activity says while it waits. Background shell and
   Monitor tasks end with the run.
2. Main captures the selected mode and requires sandboxing outside Full Access and OpenCode. Provider
   requests are correlated with the exact task, run, session/turn where the
   protocol supplies them, and an opaque host UUIDv7 request ID.
3. A permission request puts the task and run into Needs input while the
   original process remains alive and retains its concurrency slot. The user
   sees Allow once, Deny, a follow-up note field, and the existing Stop action.
   Requests that would leave the boundary or need an unsupported response
   cannot be approved, except a Claude Bash command retried outside the
   sandbox, which asks in every sandboxed mode (see below). The board shows a toast for the request.
4. Resolution is transactional before the callback is released. Duplicate,
   expired, cross-task, and non-allowable approvals reject. A note is saved as
   a normal follow-up message; Claude can also receive a denial note directly.
   Replies while paused do not queue a competing run. Queue/retry requests
   cannot bypass a pending permission decision.
5. Cancellation invalidates requests and signals the process group. The slot
   is held until process close. Startup recovery does not reconstruct callable
   approvals or replay a decision into another process. Existing orphan-PID
   protections remain in force.
   Non-secret questions are the exception to losing a request: Bottleneck saves
   the question when it is asked. Pausing, quitting, or a crash ends the process
   and leaves the task in Needs input with the question. Its answer is sent as a
   reply that resumes the same session in a new run, never as a response to the
   old process.
6. Successful completion enters Pending approval, or Queued when follow-up
   messages are waiting. Failures retain the existing Needs input behavior.

Codex Plan mode returns proposed plans as native `plan` items. The adapter
records the completed plan as an `agent.message` and uses it as the run's final
output, so task detail shows it through the existing activity feed.
Streamed plan drafts do not replace the authoritative completed plan.

`tasks.execution`, `tasks.setPermissionMode`, `tasks.resolveApproval`, and
`tasks.answerQuestion` use the existing validated API. Codex
`item/tool/requestUserInput` and Claude `AskUserQuestion` questions are
answerable; a malformed question stays a skip-only request. MCP elicitations
remain unsupported. A mod must declare each operation it invokes; it gets no
raw provider protocol, filesystem, terminal, or core-settings access.

## What the sandbox enforces

This section describes sandboxed modes only.

| Provider | Enforcement and limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude   | Required native Bash sandbox with startup failure instead of unavailable-sandbox fallback, explicit extra directories, and a host PreToolUse file-target check. The check resolves existing/broken symlink ancestors, denies file writes outside roots, blocks credential-folder file reads, and prevents Claude from entering Plan mode behind the badge. Plan keeps native tools, MCP servers, and skills; its Bash sandbox denies writes to project folders, and file tools may write only Markdown plan files in Claude's `plans` config folder. MCP tools run outside Bottleneck's sandbox and follow Claude's own permission rules. In write modes, a Bash command the sandbox blocked (for example a package install writing to `~/.npm`) may be retried outside it; the host hook pauses for Allow once or Deny in every mode, including Auto and Bypass permissions, and an allowed command runs with full access. Plan never leaves the sandbox. Network hosts ask through Claude's own `SandboxNetworkAccess` prompt. |
| Codex    | Native read-only/workspace-write policy. The adapter requires a bounded policy in the thread acknowledgement. Granular approvals disable sandbox escapes and blanket permission requests, including under the automatic reviewer; native rule/tool review remains enabled. General unsandboxed execution requests cannot be approved. Known bounded per-command overlays are validated before being presented as approvable.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Grok     | Explicit native workspace or read-only profile, also set through the native sandbox environment setting; Windows is rejected. A sandbox startup failure is an error, not permission to retry unsandboxed. Host filesystem/terminal execution capabilities are not advertised.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Antigravity | Native command sandbox on macOS, checked before launch because `agy` fails open. The host refuses approvals for edits outside project folders, credential-folder access, sandbox-bypass commands, and file changes in Plan. Edits `agy` approves itself are not seen by the host. Sandboxed modes refuse `toolPermission: "always-proceed"`. |

Sandboxing is not uniform across providers. Claude's sandbox primarily contains
Bash, so host file-tool checks are additional enforcement. Grok's workspace
profile permits broad reads and network access; its documented child-network
restrictions differ by OS, and in-process web/model traffic is separate.
Native provider hooks, plugins, MCP servers, and their external services still
have their own execution/permission boundaries. This is not a claim that the
entire CLI and every extension run inside a Bottleneck-owned OS container.

Claude blocks known SSH/AWS/Azure/gcloud credential folders in its native read
policy and file-tool gate. Native process environments drop selected unrelated
cloud/GitHub/SSH credential variables. This is not comprehensive secret discovery
or redaction; provider authentication still works through provider mechanisms.
Audit events store permission identities/outcomes rather than raw approval
payloads. Existing agent activity can still contain paths, commands, or secrets.

## Remaining limits and verification

- New folder/domain grants and saved project-wide approval rules are not
  implemented. Adjust project access explicitly; no sandboxed mode turns
  the sandbox off to work around a denial. Full Access runs, OpenCode runs and a Claude
  command you approve individually, are outside it. Grok home caches and extra writable folders still
  need provider-specific verification.
- Rich structured questions and MCP elicitation forms are not supported by
  the initial allow/deny contract. They are declined or shown as requests that
  cannot be approved, with a follow-up note/stop path. No fabricated answer is
  treated as a user selection.
- Native automatic-review denials can return to the model rather than become
  human approval prompts. Bottleneck does not reinterpret them as approvals or
  automatically switch to bypass mode.
- Provider startup/continuation errors remain visible failures. A missing exact
  Grok session-load capability does not silently start a different session.
- Protocol tests use real fixture child processes and a public-API-to-dispatcher
  approval round trip. Claude 2.1.307 completed a real initialization handshake
  without a model prompt. Live model and tool execution
  was not verified with Codex 0.163.0 or Grok 1.0.67.
- Native Windows Claude/Grok execution is not offered. Full platform/version,
  plugin/MCP, and adversarial containment verification remains release work.
  Projects need not be Git repositories; no automatic edit rollback is implied.
- Stream records are bounded; user-visible messages are clipped at 16,000
  characters. Replies in a `/delegate` turn are read up to 200,000 characters, so
  the task list isn't cut off. Budgets and live user steering remain separate work.
- In a [task worktree](worktrees.md), a sandboxed agent may be unable to commit,
  because the Git data is in the main repository. Bottleneck commits each turn.

## OpenCode

OpenCode runs as the local user **without a sandbox**. Choose **OpenCode · No sandbox**
for each task. The choice persists for replies and is never inherited by another task.
OpenCode's own configuration can permit commands, file changes, plugins and network
access without prompting. Bottleneck shows native ACP permission requests and offers
one-time decisions only. Worktrees do not restrict access to other folders.

Discovery runs `opencode models --standalone` from home. Project-only models may
be missing. At launch, Bottleneck checks an explicit model against the session's
options and confirms the exact selection before prompting. CLI default leaves
selection to OpenCode. Replies use ACP resume. Prompt token counts exclude child
sessions. Effort selection, account quota, cost and interactive forms are unavailable.
Local checks used OpenCode 2.6.6 for discovery, selection and resume. Automated
tests use a fixture for model turns, approval handling and cancellation.
