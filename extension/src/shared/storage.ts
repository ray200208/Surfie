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

const STORAGE_KEY = 'pandapilot_local_vault_v2';
const LEGACY_STORAGE_KEY = 'pandapilot_local_vault_v1';

const LEGACY_PRESET_EMAILS = new Set([
  'mithinkrishna25@ssn.edu.in',
  'mithin.builds@gmail.com',
]);

export const DEFAULT_PERSONAS: PersonaProfile[] = [
  {
    id: 'college',
    label: 'College / Work',
    fullName: '',
    email: '',
    phone: '',
    institution: '',
    usn: '',
  },
  {
    id: 'personal',
    label: 'Personal',
    fullName: '',
    email: '',
    phone: '',
    institution: '',
    usn: '',
  },
];

export const DAILY_BRIEFING_ID = 'daily-briefing';

export const DEFAULT_WORKFLOWS: WorkflowRecipe[] = [
  {
    id: DAILY_BRIEFING_ID,
    name: 'Daily Briefing',
    urlPattern: 'Weather • Calendar • Classroom',
    steps: [
      {
        selector: '__briefing_weather__',
        action: 'click',
        label: 'Check Weather (Precipitation & Next 3h Rating)',
      },
      {
        selector: '__briefing_calendar__',
        action: 'click',
        label: "Check Today's Schedule (Google Calendar)",
      },
      {
        selector: '__briefing_classroom__',
        action: 'click',
        label: 'Check Assignment Deadlines (Google Classroom)',
      },
    ],
  },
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

export function isPersonaEmpty(persona: PersonaProfile | undefined): boolean {
  if (!persona) return true;
  return !(
    persona.fullName.trim() ||
    persona.email.trim() ||
    persona.phone.trim() ||
    (persona.institution ?? '').trim() ||
    (persona.usn ?? '').trim()
  );
}

function readLocalFallback(): PandaStorageSchema | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as PandaStorageSchema) : null;
  } catch {
    return null;
  }
}

function writeLocalFallback(state: PandaStorageSchema): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors in non-extension contexts.
  }
}

async function getChromeProfileEmail(): Promise<string> {
  try {
    const identity = (chrome as unknown as {
      identity?: {
        getProfileUserInfo?: (cb: (info: { email?: string }) => void) => void;
      };
    }).identity;
    if (!identity?.getProfileUserInfo) return '';
    return await new Promise<string>((resolve) => {
      identity.getProfileUserInfo!((info) => resolve(info?.email?.trim() ?? ''));
    });
  } catch {
    return '';
  }
}

function normalizePersonas(savedPersonas?: PersonaProfile[]): PersonaProfile[] {
  if (!savedPersonas?.length) return DEFAULT_PERSONAS.map((p) => ({ ...p }));
  return DEFAULT_PERSONAS.map((fallback) => {
    const match = savedPersonas.find((p) => p.id === fallback.id);
    if (!match) return { ...fallback };
    // Strip legacy hardcoded demo preset so every device starts with its own real details
    if (LEGACY_PRESET_EMAILS.has(match.email.trim().toLowerCase())) {
      return { ...fallback };
    }
    return { ...fallback, ...match };
  });
}

export async function getVaultState(): Promise<PandaStorageSchema> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return readLocalFallback() ?? DEFAULT_STORAGE;
  }

  return new Promise((resolve) => {
    chrome.storage.local.get([STORAGE_KEY, LEGACY_STORAGE_KEY], async (result) => {
      const savedV2 = result[STORAGE_KEY] as Partial<PandaStorageSchema> | undefined;
      const savedLegacy = result[LEGACY_STORAGE_KEY] as Partial<PandaStorageSchema> | undefined;
      const saved = savedV2 ?? savedLegacy;

      let personas = normalizePersonas(saved?.personas);
      // If both profiles are empty, seed email from the signed-in Chrome profile if permitted
      if (personas.every(isPersonaEmpty)) {
        const chromeEmail = await getChromeProfileEmail();
        if (chromeEmail) {
          personas = personas.map((p) => (p.id === 'personal' ? { ...p, email: chromeEmail } : p));
        }
      }
      const savedWorkflows = saved?.workflows ?? DEFAULT_WORKFLOWS;
      const workflows = savedWorkflows.some((w) => w.id === DAILY_BRIEFING_ID)
        ? savedWorkflows.map((w) => (w.id === DAILY_BRIEFING_ID ? DEFAULT_WORKFLOWS[0] : w))
        : [DEFAULT_WORKFLOWS[0], ...savedWorkflows];

      const hydrated: PandaStorageSchema = {
        personas,
        activePersonaId: saved?.activePersonaId ?? 'college',
        workflows,
        sitePreferences: saved?.sitePreferences ?? {},
      };

      if (!savedV2) {
        chrome.storage.local.set({ [STORAGE_KEY]: hydrated });
      }
      resolve(hydrated);
    });
  });
}

