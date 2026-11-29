# VS Code extension rules

Rule ids are used in the review report.

## Contents
- S: Security
- W: Webviews
- V: VS Code API
- P: Platforms and remote

## S: Security

**S1. No shell, no string commands.** Start processes with `spawn` / `execFile` and an argument array. Never use
`exec` or `shell: true` with values that come from settings, files, the user or the database. The only exception is a
Windows `.bat` / `.cmd` with fixed arguments.

**S2. Secrets only in `SecretStorage`.** Passwords and tokens are never stored in settings, `globalState`, files or
`openedge-project.json`. They never appear in logs, error messages, tooltips or the output channel (use
`maskPassword()`). Check that the log line of a spawned command shows no `-P` value.

**S3. Untrusted input is validated.** Treat everything from webview messages, workspace files (a cloned repository
can be malicious), the backend and settings as untrusted. Parse JSON in `try`, and check types and ranges before use.

**S4. Workspace trust.** Code that runs programs named by the workspace (propath procedures, hooks, startup
procedures) respects `vscode.workspace.isTrusted` and the `capabilities.untrustedWorkspaces` declaration in
`package.json`.

**S5. Local sockets.** Servers listen on `127.0.0.1` (not `0.0.0.0`) on a random port. The client proves itself with a
random token that the server compares before it accepts requests.

**S6. Destructive actions are confirmed.** Delete, load and update-many actions ask for confirmation (modal) unless a
test argument says otherwise, and they respect read-only connections.

## W: Webviews

**W1. Strict CSP with a nonce.** `default-src 'none'`. Scripts only with `'nonce-…'` (a new random nonce per render).
Styles from `webview.cspSource`. `localResourceRoots` limited to `dist/` and `media/`.

**W2. No HTML from data.** Never set `innerHTML`, `outerHTML` or `insertAdjacentHTML`, and never write `document.write`
with values. Use `textContent` and the `h()` helper. Values in the extension-built HTML (`panel.webview.html`) are
escaped.

**W3. No inline handlers.** No `onclick="…"` attributes and no `javascript:` URLs (the CSP blocks them anyway). Attach
listeners in code.

**W4. Messages are typed both ways.** Every message type exists in `src/data/messages.ts`, is handled on the other side
and is validated there. A message that would update data checks `readOnly` on the extension side too, not only in
the webview.

**W5. State survives hiding and reloading.** Keep per-view state in `getState` / `setState` and restore it in the
constructor. `retainContextWhenHidden` is used on purpose, for panels whose live state cannot be rebuilt.

**W6. Accessible and themable UI.** Interactive elements are buttons or inputs with labels (`aria-label`,
`aria-pressed`, `role="grid"` / `listbox` / `option`). Colours come from `--vscode-*` variables. The UI works with
the keyboard alone.

## V: VS Code API

**V1. Contributions and code agree.** Every `registerCommand` has a `contributes.commands` entry, and the reverse is
true. Internal commands are hidden from the palette (`"when": "false"`). Each setting read with `getConfiguration`
is declared in `contributes.configuration`, with type, default and description, and the README settings table
lists it. `test/unit/manifest.test.ts` checks part of this.

**V2. Correct `when` clauses.** Menu `when` clauses match the real `contextValue`s and context keys. Regexes are
anchored (`viewItem =~ /^table/`). Mind items whose names share a prefix (`table` vs `tables`).

**V3. Settings read when used.** Read configuration at the time of use, or listen to
`onDidChangeConfiguration(e => e.affectsConfiguration('ablDbManager.x'))`. Do not cache it forever at activation.

**V4. `Uri`, not strings, for workspace files.** Use `vscode.Uri.file` / `joinPath` and `asWebviewUri`. Open documents
with `vscode.open` or `showTextDocument`. Never assume `file:` for workspace folders (virtual workspaces) unless the
extension declares that it needs them.

**V5. State stores.** Use `globalState` / `workspaceState` through `CachedStore` (VS Code can return a stale value right
after an update). Values are JSON-serialisable and small. Large data goes in `globalStorageUri` files.

**V6. User-facing text.** Messages start with the extension name (`ABL Database Manager: …`), say what to do next, and use
modal dialogs only for confirmations. Progress uses `withProgress`. Quick picks and input boxes have a `title` or
`placeHolder` and validate their input.

**V7. Tree views.** Each `getTreeItem` returns a new `TreeItem` with a stable `id` when the expansion state must survive a
refresh. `getChildren` handles errors by returning a message node, not by throwing. Refresh only the changed node
when possible.

**V8. API compatibility.** APIs used exist in the minimum `engines.vscode` version. Proposed APIs are not used.

## P: Platforms and remote

**P1. The extension runs where the workspace is.** With `extensionKind: ["workspace"]`, the code runs on Windows, Linux,
macOS, in dev containers, on WSL and over SSH. Do not assume the UI machine's OS, paths or tools (`vscode.env.remoteName`
tells which side it is).

**P2. Paths.** Use `path.join` / `path.resolve` and never concatenate with `\` or `/`. Choose `path.win32` / `path.posix`
from an injected `platform` when the logic depends on the platform, so both cases get unit tests. File names are
case-sensitive on Linux, and paths from configuration files may have been written on another OS (`platformPath()`).

**P3. Executables.** No `.exe` / `.bat` suffix outside a `platform === 'win32'` branch. Find tools under `$DLC/bin`.
Windows-only programs (`prowin`, `cmd.exe`) are behind a platform check with a Linux alternative.

**P4. Environment.** Pass the variables a child needs explicitly (`DLC`, `TERM`, `PROPATH`). Do not rely on the user's
shell profile. Remember that the integrated terminal sets `TERM` itself (see `inTerminal()`).

**P5. Line endings and encodings.** Read with an explicit encoding (`'utf8'`). Handle `\r\n` and `\n` in input. Write
LF unless the format requires CRLF.

**P6. Scripts and tooling.** npm scripts and VS Code tasks use cross-platform commands (`node`, `npm`), with
Windows-specific variants under `"windows": {…}`. Shell scripts are executable (`git update-index --chmod=+x`) and use
LF. `test/unit/portability.test.ts` enforces this.
