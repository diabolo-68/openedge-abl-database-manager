import type { ToEditor, ToWebview } from '../src/data/messages';
import { EditorHost, EditorView } from './editorView';
import { HostApi, TableView } from './tableView';

declare function acquireVsCodeApi(): HostApi & EditorHost;

const host = acquireVsCodeApi();
const root = document.getElementById('app')!;
if (root.dataset.view === 'editor') {
  const view = new EditorView(root, host);
  (window as unknown as { ddView: EditorView }).ddView = view;
  window.addEventListener('message', (e: MessageEvent<ToEditor>) => view.receive(e.data));
} else {
  const view = new TableView(root, host);
  (window as unknown as { ddView: TableView }).ddView = view;
  window.addEventListener('message', (e: MessageEvent<ToWebview>) => view.receive(e.data));
}
host.postMessage({ type: 'ready' });
