# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic versioning.

## [Unreleased]

### Added
- **User activity in the monitor** (*User activity* page): bar charts per client connection of record reads, creates, updates and deletes (`_UserTableStat`), database accesses and disk reads (`_UserIO`, buffer hit rate in the tooltip), as totals since each connection started or per second. Group by connection, user name, machine or client type; click a bar for the tables of that user, or the *users* button of a table on the *Tables* page for the users of that table. *Locks & transactions* (`ablDbManager.monitor.userSnapshots`, off by default) adds the locks held now and the oldest open transaction per user. *Export CSV* writes the activity per connection. The statistics of each connection are read by their row range, so the cost follows the connected users, not `-n`.
- **SQL workbench** (like `sqlexp`): run OpenEdge SQL-92 in `.sql` editors (Ctrl+Enter: the statement under the cursor or the selection; Ctrl+Shift+Enter: all), bound to a database by a `-- @db` line or a choice per file. Results per statement with *Fetch more*, sorting, copy and CSV / JSON / XLSX export; a *Messages* tab with rows affected, durations and errors with hints. `:name` parameters (bound, last value remembered), auto-commit or explicit Commit / Rollback, cancel, read-only databases limited to `SELECT`, a *SQL Queries* view with workspace queries (`.vscode/sql`, shared through git), personal queries and the history of the statements run (open, run again, save as query), completion of tables and columns (quoted when needed) and schema hovers, *Explain* (query plan from `_Sql_Qplan`), *Update SQL Statistics*, *New SQL Query* from a database or table, *Open SQL Explorer (sqlexp)* in a terminal. The engine is a small Java program (Java 8+, `ablDbManager.sql.javaHome`, else `JAVA_HOME`, the Java of the OpenEdge installation or `$DLC/jdk`) that uses the JDBC driver of the runtime; it needs a SQL broker (`-H` / `-S`), configurable in `ablDbManager.sql.connections`. SQL user IDs and passwords are kept in VS Code's secret storage.
- **Table activity in the monitor** (*Tables* page): four horizontal bar charts, record reads, creates, updates and deletes per table since the database started (`_TableStat`), the busiest table at the top. `ablDbManager.monitor.topTables` (default 15) and the *top N* list of the toolbar set the number of tables per chart. A click on a bar opens the table, *Export CSV* writes the activity per table, and tables outside `-basetable` / `-tablerangesize` are named with the startup parameter that tracks them.
- **Monitor refresh interval in the toolbar**: a refresh list (every 1 s to 1 min) changes the sampling interval of the open monitor while it runs; `ablDbManager.monitor.intervalSeconds` (now limited to 1 – 3600 s) stays the interval a monitor opens with.
- **Database analysis** (*Analyze Database (dbanalys)*, from the OpenEdge ABL - Project Manager): `proutil -C dbanalys` as a sortable, filterable table of the record block summary (records, sizes, fragments, fragment and scatter factors, high factors highlighted) with the raw report. Reads the per-area "SHARED TABLES" sections of OpenEdge 12 reports. A single-user database opened by ABL Database Manager is released during the analysis.
- **Start / stop database servers** (from the OpenEdge ABL - Project Manager): *Start Database Server*, *Stop Database Server* and *Database Server Status* for client-server databases on this machine. Brokers keep running after VS Code closes, ABL Database Manager disconnects before a stop and reconnects after a start, and the broker parameters come from the Project Manager's workspace databases.
- **Database log viewer** (*Open Database Log*, from the OpenEdge ABL - Project Manager): the `.lg` file of a database as a table that follows the file as it grows, with level / process / PID / message number / text (regex) filters, highlight rules, details per line, open at the line in an editor, configurable columns, compact mode and font. Utility and single-user lines (`DBUTIL :`, `ABL :`) are split into process and message number too.
- **Database monitor (PROMON)**: *Monitor Database* samples the virtual system tables and shows tiles, charts (transactions, record activity, I/O, buffer pool, BI / AI, users and transactions, locks, storage areas) with time window, hover values, pause and CSV export, and PROMON-like tables (users, locks, transactions, storage areas, parameters). Thresholds raise a warning on the database in the tree. Multi-user databases are sampled from their own session, so the monitor never waits behind a query.
- **Open PROMON** in a terminal for a database on the machine or container where VS Code works, and the database actions of the OpenEdge ABL - Project Manager when it is installed.
- **Data Dictionary, Data Administration and Procedure Editor** from the database and table context menus and the palette. They start with the project's runtime, connections, aliases, propath and startup procedures, with `DICTDB` on the chosen database, and always on the side where the extension runs: the GUI version locally on Windows, the character version in a VS Code terminal on Linux and in dev containers, WSL, Remote-SSH and Codespaces (with the OpenEdge of the container / remote host). `ablDbManager.tools.mode` forces one version.
- **Single-user databases and the tools**: ABL Database Manager releases a `-1` database while a tool uses it, shows *in use by the …* in the tree and reconnects it when the tool is closed.
- **Workspace databases** of the OpenEdge ABL - Project Manager (`.vscode/openedge-workspace-databases.json`) that no project uses appear in the ABL Database Manager tree and can be browsed.
- **Quick Connect…**: connect a database that is in no project (`ablDbManager.connections` setting); *Remove Quick Connection* deletes it.
- **User ID and password**: a connection that needs credentials is marked in the tree; *Set User ID and Password…* stores them in VS Code's SecretStorage (never in settings, files or logs) and reconnects; *Forget User ID and Password* removes them.
- **Connection check** at start-up (`ablDbManager.checkConnectionsOnStartup`), on *Refresh* and with *ABL Database Manager: Check Connections*.
- **Completion in the query editor** (Ctrl+Space): fields of the table, then ABL keywords and operators.
- **Filter as you type** in the column filters (`ablDbManager.query.filterAsYouType`, delay `ablDbManager.query.filterDelay`); Enter still runs at once.
- **Formatted / Raw** toggle in the data panel: raw numbers, ISO dates, `true`/`false` and `?` instead of the ABL-formatted values.
- **Named views**: save the columns of a table (visible fields, order, formats, widths) under a name, switch between them from the *Views* button; a saved query can remember its view.
- **Table types** (`ablDbManager.tables.types`, *Table Types…* in the view menu): user, hidden, metaschema, VST and SQL catalog tables as separate choices. SQL catalog tables show their schema (ABL cannot read their data).
- **Field filter in the tree**: *Filter Fields…* on a table's Fields node; a `field:` table filter opens the Fields of the matching tables on the matching fields.
- **Columns panel filter**: find fields by name or label; *Hide all* / *Show all* apply to the matching fields.
- README screenshots of the tree, the data panel, the record editor, the tools, the connections, the query panel (animated) and the schema filters.

