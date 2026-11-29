---
name: publish
description: Publish a new release of the OpenEdge ABL - Database Manager extension - propose and confirm the version number, bump package.json, turn the Unreleased section of CHANGELOG.md into the release, make sure the unit, integration (OpenEdge) and e2e tests passed, then run publish.ps1 (Windows) or publish.sh (Linux).
disable-model-invocation: true
---

# Publish a new release

Follow these steps in order. Stop and report to the user whenever a step fails; never skip a step silently.
All commands run from the repository root. `$ARGUMENTS` may contain a version number (e.g. `1.0.0`) or `dry-run`.

## 1. Collect the changes since the last release

1. Read the current version from `package.json` (`"version"`) and the top of `CHANGELOG.md`
   (the `## [Unreleased]` section and the newest `## [x.y.z]` section).
2. Find the last release: the newest `v<version>` tag (`git tag --sort=-creatordate | head`) or the newest
   `Release <version>` commit in `git log --oneline -30`.
3. Gather everything since then:
   - `git log --oneline <lastRelease>..HEAD`
   - `git diff <lastRelease> --stat` and `git status --short` (uncommitted and untracked work is part of the release too)
   - Read the relevant diffs to understand what was added, changed and fixed. Ignore pure test, CI, tooling
     and `.claude/` changes unless they affect users.
4. If nothing user-facing changed, tell the user and ask whether to continue anyway.

## 2. Propose the version number

Apply semantic versioning to the current version:
- **major**: breaking change for users (removed command/setting, incompatible settings, the first stable `1.0.0`)
- **minor**: at least one new feature or user-visible behavior change (`Added` / `Changed`)
- **patch**: only fixes (`Fixed` / `Security`)

If `$ARGUMENTS` contains a version, propose that one instead.

Ask with `AskUserQuestion` (header `Version`): the proposed version as the first option, labelled
`<x.y.z> (Recommended)` with a one-line reason, plus the other two semver bumps as alternatives.
The user can type any other version through "Other". Validate the answer: it must match `^\d+\.\d+\.\d+$`
and be greater than the current version; otherwise ask again.

## 3. Update the version

```powershell
npm version <version> --no-git-tag-version
```
This updates both `package.json` and `package-lock.json`.

## 4. Amend the changelog

`CHANGELOG.md` collects work under `## [Unreleased]`. Turn it into the release:
rename it to `## [<version>] - <YYYY-MM-DD>` (today's date) and put a new, empty `## [Unreleased]` above it.
Add the user-facing changes from step 1 that are not listed yet, using Keep a Changelog sections:

```markdown
## [Unreleased]

## [<version>] - <YYYY-MM-DD>

### Added

- **<Feature name>**: <What the user can now do, in user terms.>

### Changed

- ...

### Fixed

- **<Short title>**: <What was wrong and how it behaves now.>
```

Rules:
- Use only the sections that have entries (`Added`, `Changed`, `Fixed`, `Removed`, `Security`); a bold title per bullet,
  written for users (no file names, class names or internal refactorings; setting names like `ablDbManager.query.batchSize`
  and command names are fine). Older entries grouped by roadmap phase stay as they are.
- One bullet per feature/fix; group related small changes. CI / test / tooling-only changes do not go in.
- If a new command, setting or UI element was added, check that `README.md` describes it (including the settings table)
  and propose an update if not.
- Show the new section to the user and apply any corrections they ask for before continuing.

## 5. Make sure the tests passed

Check whether the tests have passed on the current source state:

```bash
node .claude/skills/publish/scripts/test-state.mjs --check
```

- `UP_TO_DATE` → the typecheck, unit, integration and e2e tests already passed for exactly these sources; continue.
- `STALE` → run them (takes several minutes; use a 600000 ms timeout):
  ```bash
  node .claude/skills/publish/scripts/test-state.mjs --run
  ```
  It runs `npm run typecheck`, `npm run test:unit`, `npm run test:integration` (real ABL backend on a fresh
  `sports2020` copy) and `npm run test:e2e` (VS Code instance), with `DD_REQUIRE_OPENEDGE=1`, and records the
  result only when all pass. The integration and e2e tests need OpenEdge (`$DLC`, or `C:\Progress\OpenEdge128`, `/usr/dlc`, `/psc/dlc`).
  On Linux without a display, the e2e tests run under `xvfb-run` (package `xvfb`).
  If it ends with anything other than `TESTS_PASSED`, **stop**: report the failing tests with their output and do not publish.
  If OpenEdge is not available on this machine, say so and do not publish.

## 6. Commit the release (optional)

Show `git status --short` and ask with `AskUserQuestion` whether to commit before publishing:
- **Commit "Release <version>" and tag v<version> (Recommended)**: stage the release changes, commit with message
  `Release <version>` (with the commit attribution lines) and create the tag `v<version>`. Show the list of files first;
  do not stage unrelated or unknown files without asking. If the current branch is `main`, ask whether to commit there
  or on `develop` and merge.
- **Publish without committing**: the publish script will be run with `-Force` / `--force`, which skips its uncommitted-changes prompt.

Never push unless the user asks.

## 7. Publish

Publishing to the marketplaces cannot be undone. Ask with `AskUserQuestion` for a final confirmation, naming the
version: **Publish v<version>** / **Dry run (package only)** / **Cancel**. Use dry run directly if `$ARGUMENTS` contains `dry-run`.

Check that the tokens exist without printing their values:
```powershell
.\publish.ps1 -CheckTokens                          # Windows
host-spawn bash -lc './publish.sh --check-tokens'   # Linux (Flatpak VSCodium: run on the host in a login shell,
                                                    # which loads ~/.profile with node, npm and the tokens)
```
If a token is missing, do not run the script: tell the user to set it, or to run the publish script themselves.

Then run (timeout 600000 ms):
```powershell
.\publish.ps1 [-Force] [-DryRun]                            # Windows
host-spawn bash -lc './publish.sh [--force] [--dry-run]'    # Linux
```
Add `-Force` / `--force` when there are uncommitted changes. Never echo, log or pass the tokens on the command line
yourself. The package is written to `dist-vsix/openedge-abl-database-manager-<version>.vsix`; `vscode:prepublish` runs the
production build. If packaging fails with `Permission denied` on a `node_modules/.bin` file, `node_modules` was
installed from Windows: make the shims executable (`chmod u+x` on the files in `node_modules/.bin` without `.cmd`/`.ps1`).

## 8. Report

Summarize: the version, the changelog section, test results, whether a commit / tag was made, and the publish output
(Marketplace / OpenVSX status, `.vsix` file name and size). On failure, show the error from the publish script.
