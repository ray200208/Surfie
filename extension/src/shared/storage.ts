import type {
  ParkedItem,
  ParkingCategory,
  PendingParkingCapture,
  PersonaProfile,
  WorkflowRecipe,
} from './types';

export interface PandaStorageSchema {
  personas: PersonaProfile[];
  activePersonaId: 'college' | 'personal';
  workflows: WorkflowRecipe[];
  sitePreferences: Record<string, Record<string, string>>;
}

const STORAGE_KEY = 'pandapilot_local_vault_v1';

export const DEFAULT_PERSONAS: PersonaProfile[] = [
  {
    id: 'college',
    label: 'College Persona',
    fullName: 'Mithin Krishna PS',
    email: 'mithinkrishna25@ssn.edu.in',
    phone: '+91 98401 22450',
    institution: 'SSN College of Engineering, Chennai',
    usn: '3122255002067',
  },
  {
    id: 'personal',
    label: 'Personal Persona',
    fullName: 'Mithin Krishna',
    email: 'mithin.builds@gmail.com',
    phone: '+91 98401 22450',
    institution: 'Independent Developer',
    usn: '',
  },
];

export const DEFAULT_WORKFLOWS: WorkflowRecipe[] = [
  {
    id: 'ssn-lms-lab-upload',
    name: 'SSN LMS Weekly Lab Submission',
    urlPattern: '*://lms.ssn.edu.in/*',
    steps: [
      { selector: 'select#course_id', action: 'fill', value: 'CS304', label: 'Select Course' },
      { selector: 'input[type="checkbox"]#integrity_ack', action: 'check', label: 'Confirm Integrity Declaration' },
    ],
  },
];

const DEFAULT_STORAGE: PandaStorageSchema = {
  personas: DEFAULT_PERSONAS,
  activePersonaId: 'college',
  workflows: DEFAULT_WORKFLOWS,
  sitePreferences: {},
};

export async function getVaultState(): Promise<PandaStorageSchema> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return DEFAULT_STORAGE;
  }

  return new Promise((resolve) => {
    chrome.storage.local.get([STORAGE_KEY], (result) => {
      const saved = result[STORAGE_KEY] as Partial<PandaStorageSchema> | undefined;
      if (!saved) {
        chrome.storage.local.set({ [STORAGE_KEY]: DEFAULT_STORAGE });
        resolve(DEFAULT_STORAGE);
        return;
      }
      resolve({
        personas: saved.personas?.length ? saved.personas : DEFAULT_PERSONAS,
        activePersonaId: saved.activePersonaId ?? 'college',
        workflows: saved.workflows ?? DEFAULT_WORKFLOWS,
        sitePreferences: saved.sitePreferences ?? {},
      });
    });
  });
}

export async function setActivePersonaId(id: 'college' | 'personal'): Promise<PandaStorageSchema> {
  const current = await getVaultState();
  const next: PandaStorageSchema = { ...current, activePersonaId: id };
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
  }
  return next;
}

export async function saveWorkflowRecipe(recipe: WorkflowRecipe): Promise<WorkflowRecipe[]> {
  const current = await getVaultState();
  const filtered = current.workflows.filter((w) => w.id !== recipe.id);
  const nextWorkflows = [recipe, ...filtered];
  const next: PandaStorageSchema = { ...current, workflows: nextWorkflows };
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
  }
  return nextWorkflows;
}

export async function saveSitePreference(
  hostname: string,
  fieldKey: string,
  value: string
): Promise<void> {
  const current = await getVaultState();
  const hostMap = { ...(current.sitePreferences[hostname] ?? {}), [fieldKey]: value };
  const next: PandaStorageSchema = {
    ...current,
    sitePreferences: { ...current.sitePreferences, [hostname]: hostMap },
  };
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
  }
}

export async function deleteWorkflowRecipe(id: string): Promise<WorkflowRecipe[]> {
  const current = await getVaultState();
  const nextWorkflows = current.workflows.filter((w) => w.id !== id);
  const next: PandaStorageSchema = { ...current, workflows: nextWorkflows };
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
  }
  return nextWorkflows;
}

