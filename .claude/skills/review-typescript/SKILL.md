---
name: review-typescript
description: Reviews TypeScript code of a VS Code extension - the extension host (src/), the webviews (webview/) and the tests (test/) of OpenEdge ABL - Database Manager - for type safety, async and error handling, resource disposal, webview and child-process security, secret handling, cross-platform behaviour (Windows, Linux, remote / dev containers) and testability. Use when reviewing, writing or changing .ts / .mjs files, or when asked for a TypeScript, JavaScript, VS Code extension or webview code review.
---

# TypeScript code review

Review the code against the rules in the reference files:
- [reference/typescript.md](reference/typescript.md): language, async, errors, performance, tests (rules L, A, R, X, T);
- [reference/vscode-extension.md](reference/vscode-extension.md): VS Code API, webviews, processes, secrets, platforms
  (rules V, W, S, P).

Report verified problems only. Do not change any code unless the user asks for fixes.

## Workflow

Copy this checklist and tick it off as you go:

```
TypeScript review progress:
- [ ] 1. Scope: list the files to review
- [ ] 2. Mechanical checks: typecheck + unit tests
- [ ] 3. Read each file, its callers and the message contracts
- [ ] 4. Apply the rules (blocking categories first)
- [ ] 5. Verify every finding
- [ ] 6. Report
```

**1. Scope.** Use the files or the range the user names. Otherwise review the changes:
`git diff --name-only HEAD -- '*.ts' '*.mjs' '*.js' package.json` (plus `git diff --cached` and untracked files from
`git status --short`). For a diff, review the changed lines and the code that they affect (callers, message types,
`package.json` contributions).

**2. Mechanical checks.**
- `npm run typecheck` (strict `tsc` for the sources and the e2e tests). Any error is a **blocker**.
- `npm run test:unit`. A failure is a **blocker**. Quote the failing test.
- When the change touches the backend protocol, the tools or the webviews and OpenEdge is installed, also run
  `npm run test:integration` / `npm run test:e2e`, or say that they were not run.

**3. Read.** Read each file completely. Follow the contracts across the boundaries:
- `src/data/messages.ts` (webview ⇄ extension);
- `session.request('<lib>.<proc>')` (extension ⇄ ABL backend in `abl/dd/*.p`);
- `package.json` `contributes` (commands, menus, `when` clauses, settings) ⇄ `registerCommand` and
  `getConfiguration`.

A setting, command or message that exists on one side only is a defect.

**4. Apply the rules.** Go through the categories in this order. The first ones can lose data, leak secrets or hang
VS Code:
1. Security: S1–S6 and W1–W5 ([vscode-extension.md](reference/vscode-extension.md))
2. Async and errors: A1–A7 ([typescript.md](reference/typescript.md))
3. Resources: R1–R5 ([typescript.md](reference/typescript.md))
4. VS Code API: V1–V8 ([vscode-extension.md](reference/vscode-extension.md))
5. Platforms and remote: P1–P6 ([vscode-extension.md](reference/vscode-extension.md))
6. Type safety: L1–L8 ([typescript.md](reference/typescript.md))
7. Performance: X1–X4 ([typescript.md](reference/typescript.md))
8. Tests: T1–T6 ([typescript.md](reference/typescript.md))

**5. Verify.** For each candidate finding:
- point to the exact line;
- describe the concrete failure: input, state and consequence;
- check that it is not already handled (a `wrap` error handler, a `finally`, a `dispose` that is pushed to
  `context.subscriptions`, a test).

Drop a finding you cannot back up. Mark doubtful points "to check" and say what needs checking.

**6. Report** in this format, findings ordered by severity:

```markdown
## TypeScript review: <scope>

Checks: typecheck <ok | n errors> · unit <ok | n failed> · integration/e2e <ok | not run: reason>

### Blocker
- **[W2] webview/example.ts:42** a field label from the schema is inserted with `innerHTML`: a label
  `<img src=x onerror=…>` runs script in the webview.
  Fix: build the element with `h('span', { text: label })`.

### Major
- …

### Minor / Nit
- …

### Good
- <one or two things done well, if any>
```

Severities:
- **Blocker**: does not compile, failing test, security hole, data loss, extension host crash or hang.
- **Major**: wrong behaviour in a reachable case, resource / listener leak, breaks on Linux or in a remote workspace,
  contract mismatch.
- **Minor**: performance, missing test, unclear error message.
- **Nit**: style and naming.

Each finding has a rule id, `file:line`, the failure and a fix.

## This repository

- Strict TypeScript (`tsconfig.json`: `strict`, `noUnusedLocals`, `noImplicitReturns`). The sources contain no `any`
  and no default exports, and type-only imports use `import type`.
- Pure logic lives in modules without `vscode` imports (`src/config`, `src/query`, `src/tools`, `src/monitor`,
  `webview/gridModel.ts`, …), so it can be unit-tested. Platform-dependent functions take a `platform` parameter that
  defaults to `process.platform`.
- Commands report errors through a `wrap()` helper (`showErrorMessage`) and return a value the e2e tests use.
  Arguments come either from tree nodes or from plain objects (`{ panelKey, name }`), so that tests can call them.
- Webviews are built with the `h()` helper (no `innerHTML`). A strict CSP with a nonce comes from `tablePanel.ts`, and
  the messages are the discriminated unions of `src/data/messages.ts`.
- Secrets live in `SecretStorage` (`src/backend/credentials.ts`). Connect strings are shown through `maskPassword()`.
- Tests: vitest `unit` (jsdom for the webviews), `integration` (real ABL backend), e2e in VS Code
  (`test/e2e/suite`), screenshots (`npm run screenshots`). A user-visible change needs a unit test and, for a UI
  or command flow, an e2e test.
