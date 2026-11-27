import type { ToWebview } from '../src/data/messages';
import { HostApi, TableView } from './tableView';

declare function acquireVsCodeApi(): HostApi;

const host = acquireVsCodeApi();
const root = document.getElementById('app')!;
const view = new TableView(root, host);
(window as unknown as { ddView: TableView }).ddView = view;
window.addEventListener('message', (e: MessageEvent<ToWebview>) => view.receive(e.data));
host.postMessage({ type: 'ready' });
