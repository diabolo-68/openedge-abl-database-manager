# TypeScript rules

Rule ids are used in the review report.

## Contents
- L: Type safety
- A: Async and errors
- R: Resources
- X: Performance
- T: Tests

## L: Type safety

**L1. No `any`.** Use `unknown` for untrusted data (JSON, webview messages, backend results) and narrow it with type
guards. `as SomeType` on untrusted data is a cast, not a check.

**L2. No unjustified non-null assertions.** `x!` is acceptable only when an invariant guarantees the value, with a
comment or an obvious preceding check. Prefer an early return or a thrown error with a message.

**L3. Discriminated unions and exhaustive switches.** Message and node types are unions with a `type` / `kind` tag.
A `switch` over them handles every case, or ends with a `default` that assigns the value to `never` when a missing case
must not compile.

```ts
switch (msg.type) {
  case 'run': …; break;
  case 'more': …; break;
  default: {
    const unexpected: never = msg;
    throw new Error(`unknown message ${JSON.stringify(unexpected)}`);
  }
}
```

**L4. Precise types at the boundaries.** Exported functions declare their return types. Settings are read with a type
and a default (`get<number>('batchSize', 200)`). Optional properties are optional (`?`), not `| undefined`
added afterwards.

**L5. Immutability by default.** `const`, `readonly` fields and `ReadonlyArray` for data that must not change. Copy
before mutating something received (`{ ...layout }`, `[...list]`).

**L6. Narrow imports.** Use `import type` for types only. Import no Node or `vscode` module into webview code: it is
bundled for the browser. Keep `vscode` out of pure modules, so they can be unit-tested.

**L7. Errors are `Error` instances.** Throw `Error` (or a subclass with extra fields, like `FilterError`), never a
string. In `catch (e)`, `e` is `unknown`: read `(e as Error).message` only after `e instanceof Error`, or fall back to
`String(e)`.

**L8. No dead code or unused exports.** `noUnusedLocals` catches locals. Also look for exported functions that nothing
imports, commented-out code and TODOs without an issue.

## A: Async and errors

**A1. No floating promises.** Every promise is awaited, returned or explicitly discarded with `void` plus an error
handler (`void p.catch(log)`). An unhandled rejection in the extension host is lost or kills a test.

**A2. Errors reach the user once, with context.** Commands catch at the top (`wrap()`) and show one message that says
what failed and why (`ABL Database Manager: cannot connect s2k: …`). Lower layers throw. They neither show messages nor swallow
errors.

**A3. `catch` blocks do something.** Handle, rethrow with context, or log with the reason. `catch {}` is allowed only
for an expected, harmless failure, with a comment (`/* already stopped */`).

**A4. Serialise what must not overlap.** Requests that share a server-side cursor or a session run one after another
(`enqueue` in `TablePanel`). Look for races: two `run`s in flight, a `more` after a new `run`, an update after
`dispose`.

**A5. Timeouts and cancellation.** Waits for external processes or sockets have a timeout, and clear it on success
(`clearTimeout`, or close the losing side of a `Promise.race`). Long operations accept a `CancellationToken` or
can be stopped.

**A6. Async in constructors and event handlers.** Constructors do not start unawaited async work without catching its
errors. `onDid…` handlers that are async catch their own errors.

**A7. Disposed objects stay quiet.** After `dispose()`, callbacks must not post messages, fire events or touch the
webview (check a `disposed` flag).

## R: Resources

**R1. Every disposable is disposed.** `registerCommand`, `onDid…` subscriptions, `EventEmitter`s, file watchers,
status bar items, webview panels and terminals are pushed to `context.subscriptions` or disposed by their owner's
`dispose()`.

**R2. Child processes end.** A spawned process is killed on dispose or deactivate. Its `exit` and `error` events are
handled, and its pipes are drained or set to `'ignore'` (a full pipe blocks the child).

**R3. Sockets and servers close.** `server.close()` or `socket.destroy()` on every path, including startup failures and
timeouts.

**R4. Temporary files are removed** after use (or put in `globalStorageUri` / `os.tmpdir()` with a clean-up). Files that
hold secrets or tokens are created with `mode: 0o600` and deleted after reading.

**R5. Caches are bounded or invalidated.** Schema caches are cleared on reconnect, history lists are capped, panels
are removed from registries on dispose.

## X: Performance

**X1. Nothing slow on the extension host's hot paths.** No synchronous file I/O, `execSync` or busy loops in code that
runs per keystroke, per tree expansion or per message. Startup work is lazy (`activationEvents`, backends started
on first use).

**X2. Batch the DOM.** Build rows in a `DocumentFragment`. Do not re-render the whole grid for a selection change.
Debounce input that triggers backend work.

**X3. Bounded data.** Load rows in batches, keep a limit (`maxLoadedRows`), and stream exports instead of building
huge strings.

**X4. No repeated expensive work.** Compute regexes, schema lookups and `JSON.stringify` comparisons once, outside the
loops.

## T: Tests

**T1. New behaviour has tests at the right level.** Pure logic goes in unit tests (vitest), DOM behaviour in jsdom unit
tests, backend contracts in integration tests, commands and UI flows in e2e tests.

**T2. Deterministic tests.** Fake timers instead of `sleep`. `waitFor(condition)` instead of fixed delays in e2e. No
dependency on test order, the current date or the locale.

**T3. Tests assert behaviour, not implementation.** Check what the user or the caller observes (messages posted,
results, DOM), not private fields.

**T4. Failure cases too.** Each feature has at least one test of the error path: bad input, a missing database, a locked
record.

**T5. Tests clean up.** Restore settings, delete created data and dispose panels in `after` / `afterEach`. Every
OpenEdge suite starts from a fresh database copy.

**T6. Snapshots are reviewed.** Updated snapshot files (`__snapshots__`) are part of the review. A snapshot change
without an intended behaviour change is a defect.
