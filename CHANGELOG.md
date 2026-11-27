# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic versioning.

## [Unreleased]

### Phase 0 — Foundations
- Project scaffold: TypeScript extension bundled with esbuild, `extensionKind: workspace` so it runs inside dev containers and remotes.
- Test harnesses: vitest unit tests, vitest integration tests against a real OpenEdge runtime, e2e tests in VS Code via `@vscode/test-electron` with a fixture workspace and a fresh `sports2020` database.
- Dev container definition (OpenEdge image + Node), GitHub Actions CI, `DataDigger` log channel.
