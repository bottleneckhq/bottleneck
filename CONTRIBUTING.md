# Contributing to Bottleneck

Focused bug fixes, tests, and documentation improvements are welcome. Open an
issue before starting a large feature or changing how the project is built or
integrated, so a maintainer can agree on the scope with you. See
[repository rules](AGENTS.md) for changes that need owner approval, including
dependencies, tooling, architecture choices, and public contracts.

## Find the right place

- Search [GitHub Issues](https://github.com/bottleneckhq/bottleneck/issues) for
  existing reports before opening a bug, feature proposal, or usage question.
- Use the [security policy](SECURITY.md) for suspected vulnerabilities.
- Before posting publicly, remove credentials, prompts, private repository
  details, and identifying paths from logs and screenshots. A small example
  with synthetic data is usually enough.

## Make and verify a change

1. Fork the repository and branch from `main`. Follow the [desktop setup](app/README.md)
   or [CLI setup](cli/README.md) for the component you are changing.
2. Use an isolated `BOTTLENECK_USER_DATA` directory when testing. Use a disposable
   repository for changes involving agents, Git worktrees, or merges. See the
   [desktop data guide](app/README.md#local-data) and [CLI development guide](cli/README.md#develop).
   The data override alone leaves personal mods, worktrees, provider settings,
   and the journal in their usual locations.
3. Run the relevant checks:

   | Change | Where to run checks | Commands |
   | --- | --- | --- |
   | Desktop | `app/` | `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` |
   | CLI | `cli/` | `make test`, `make build` |
   | Database schema or task, run, or event storage | `app/`, in addition to component checks | `BOTTLENECK_CLI_REPO=../cli pnpm test` |
   | Docs only | A clean checkout as needed | Check links and run any commands you changed |

   When adding an approved migration, run
   `BOTTLENECK_CLI_REPO=../cli pnpm test src/main/db/migrate.test.ts -u` from
   `app/` to update the CLI's copy. Include the generated SQL in the same PR.
4. Open a PR that explains what changed, why, and how you verified it. Link
   the relevant issue and update the docs for user-facing changes. List new
   dependencies and why they are needed. Identify intentional public contract
   and snapshot changes.

You may use AI tools. You are responsible for understanding the change,
checking its behavior, and answering review questions.

Contributions are made under the repository's [MIT license](LICENSE). Preserve
applicable third-party credits and notices when contributing bundled assets.
