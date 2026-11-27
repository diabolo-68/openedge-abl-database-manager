# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic versioning.

## [Unreleased]

### Phase 2 — Schema browsing
- **DataDigger** activity bar view: databases → tables → fields / indexes (index fields with asc/desc).
- Table details (label, description, dump name, hidden, frozen), field details (type, extent, format, label, initial, mandatory, help, description), index flags (primary, unique, word, inactive in red).
- Table filter: part of a name, comma separated lists, `*` / `?` wildcards, `field:<name>` for tables containing a field. Exact matches come first. The filter is remembered per workspace.
- Toggles for hidden tables and system tables (metaschema / VST). Connect / disconnect a database from the tree. Copy a qualified name. Open the Data Dictionary through the ABL extension.
- Backend schema library (`dd/schema.p`): fully dynamic, compiles without a database. The schema cache per database is invalidated automatically when the schema signature (CRC / last change) changes.

### Phase 1 — Configuration & backend lifecycle
- Reads the OpenEdge ABL extension configuration: `openedge-project.json` (JSONC), `dbConnections`, profiles with `inherits`, the active profile from `.vscode/profile.json`, `buildPath` → propath with `${DLC}`, `procedures` (`init`/`once`/`persistent`/`super`), `charset`, `extraParameters`.
- Resolves the OpenEdge runtime from `abl.configuration.runtimes` / `abl.configuration.defaultRuntime` (same rules as the ABL extension, falling back to `$DLC`). Uses the ABL extension's computed propath when that extension is active.
- ABL backend `ddServer.p`: a headless `_progres -b` session that connects back over a localhost socket. It authenticates with a one-time token and uses length-prefixed UTF-8 JSON-RPC framing, `STOP-AFTER` per request and ABL error numbers in the responses.
- Backend lifecycle: lazy start, automatic restart after a crash, a watchdog for unresponsive sessions, restart when the configuration or profile changes. Commands *Restart Backend*, *Show Log*, *Show Backend Log*.
- Status bar item with backend state, connected databases and the active profile.

### Phase 0 — Foundations
- Project scaffold: TypeScript extension bundled with esbuild, `extensionKind: workspace` so it runs inside dev containers and remotes.
- Test harnesses: vitest unit tests, vitest integration tests against a real OpenEdge runtime, e2e tests in VS Code via `@vscode/test-electron` with a fixture workspace and a fresh `sports2020` database.
- Dev container definition (OpenEdge image + Node), GitHub Actions CI, `DataDigger` log channel.
