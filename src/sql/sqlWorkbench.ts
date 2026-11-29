/**
 * SQL editors: which database a .sql editor runs against, running statements (with :name parameters), the results
 * panels, the history, the CodeLens and the status bar item.
 */
import * as vscode from 'vscode';
import type { ProjectSession, SessionManager } from '../backend/sessionManager';
import type { Logger } from '../util/logger';
import { SqlConnection, SqlConnectionManager, sqlConfig } from './sqlConnections';
import type { SqlStatementOutcome } from './messages';
import { SqlHistory } from './sqlHistory';
import { SqlResultsPanel } from './sqlResultsPanel';
import { QPLAN_SQL, SqlStatement, blankComments, headerDatabase, parameterNames, parameterValue, parameters, splitStatements, sqlErrorHint, statementAt, statementKind } from './statements';
import type { SqlValue } from './sqlEngine';

export interface SqlDbRef {
  sessionId: string;
  db: string;
}

export interface RunRequest {
  uri?: string;
  /** run the statement at this offset */
  offset?: number;
  /** run every statement of the document */
  all?: boolean;
  /** parameter values instead of asking (tests, history) */
  parameters?: Record<string, string>;
  /** also show the query plan of each SELECT (_Sql_Qplan) */
  explain?: boolean;
}

export function isSqlDocument(doc: vscode.TextDocument | undefined): doc is vscode.TextDocument {
  return !!doc && (doc.languageId === 'sql' || /\.sql$/i.test(doc.fileName));
}

export class SqlWorkbench implements vscode.Disposable {
  private static readonly TARGETS = 'ablDbManager.sql.targets';
  readonly panels = new Map<string, SqlResultsPanel>();
  private readonly status: vscode.StatusBarItem;
  private readonly lensEmitter = new vscode.EventEmitter<void>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private cancelled = new Set<string>();
  private readonly running = new Set<string>();
  private readonly runEmitter = new vscode.EventEmitter<void>();
  /** statements were run (the history changed) */
  readonly onDidRun = this.runEmitter.event;