async function persistVaultState(next: PandaStorageSchema): Promise<PandaStorageSchema> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
  } else {
    writeLocalFallback(next);
  }
  return next;
}

export async function setActivePersonaId(id: 'college' | 'personal'): Promise<PandaStorageSchema> {
  const current = await getVaultState();
  return persistVaultState({ ...current, activePersonaId: id });
}

export async function savePersonaProfile(updatedProfile: PersonaProfile): Promise<PandaStorageSchema> {
  const current = await getVaultState();
  const personas = current.personas.map((persona) =>
    persona.id === updatedProfile.id
      ? {
          ...persona,
          fullName: updatedProfile.fullName.trim(),
          email: updatedProfile.email.trim(),
          phone: updatedProfile.phone.trim(),
          institution: (updatedProfile.institution ?? '').trim(),
          usn: (updatedProfile.usn ?? '').trim(),
        }
      : persona
  );
  return persistVaultState({ ...current, personas });
}

/**
 * Fill any blank fields on the active device vault profile from values the user
 * just confirmed in Focus Mode, so future forms auto-fill with their real details.
 */
export async function mergeMissingPersonaDetails(
  personaId: 'college' | 'personal',
  patch: Partial<Pick<PersonaProfile, 'fullName' | 'email' | 'phone' | 'institution' | 'usn'>>
): Promise<PandaStorageSchema> {
  const current = await getVaultState();
  let changed = false;
  const personas = current.personas.map((persona) => {
    if (persona.id !== personaId) return persona;
    const next = { ...persona };
    (['fullName', 'email', 'phone', 'institution', 'usn'] as const).forEach((key) => {
      const existingVal = (next[key] ?? '').trim();
      const incomingVal = (patch[key] ?? '').trim();
      if (!existingVal && incomingVal) {
        next[key] = incomingVal;
        changed = true;
      }
    });
    return next;
  });
  if (!changed) return current;
  return persistVaultState({ ...current, personas });
}

export async function saveWorkflowRecipe(recipe: WorkflowRecipe): Promise<WorkflowRecipe[]> {
  const current = await getVaultState();
  const filtered = current.workflows.filter((w) => w.id !== recipe.id);
  const nextWorkflows = [recipe, ...filtered];
  await persistVaultState({ ...current, workflows: nextWorkflows });
  return nextWorkflows;
}

export async function saveSitePreference(
  hostname: string,
  fieldKey: string,
  value: string
): Promise<void> {
  const current = await getVaultState();
  const hostMap = { ...(current.sitePreferences[hostname] ?? {}), [fieldKey]: value };
  await persistVaultState({
    ...current,
    sitePreferences: { ...current.sitePreferences, [hostname]: hostMap },
  });
}

export async function deleteWorkflowRecipe(id: string): Promise<WorkflowRecipe[]> {
  const current = await getVaultState();
  const nextWorkflows = current.workflows.filter((w) => w.id !== id);
  await persistVaultState({ ...current, workflows: nextWorkflows });
  return nextWorkflows;
}

export async function saveAllWorkflowRecipes(workflows: WorkflowRecipe[]): Promise<WorkflowRecipe[]> {
  const current = await getVaultState();
  await persistVaultState({ ...current, workflows });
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
