import type { ScannedFieldKind } from './scanMessages';

export interface FocusFillItem {
  selector: string;
  kind: ScannedFieldKind;
  value: string;
  optionSelectors?: Record<string, string>;
  /** True only when live-syncing a field explicitly edited by the user in Focus Mode. */
  allowOverwrite?: boolean;
}

export interface FocusFillFieldsRequest {
  type: 'FOCUS_FILL_FIELDS';
  items: FocusFillItem[];
}

export interface FocusFillFieldsResponse {
  filled: string[];
  skipped: { selector: string; reason: string }[];
}
