# OpenEdge runtime

OpenEdge ABL - Database Manager starts a headless `_progres` session using the runtimes of the
**OpenEdge ABL extension**. You configure them once in your settings:

```jsonc
"abl.configuration.defaultRuntime": "12.8",
"abl.configuration.runtimes": [
  { "name": "12.8", "path": "C:\Progress\OpenEdge-12.8" }
]
```

In a dev container, use the path of the OpenEdge installation **inside** the container (often `/usr/dlc`).

Recommended with OpenEdge ABL - Database Manager: the **OpenEdge ABL - Project Manager** (databases, propath, PROMON) and the
**OpenEdge ABL - PASOE Manager GUI** (PAS for OpenEdge agents and sessions).
