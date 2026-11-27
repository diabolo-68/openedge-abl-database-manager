# DataDigger Reloaded

Browse, query and edit **Progress OpenEdge** databases from VS Code. This is a VS Code port of
[DataDigger](https://github.com/patrickTingen/DataDigger), written from scratch.

It runs on the *workspace* side, so it works the same locally, in **Dev Containers**, over Remote-SSH, in WSL and in Codespaces.

> Status: under development. See [ROADMAP.md](ROADMAP.md) for the plan and [CHANGELOG.md](CHANGELOG.md) for what is done.

## Requirements

- An OpenEdge installation (12.2+) wherever the workspace runs (locally or in the container), with a licence that
  can run `_progres` in batch mode.
- The OpenEdge project configuration of the
  [OpenEdge ABL extension](https://marketplace.visualstudio.com/items?itemName=RiversideSoftware.openedge-abl-lsp):
  - `abl.configuration.runtimes` / `abl.configuration.defaultRuntime` in your settings,
  - an `openedge-project.json` at the project root, with `dbConnections`.

DataDigger Reloaded has **no connection manager of its own**. It uses the database connections, profiles, propath
and runtimes already defined for the ABL extension.

## How it works

- On activation the extension finds every `openedge-project.json` and resolves the active profile, the same way the ABL extension does.
- For each project it starts **one headless ABL session** (`_progres -b`) when first needed, with the project's
  propath, startup procedures and database connections. The session talks to VS Code over a localhost socket that only accepts a one-time token.
- Editing `openedge-project.json` or switching profile (`.vscode/profile.json`) restarts the session automatically.

### Settings

| Setting | Default | Description |
|---|---|---|
| `datadigger.backend.requestTimeout` | `60` | Seconds before a backend request is stopped (`STOP-AFTER`) |
| `datadigger.backend.extraParameters` | `""` | Extra `_progres` parameters for the backend |
| `datadigger.readOnly` | `false` | Open every database read-only |

## Development

```bash
npm ci
npm run build            # bundle extension + webview into dist/
npm run test:unit        # fast unit tests (no OpenEdge needed)
npm run test:integration # real ABL backend against a fresh sports2020 copy (needs DLC)
npm run test:e2e         # VS Code e2e tests with a fixture workspace (needs DLC)
npm run package          # build a .vsix into dist-vsix/
```

The tests find OpenEdge through `$DLC`, falling back to `C:\Progress\OpenEdge128`, `/usr/dlc` or `/psc/dlc`.
To develop inside a container, set `OE_IMAGE` to an OpenEdge development image and use **Reopen in Container**
(see [.devcontainer](.devcontainer)).

## Licence

MIT. DataDigger Reloaded contains no code from the original DataDigger. It reimplements the behaviour from its documentation.
