# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic versioning.

## [Unreleased]

## [0.1.0] — read-only MVP

### Phase 3 — Data browsing & querying
- Table data panel (webview) that opens from the tree, the palette (*Open Table…*) or *Open Table in New Panel*. One panel per table is reused unless `datadigger.openTableInNewPanel` is set.
- Server-side cursors (`dd/query.p`) with batched fetching and infinite scroll. At most 25 cursors stay open per session, and a cursor closes when its panel closes.
- Query editor for ABL `WHERE` clauses, with `USE-INDEX` and `BY` typed inline. Run with Enter or Ctrl+Enter; Ctrl+↓ / Ctrl+↑ expands or collapses the editor. A missing closing quote is added automatically, and errors show inline.
- Column header sorting: none → ascending → descending, Shift+click adds a sort.
- Filter row per column, DataDigger syntax: `BEGINS` by default for character, `*` → `MATCHES`, operators `= <> != < <= > >=`, `!` negation, `?` unknown, `a..b` ranges, logical and date values (independent of `-d`). Active filters are outlined and invalid filters are marked.
- Extent fields show as one column per element. Dates come back as ISO values, and LOBs show as `<BLOB>` / `<CLOB>`.
- Columns panel: show or hide fields, change their order, display format overrides, and reset. Column widths can be resized. The layout is saved per table.
- Query history per table (↑/↓, PageUp/PageDown). Failed queries are not added.
- Record count on demand, execution time, row selection (click / Ctrl / Shift, Ctrl+A, Ctrl+D), selected count with Σ / min / max / avg. Ctrl+C copies the selection as TSV. Shift+Del clears the query and filters.
- Insert a field or a `USE-INDEX` phrase from the tree into the query, or query using an index's fields.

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