### Changed
- **Renamed to OpenEdge ABL - Database Manager** (was DataDigger Reloaded). The extension ID is now `diabolo-68.openedge-abl-database-manager`; commands, settings, views and context keys use the `ablDbManager.` prefix instead of `datadigger.` (e.g. `ablDbManager.monitor.intervalSeconds`); the command category is *ABL Database Manager*; user code templates live in `.ablDbManager/templates`; the hook run at startup is `StartDatabaseManager` (was `StartDataDigger`). Settings and saved passwords of the old name are not carried over.
- `ablDbManager.tables.showHidden` and `ablDbManager.tables.showSystem` are deprecated (still honoured); *Toggle Hidden Tables* and *Toggle System Tables* now edit `ablDbManager.tables.types`.
- **Databases shared by several projects appear once**: with several OpenEdge projects in the workspace, the ABL Database Manager tree lists the databases (sorted by name) instead of the projects. The projects that use a database follow its name, and the tooltip shows each project's connect string. A local database is recognised by its path, a client-server database by host and port. `ablDbManager.tree.groupBy` = `project` restores the per-project tree.
- Favourites list a table of a shared database once.

### Security
- **Restricted Mode (workspace trust)**: in an untrusted workspace, ABL Database Manager starts no OpenEdge session, tool or PROMON, because they would run code chosen by the workspace (startup procedures, propath, hooks). The tree shows the databases with a *Restricted Mode: trust the workspace* entry, and everything starts once the workspace is trusted. The workspace values of the settings that name programs, folders or connections are ignored until then. Virtual workspaces are declared unsupported.