export async function saveAllWorkflowRecipes(workflows: WorkflowRecipe[]): Promise<WorkflowRecipe[]> {
  const current = await getVaultState();
  const next: PandaStorageSchema = { ...current, workflows };
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
  }
  return workflows;
}

// ==================== IDEA PARKING LOT STORAGE & REMINDERS ====================

export const PARKED_ITEMS_STORAGE_KEY = 'surfie_idea_parking_lot_v1';
export const PENDING_PARKING_KEY = 'surfie_pending_parking_capture_v1';
export const PARKING_ALARM_PREFIX = 'pp_park_';
export const PARKING_NOTIF_PREFIX = 'pp_park_notif_';

const VALID_PARKING_CATEGORIES = new Set<ParkingCategory>([
  'Shopping & Gifts',
  'Watch & Listen',
  'Read & Research',
  'Code & Tools',
  'Ideas & Inspiration',
  'Tasks & Deadlines',
  'Misc',
]);

function normalizeParkedItem(raw: unknown): ParkedItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<ParkedItem> & { text?: string };
  if (typeof obj.id !== 'string' || !obj.id) return null;

  // Preserve & upgrade legacy { id, text, createdAt } entries seamlessly
  if (typeof obj.text === 'string' && !obj.cleanTitle) {
    return {
      id: obj.id,
      url: '',
      pageTitle: 'Quick Note',
      mediaType: 'selection',
      capturedContent: obj.text,
      contextTranscript: obj.text,
      category: 'Misc',
      cleanTitle: obj.text.slice(0, 100),
      tags: [],
      reminder: { detected: false, dueIso: null, label: null },
      createdAt: typeof obj.createdAt === 'number' ? obj.createdAt : Date.now(),
    };
  }

  const category: ParkingCategory = VALID_PARKING_CATEGORIES.has(obj.category as ParkingCategory)
    ? (obj.category as ParkingCategory)
    : 'Misc';

  return {
    id: obj.id,
    url: typeof obj.url === 'string' ? obj.url : '',
    pageTitle: typeof obj.pageTitle === 'string' ? obj.pageTitle : '',
    mediaType: obj.mediaType ?? 'page',
    capturedContent: typeof obj.capturedContent === 'string' ? obj.capturedContent : '',
    contextTranscript: typeof obj.contextTranscript === 'string' ? obj.contextTranscript : '',
    ...(typeof obj.selectionText === 'string' ? { selectionText: obj.selectionText } : {}),
    ...(typeof obj.linkUrl === 'string' ? { linkUrl: obj.linkUrl } : {}),
    ...(typeof obj.srcUrl === 'string' ? { srcUrl: obj.srcUrl } : {}),
    ...(typeof obj.timestampSec === 'number' ? { timestampSec: obj.timestampSec } : {}),
    ...(typeof obj.selector === 'string' ? { selector: obj.selector } : {}),
    category,
    cleanTitle:
      typeof obj.cleanTitle === 'string' && obj.cleanTitle.trim()
        ? obj.cleanTitle.trim()
        : typeof obj.pageTitle === 'string' && obj.pageTitle.trim()
          ? obj.pageTitle.trim()
          : 'Parked item',
    tags: Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === 'string').slice(0, 3) : [],
    reminder: {
      detected: Boolean(obj.reminder?.detected),
      dueIso: typeof obj.reminder?.dueIso === 'string' ? obj.reminder.dueIso : null,
      label: typeof obj.reminder?.label === 'string' ? obj.reminder.label : null,
    },
    createdAt: typeof obj.createdAt === 'number' ? obj.createdAt : Date.now(),
  };
}

async function persistParkedItems(items: ParkedItem[]): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [PARKED_ITEMS_STORAGE_KEY]: items });
    return;
  }
  try {
    localStorage.setItem(PARKED_ITEMS_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage errors
  }
}

