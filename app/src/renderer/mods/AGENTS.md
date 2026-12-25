# Frontend mod implementation

Read the repository's root AGENTS.md and docs/app-v1/mods.md first. Existing
architecture and dependency approval requirements still apply.

- Keep each mod's UI, styles, and state inside its own directory.
- Use `window.bottleneckMod` for data, namespaced storage, and host navigation.
  Do not import the board, shell state, app CSS Modules, main services, Electron,
  Node, or the desktop preload bridge.
- Bundled mods ship in the personal mod format: one self-contained browser
  script and an optional stylesheet that users can copy and install. Their
  TypeScript sources build with the existing Vite mod bundler. Follow
  docs/app-v1/mod-authoring.md. Use the theme variables Bottleneck sends. Mods do
  not receive `--danger`.
- Pause polling and subscriptions while hidden. Retain unsent input on failed
  calls and while switching views. Avoid unhandled promises.
- Declare required public operations in the manifest. Changes to permissions,
  manifest fields, bridge messages, or public SDK semantics require the repo
  owner's review. Do not add dependencies without approval.
- Bundled mods are not privileged clients.
- Run the existing app checks from `app/`. Mod UI edits reload during `pnpm dev`;
  main, preload, and contract changes use the manual rebuild.
