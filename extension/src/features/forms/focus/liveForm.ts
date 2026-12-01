import type { LanguageCode, PersonaProfile } from '../../../shared/types';
import { classifyLeftoverFields, type AiFieldClassification } from './aiClassifier';
import { AUTO_FILL_MIN_CONFIDENCE } from './constants';
import {
  detectNamePart,
  extractDateFormatHint,
  isConfirmField,
  isDateOrDobField,
  isNonUserNameField,
  isOtherSpecifyText,
  looksLikeJunkLabel,
  matchFieldByRules,
  normalizeAscii,
} from './fieldRules';
import { isSensitiveField } from './plan';
import { scanPage } from './scanClient';
import type { FocusScanPageResponse, ScannedField } from './scanMessages';
import {
  buildFieldFingerprint,
  getFormsAiPreferences,
  getSiteMemory,
  saveSiteMemoryEntries,
  type LearnedFieldMemory,
} from './siteMemory';
import {
  FOCUS_VAULT_KEYS,
  type FocusField,
  type FocusFieldInputType,
  type FocusForm,
  type FocusGroup,
  type FocusVaultKey,
} from './types';

const PERSONAL_GROUP_WORDS = ['name', 'dob', 'birth', 'birthday', 'gender', 'address', 'citizenship'];
const ACADEMIC_GROUP_WORDS = [
  'college', 'university', 'institution', 'school', 'student', 'usn', 'prn', 'srn', 'roll', 'course',
  'degree', 'program', 'gpa', 'grade', 'graduation',
];
const CONTACT_GROUP_WORDS = ['email', 'mail', 'phone', 'mobile', 'telephone', 'whatsapp', 'contact'];
const CONSENT_WORDS = /\b(agree|terms|consent|accept|privacy policy|i declare|i confirm|newsletter|marketing|subscribe)\b/i;

function hasKeyword(descriptor: string, keyword: string): boolean {
  const normalizedDescriptor = ` ${normalizeAscii(descriptor)} `;
  const normalizedKeyword = normalizeAscii(keyword);
  return Boolean(normalizedKeyword) && normalizedDescriptor.includes(` ${normalizedKeyword} `);
}

function inputTypeFor(element: ScannedField): FocusFieldInputType {
  switch (element.kind) {
    case 'textarea': return 'textarea';
    case 'select': return 'select';
    case 'multiselect':
    case 'checkbox-group': return 'multiselect';
    case 'radio-group': return 'radio';
    case 'checkbox': return 'checkbox';
    case 'text':
      return ['email', 'tel', 'number', 'date'].includes(element.inputType)
        ? element.inputType as FocusFieldInputType
        : 'text';
  }
}

function keywordGroup(descriptor: string): { id: string; title: string } {
  if (CONTACT_GROUP_WORDS.some((word) => hasKeyword(descriptor, word))) {
    return { id: 'contact', title: 'Contact' };
  }
  if (ACADEMIC_GROUP_WORDS.some((word) => hasKeyword(descriptor, word))) {
    return { id: 'academic', title: 'Academic' };
  }
  if (PERSONAL_GROUP_WORDS.some((word) => hasKeyword(descriptor, word))) {
    return { id: 'personal', title: 'Personal' };
  }
  return { id: 'other', title: 'Other' };
}

function groupFor(element: ScannedField, resolvedLabel: string): FocusGroup {
  const title = element.groupHint.trim();
  if (!title) {
    return {
      ...keywordGroup(`${resolvedLabel} ${element.name} ${element.placeholder}`),
      fieldIds: [],
    };
  }
  const id = `section-${normalizeAscii(title).replace(/\s+/g, '-') || 'form'}`;
  return { id, title, fieldIds: [] };
}

export interface ResolutionStats {
  memoryHits: number;
  ruleHits: number;
  nanoHits: number;
  cloudHits: number;
  unresolvedCount: number;
  cloudFallbackNote?: string;
}

interface BuildOptions {
  siteMemory?: Record<string, LearnedFieldMemory>;
  aiClassifications?: Map<string, AiFieldClassification>;
}

