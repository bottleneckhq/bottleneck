# Bottleneck desktop architecture

For installation and current product status, see the [repository README](../../README.md).
For implementation details, see the [data architecture](data-architecture.md).

## Principles

- **Tracking comes first.** Bottleneck keeps each task's status right and shows what needs you. The desktop app is for when you also want to run, check, and merge the work.
- **Use any agent tool.** Sessions started outside Bottleneck can be tracked, but not fully controlled.
- **Local-first, ready to sync.** Domain records and persisted preferences live in local SQLite, with device-local paths kept separate for future sync. Mod source and provider session files stay on disk.
- **Mods use the public API.** Bundled and personal mods use the same SDK and declared capabilities. The desktop shell also owns trusted native operations.
- **A small core.** Anything that isn't part of the core loop is cut, or left for users to build as a mod.

## Desktop app scope

This section describes the intended product scope, including planned features.

- Projects: a repo, plus optional extra directories
- Tasks on a board, with a clear status lifecycle. Workspace shows several tasks and mods side by side in split panes, and offers a Task List pane ordered by most recently updated.
- A dispatcher that runs agents in parallel, with global and per-project limits
- An agent adapter layer: Codex, Claude, Grok, Antigravity, and OpenCode are implemented; custom CLI templates follow
- An optional git worktree for each task
- Session resume, steering, and answering an agent's questions
- A live terminal for each task
- Effort budgets, with turn, cost, and token caps
- Basic cost and usage display
- Pipelines, automations, and filters, in a simplified form
- Theming and the mod system (see below)

## Architecture

### Data model

- One local SQLite store, accessed through built-in `node:sqlite`, for domain records and persisted UI preferences (no `localStorage`). Mod source and provider-owned session files remain on disk; live process handles remain in memory.
- Every syncable domain record has a UUIDv7 id, `createdAt` and `updatedAt` timestamps, a `deletedAt` soft-delete marker, and an origin `deviceId`. Device-local and bookkeeping rows have their own shapes.
- Timestamps are UTC Unix epoch milliseconds, so last-write-wins is a number compare and matches the time inside a UUIDv7.
- Names are camelCase in TypeScript, JSON, and the API, and snake_case for SQLite columns (`createdAt` is stored as `created_at`).
- Migrations are numbered and versioned. No ad-hoc `ALTER` checks.
- The data is normalized:
  - `task` holds the intent: project, title, prompt (`body`), status, tags, and provider/model/effort preferences. Draft nulls inherit task → project → app defaults at first queue entry; assigned null model/effort values leave the choice to the CLI. Project and provider stay fixed after the first run starts; model and effort can change between turns.
  - `run` holds one agent attempt: provider, model preference, session, cost, tokens, timing, and exit reason. `cli-default` records an unspecified model, not a measured model identity.
  - `event` holds the activity timeline.
  - `artifact` holds branches, worktrees, diffs, and attachments.
- The planned sync boundary includes projects, tasks, runs, events, artifacts, and settings, including namespaced mod preferences. Repo, worktree, and CLI paths stay in device-local records. Mod code distribution and provider-session files need separate decisions; storing settings does not sync those files.
- A transactional change log/outbox prepares for future sync; no sync engine is implemented. Field-level last-write-wins is the starting direction, with merge and transport details still open.
- A built-in **General** project holds tasks outside repositories, so `task.projectId` stays required. Any existing folder can be a project; Git is not required.

### App internals

- Task services and the execution store coordinate status changes and transactional events. Board moves use `tasks.update`; moving to Working requests queueing, and the dispatcher starts the run. Pipelines and automations are not implemented yet.
- Task/run status and recovery metadata persist in the database; in-memory maps hold live process handles. Cancellation holds a slot until process close, and crash recovery does not silently resume work.
- The public domain API uses typed, validated IPC with sender checks. Narrow desktop capabilities and mod-frame messages have their own reviewed contracts. Main-process code is split into domain services.
- The renderer currently uses small navigation/data hooks and API polling. Subscription schemas exist, but database change push, router libraries, and query-cache libraries are not implemented.
- Native agent permission policy is a per-task setting. Codex app-server, Claude host controls, and ACP for Grok, Antigravity, and OpenCode handle live approvals. Full Access and OpenCode run without a sandbox. The footer distinguishes selected, pending, and effective modes. See [agent limits](agent-limits.md) for remaining containment and verification limits.
- Electron uses `sandbox: true`, context isolation, sender-validated IPC, external links limited to `http`/`https` without embedded credentials, file links from agent output that reveal code and app launchers instead of opening them, and navigation blocking. Fuses, signing, and notarization remain release work.
- Vitest covers contracts, persistence, services, execution, mods, and selected renderer behavior. Electron end-to-end coverage remains planned.

