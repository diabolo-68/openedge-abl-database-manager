# Database connections

The databases come from `openedge-project.json` at the root of your project, the file the ABL extension uses:

```jsonc
{
  "oeversion": "12.8",
  "dbConnections": [
    { "name": "sports", "connect": "-db db/sports -1", "aliases": ["dictdb"] },
    { "name": "prod", "connect": "-db prod -H dbhost -S 20000 -RO" }
  ],
  "profiles": [ { "name": "test", "inherits": "default", "value": { "dbConnections": [ ... ] } } ]
}
```

- A `-RO` connection opens the database read-only in ABL Database Manager.
- Switching profile (`.vscode/profile.json`) restarts the ABL Database Manager backend with the new connections.
