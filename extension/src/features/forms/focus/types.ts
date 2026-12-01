import type {
  FillFieldInstruction,
  PersonaProfile,
  VisibleDomElement,
} from '../../../shared/types';

export type FocusFieldSource = 'vault' | 'saved' | 'voice' | 'inferred' | 'user';

export type FocusFieldInputType =
  | 'text'
  | 'email'
  | 'tel'
  | 'number'
  | 'date'
  | 'select'
  | 'textarea'
  | 'checkbox'
  | 'radio'
  | 'multiselect';

export const FOCUS_VAULT_KEYS = [
  'fullName',
  'email',
  'phone',
  'institution',
  'usn',
] as const;

export type FocusVaultKey = Extract<
  keyof PersonaProfile,
  (typeof FOCUS_VAULT_KEYS)[number]
>;

export type NamePart = 'full' | 'first' | 'middle' | 'last';

export interface FocusField {
  id: string;
  label: string;
  question?: string;
  inputType: FocusFieldInputType;
  required: boolean;
  groupId: string;
  vaultKey?: FocusVaultKey;
  namePart?: NamePart;
  dateFormatHint?: string;
  options?: { value: string; label: string; selector?: string }[];
  consent?: boolean;
  value: string;
  source: FocusFieldSource | null;
  confidence: number;
  selector?: VisibleDomElement['selector'];
  fingerprint?: string;
  needsUserAttention?: boolean;
  /** When set, this "If other / specify" text box is only shown if the referenced choice field picked "Other". */
  dependsOnOtherFieldId?: string;
  suggestedVaultKey?: FocusVaultKey;
  learnedCustomKey?: string;
  customWidget?: boolean;
}

export interface FocusGroup {
  id: string;
  title: string;
  fieldIds: string[];
}

export interface FocusForm {
  id: string;
  title: string;
  fields: FocusField[];
  groups: FocusGroup[];
}

export type FocusStepKind = 'group' | 'field' | 'review';

export interface FocusStep {
  kind: FocusStepKind;
  title: string;
  fieldIds: string[];
}

export type FocusMode = 'cards' | 'spotlight-only';

export interface FocusPlan {
  mode: FocusMode;
  autoFilledFieldIds: string[];
  gapFieldIds: string[];
  steps: FocusStep[];
}

export interface ReviewItem {
  fieldId: string;
  label: string;
  inputType: FocusField['inputType'];
  options?: { value: string; label: string }[];
  value: string;
  displayValue: string;
  source: FocusFieldSource | null;
  required: boolean;
  missing: boolean;
  sensitive: boolean;
}

/** Connects a Focus field to the existing safe-fill message contract. */
export interface FocusFillInstruction extends FillFieldInstruction {
  fieldId: FocusField['id'];
}
