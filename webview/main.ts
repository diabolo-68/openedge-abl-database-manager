import type { ToEditor, ToWebview } from '../src/data/messages';
import { EditorHost, EditorView } from './editorView';
import { MonitorHost, MonitorView } from './monitorView';
import type { ToMonitor } from '../src/monitor/messages';
import { HostApi, TableView } from './tableView';
import { LogHost, LogView } from './logView';
import { DbanalysHost, DbanalysView } from './dbanalysView';
import type { ToDbanalys } from '../src/dbadmin/dbanalysPanel';
import type { ToLog } from '../src/logs/messages';
import { SqlHost, SqlResultsView } from './sqlResultsView';
import type { ToSql } from '../src/sql/messages';

declare function acquireVsCodeApi(): HostApi & EditorHost & MonitorHost & LogHost & DbanalysHost & SqlHost;

const host = acquireVsCodeApi();
const root = document.getElementById('app')!;
if (root.dataset.view === 'sql') {
  const view = new SqlResultsView(root, host);
  (window as unknown as { ddView: SqlResultsView }).ddView = view;
  window.addEventListener('message', (e: MessageEvent<ToSql>) => view.receive(e.data));
} else if (root.dataset.view === 'dbanalys') {
  const view = new DbanalysView(root, host);
  (window as unknown as { ddView: DbanalysView }).ddView = view;
  window.addEventListener('message', (e: MessageEvent<ToDbanalys>) => view.receive(e.data));
} else if (root.dataset.view === 'log') {
  const view = new LogView(root, host);
  (window as unknown as { ddView: LogView }).ddView = view;
  window.addEventListener('message', (e: MessageEvent<ToLog>) => view.receive(e.data));
} else if (root.dataset.view === 'monitor') {
  const view = new MonitorView(root, host);
  (window as unknown as { ddView: MonitorView }).ddView = view;
  window.addEventListener('message', (e: MessageEvent<ToMonitor>) => view.receive(e.data));
} else if (root.dataset.view === 'editor') {
  const view = new EditorView(root, host);
  (window as unknown as { ddView: EditorView }).ddView = view;
  window.addEventListener('message', (e: MessageEvent<ToEditor>) => view.receive(e.data));
} else {
  const view = new TableView(root, host);
  (window as unknown as { ddView: TableView }).ddView = view;
  window.addEventListener('message', (e: MessageEvent<ToWebview>) => view.receive(e.data));
}
host.postMessage({ type: 'ready' });
