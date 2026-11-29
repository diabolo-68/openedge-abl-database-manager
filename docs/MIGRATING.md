# Coming from DataDigger

OpenEdge ABL - Database Manager keeps DataDigger's workflow and runs inside VS Code: locally, in a dev container or on a remote host.

| DataDigger | OpenEdge ABL - Database Manager |
|---|---|
| `DataDigger.pf`, connection window | `dbConnections` of `openedge-project.json` (OpenEdge ABL extension) |
| Read-only DataReader | `-RO` connections or the `ablDbManager.readOnly` setting |
| Table filter, field filter, `field:` search | Table filter in the ABL Database Manager view (Alt+T) |
| Query editor, query history (PgUp/PgDn) | Query editor in the data panel (↑/↓, PageUp/PageDown) |
| Data filters above the browse | Filter row under the column headers (same syntax) |
| Hidden fields, field order, formats | *Columns* panel (saved per table) |
| Edit / Add / Clone / Delete | Enter, Ins, Shift+Ins, Del, record editor |
| Backups of changed records | `ablDbManager.backup.*` (JSON files) |
| Dump & Load window | *Export* (Ctrl+S) / *Load* (Ctrl+L), `.df` dump from the tree |
| DumpFileTemplate tags | `ablDbManager.dump.fileTemplate` (same tags) |
| Favourites groups | *Favourites* in the tree (database independent) |
| Generate temp-table / assign / active record … | *Generate Code…* and your own `*.tpl` templates |
| `myDataDigger.p` customisations | `ablDbManager.hooks.procedure` (JSON hooks, see the README) |
| `DataDigger.ini` settings | VS Code settings `ablDbManager.*` |
| Procedure Editor / Data Dictionary buttons | OpenEdge ABL extension commands |
