# Coming from DataDigger

DataDigger Reloaded keeps DataDigger's workflow and runs inside VS Code: locally, in a dev container or on a remote host.

| DataDigger | DataDigger Reloaded |
|---|---|
| `DataDigger.pf`, connection window | `dbConnections` of `openedge-project.json` (OpenEdge ABL extension) |
| Read-only DataReader | `-RO` connections or the `datadigger.readOnly` setting |
| Table filter, field filter, `field:` search | Table filter in the DataDigger view (Alt+T) |
| Query editor, query history (PgUp/PgDn) | Query editor in the data panel (↑/↓, PageUp/PageDown) |
| Data filters above the browse | Filter row under the column headers (same syntax) |
| Hidden fields, field order, formats | *Columns* panel (saved per table) |
| Edit / Add / Clone / Delete | Enter, Ins, Shift+Ins, Del, record editor |
| Backups of changed records | `datadigger.backup.*` (JSON files) |
| Dump & Load window | *Export* (Ctrl+S) / *Load* (Ctrl+L), `.df` dump from the tree |
| DumpFileTemplate tags | `datadigger.dump.fileTemplate` (same tags) |
| Favourites groups | *Favourites* in the tree (database independent) |
| Generate temp-table / assign / active record … | *Generate Code…* and your own `*.tpl` templates |
| `myDataDigger.p` customisations | `datadigger.hooks.procedure` (JSON hooks, see the README) |
| `DataDigger.ini` settings | VS Code settings `datadigger.*` |
| Procedure Editor / Data Dictionary buttons | OpenEdge ABL extension commands |