  constructor(
    readonly sessions: SessionManager,
    readonly connections: SqlConnectionManager,
    readonly history: SqlHistory,
    private readonly state: vscode.Memento,
    private readonly extensionUri: vscode.Uri,
    private readonly logger: Logger,
  ) {
    this.status = vscode.window.createStatusBarItem('ablDbManager.sqlTarget', vscode.StatusBarAlignment.Left, 50);
    this.status.name = 'ABL Database Manager: SQL database';
    this.status.command = 'ablDbManager.sql.selectDatabase';
    this.subscriptions.push(
      this.status,
      this.lensEmitter,
      this.runEmitter,
      vscode.window.onDidChangeActiveTextEditor(() => this.updateStatus()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document === vscode.window.activeTextEditor?.document) this.updateStatus();
      }),
      connections.onDidChange(() => this.updateStatus()),
      sessions.onDidChange(() => this.updateStatus()),
      vscode.languages.registerCodeLensProvider({ language: 'sql' }, { provideCodeLenses: (doc) => this.codeLenses(doc), onDidChangeCodeLenses: this.lensEmitter.event }),
    );
    this.updateStatus();
  }

  // ---- target database of an editor ----

  /** Every database of every project */
  allDatabases(): { session: ProjectSession; db: string }[] {
    return this.sessions.list().flatMap((s) => s.databases().map((d) => ({ session: s, db: d.name })));
  }

  private stored(uri: string): SqlDbRef | undefined {
    return this.state.get<Record<string, SqlDbRef>>(SqlWorkbench.TARGETS, {})[uri];
  }

  async setTarget(uri: string, ref: SqlDbRef | undefined): Promise<void> {
    const all = { ...this.state.get<Record<string, SqlDbRef>>(SqlWorkbench.TARGETS, {}) };
    if (ref) all[uri] = ref;
    else delete all[uri];
    // bounded: untitled editors come and go
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete all[k];
    await this.state.update(SqlWorkbench.TARGETS, all);
    this.updateStatus();
    this.lensEmitter.fire();
  }

  /** The database of a document: its -- @db header, else the one chosen for it, else the only database there is */
  targetOf(doc: vscode.TextDocument): { session: ProjectSession; db: string; from: 'header' | 'chosen' | 'only' } | undefined {
    const all = this.allDatabases();
    const header = headerDatabase(doc.getText());
    if (header) {
      const hit = all.find((x) => x.db.toLowerCase() === header.db.toLowerCase() && (!header.project || x.session.label.toLowerCase() === header.project.toLowerCase()));
      if (hit) return { ...hit, from: 'header' };
    }
    const ref = this.stored(doc.uri.toString());
    const chosen = ref && all.find((x) => x.session.id === ref.sessionId && x.db.toLowerCase() === ref.db.toLowerCase());
    if (chosen) return { ...chosen, from: 'chosen' };
    return all.length === 1 ? { ...all[0], from: 'only' } : undefined;
  }

  async pickTarget(doc: vscode.TextDocument): Promise<{ session: ProjectSession; db: string } | undefined> {
    const all = this.allDatabases();
    if (!all.length) throw new Error('No database: ABL Database Manager found no openedge-project.json connection or workspace database');
    const projects = new Set(all.map((x) => x.session.id)).size;
    const pick = await vscode.window.showQuickPick(
      all.map((x) => ({ label: x.db, description: projects > 1 ? x.session.label : undefined, detail: x.session.database(x.db)?.connect, x })),
      { placeHolder: `Database of ${doc.isUntitled ? 'this SQL editor' : vscode.workspace.asRelativePath(doc.uri)}` },
    );
    if (!pick) return undefined;
    await this.setTarget(doc.uri.toString(), { sessionId: pick.x.session.id, db: pick.x.db });
    return pick.x;
  }

  private updateStatus(): void {
    const doc = vscode.window.activeTextEditor?.document;
    if (!isSqlDocument(doc)) {
      this.status.hide();
      return;
    }
    const t = this.targetOf(doc);
    const c = t && this.connections.find(t.session.id, t.db);
    this.status.text = t ? `$(database) SQL: ${t.db}${c?.inTransaction ? ' $(circle-filled)' : ''}` : '$(database) SQL: choose a database';
    this.status.tooltip = t
      ? `ABL Database Manager runs this SQL on ${t.db} (${t.session.label})${t.from === 'header' ? ', from its -- @db line' : ''}${c ? `\nConnected as ${c.info.user} to ${c.target.url}` : ''}${c?.inTransaction ? '\nTransaction open: commit or roll back' : ''}\nClick to change`
      : 'Choose the database this SQL editor runs on';
    this.status.show();
  }

  private codeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    const lenses: vscode.CodeLens[] = [];
    const text = doc.getText();
    const statements = splitStatements(text);
    const t = this.targetOf(doc);
    const top = new vscode.Range(0, 0, 0, 0);
    lenses.push(new vscode.CodeLens(top, { title: `$(database) ${t ? t.db : 'Choose a database'}`, command: 'ablDbManager.sql.selectDatabase', arguments: [{ uri: doc.uri.toString() }] }));
    if (statements.length > 1) lenses.push(new vscode.CodeLens(top, { title: '▶ Run all', command: 'ablDbManager.sql.runAll', arguments: [{ uri: doc.uri.toString(), all: true }] }));
    for (const s of statements) {
      // on the first line that is code, not on a leading comment
      const code = blankComments(s.text);
      const first = s.start + (code.length - code.trimStart().length);
      const pos = doc.positionAt(first);
      lenses.push(new vscode.CodeLens(new vscode.Range(pos, pos), { title: '▶ Run', command: 'ablDbManager.sql.run', arguments: [{ uri: doc.uri.toString(), offset: first }] }));
    }
    return lenses;
  }

  // ---- running ----

  private panelFor(c: SqlConnection): SqlResultsPanel {
    let p = this.panels.get(c.key);
    if (p && p.connection !== c) {
      // the engine was restarted: a new panel for the new connection
      p.dispose();
      p = undefined;
    }
    if (!p) {
      p = new SqlResultsPanel(c, this.connections, this.extensionUri, this.logger);
      const panel = p;
      this.panels.set(c.key, panel);
      panel.onDidDispose(() => {
        if (this.panels.get(c.key) === panel) this.panels.delete(c.key);
      });
    } else p.reveal();
    return p;
  }

  /** The statements to run: the selection, every statement, or the statement under the cursor */
  statementsToRun(doc: vscode.TextDocument, req: RunRequest, selection?: vscode.Selection): SqlStatement[] {
    const text = doc.getText();
    if (req.all) return splitStatements(text);
    if (req.offset === undefined && selection && !selection.isEmpty) {
      const from = doc.offsetAt(selection.start);
      return splitStatements(doc.getText(selection)).map((s) => ({ ...s, start: s.start + from, end: s.end + from }));
    }
    const s = statementAt(text, req.offset ?? (selection ? doc.offsetAt(selection.active) : 0));
    return s ? [s] : [];
  }

  private async parameterValues(names: string[], given?: Record<string, string>): Promise<Record<string, string> | undefined> {
    const values: Record<string, string> = {};
    for (const name of names) {
      const preset = given && Object.keys(given).find((k) => k.toLowerCase() === name.toLowerCase());
      if (preset !== undefined) {
        values[name] = given![preset];
        continue;
      }
      const v = await vscode.window.showInputBox({
        title: `SQL parameter :${name}`,
        prompt: 'Value (numbers are sent as numbers; empty or ? for NULL)',
        value: this.history.parameterValue(name) ?? '',
        ignoreFocusOut: true,
      });
      if (v === undefined) return undefined;
      values[name] = v;
      await this.history.setParameterValue(name, v);
    }
    return values;
  }

  /** Runs statements of a SQL document; returns the outcomes (also used by the tests) */
  async run(doc: vscode.TextDocument, req: RunRequest, selection?: vscode.Selection): Promise<SqlStatementOutcome[] | undefined> {
    const statements = this.statementsToRun(doc, req, selection);
    if (!statements.length) {
      void vscode.window.showInformationMessage('ABL Database Manager: no SQL statement to run here');
      return undefined;
    }
    const t = this.targetOf(doc) ?? (await this.pickTarget(doc));
    if (!t) return undefined;
    const c = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `Connecting SQL to ${t.db}…` }, () => this.connections.get(t.session, t.db));
    if (this.running.has(c.key)) throw new Error(`A statement is still running on ${c.db}: wait or cancel it first`);
    const panel = this.panelFor(c);
    // with Explain, the plan of each SELECT is one more outcome
    const batch = panel.startBatch(statements.length + (req.explain ? statements.filter((s) => statementKind(s.text) === 'SELECT').length : 0));
    const outcomes: SqlStatementOutcome[] = [];
    const cfg = sqlConfig();
    const stopOnError = vscode.workspace.getConfiguration('ablDbManager.sql').get<boolean>('stopOnError', true);
    this.running.add(c.key);
    this.cancelled.delete(c.key);
    void vscode.commands.executeCommand('setContext', 'ablDbManager.sqlRunning', true);
    let cancelled = false;
    try {
      for (let i = 0; i < statements.length; i++) {
        const s = statements[i];
        const names = parameterNames(s.text);
        const values = names.length ? await this.parameterValues(names, req.parameters) : {};
        if (!values) {
          cancelled = true;
          break;
        }
        const p = parameters(s.text);
        const bound: SqlValue[] = p.names.map((n) => parameterValue(values[n] ?? ''));
        const outcome: SqlStatementOutcome = { index: outcomes.length, statement: s.text };
        const started = Date.now();
        try {
          outcome.result = await c.engine.execute(p.sql, { params: bound, maxRows: cfg.maxRows, check: blankComments(s.text) });
          const changes = statementKind(s.text) !== 'SELECT' && statementKind(s.text) !== 'VALUES';
          c.autoCommit = outcome.result.autoCommit;
          if (changes && !c.autoCommit && !c.inTransaction) {
            c.inTransaction = true;
            this.connections.markChanged(c);
          }
        } catch (e) {
          const message = (e as Error).message;
          outcome.error = { message, sqlState: (e as { sqlState?: string }).sqlState, hint: sqlErrorHint(message) };
        }
        outcomes.push(outcome);
        panel.addOutcome(batch, outcome);
        if (req.explain && outcome.result && statementKind(s.text) === 'SELECT') {
          const plan: SqlStatementOutcome = { index: outcomes.length, statement: `-- plan of: ${s.text}` };
          try {
            plan.result = await c.engine.execute(QPLAN_SQL, { maxRows: 1000 });
          } catch (e) {
            plan.error = { message: (e as Error).message, hint: 'The plan is read from the _Sql_Qplan virtual system table.' };
          }
          outcomes.push(plan);
          panel.addOutcome(batch, plan);
        }
        const r = outcome.result;
        await this.history.add({
          sql: s.text,
          project: c.session.label,
          sessionId: c.session.id,
          db: c.db,
          time: new Date(started).toISOString(),
          durationMs: r?.durationMs ?? Date.now() - started,
          rows: r ? (r.kind === 'rows' ? r.rows.length : r.count) : 0,
          ok: !outcome.error,
          error: outcome.error?.message,
        });
        if (this.cancelled.has(c.key)) {
          cancelled = true;
          break;
        }
        if (outcome.error && stopOnError) break;
      }
    } finally {
      this.running.delete(c.key);
      void vscode.commands.executeCommand('setContext', 'ablDbManager.sqlRunning', this.running.size > 0);
      panel.endBatch(batch, cancelled);
      this.runEmitter.fire();
    }
    return outcomes;
  }

  async cancel(c: SqlConnection): Promise<boolean> {
    if (!this.running.has(c.key)) return false;
    this.cancelled.add(c.key);
    return c.engine.cancel();
  }

  isRunning(c: SqlConnection): boolean {
    return this.running.has(c.key);
  }

  async endTransaction(c: SqlConnection, commit: boolean): Promise<void> {
    if (commit) await c.engine.commit();
    else await c.engine.rollback();
    c.inTransaction = false;
    this.connections.markChanged(c);
    this.logger.info(`SQL ${commit ? 'commit' : 'rollback'} on ${c.db}`);
  }

  async setAutoCommit(c: SqlConnection, value: boolean): Promise<void> {
    if (value && c.inTransaction) {
      const choice = await vscode.window.showWarningMessage(`${c.db} has changes that are not committed. Auto-commit commits them.`, { modal: true }, 'Commit', 'Roll back');
      if (!choice) {
        this.connections.markChanged(c);
        return;
      }
      await this.endTransaction(c, choice === 'Commit');
    }
    await c.engine.setAutoCommit(value);
    c.autoCommit = value;
    this.connections.markChanged(c);
  }

  dispose(): void {
    for (const p of this.panels.values()) p.dispose();
    for (const s of this.subscriptions) s.dispose();
  }
}
