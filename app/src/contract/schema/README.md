# Domain schema (`#schema`)

Zod schemas and inferred types for Bottleneck's data. The app, future cloud sync, and `#api` use these contracts. This module does not talk to SQLite.

This module lives in `app/src/contract/schema` and is imported as `#schema` by app code. It is TypeScript source consumed by electron-vite or Vitest, with no separate package build step.

See [current data architecture](../../../../docs/app-v1/data-architecture.md)
for the SQLite mapping, setting keys, task assignment, and conversation
markers. Schemas describe the intended sync boundary; network sync is not
implemented.

## Syncable records

Every syncable record has:

| Field                    | Meaning                                             |
| ------------------------ | --------------------------------------------------- |
| `id`                     | UUIDv7 from `uuidv7()`                              |
| `createdAt`, `updatedAt` | UTC Unix epoch milliseconds                         |
| `deletedAt`              | The same timestamp, or `null` while the row is live |
| `deviceId`               | UUIDv7 of the device that originated the row        |

Field names are camelCase. That is the JSON and TypeScript shape.

Timestamps are epoch milliseconds so last-write-wins is a number compare, and so they match the time embedded in a UUIDv7.

A task's `updatedAt` tracks its conversation: writing or editing a draft's prompt, replying, answering a request, and the agent starting, asking, or finishing. Any other change, such as moving its card, only adds 1 ms to it, and its timeline event holds the real time.

`SCHEMA_VERSION` is stamped on sync payloads. Readers accept older and newer versions and keep fields they do not know. Syncable objects are loose for that reason: parsing keeps unknown keys.

After release, do not rename or remove a field in place. Add fields, then bump `SCHEMA_VERSION`. Before release, reviewed breaking edits are allowed.

Task status is `draft`, `queued`, `working`, `needs_input`, `pending_approval`, or `done`. `needs_input` can carry a reason: `question`, `permission`, `auth`, or `budget`. The reason is null when a person moves the task there by hand. A run status is `pending`, `running`, `needs_input`, or `exited`. `exited` carries an exit reason. Event `kind` is an open dotted string so new timeline entries are not a break.

Board columns are separate from status. `boardLayoutSchema` describes the columns and
their rules, saved as an app setting. A task's optional `placement` is
`{ columnId, status }`. It counts only while the task still has that status; otherwise the
card is in the layout's `landing` column for its status. The standard columns have fixed
IDs in `BOARD_COLUMN_IDS`.

Task `projectId` is required; tasks outside a repository use the General project.
An epic is a separate record with a title, notes, and an optional Git `branch` for its tasks.
Its tasks name it in `epicId`.
A task's optional `dependsOn` lists the tasks to finish before it. Empty means it needs none, and
absent means its order isn't known.
Draft null provider/model/effort preferences inherit settings at first queue
entry. Once assigned, null model/effort means the CLI chooses. The first
started run fixes provider and model for future attempts. Runs use
`cli-default` when no explicit model was selected; they do not infer a model
name from the CLI default. Budget fields exist in the schema but caps are not
yet enforced. Replies are `user.message` events, with continuation metadata in
`run.started` event data, not new task or conversation fields.

## Sync boundary

Projects, tasks, runs, events, artifacts, and settings sync.

This is the planned record boundary. Mod preferences use settings; mod
manifests and JavaScript/CSS remain files, with distribution/sync undecided.
Provider session IDs can be recorded on runs, but provider-owned session files
are not copied. No pipeline or mod-source entity exists in this contract.

These schemas do not sync. A syncable record is rejected if it carries one of their path fields (`repoPath`, `extraDirectoryPaths`, `worktreePath`, `sourcePath`, `executablePath`):

- `ProjectDeviceLocal` — repo path and extra directories on this device
- `ArtifactDeviceLocal` — absolute worktree path for a `worktree` artifact, and the extra directory it was made from
- `CliExecutableDeviceLocal` — CLI path (or custom command) on this device

Device-local rows are keyed by the entity id plus `deviceId`. They have no tombstone.
