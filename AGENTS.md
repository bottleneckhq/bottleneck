# AGENTS.md

Instructions for AI coding agents (Cursor, Claude Code, Codex, and others) working in this repo. Read [README.md](README.md) and the [architecture overview](docs/app-v1/overview.md) before you start.

## Current architecture and documentation

- Read [the data architecture](docs/app-v1/data-architecture.md) before changing persistence, task assignment, replies, or sync boundaries.
- Read [the mod implementation](docs/app-v1/mods.md) before changing mods. Bundled mods are not board components. Keep their UI, styles, and state self-contained and use the public SDK. The board, task detail, composer, settings, and the [Browser pane](docs/app-v1/browser.md) currently remain in the shell.
- To create or edit a personal mod for a user, follow [the mod authoring guide](docs/app-v1/mod-authoring.md). Personal mods live outside this repo and need no repo changes. When you change the mod format, SDK, operations, sandbox, or theme variables, update that guide in the same change.
- Domain records and persisted preferences use SQLite; mod source and provider session files remain on disk. Namespaced mod settings do not imply mod source synchronization. The outbox is groundwork for future sync, not an implemented sync service.
- Code documents current behavior; it does not by itself establish owner approval for a conflicting design.
- When an approved change affects architecture or behavior, update the relevant docs in the same change. Do not leave a new decision only in a PR or chat.

## Ask before you decide

The repo owner makes architecture and dependency decisions. Stop and ask before you:

- Add, remove, or replace a dependency, runtime or dev, including swapping one library for another.
- Pick a framework, language, runtime, database, protocol, or code generator.
- Change the package manager, or the build, lint, format, test, or CI tooling.
- Change a public contract: the data schema, API operations, IPC contract, or mod API.

When you ask, give two or three options with their tradeoffs and say which one you recommend.

If you can't ask, for example because you're running as a background or cloud agent, don't make the choice yourself. Leave that part out, or build it with tools the repo already uses. Then list each open decision at the top of the PR description.

Implementation details that are small, easy to undo, and inside an agreed design don't need sign-off.

## Running the app to test a change

- Give each test copy its own data folder, such as `BOTTLENECK_USER_DATA="$(mktemp -d)" pnpm dev`. Otherwise it uses the owner's data, or exits because their app is already running.
- Copies you launch open behind the owner's windows and still render, so you can drive and capture them there. Don't bring one to the front: avoid CDP's `Page.bringToFront`, Playwright's `bringToFront()`, `window.show()`, `window.focus()`, and `osascript` `activate`. Don't unset `BOTTLENECK_HOOKS` or `CLAUDECODE` for the launch.
- Quit the copy when you finish.

## Before you open a PR

- `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` pass when run from `app/`.
- When you change the database schema, or how tasks, runs, or events are stored, also check it against the CLI: `BOTTLENECK_CLI_REPO=../cli pnpm test` in `app/`. Add `-u` to update the CLI's copy of the migrations. Without that variable, those tests are skipped.
- The PR description lists any new dependencies and explains why each one is needed.
- Contract snapshots change only when the PR means to change the contract. Say so in the description when it does.

## Conventions

- The CLI is a Go program in [`cli/`](cli/README.md) that shares the app's database. A change to task, run, or event storage in one usually needs the same change in the other.
- Each part of the monorepo owns its tooling. Electron JavaScript code, contracts, dependencies, and pnpm commands live inside `app/`; there is no root JavaScript workspace or `packages/` directory.
- The Zod schemas in `app/src/contract/schema` and `app/src/contract/api` are the source of truth for the data model and API. Import them as `#schema` and `#api`. Generate types for other languages from them; never hand-write copies.
- Use built-in `node:sqlite` for the app's local database.
- After release, contracts within a version only grow: never rename, remove, or retype one. Before release, reviewed breaking changes are allowed. See [API and versioning](docs/app-v1/overview.md#api-and-versioning).
- Ids are UUIDv7. Timestamps are UTC Unix epoch milliseconds.
- Names are camelCase in TypeScript, JSON, and the API, and snake_case for SQLite columns.
