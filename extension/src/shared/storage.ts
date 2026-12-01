import type { PersonaProfile, WorkflowRecipe } from './types';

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
