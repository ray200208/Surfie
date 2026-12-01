import type { PersonaProfile, WorkflowRecipe } from './types';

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
      const savedWorkflows = saved.workflows ?? DEFAULT_WORKFLOWS;
      const workflows = savedWorkflows.some((w) => w.id === DAILY_BRIEFING_ID)
        ? savedWorkflows.map((w) => (w.id === DAILY_BRIEFING_ID ? DEFAULT_WORKFLOWS[0] : w))
        : [DEFAULT_WORKFLOWS[0], ...savedWorkflows];
      resolve({
        personas: saved.personas?.length ? saved.personas : DEFAULT_PERSONAS,
        activePersonaId: saved.activePersonaId ?? 'college',
        workflows,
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
