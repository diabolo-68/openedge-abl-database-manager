import type { MetricPoint, Thresholds } from './metrics';
import type { MonitorSample } from './types';

export type MonitorTab = 'charts' | 'users' | 'locks' | 'transactions' | 'areas' | 'params';

export type ToMonitor =
  | { type: 'init'; title: string; db: string; intervalSeconds: number; historyMinutes: number; thresholds: Thresholds; points: MetricPoint[]; paused: boolean }
  | { type: 'sample'; point: MetricPoint; sample: MonitorSample; warnings: string[] }
  | { type: 'paused'; paused: boolean }
  | { type: 'error'; message: string };

export type FromMonitor =
  | { type: 'ready' }
  | { type: 'pause'; paused: boolean }
  | { type: 'tab'; tab: MonitorTab }
  | { type: 'export' };
