# ABL review rules

Each rule has an id used in the review report. Examples are OpenEdge 12.x ABL.

## Contents
- E: Error handling
- T: Transactions and record locks
- M: Dynamic objects and memory
- S: Dynamic queries and security
- P: Portability and code pages
- Q: Performance
- C: Style and maintainability

## E: Error handling

**E1. Structured error handling everywhere.** Every procedure file and class starts with
`block-level on error undo, throw.` (or `routine-level` in old code). Without it, an error in an internal procedure is
only shown and execution goes on with half-done work.

**E2. `no-error` must be followed by a check.** After `no-error`, test `error-status:error`, `available`, `valid-handle`
or `compiler:error` on the next statement. Otherwise the error is swallowed silently.

```abl
/* wrong */
hBuffer:find-by-rowid(rRowid, exclusive-lock, no-wait) no-error.
hBuffer::Name = cName.
/* right */
hBuffer:find-by-rowid(rRowid, exclusive-lock, no-wait) no-error.
if hBuffer:locked then undo, throw new Progress.Lang.AppError("The record is locked by another user", 0).
if not hBuffer:available then undo, throw new Progress.Lang.AppError("The record no longer exists", 0).
```

**E3. Catch narrowly and never swallow.** A `catch e as Progress.Lang.Error` must handle, rethrow (`undo, throw e.`) or
translate the error. An empty catch block is a defect unless a comment explains why the error is harmless.

**E4. STOP conditions are not errors.** `STOP-AFTER` timeouts, `stop` and lost database connections raise
`Progress.Lang.Stop`, `Progress.Lang.StopAfter` or `Progress.Lang.LockConflict`. A server loop must catch them
separately (`catch s as Progress.Lang.Stop`), or one bad request ends the session.

**E5. Error messages say what failed, with values.** Use `substitute("Table '&1' not found in database '&2'", pcTable, pcDb)`.
A plain "error" or an error number alone is not enough.

**E6. `return error` vs `throw`.** In code that uses structured error handling, throw an `AppError`. Do not mix in
`return error "x"`: the caller only sees it with `run … no-error` plus `error-status`.

## T: Transactions and record locks

**T1. Reads use `no-lock`.** `find`, `for each`, `can-find` and query buffers that only read must say `no-lock`. A `find`
without a lock phrase takes a SHARE-LOCK, which blocks writers and can raise the lock to exclusive inside a transaction.

**T2. Exclusive locks: late, short, `no-wait`.** Fetch with `exclusive-lock no-wait no-error` inside the smallest
transaction, then handle `locked` (see E2). Never wait for a lock while serving a request: the client times out and the
lock queue grows.

**T3. Explicit and small transaction scope.** Wrap updates in `do transaction:` (or `do for bX transaction:`). A
transaction must never span a user wait, a socket read, a `pause` or a call to another session. Use
`transaction` / `program-name` to check the scope when unsure.

**T4. Strong buffer scope.** Define named buffers (`define buffer bCustomer for Customer.`) and scope them with
`do for bCustomer:` in procedures that update. Weakly scoped default buffers keep records and locks longer than the
block that uses them.

**T5. Release what the scope does not release.** After a `find … exclusive-lock` outside a strong-scoped block, the
record stays locked until the end of the transaction, and then share-locked. Use `release` or `find current … no-lock`
only when the scope cannot be tightened.

**T6. Undo semantics on purpose.** Variables are `no-undo` (C2). A temp-table that must roll back with the transaction is
deliberately defined without `no-undo`, with a comment.

## M: Dynamic objects and memory

**M1. Every `create` has a `delete object` in `finally`.** Buffers, queries, temp-tables, sockets, X-documents and
memptrs (`set-size(m) = 0`) are not garbage-collected. Delete them in a `finally` block, so they also go when an error
is thrown.

```abl
create query hQuery.
do on error undo, throw:
  hQuery:set-buffers(hBuffer).
  hQuery:query-prepare(cQuery).
  hQuery:query-open().
  /* … */
  finally:
    if valid-handle(hQuery) then delete object hQuery.
  end finally.
end.
```

**M2. Handles that outlive a request are tracked.** Long-lived handles (server-side cursors, persistent procedures) sit
in a temp-table or registry, with a limit and an eviction / close path. In `dd/query.p` that is `ttQuery` with
`giMaxOpen`.

**M3. Objects: no lingering cycles.** Class instances are garbage-collected, but circular references and objects held in
static or global variables are not. Release them by setting the references to `?` when done.

**M4. Temp files are deleted.** Generated programs and dump files in `session:temp-directory` are removed with
`os-delete` in `finally`.

## S: Dynamic queries and security

**S1. Never concatenate values into a query string.** Quote character values with `quoter()`. Pass numbers, dates and
logicals through `string()` with an explicit, locale-independent format, or use `iso-date`.

```abl
/* wrong: a name with a quote breaks the query, or injects a condition */
cWhere = "where Name = '" + pcName + "'".
/* right */
cWhere = substitute("where Name = &1", quoter(pcName)).
```

