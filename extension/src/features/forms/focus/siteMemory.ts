import type { ScannedField } from './scanMessages';
import { isValidVaultKey, looksLikeJunkLabel, normalizeAscii } from './fieldRules';
import { getSensitiveFieldReason, looksLikeSensitiveValue } from './fieldSafety';
import type { FocusVaultKey } from './types';

const SITE_MEMORY_STORAGE_KEY = 'surfie_forms_site_memory_v1';
const AI_PREFS_STORAGE_KEY = 'surfie_forms_ai_prefs_v1';
const CUSTOM_FIELDS_STORAGE_KEY = 'surfie_forms_custom_fields_v1';
const MAX_SITES = 50;
const MAX_FIELDS_PER_SITE = 120;
const MAX_CUSTOM_FIELDS = 100;

export interface LearnedFieldMemory {
  vaultKey: FocusVaultKey | 'none';
  cleanLabel?: string;
  updatedAt: number;
}

export interface CustomFieldEntry {
  key: string;
  label: string;
  value: string;
  updatedAt: number;
}

interface SiteMemoryRecord {
  fields: Record<string, LearnedFieldMemory>;
  updatedAt: number;
}

type SiteMemoryStore = Record<string, SiteMemoryRecord>;

export interface FormsAiPreferences {
  onDeviceOnly: boolean;
  nanoEnabled: boolean;
}

const DEFAULT_AI_PREFS: FormsAiPreferences = {
  onDeviceOnly: false,
  nanoEnabled: true,
};

export function normalizePageKey(pageUrl: string | undefined): string {
  if (!pageUrl) return '';
  try {
    const parsed = new URL(pageUrl);
    return `${parsed.origin}${parsed.pathname}`.toLowerCase();
  } catch {
    return pageUrl.split('?')[0].split('#')[0].toLowerCase();
  }
}

export function buildFieldFingerprint(
  element: Pick<ScannedField, 'label' | 'kind' | 'inputType' | 'name' | 'groupHint' | 'placeholder'>
): string {
  const safeName = element.name && !looksLikeJunkLabel(element.name) ? normalizeAscii(element.name) : '';
  const safeLabel = !looksLikeJunkLabel(element.label)
    ? element.label.trim().toLowerCase().replace(/\s+/g, ' ')
    : '';
  const safePlaceholder = element.placeholder.trim().toLowerCase().replace(/\s+/g, ' ');
  const safeGroup = element.groupHint.trim().toLowerCase().replace(/\s+/g, ' ');
  return [element.kind, element.inputType, safeName, safeLabel || safePlaceholder, safeGroup].join('|');
}

async function readStore(): Promise<SiteMemoryStore> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([SITE_MEMORY_STORAGE_KEY], (res) => {
        const raw = res[SITE_MEMORY_STORAGE_KEY];
        resolve(raw && typeof raw === 'object' ? (raw as SiteMemoryStore) : {});
      });
    });
  }
  try {
    const raw = localStorage.getItem(SITE_MEMORY_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as SiteMemoryStore) : {};
  } catch {
    return {};
  }
}

async function writeStore(store: SiteMemoryStore): Promise<void> {
  const entries = Object.entries(store)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_SITES);
  const pruned: SiteMemoryStore = Object.fromEntries(entries);
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [SITE_MEMORY_STORAGE_KEY]: pruned });
  } else {
    try {
      localStorage.setItem(SITE_MEMORY_STORAGE_KEY, JSON.stringify(pruned));
    } catch {
      // Ignore storage quota errors in non-extension contexts.
    }
  }
}

export async function getSiteMemory(pageUrl: string | undefined): Promise<Record<string, LearnedFieldMemory>> {
  const key = normalizePageKey(pageUrl);
  if (!key) return {};
  const store = await readStore();
  return store[key]?.fields ?? {};
}

export async function saveSiteMemoryEntries(
  pageUrl: string | undefined,
  updates: Record<string, { vaultKey: FocusVaultKey | 'none'; cleanLabel?: string }>
): Promise<void> {
  const key = normalizePageKey(pageUrl);
  const entries = Object.entries(updates);
  if (!key || entries.length === 0) return;

  const store = await readStore();
  const now = Date.now();
  const existing = store[key]?.fields ?? {};
  const merged: Record<string, LearnedFieldMemory> = { ...existing };

  for (const [fingerprint, item] of entries) {
    if (!fingerprint) continue;
    if (
      item.cleanLabel &&
      getSensitiveFieldReason({
        type: 'text',
        autocomplete: '',
        name: '',
        id: '',
        label: item.cleanLabel,
        placeholder: '',
        ariaLabel: '',
      }) !== null
    ) {
      continue;
    }
    const validKey: FocusVaultKey | 'none' =
      item.vaultKey === 'none' || isValidVaultKey(item.vaultKey) ? item.vaultKey : 'none';
    merged[fingerprint] = {
      vaultKey: validKey,
      ...(item.cleanLabel ? { cleanLabel: item.cleanLabel.trim().slice(0, 100) } : {}),
      updatedAt: now,
    };
  }

  const trimmedFields = Object.fromEntries(
    Object.entries(merged)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_FIELDS_PER_SITE)
  );

  store[key] = { fields: trimmedFields, updatedAt: now };
  await writeStore(store);
}