### Fixed
- **Single-user database after a character tool**: when the terminal of the Data Dictionary, Data Administration or Procedure Editor was killed, its process could still hold the database for a moment, the reconnect failed with "in use in single-user mode (263)" and the database stayed disconnected. The reconnect now retries for up to 10 s.
- **Monitor clicks at a short refresh interval**: a sample redrew the *Tables* page between the press and the release of a click, so the click on a bar could be lost; the redraw now waits for the release.
- **PROMON for a database with a relative path**: PROMON started in the wrong folder when OpenEdge reported a relative physical name; it is resolved from the project root.
- **Backups of large deletes**: deleting more than 500 records backed up only the first 500; every deleted record is now in the backup. Viewing or editing more than 500 records at once is refused with a message instead of silently opening only the first 500.
- **Credentials after a backend crash**: a backend that stopped unexpectedly restarted with the connections of its first start. It now uses the user ID and password stored at that moment, and never a forgotten password.
- **Passwords in the tools' parameter file**: the file given to the Data Dictionary, Data Administration and Procedure Editor (connect strings with stored passwords) is readable by the owner only. It is deleted when the tool ends or cannot start, and also when it cannot be read.
- **Database monitor**: closing the monitor while it was starting left its OpenEdge session running. The session's VST queries are also released when a sample is interrupted (timeout).
- **Record editor title**: primary key values shown in the editor's page title are escaped.
- **Database monitor**: the warning icon of a database over a threshold is shown in the tree (only the text was). A failed *Export CSV* is reported. Each sample reads the user and transaction counts and the lock table names with fewer requests, and no longer refreshes the whole tree.
- **User ID and password after a restart**: *Forget User ID and Password* is offered right after VS Code starts, not only once the database was used.
- **Dig into table (Ctrl+Alt+D)**: looks in the running OpenEdge sessions first, instead of starting the session of every project.
- **Open Table** errors (no runtime, Restricted Mode, backend that cannot start) are shown as ABL Database Manager messages.
- **Data Dictionary / Administration / Procedure Editor**: an alias that cannot be created (also `DICTDB`) is reported with the connection errors instead of being ignored.
- **BLOB / CLOB copies** opened from records are deleted after a day.
- **Backend start-up**: another local program connecting to the backend's port first can no longer block the start.
- **Linux: backend startup**: the backend no longer fails to compile on Linux / Unix (a backslash in a string escaped the closing quote).
- **Linux: character tools**: the Data Dictionary, Data Administration, Procedure Editor and PROMON start with `TERM=xterm` (setting `ablDbManager.tools.terminalType`). The terminal's own `xterm-256color` may be missing from `protermcap`.
- **Linux: Windows paths**: paths written on Windows (`src\abl`) in `openedge-project.json` and in the Project Manager's workspace databases are understood on Linux.
- **Character tools and UTF-8**: the character client no longer stops with error 3624 ("Character set utf-8 requires DBE PROGRESS") when the installation or the project uses UTF-8; it gets a single-byte code page.
- **Open Code Templates Folder** opens the template in a VS Code editor instead of the operating system's file explorer (which pointed at the wrong side in a dev container).
- **Long queries in the query editor**: on one line the query no longer wraps into half-visible lines. It scrolls horizontally and wraps only when the editor is expanded (Ctrl+↓).
- **Crowded data panel toolbar**: the buttons wrap onto a second line, so the query editor keeps a usable width.
- **Record editor in a narrow panel**: the value column keeps its width and all inputs are aligned.
- **Saved queries and favourites** could read an outdated value right after a change; the stored state is now cached.
- **Deleted projects stay in the tree**: deleting a whole project folder now removes the project from the ABL Database Manager view.