**S2. Validate identifiers against the schema.** Table, field and database names from the client are checked
(`connected()`, `_File` / `_Field` lookup, `buffer-field` returning `?`) before they reach `create buffer` or a query
string. Example: `checkDb` in `dd/query.p`.

**S3. Free-text WHERE clauses are deliberate.** A WHERE clause typed by the user (the ABL Database Manager query editor) is run in
a `query-prepare` inside `do on error undo, throw`, against one buffer, with `no-lock` and a time limit. It must
never run as code (`run value(…)` or a compiled program built from it), except in the code generator, which compiles
in a sandbox and never runs the result.

**S4. No secrets in logs, messages or files.** Do not log connect strings with `-P`, passwords, tokens or the `-param`
file. Delete files that contain them (the backend deletes its `-param` file at startup).

**S5. Least privilege.** Updates run only where the client allows them (read-only databases, `-RO`, metaschema). Check
`can-do` and `_Can-*` security when the code writes to protected tables.

## P: Portability and code pages

**P1. Escape backslashes with `~`.** On Unix (Linux, AIX, dev containers) a lone `\` in a string escapes the next
character: `"~\\"` (tilde, backslash, backslash) is an unterminated string on Linux. Write a backslash as `~\` and use
`/` in paths, which works on every platform. `test/unit/portability.test.ts` enforces this rule.

**P2. Paths.** Build paths with `/` and `session:temp-directory`. Never hard-code a drive (`C:`), and do not rely on `\`.
`os-command` with platform commands (`dir`, `copy`, `del`) is not portable: use `os-dir`, `os-copy`, `os-delete`,
`os-create-dir`.

**P3. Case-sensitive file names.** `run dd/query.p`, `{dd/json.i}` and propath entries must match the file names
exactly. They work on Windows even when they do not.

**P4. Locale independence.** Do not depend on `-E`, `-d`, `-numsep` / `-numdec` or the session date format. Use
`iso-date`, `session:numeric-format = "AMERICAN"` (set by `ddServer.p`) or explicit formats. Exchange decimals as
JSON numbers.

**P5. Code pages.** Data crosses `-cpinternal`, `-cpstream` and the database code page. Use `longchar` with
`fix-codepage` for UTF-8 JSON and `codepage-convert` at the boundaries. The character client cannot run with UTF-8
`-cpinternal` without DBE (error 3624).

**P6. Line endings.** ABL sources are stored with LF (`.gitattributes`). Do not add CRLF-only constructs, such as
multi-line strings that rely on `\r`.

## Q: Performance

**Q1. WHERE clauses that use an index.** Compare the leading index components with `=`, or a range on the last one
used. A function applied to an indexed field (`substring(Name, 1, 3) = …`, `string(CustNum) = …`) forces a table scan:
rewrite the condition, or `begins`. Use `xref` (`compile … xref`) to see `WHOLE-INDEX` scans.

**Q2. `can-find` to test existence.** Use `can-find` instead of `find … no-error` followed by `available` when no field is
read. It reads only the index.

**Q3. Client-server: `fields` / `except` and `no-lock`.** Over `-H/-S`, read only the needed fields
(`for each Customer fields(CustNum Name) no-lock`). Use `forward-only` queries and `query-tuning` when the order
allows.

**Q4. Batches, not everything.** Return large result sets in batches (`batchSize`, server-side cursor), with a limit. Do
not build a single JSON array of every row.

**Q5. No work inside loops that can move out.** Create buffer and query handles once outside the loop. Prepare a dynamic
query once and reopen it. Avoid `num-results` on queries that are not `preselect`.

**Q6. Large strings.** Use `longchar` and `JsonArray` / `JsonObject` instead of `character` concatenation beyond 32 KB.
Do not grow a character variable in a loop over all rows.

## C: Style and maintainability

**C1. Full keywords, lowercase, one statement per line.** `define variable`, not `def var`. Compiler options can enforce
this (`compile … options "require-full-keywords,require-field-qualifiers,require-full-names"`, OpenEdge 12).

**C2. `no-undo` and explicit types.** Every variable, parameter and temp-table is `no-undo` unless T6 applies. No `like`
on database fields for variables that do not mirror them.

**C3. Qualified field names.** `Customer.Name`, not `Name`, in code with more than one buffer
(`require-field-qualifiers`).

**C4. Naming.** Follow the repository prefixes (see SKILL.md). Names say what the variable holds (`cWhere`, not `c1`).

**C5. Small blocks with named ends.** `end procedure.`, `end function.`, `end method.`. Label nested loops that
use `leave` / `next` (`blkRows: repeat:` and `leave blkRows.`). An unlabeled `leave` exits the innermost iterating
block, which is not always the intended one.

**C6. Include files.** Each include is idempotent or guarded, and documents its `{&args}`. Includes contain no
`block-level` statement or main-block code.

**C7. Comments explain why.** A header comment per file lists the entry points, their parameters and results
(see `dd/query.p`). Comments do not repeat the code.

**C8. Tested.** A new or changed entry point has an integration test (`test/integration/*.test.ts`) or an ABLUnit test
(`test/abl/unit/`), including one failure case.