function buildAdapterResult(
  elements: ScannedField[],
  _persona: PersonaProfile,
  options: BuildOptions = {}
): {
  form: FocusForm;
  excluded: { label: string; reason: string }[];
  stats: Omit<ResolutionStats, 'cloudFallbackNote'>;
} {
  const fields: FocusField[] = [];
  const groups = new Map<string, FocusGroup>();
  const excluded: { label: string; reason: string }[] = [];
  const siteMemory = options.siteMemory ?? {};
  const aiClassifications = options.aiClassifications ?? new Map<string, AiFieldClassification>();

  let memoryHits = 0;
  let ruleHits = 0;
  let nanoHits = 0;
  let cloudHits = 0;
  let unresolvedCount = 0;

  let prevElement: ScannedField | null = null;
  let prevResolvedLabel = '';

  elements.forEach((element, index) => {
    const fingerprint = buildFieldFingerprint(element);
    const isDateField = isDateOrDobField(element);
    const inputType: FocusFieldInputType = isDateField ? 'date' : inputTypeFor(element);
    const dateFormatHint = isDateField ? extractDateFormatHint(element) : undefined;
    const remembered = siteMemory[fingerprint];
    const aiMatch = aiClassifications.get(element.id);
    const ruleMatch = matchFieldByRules(element);

    let vaultKey: FocusVaultKey | undefined;
    let confidence = 0;
    let resolvedLabel = element.label || element.name || 'Form field';

    if (remembered) {
      vaultKey = remembered.vaultKey === 'none' ? undefined : remembered.vaultKey;
      confidence = vaultKey ? 0.95 : 0;
      if (remembered.cleanLabel) resolvedLabel = remembered.cleanLabel;
      memoryHits += 1;
    } else if (ruleMatch.key && ruleMatch.confidence >= AUTO_FILL_MIN_CONFIDENCE) {
      vaultKey = ruleMatch.key;
      confidence = ruleMatch.confidence;
      if (aiMatch?.cleanLabel && looksLikeJunkLabel(resolvedLabel)) {
        resolvedLabel = aiMatch.cleanLabel;
      }
      ruleHits += 1;
    } else if (aiMatch) {
      vaultKey = aiMatch.vaultKey === 'none' ? undefined : aiMatch.vaultKey;
      confidence = aiMatch.confidence;
      if (aiMatch.cleanLabel) resolvedLabel = aiMatch.cleanLabel;
      if (aiMatch.provider === 'nano') nanoHits += 1;
      else cloudHits += 1;
    } else if (ruleMatch.key) {
      vaultKey = ruleMatch.key;
      confidence = ruleMatch.confidence;
      unresolvedCount += 1;
    } else {
      unresolvedCount += 1;
    }

    const fullDescriptor = `${resolvedLabel} ${element.name} ${element.placeholder} ${element.groupHint} ${element.nearbyText ?? ''}`;

    // 1. Dropdown / radio followed by an accompanying "Other / specify" text input
    const prevWasChoice =
      prevElement !== null &&
      (prevElement.kind === 'select' ||
        prevElement.kind === 'multiselect' ||
        prevElement.kind === 'radio-group');
    const sameLabelAsPrev =
      prevResolvedLabel !== '' &&
      normalizeAscii(resolvedLabel) !== '' &&
      normalizeAscii(resolvedLabel) === normalizeAscii(prevResolvedLabel);
    const isFollowUpText =
      element.kind === 'text' &&
      prevWasChoice &&
      (sameLabelAsPrev ||
        isOtherSpecifyText(`${element.label} ${element.placeholder} ${element.nearbyText ?? ''}`) ||
        (looksLikeJunkLabel(element.label) &&
          Boolean(element.groupHint) &&
          element.groupHint === prevElement?.groupHint));

    if (isFollowUpText) {
      vaultKey = undefined;
      confidence = 0;
      if (!/other|specify/i.test(resolvedLabel)) {
        resolvedLabel = `${prevResolvedLabel || resolvedLabel} (if other / specify)`;
      }
    }

    // 2. Confirm / re-enter fields -> always clarify as "(confirm again)"
    if (isConfirmField(`${resolvedLabel} ${element.name} ${element.placeholder}`)) {
      if (looksLikeJunkLabel(resolvedLabel) && prevResolvedLabel) {
        resolvedLabel = `Confirm ${prevResolvedLabel}`;
      }
      if (!/confirm\s+again/i.test(resolvedLabel)) {
        resolvedLabel = `${resolvedLabel} (confirm again)`;
      }
    }

    // 3. Name disambiguation: never auto-fill non-user names (mother/father/guardian/etc.)
    //    and preserve first / middle / last namePart for the user's own name fields.
    if (vaultKey === 'fullName' && isNonUserNameField(fullDescriptor)) {
      vaultKey = undefined;
      confidence = 0;
    }
    const namePart =
      vaultKey === 'fullName'
        ? ruleMatch.namePart ?? detectNamePart({ ...element, label: resolvedLabel })
        : undefined;

    const group = groupFor(element, resolvedLabel);
    const descriptor = `${resolvedLabel} ${element.name} ${element.placeholder} ${element.groupHint}`;
    const field: FocusField = {
      id: element.id || `live-field-${index}`,
      label: resolvedLabel,
      inputType,
      required: isFollowUpText ? false : element.required,
      groupId: group.id,
      ...(vaultKey ? { vaultKey } : {}),
      ...(namePart ? { namePart } : {}),
      ...(dateFormatHint ? { dateFormatHint } : {}),
      ...(element.options.length ? { options: element.options.map((option) => ({ ...option })) } : {}),
      ...(inputType === 'checkbox' || inputType === 'multiselect'
        ? { consent: CONSENT_WORDS.test(descriptor) }
        : {}),
      value: '',
      source: null,
      confidence: element.customWidget ? 0 : confidence,
      selector: element.selector,
      fingerprint,
      ...(element.customWidget ? { needsUserAttention: true } : {}),
    };

    prevElement = element;
    prevResolvedLabel = resolvedLabel.replace(/\s*\(confirm again\)\s*$/i, '').trim();

    if (isSensitiveField(field)) {
      excluded.push({ label: field.label, reason: 'sensitive field' });
      return;
    }
    fields.push(field);
    const existing = groups.get(group.id);
    if (existing) existing.fieldIds.push(field.id);
    else groups.set(group.id, { ...group, fieldIds: [field.id] });
  });

  return {
    form: { id: 'live-page-form', title: 'Page form', fields, groups: Array.from(groups.values()) },
    excluded,
    stats: { memoryHits, ruleHits, nanoHits, cloudHits, unresolvedCount },
  };
}