### CI
- The integration and e2e tests run in CI when OpenEdge is available: in an OpenEdge container image (`OE_IMAGE` variable, optional licence secret) or on a self-hosted runner labelled `openedge` (`OE_SELF_HOSTED` variable). Otherwise only the unit tests run.
- `DD_REQUIRE_OPENEDGE=1` makes a missing OpenEdge installation fail instead of skipping the OpenEdge suites.
- The `.vsix` is built and uploaded as an artifact. Backend and VS Code logs are uploaded on failure.
- e2e: VS Code is started with `--no-sandbox` when it runs as root (containers).

## [0.9.0]

### Phase 9 — Robustness, performance, multi-environment
- **Sequences** node under each database: current value, initial / increment / min / max / cycle, and *Set Sequence Value…*.
- **Multi-tenant databases**: *Set Effective Tenant…* (needs a super-tenant user). The tenant shows in the tree.
- **LOBs** are never sent with the rows. *Open* in the record editor writes the BLOB / CLOB to a file and opens it in VS Code (image preview for pictures, text editor for CLOBs).
- `ablDbManager.query.maxLoadedRows` (default 20000) limits the rows kept in a data panel. Use Export for more.
- **Keyboard navigation** in the grid: ↑/↓, PageUp/PageDown, Home/End, Shift extends the selection. ARIA attributes are kept up to date.
- DataServers: RECID is read defensively, and the database type is shown in the tree.
- Locale independence: decimals in JSON text are parsed regardless of `-E` / `-numdec` (found by the new ABLUnit tests).
- Fixed: concurrent "load more" requests from the webview could pass the row limit (panel work is now serialised); saved layouts could briefly read back stale from VS Code's `globalState` (write-through cache).
- Getting-started **walkthrough** (4 steps) and a migration guide for DataDigger users (`docs/MIGRATING.md`).
- **ABLUnit** tests of the backend conversions (`test/abl/unit`), run by the integration suite.

## [0.5.0]

### Phase 8 — Customisation hooks
- `ablDbManager.hooks.procedure`: an ABL procedure run persistent in the backend, the equivalent of DataDigger's `myDataDigger.p`. Every hook has the signature `(input JsonObject context, output JsonObject result)`: `StartDatabaseManager`, `CustomQuery` (rewrite the query), `QueryOpen`, `CustomFormat`, `CustomShowField` (default hidden fields), `GetFilterValue` (initial column filters), `SaveFilterValue`, `PreSave` / `PreDelete` (veto with a message), `CustomDump`.
- A missing or failing hooks procedure, or a failing hook, is logged and never breaks the backend. Changing the setting restarts the backend.
- `ablDbManager.panel.titleTemplate` (`<TABLE>`, `<DB>`, `<PROJECT>`, `<PROFILE>`, `<LABEL>`) and `ablDbManager.databaseColors` (accent colour per database, e.g. red for production).
- *Reset layout* forgets the saved layout of the table, so defaults (including hook hints) apply again.
- Fixed a race where a stale hooks state could be cached across a backend restart.

### Phase 7 — Code generation
- *Generate Code…* (tree context menu, *Code* button in the data panel, palette): temp-table definition (all fields, or `LIKE`; with indexes; abbreviated types optional), `ASSIGN` statement, `FOR EACH` with the panel's query, `BUFFER-COPY` to a temp-table, bulk delete routine (transactions of 1000), dump/load procedure, active-record class (properties, `Find` / `Save` / `Delete` on the primary key, `LoadFrom(BUFFER …)`).
- **Generate your own code**: mustache-like user templates (`*.tpl`) in `ablDbManager.codegen.templateFolder`, with a schema model (fields, types, extents, indexes, initial values, query). *Open Code Templates Folder* creates a sample.
- **Compile Check with Connected Databases** (editor context menu): compiles the current file in the backend session and shows the errors as diagnostics.
- Every generator is snapshot-tested and compiled against the real sports2020 schema in the integration tests.

## [0.4.0]