export async function saveConfirmedFieldMapping(
  pageUrl: string | undefined,
  fingerprint: string,
  vaultKey: FocusVaultKey | 'none',
  cleanLabel?: string
): Promise<void> {
  if (!pageUrl || !fingerprint) return;
  await saveSiteMemoryEntries(pageUrl, {
    [fingerprint]: { vaultKey, cleanLabel },
  });
}

export function normalizeCustomFieldKey(label: string): string {
  const cleaned = label
    .replace(/\s*\((?:confirm again|if other \/ specify)\)\s*/gi, ' ')
    .trim();
  if (!cleaned || looksLikeJunkLabel(cleaned)) return '';
  const normalized = normalizeAscii(cleaned).replace(/\s+/g, ' ').trim();
  return normalized.length >= 2 ? normalized : '';
}

async function readCustomStore(): Promise<Record<string, CustomFieldEntry>> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([CUSTOM_FIELDS_STORAGE_KEY], (res) => {
        const raw = res[CUSTOM_FIELDS_STORAGE_KEY];
        resolve(raw && typeof raw === 'object' ? (raw as Record<string, CustomFieldEntry>) : {});
      });
    });
  }
  try {
    const raw = localStorage.getItem(CUSTOM_FIELDS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, CustomFieldEntry>) : {};
  } catch {
    return {};
  }
}

async function writeCustomStore(entries: Record<string, CustomFieldEntry>): Promise<void> {
  const pruned = Object.fromEntries(
    Object.entries(entries)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_CUSTOM_FIELDS)
  );
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [CUSTOM_FIELDS_STORAGE_KEY]: pruned });
  } else {
    try {
      localStorage.setItem(CUSTOM_FIELDS_STORAGE_KEY, JSON.stringify(pruned));
    } catch {
      // Ignore storage errors in non-extension contexts.
    }
  }
}

export async function loadCustomFields(): Promise<Record<string, CustomFieldEntry>> {
  return readCustomStore();
}

export async function saveCustomField(
  label: string,
  value: string
): Promise<{ saved: boolean; key?: string; reason?: string }> {
  const trimmedValue = value.trim();
  if (!trimmedValue) {
    return { saved: false, reason: 'Empty value cannot be saved.' };
  }

  const sensitiveReason = getSensitiveFieldReason({
    type: 'text',
    autocomplete: '',
    name: label,
    id: '',
    label,
    placeholder: '',
    ariaLabel: '',
  });
  if (sensitiveReason) {
    return { saved: false, reason: `Private field blocked: ${sensitiveReason}` };
  }

  if (looksLikeSensitiveValue(trimmedValue)) {
    return { saved: false, reason: 'Private ID or card numbers are never stored.' };
  }

  const key = normalizeCustomFieldKey(label);
  if (!key) {
    return { saved: false, reason: 'Field label is not descriptive enough to reuse safely.' };
  }

  const current = await readCustomStore();
  current[key] = {
    key,
    label: label.trim().slice(0, 80),
    value: trimmedValue.slice(0, 240),
    updatedAt: Date.now(),
  };
  await writeCustomStore(current);
  return { saved: true, key };
}

export async function deleteCustomField(normalizedKey: string): Promise<void> {
  const current = await readCustomStore();
  if (!(normalizedKey in current)) return;
  delete current[normalizedKey];
  await writeCustomStore(current);
}

export function matchCustomField(
  label: string,
  entries: Record<string, CustomFieldEntry>
): CustomFieldEntry | null {
  const key = normalizeCustomFieldKey(label);
  if (!key) return null;
  if (
    getSensitiveFieldReason({
      type: 'text',
      autocomplete: '',
      name: '',
      id: '',
      label,
      placeholder: '',
      ariaLabel: '',
    }) !== null
  ) {
    return null;
  }
  if (entries[key]) return entries[key];
  return null;
}

export async function getFormsAiPreferences(): Promise<FormsAiPreferences> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get([AI_PREFS_STORAGE_KEY], (res) => {
        const raw = res[AI_PREFS_STORAGE_KEY] as Partial<FormsAiPreferences> | undefined;
        resolve({
          onDeviceOnly: Boolean(raw?.onDeviceOnly ?? DEFAULT_AI_PREFS.onDeviceOnly),
          nanoEnabled: Boolean(raw?.nanoEnabled ?? DEFAULT_AI_PREFS.nanoEnabled),
        });
      });
    });
  }
  try {
    const raw = localStorage.getItem(AI_PREFS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<FormsAiPreferences>) : undefined;
    return {
      onDeviceOnly: Boolean(parsed?.onDeviceOnly ?? DEFAULT_AI_PREFS.onDeviceOnly),
      nanoEnabled: Boolean(parsed?.nanoEnabled ?? DEFAULT_AI_PREFS.nanoEnabled),
    };
  } catch {
    return { ...DEFAULT_AI_PREFS };
  }
}

export async function saveFormsAiPreferences(
  patch: Partial<FormsAiPreferences>
): Promise<FormsAiPreferences> {
  const current = await getFormsAiPreferences();
  const next: FormsAiPreferences = { ...current, ...patch };
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [AI_PREFS_STORAGE_KEY]: next });
  } else {
    try {
      localStorage.setItem(AI_PREFS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors.
    }
  }
  return next;
}
