import type { MetricPoint, Thresholds } from './metrics';
import type { MonitorSample } from './types';
import type { Drill, UserOptions } from './userActivity';

export const MONITOR_TABS = ['charts', 'tables', 'userActivity', 'users', 'locks', 'transactions', 'areas', 'params'] as const;
export type MonitorTab = (typeof MONITOR_TABS)[number];

export function isMonitorTab(t: unknown): t is MonitorTab {
  return typeof t === 'string' && (MONITOR_TABS as readonly string[]).includes(t);
}

/** Refresh intervals offered in the monitor toolbar (seconds) */
export const REFRESH_CHOICES = [1, 2, 5, 10, 15, 30, 60] as const;
export const MAX_REFRESH_SECONDS = 3600;

/** A refresh interval from the webview or the settings: whole seconds, 1 to 3600; anything else is refused */
export function refreshSeconds(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_REFRESH_SECONDS ? v : undefined;
}

/** 5 → "5 s", 60 → "1 min", 90 → "90 s" */
export function refreshLabel(seconds: number): string {
  return seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`;
}

export type ToMonitor =
  | { type: 'init'; title: string; db: string; intervalSeconds: number; historyMinutes: number; thresholds: Thresholds; points: MetricPoint[]; paused: boolean; topTables: number; userOptions: UserOptions }
  | { type: 'sample'; point: MetricPoint; sample: MonitorSample; warnings: string[] }
  | { type: 'paused'; paused: boolean }
  | { type: 'interval'; seconds: number }
  | { type: 'topTables'; count: number }
  | { type: 'userOptions'; options: UserOptions }
  | { type: 'error'; message: string };

export type FromMonitor =
  | { type: 'ready' }
  | { type: 'pause'; paused: boolean }
  | { type: 'interval'; seconds: number }
  | { type: 'tab'; tab: MonitorTab }
  | { type: 'topTables'; count: number }
  | { type: 'openTable'; table: string }
  | { type: 'userOptions'; options: Partial<UserOptions> }
  /** drill-down of the User activity page; none: back to all users */
  | { type: 'drill'; drill?: Drill }
  | { type: 'export' };
