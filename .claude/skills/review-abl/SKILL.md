---
name: review-abl
description: Reviews OpenEdge ABL (Progress 4GL) code - .p, .i, .cls and .w files such as the OpenEdge ABL - Database Manager backend in abl/ and the ABLUnit tests in test/abl/ - for error handling, record locking and transaction scope, dynamic object leaks, query injection and performance, Linux / Unix portability and code pages. Use when reviewing, writing or changing ABL code, or when asked for an ABL / 4GL / OpenEdge code review.
---

# ABL code review

Review OpenEdge ABL code against the rules in [reference/rules.md](reference/rules.md). Report verified problems only.
Do not change any code unless the user asks for fixes.

## Workflow

Copy this checklist and tick it off as you go:

```
ABL review progress:
- [ ] 1. Scope: list the ABL files to review
- [ ] 2. Mechanical checks: compile + portability test
- [ ] 3. Read each file and its callers
- [ ] 4. Apply the rules (blocking categories first)
- [ ] 5. Verify every finding
- [ ] 6. Report
```

**1. Scope.** Use the files or the range the user names. Otherwise review the changes:
`git diff --name-only HEAD -- '*.p' '*.i' '*.cls' '*.w'` (plus `git diff --cached` and untracked files from
`git status --short`). Review whole files only when asked. For a diff, review the changed lines and the code that
they affect (same procedure, callers, includes).

**2. Mechanical checks.** These need OpenEdge (`$DLC`). Skip them if it is missing, and say so in the report.
- Compile every backend file: `npx vitest run --project integration test/integration/compile.test.ts`
  (it runs `test/abl/compileAll.p` on `abl/`).
- Portability rules (no OpenEdge needed): `npx vitest run --project unit test/unit/portability.test.ts`.
- A compile error or a failing rule is always a **blocker**. Quote the compiler message.

**3. Read.** Read each file completely, not only the hunk. For a library procedure of the backend (`abl/dd/*.p`),
read how `abl/ddServer.p` dispatches it and how the TypeScript side calls it (`session.request('<lib>.<proc>', …)`).
Most protocol bugs sit at that boundary.

**4. Apply the rules.** Go through the categories of [reference/rules.md](reference/rules.md) in this order. The first
four can lose data or break production:
1. Error handling (E1–E6)
2. Transactions and record locks (T1–T6)
3. Dynamic objects and memory (M1–M4)
4. Dynamic queries and security (S1–S5)
5. Portability and code pages (P1–P6)
6. Performance (Q1–Q6)
7. Style and maintainability (C1–C8)

**5. Verify.** For each candidate finding:
- point to the exact line;
- explain the concrete failure: input, state and consequence;
- check that nothing else in the file already handles it (a `finally`, a caller's `catch`, a `block-level` statement).

Drop a finding you cannot back up. If unsure, say "to check" and name what needs checking. Never present a guess as a
defect.

**6. Report** in this format, findings ordered by severity:

```markdown
## ABL review: <scope>

Checks: compile <ok | n errors | skipped: no DLC> · portability <ok | n failures>

### Blocker
- **[E2] abl/dd/crud.p:145** `find-by-rowid … no-error` is not followed by an `available` test: a deleted record
  raises error 91 at `hBuffer::Name` and the request fails without a clear message.
  Fix: `if not hBuffer:available then undo, throw new Progress.Lang.AppError("Record not found", 0).`

### Major
- …

### Minor / Nit
- …

### Good
- <one or two things done well, if any>
```

Severities:
- **Blocker**: does not compile, loses or corrupts data, leaks locks or transactions, injection, crash on a normal input.
- **Major**: wrong result in a reachable case, resource leak, blocks other users, breaks on Linux or another code page.
- **Minor**: performance problem on large data, unclear error message, missing test.
- **Nit**: style and naming.

Each finding has a rule id, `file:line`, the failure and a fix.

## This repository

- Every backend file starts with `block-level on error undo, throw.` Library entry points have the signature
  `procedure <name>: define input parameter poParams as JsonObject no-undo. define output parameter poResult as JsonConstruct no-undo.`
  They read parameters with `pChar` / `pInt` / `pLog` (`dd/json.i`), and report errors with
  `undo, throw new Progress.Lang.AppError(<message>, 0)`. The message reaches the user unchanged.
- `ddServer.p` runs each request with `STOP-AFTER` (`Progress.Lang.StopAfter`) and `session:numeric-format = "AMERICAN"`.
  Code must not rely on the user's `-E`, `-d` or `-numsep` settings.
- Variables are lowercase, prefixed by type (`c`, `i`, `l`, `d`, `h`, `o`, `r`); globals are prefixed `g`, parameters
  `p` (`pcDb`), temp-tables `tt`, buffers `b`. Keywords are written in full, in lowercase.
- Tests: ABLUnit tests in `test/abl/unit/`, run by `test/integration/ablunit.test.ts`; protocol tests in
  `test/integration/*.test.ts`. A new library procedure needs an integration test.
