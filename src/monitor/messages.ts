import type { MetricPoint, Thresholds } from './metrics';
import type { MonitorSample } from './types';

export const MONITOR_TABS = ['charts', 'users', 'locks', 'transactions', 'areas', 'params'] as const;
export type MonitorTab = (typeof MONITOR_TABS)[number];

export function isMonitorTab(t: unknown): t is MonitorTab {
  return typeof t === 'string' && (MONITOR_TABS as readonly string[]).includes(t);
}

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