### Phase 6 — Productivity
- **Favourites**: database-independent favourite tables in named groups, shown in a *Favourites* section at the top of the tree. Add or remove them from the tree or with the ★ button in the data panel, and rename or delete groups.
- **Saved queries** per table (query, column filters and sort). Save, apply and delete them from the *Queries* button, the palette or the table's context menu.
- **Compare two records** in the VS Code diff editor (JSON in schema field order, with the number of differences in the title).
- **Dig into table under cursor** (Ctrl+Alt+D, or the editor context menu in ABL files): opens the table named at the cursor (`Customer`, `db.Customer`, `Customer.Name`).
- The view / edit title shows the primary key values of the record.
- Keyboard shortcuts: Alt+T filters tables (ABL Database Manager view), Ctrl+Alt+T opens a table, and Alt+W / Alt+F / Alt+G move the focus to the query, the filter row or the grid in the data panel. All of them can be changed in VS Code keybindings.
- Several panels for the same table side by side (*Open Table in New Panel*).

## [0.3.0]

### Phase 5 — Export, dump & load
- **Export** the selected records or the whole current query (with its WHERE / USE-INDEX / BY) to CSV, Excel (`.xlsx` with an auto filter and a frozen header), JSON (extents as arrays), XML, HTML, an ABL program (`CREATE` / `ASSIGN`) or a Progress `.d` dump (`EXPORT` format). Exports are written batch by batch, with progress, a cancel button and `ablDbManager.dump.maxRows`.
- Dump file name template `ablDbManager.dump.fileTemplate` with DataDigger tags (`<DB>`, `<TABLE>`, `<DUMPNAME>`, `<TIMESTAMP>`, `<USERID>`, `<DAYNAME>`, …) and `${env:NAME}`. Default folder `ablDbManager.dump.folder`.
- **Load** CSV (delimiter auto-detected), JSON or `.d` files. Columns map to fields by name, label or `field[n]`, and unknown columns are reported. Every load runs a check first (a dry run inside a transaction that is undone) and shows a report of the problems, then loads on confirmation. Records with problems are skipped.
- **Dump definitions** (`.df`) of a table or of a whole database (`prodict/dump_df.p`).
- Tables with schema delete validation are deleted with a generated static `DELETE`, so their validation expression runs (dynamic `BUFFER-DELETE` refuses them with error 7347).
- Toolbar buttons *Export* (Ctrl+S) and *Load* (Ctrl+L), and context menu entries in the tree.
- Snapshot tests for every export format.

## [0.2.0]

### Phase 4 — Editing data
- Record editor (webview) for one or many selected records. It has typed inputs (yes/no/? for logicals, a date picker, number validation, one input per extent element), a field finder, and highlights changed fields. Only changed fields are saved. Ctrl+S saves, Esc cancels.
- Add (Ins) with the table's initial values, clone the selected record (Shift+Ins), edit (Enter / double click), view (read-only), delete (Del, confirmed, one transaction).
- Optimistic locking: updates use `EXCLUSIVE-LOCK NO-WAIT` and compare the values read by the client. A record changed by someone else is never overwritten, and locked records are reported.
- Triggers: `ablDbManager.edit.disableTriggers` sets the default, and the editor can change it per save (`DISABLE-LOAD-TRIGGERS`). Schema validation runs with `BUFFER-VALIDATE`, and unique index errors roll back.
- Automatic JSON backup of records before every update or delete (`ablDbManager.backup.enabled`, `ablDbManager.backup.folder`).
- Read-only enforcement in the backend and the UI: `-RO` connections, read-only databases, `ablDbManager.readOnly`, metaschema / VST tables.
- Optional inline cell editing (`ablDbManager.edit.inlineEditing`). The grid updates rows in place after saves.
- The backend session always uses the American numeric format, so the protocol and dynamic queries do not depend on `-E` / `-numdec`.

## [0.1.0] — read-only MVP

### Phase 3 — Data browsing & querying
- Table data panel (webview) that opens from the tree, the palette (*Open Table…*) or *Open Table in New Panel*. One panel per table is reused unless `ablDbManager.openTableInNewPanel` is set.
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
- **ABL Database Manager** activity bar view: databases → tables → fields / indexes (index fields with asc/desc).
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
- Dev container definition (OpenEdge image + Node), GitHub Actions CI, `ABL Database Manager` log channel.
