import type { WorkflowRecipe, WorkflowSchedule } from '../../shared/types';
import { isSensitiveStep } from './replayEngine';

export const SCHEDULES_KEY = 'pandapilot_schedules_v1';
export const PENDING_TRIGGER_KEY = 'pandapilot_pending_schedule_v1';
export const ALARM_PREFIX = 'pp_sched_';

export const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export interface PendingScheduleTrigger {
  scheduleId: string;
  workflowId: string;
  workflowName: string;
  triggeredAt: number;
}

/** True if the workflow has any upload or non-sensitive fill step that the user may want to customize at run time. */
export function workflowHasEditableInputs(wf: WorkflowRecipe): boolean {
  return wf.steps.some((s) => s.action === 'upload' || (s.action === 'fill' && !isSensitiveStep(s)));
}

/** Compute the next epoch ms when `sched` should fire (strictly in the future). */
export function computeNextRunMs(sched: WorkflowSchedule, fromMs = Date.now()): number {
  if (sched.kind === 'interval') {
    const mins = Math.max(1, sched.intervalMinutes ?? 60);
    return fromMs + mins * 60_000;
  }

  const [hh, mm] = (sched.time || '09:00').split(':').map((n) => parseInt(n, 10) || 0);
  const base = new Date(fromMs);

  if (sched.kind === 'daily') {
    const cand = new Date(base);
    cand.setHours(hh, mm, 0, 0);
    if (cand.getTime() <= fromMs + 1000) cand.setDate(cand.getDate() + 1);
    return cand.getTime();
  }

  // weekly
  const allowed = new Set((sched.days && sched.days.length ? sched.days : [1, 5]).map((d) => d % 7));
  for (let offset = 0; offset <= 7; offset++) {
    const cand = new Date(base);
    cand.setDate(base.getDate() + offset);
    cand.setHours(hh, mm, 0, 0);
    if (allowed.has(cand.getDay()) && cand.getTime() > fromMs + 1000) {
      return cand.getTime();
    }
  }
  return fromMs + 24 * 60 * 60_000;
}

export function formatScheduleSummary(sched: WorkflowSchedule): string {
  if (sched.kind === 'interval') {
    const mins = Math.max(1, sched.intervalMinutes ?? 60);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h > 0 && m > 0) return `Every ${h}h ${m}m`;
    if (h > 0) return `Every ${h}h`;
    return `Every ${m}m`;
  }
  const t = sched.time || '09:00';
  if (sched.kind === 'daily') return `Daily at ${t}`;
  const days = (sched.days ?? [1, 5]).map((d) => DAY_LABELS[d] ?? '').filter(Boolean).join(', ');
  return `${days || 'Mon, Fri'} at ${t}`;
}

/** Format remaining time until `nextRunAt` as HH:MM:SS (or "Due now"). */
export function formatCountdown(nextRunAt?: number, nowMs = Date.now()): string {
  if (!nextRunAt) return '—';
  const diffSec = Math.max(0, Math.floor((nextRunAt - nowMs) / 1000));
  if (diffSec === 0) return 'Due now';
  const d = Math.floor(diffSec / 86400);
  const h = Math.floor((diffSec % 86400) / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return d > 0 ? `${d}d ${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}:${pad(s)}`;
}

export async function getSchedules(): Promise<WorkflowSchedule[]> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return [];
  const res = await chrome.storage.local.get(SCHEDULES_KEY);
  return (res[SCHEDULES_KEY] as WorkflowSchedule[] | undefined) ?? [];
}

export async function syncChromeAlarm(sched: WorkflowSchedule): Promise<number | undefined> {
  if (typeof chrome === 'undefined' || !chrome.alarms) return undefined;
  const alarmName = `${ALARM_PREFIX}${sched.id}`;
  await chrome.alarms.clear(alarmName);
  if (!sched.enabled) return undefined;
  const when = computeNextRunMs(sched);
  chrome.alarms.create(alarmName, { when });
  return when;
}

export async function saveSchedule(sched: WorkflowSchedule): Promise<WorkflowSchedule[]> {
  const nextRunAt = await syncChromeAlarm(sched);
  const updated: WorkflowSchedule = { ...sched, nextRunAt };
  const existing = await getSchedules();
  const next = [updated, ...existing.filter((s) => s.id !== updated.id)];
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [SCHEDULES_KEY]: next });
  }
  return next;
}

export async function deleteSchedule(id: string): Promise<WorkflowSchedule[]> {
  if (typeof chrome !== 'undefined' && chrome.alarms) {
    await chrome.alarms.clear(`${ALARM_PREFIX}${id}`);
  }
  const existing = await getSchedules();
  const next = existing.filter((s) => s.id !== id);
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [SCHEDULES_KEY]: next });
  }
  return next;
}

export async function getPendingTrigger(): Promise<PendingScheduleTrigger | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const res = await chrome.storage.local.get(PENDING_TRIGGER_KEY);
  return (res[PENDING_TRIGGER_KEY] as PendingScheduleTrigger | undefined) ?? null;
}

export async function clearPendingTrigger(): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.remove(PENDING_TRIGGER_KEY);
  }
}