export async function getParkedItems(): Promise<ParkedItem[]> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([PARKED_ITEMS_STORAGE_KEY], (res) => {
        const raw = res[PARKED_ITEMS_STORAGE_KEY];
        const list = Array.isArray(raw) ? raw.map(normalizeParkedItem).filter((x): x is ParkedItem => x !== null) : [];
        resolve(list);
      });
    });
  }
  try {
    const raw = localStorage.getItem(PARKED_ITEMS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown[]) : [];
    return Array.isArray(parsed) ? parsed.map(normalizeParkedItem).filter((x): x is ParkedItem => x !== null) : [];
  } catch {
    return [];
  }
}

export async function saveParkedItem(item: ParkedItem): Promise<ParkedItem[]> {
  const existing = await getParkedItems();
  const next = [item, ...existing.filter((x) => x.id !== item.id)].slice(0, 200);
  await persistParkedItems(next);
  return next;
}

export async function deleteParkedItem(id: string): Promise<ParkedItem[]> {
  const existing = await getParkedItems();
  const next = existing.filter((x) => x.id !== id);
  await persistParkedItems(next);
  await cancelParkingReminderAlarm(id);
  return next;
}

export async function getPendingParkingCapture(): Promise<PendingParkingCapture | null> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([PENDING_PARKING_KEY], (res) => {
        const raw = res[PENDING_PARKING_KEY] as PendingParkingCapture | undefined;
        resolve(raw && typeof raw === 'object' ? raw : null);
      });
    });
  }
  try {
    const raw = localStorage.getItem(PENDING_PARKING_KEY);
    return raw ? (JSON.parse(raw) as PendingParkingCapture) : null;
  } catch {
    return null;
  }
}

export async function setPendingParkingCapture(capture: PendingParkingCapture | null): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    if (capture) {
      await chrome.storage.local.set({ [PENDING_PARKING_KEY]: capture });
    } else {
      await chrome.storage.local.remove([PENDING_PARKING_KEY]);
    }
    return;
  }
  try {
    if (capture) localStorage.setItem(PENDING_PARKING_KEY, JSON.stringify(capture));
    else localStorage.removeItem(PENDING_PARKING_KEY);
  } catch {
    // ignore storage errors
  }
}

export function parseReminderTimestampMs(dueIso: string | null | undefined): number | null {
  if (!dueIso) return null;
  const trimmed = dueIso.trim();
  const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const dt = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 9, 0, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

export async function scheduleParkingReminderAlarm(item: ParkedItem): Promise<void> {
  if (!item.reminder?.detected || !item.reminder.dueIso) return;
  if (typeof chrome === 'undefined' || !chrome.alarms?.create) return;
  const rawWhen = parseReminderTimestampMs(item.reminder.dueIso);
  if (rawWhen === null) return;
  const when = Math.max(Date.now() + 15_000, rawWhen);
  await chrome.alarms.create(`${PARKING_ALARM_PREFIX}${item.id}`, { when });
}

export async function cancelParkingReminderAlarm(itemId: string): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.alarms?.clear) return;
  try {
    await chrome.alarms.clear(`${PARKING_ALARM_PREFIX}${itemId}`);
  } catch {
    // ignore
  }
}

export function buildParkedDeepLinkUrl(item: Pick<ParkedItem, 'url' | 'timestampSec'>): string {
  const baseUrl = (item.url || '').trim();
  if (!baseUrl) return '';
  const sec = typeof item.timestampSec === 'number' && item.timestampSec > 0 ? Math.floor(item.timestampSec) : 0;
  if (!sec) return baseUrl;

  try {
    const parsed = new URL(baseUrl);
    if (parsed.hostname.includes('youtube.com') || parsed.hostname.includes('youtu.be')) {
      parsed.searchParams.set('t', String(sec));
      return parsed.toString();
    }
    parsed.hash = `t=${sec}`;
    return parsed.toString();
  } catch {
    return baseUrl;
  }
}