export function toFocusForm(elements: ScannedField[], persona: PersonaProfile): FocusForm {
  return buildAdapterResult(elements, persona).form;
}

export interface LiveFormScanResult {
  ok: boolean;
  form: FocusForm | null;
  excluded: FocusScanPageResponse['excluded'];
  stats: FocusScanPageResponse['stats'];
  pageTitle: string;
  pageUrl?: string;
  resolution?: ResolutionStats;
  reason?: string;
}

export interface ScanActiveFormOptions {
  language?: LanguageCode;
  onDeviceOnly?: boolean;
  nanoEnabled?: boolean;
}

const EMPTY_PERSONA: PersonaProfile = {
  id: 'personal', label: 'Local Persona', fullName: '', email: '', phone: '',
};

export async function scanActivePageForm(
  persona: PersonaProfile = EMPTY_PERSONA,
  options: ScanActiveFormOptions = {}
): Promise<LiveFormScanResult> {
  // Step 1: Scan the page DOM
  const scan = await scanPage();
  if (!scan.ok) {
    return {
      ok: false,
      form: null,
      excluded: scan.excluded,
      stats: scan.stats,
      pageTitle: scan.pageTitle,
      pageUrl: scan.pageUrl,
      reason: scan.reason ?? 'This page could not be scanned. Open a regular webpage and try again.',
    };
  }

  // Step 2: Check site memory for this origin + pathname
  const siteMemory = await getSiteMemory(scan.pageUrl);
  const savedPrefs = await getFormsAiPreferences();
  const language: LanguageCode = options.language ?? 'EN';
  const onDeviceOnly = options.onDeviceOnly ?? savedPrefs.onDeviceOnly;
  const nanoEnabled = options.nanoEnabled ?? savedPrefs.nanoEnabled;

  // Step 3: Find leftovers that neither site memory nor high-confidence rules resolved
  const leftovers: ScannedField[] = [];
  for (const element of scan.elements) {
    const fingerprint = buildFieldFingerprint(element);
    if (siteMemory[fingerprint]) continue;
    const rule = matchFieldByRules(element);
    const hasHighConfidenceRule = Boolean(rule.key && rule.confidence >= AUTO_FILL_MIN_CONFIDENCE);
    const needsCleanLabel = looksLikeJunkLabel(element.label) || language !== 'EN';
    if (!hasHighConfidenceRule || needsCleanLabel) {
      leftovers.push(element);
    }
  }

  // Step 4: Ask AI only for leftovers (never sends vault data or user-typed values)
  const aiBatch = await classifyLeftoverFields(leftovers, {
    pageTitle: scan.pageTitle,
    language,
    onDeviceOnly,
    nanoEnabled,
  });

  // Persist confident AI classifications into site memory for instant future visits
  if (scan.pageUrl && aiBatch.classifications.size > 0) {
    const learnedUpdates: Record<string, { vaultKey: FocusVaultKey | 'none'; cleanLabel?: string }> = {};
    for (const element of leftovers) {
      const match = aiBatch.classifications.get(element.id);
      if (!match) continue;
      if (match.vaultKey !== 'none' && match.confidence < AUTO_FILL_MIN_CONFIDENCE) continue;
      const fp = buildFieldFingerprint(element);
      learnedUpdates[fp] = {
        vaultKey: match.vaultKey,
        cleanLabel: match.cleanLabel,
      };
    }
    await saveSiteMemoryEntries(scan.pageUrl, learnedUpdates);
  }

  const adapted = buildAdapterResult(scan.elements, persona, {
    siteMemory,
    aiClassifications: aiBatch.classifications,
  });
  const excluded = [...scan.excluded, ...adapted.excluded];
  if (adapted.form.fields.length === 0) {
    return {
      ok: false,
      form: null,
      excluded,
      stats: scan.stats,
      pageTitle: scan.pageTitle,
      pageUrl: scan.pageUrl,
      reason: 'No usable form fields were found on this page.',
    };
  }

  return {
    ok: true,
    form: { ...adapted.form, title: scan.pageTitle || adapted.form.title },
    excluded,
    stats: scan.stats,
    pageTitle: scan.pageTitle,
    pageUrl: scan.pageUrl,
    resolution: {
      ...adapted.stats,
      cloudFallbackNote: aiBatch.cloudError,
    },
  };
}

