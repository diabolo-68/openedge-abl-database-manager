# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic versioning.

## [Unreleased]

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
