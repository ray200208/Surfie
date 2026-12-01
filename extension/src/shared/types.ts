export type PandaMode =
  | 'home'
  | 'discovery'
  | 'replay'
  | 'compare'
  | 'forms'
  | 'parking_lot';

export type ExecutionLayer =
  | 'LAYER_A_STRUCTURED'
  | 'LAYER_B_CACHED'
  | 'LAYER_C_DOM'
  | 'LAYER_D_VISION';

export type LanguageCode = 'EN' | 'HI' | 'TA' | 'TE';

export type DomainType = 'college' | 'shopping' | 'portal' | 'general';

export interface PageContext {
  tabId: number;
  url: string;
  title: string;
  inputCount: number;
  hasForm: boolean;
  detectedDomainType: DomainType;
}

export interface PersonaProfile {
  id: 'college' | 'personal';
  label: string;
  fullName: string;
  email: string;
  phone: string;
  institution?: string;
  usn?: string;
}

export interface HighlightTarget {
  selector: string;
  message: string;
  variant: 'spotlight' | 'warning' | 'success';
  /** Optional 1-based match index and total count (renders "1 of N" pill + Prev/Next controls). */
  matchNumber?: number;
  matchTotal?: number;
  /** Optional secondary detail/snippet text shown inside the spotlight badge. */
  detail?: string;
  /** Optional fallback text if selector shifts on dynamic SPAs. */
  fallbackText?: string;
}

export interface PageSection {
  selector: string;
  tag: string;
  text: string;
  href?: string;
  interactive?: boolean;
}

export interface PageLink {
  selector: string;
  text: string;
  href: string;
  area: 'nav' | 'header' | 'main' | 'sidebar' | 'footer';
  visible: boolean;
}

export interface WorkflowStep {
  selector: string;
  action: 'fill' | 'click' | 'check' | 'scroll' | 'keypress' | 'seek' | 'upload';
  personaKey?: keyof PersonaProfile;
  value?: string;
  label?: string;
  /** Optional text/title to match first (e.g. assignment title or portal item); falls back to selector. */
  targetText?: string;
  /** Local file path for `upload` steps (injected via chrome.debugger DOM.setFileInputFiles). */
  filePath?: string;
  /** Page URL where the step was recorded (enables cross-page / cross-tab replay). */
  url?: string;
  /** Epoch ms when the step was recorded. */
  ts?: number;
  /** Stable identifying info about the target element (used when the selector breaks). */
  target?: StepTarget;
}

export interface StepTarget {
  tag: string;
  type?: string;
  id?: string;
  name?: string;
  ariaLabel?: string;
  placeholder?: string;
  role?: string;
  text?: string;
  href?: string;
  xpath?: string;
  parents?: string[];
}

export interface WorkflowRecipe {
  id: string;
  name: string;
  urlPattern: string;
  steps: WorkflowStep[];
  /** URL the workflow was recorded from; replay is blocked unless the browser is here. */
  startUrl?: string;
  createdAt?: number;
}

export interface VisibleDomElement {
  index: number;
  tag: string;
  type: string;
  selector: string;
  label: string;
  placeholder: string;
  name: string;
  isSensitive: boolean;
}

export interface FillFieldInstruction {
  selector: string;
  value: string;
}

export interface FillFieldsResult {
  filledCount: number;
  skippedSensitiveCount: number;
  missingSelectors: string[];
}

export interface PageSnapshot {
  url: string;
  scrollX: number;
  scrollY: number;
  scrollContainers?: { selector: string; scrollTop: number; scrollLeft: number }[];
  videos: { selector: string; currentTime: number; paused: boolean }[];
  inputs: { selector: string; value: string; isContentEditable?: boolean }[];
}

export interface DailyBriefingData {
  schedule: string[];
  weather: string;
  deadlines: string[];
  capturedAt: number;
}

export type ScheduleKind = 'interval' | 'daily' | 'weekly';

export interface QuickSendScheduleConfig {
  appId: string;
  recipient: string;
  message: string;
  subject?: string;
  filePath?: string;
}

export interface WorkflowSchedule {
  id: string;
  /** 'recipe' (default) runs a saved workflow; 'quick_send' runs a Quick Send Message. */
  source?: 'recipe' | 'quick_send';
  workflowId: string;
  workflowName: string;
  quickSend?: QuickSendScheduleConfig;
  kind: ScheduleKind;
  /** Used when kind === 'interval' (e.g. 120 = every 2 hours). */
  intervalMinutes?: number;
  /** "HH:MM" 24-hour local time, used when kind === 'daily' | 'weekly'. */
  time?: string;
  /** Day indices (0 = Sun .. 6 = Sat), used when kind === 'weekly'. */
  days?: number[];
  /** If true, notify & prompt user to enter msg/file at trigger time; if false, run automatically in background. */
  promptForInput: boolean;
  enabled: boolean;
  nextRunAt?: number;
  lastRunAt?: number;
}