## Mods

Mods are **frontend-only, personal customization**, closer to VS Code settings plus user CSS than to a mod marketplace. There is no public marketplace.

### Implemented capabilities

- **Pages and navigation:** Bundled and personal mods run in sandboxed frames with the same manifest, SDK, and public domain API. The board, task detail, composer, settings, and the [Browser pane](browser.md) remain in the shell for now.
- **Themes:** the shell passes CSS design tokens and appearance flags into each frame. A mod styles its own page; global user CSS and mod-contributed theme editing are not implemented.
- **Actions through core:** declared task operations can trigger agent work through the dispatcher. Main checks enabled state, declared operations, versions, and inputs. Frames have no network, Node, Electron, parent-document, or direct shell/filesystem/SQL access.
- **Terminal sessions:** a mod that declares terminal access and is enabled can send commands to a local shell and read its output through the SDK. Bottleneck starts the shell in a project's folder, or the folder set in Settings → General, with your account's permissions. The bundled Terminal uses this same interface.
- **Namespaced storage:** SDK storage uses existing SQLite settings under a namespace derived by main. A mod cannot access core/project settings or choose another mod's namespace.

### How mods work

- A personal mod is a folder in `~/.bottleneck/app/mods/` containing a manifest, self-contained browser JavaScript, and optional CSS. `BOTTLENECK_MODS_DIR` overrides the folder. File edits hot-reload.
- **Settings → Mods** installs one pasted JSON package, edits personal code, copies mods for sharing, and enables/disables pages. Settings and app data are excluded from copied packages. Framework code must be compiled before sharing.
- **Delete** permanently removes a personal mod's whole source folder and saved mod data after confirmation. Bundled mods can be disabled; other mods and application projects/tasks stay intact.
- The [mod format and SDK](mods.md) and [mod authoring instructions](../../app/src/renderer/mods/AGENTS.md) describe the current boundary. Bundled mods are independent of the board.
- Disabling or reloading a mod keeps persisted settings but unloads unsent in-memory input. Mod-source sync, version-management UI, and compatibility testing are deferred; existing manifest version checks remain.

Other extension points—board columns, card fields, toolbar buttons, and
filters—remain future work. Pipelines/automations need their own reviewed
entities and operations before mods can invoke them. The goal is a shared
public domain API; desktop-only operations such as folder picking and mod
installation are trusted-shell capabilities.

## API and versioning

Clients can run mixed versions, so the API must never break older clients without warning. The same rules apply to the local mod API, because user pages are clients too.

These compatibility guarantees apply from the first release. Before release, intentional breaking contract changes are allowed after review, with snapshots updated when a change is intended.

- **Additive by default:** add fields and endpoints freely, and never rename or remove anything in place. Clients ignore fields they don't recognize.
- **Explicit versions:** every request sends its client version and API version as headers (`x-bottleneck-client-version` and `x-bottleneck-api-version`), so versioning works the same over IPC, mod frames, and HTTP. A breaking change goes in a new API version that runs alongside the old one for a deprecation window.
- **Update control, planned:** `meta.versions` currently returns the running app's version as both `minSupportedVersion` and `latestVersion`. Remote version policy, update nudges/blocks, and update delivery are not implemented.
- **Contract tests:** current operation shapes are snapshotted as JSON Schema. Released-client compatibility baselines will be kept once releases exist; intentional pre-release changes require review and snapshot updates.
- **Tolerant sync:** schemas define a version and preserve unknown domain fields, including SQL round trips. Sync payload exchange is future work.
- **One source of truth:** the schema and API contract live in `app/src/contract/` as Zod schemas.