/**
 * Learn from user edits and confirmations so repeat visits to the same form
 * resolve immediately from Site Memory without calling AI.
 */
export async function learnFromConfirmedForm(
  pageUrl: string | undefined,
  form: FocusForm,
  confirmedValues: Record<string, string>,
  persona: PersonaProfile | undefined
): Promise<void> {
  if (!pageUrl || !persona) return;
  const updates: Record<string, { vaultKey: FocusVaultKey | 'none'; cleanLabel?: string }> = {};

  for (const field of form.fields) {
    if (!field.fingerprint || isSensitiveField(field)) continue;
    const finalValue = (confirmedValues[field.id] ?? '').trim();
    if (!finalValue) continue;

    // Check if the user's confirmed value matches one of their vault fields
    const matchedVaultKey = FOCUS_VAULT_KEYS.find((key) => {
      const personaValue = persona[key];
      return (
        typeof personaValue === 'string' &&
        personaValue.trim().length >= 3 &&
        personaValue.trim().toLowerCase() === finalValue.toLowerCase()
      );
    });

    if (matchedVaultKey) {
      updates[field.fingerprint] = {
        vaultKey: matchedVaultKey,
        cleanLabel: field.label,
      };
    } else if (field.source === 'user' && field.vaultKey) {
      // User overrode an auto-filled vault guess with a non-vault answer -> remember it's NOT that vault key
      updates[field.fingerprint] = {
        vaultKey: 'none',
        cleanLabel: field.label,
      };
    }
  }

  await saveSiteMemoryEntries(pageUrl, updates);
}
