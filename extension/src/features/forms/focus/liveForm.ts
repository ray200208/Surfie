import type { LanguageCode, PersonaProfile } from '../../../shared/types';
import { mergeMissingPersonaDetails } from '../../../shared/storage';
import {
  classifyLeftoverFields,
  type AiFieldClassification,
  type ClassifyBatchResult,
} from './aiClassifier';
import { AUTO_FILL_MIN_CONFIDENCE } from './constants';
import {
  detectNamePart,
  extractDateFormatHint,
  isConfirmField,
  isDateOrDobField,
  isDateText,
  isNonUserNameField,
  isOtherSpecifyText,
  looksLikeJunkLabel,
  matchFieldByRules,
  normalizeAscii,
} from './fieldRules';
import { isHashedOrOpaqueIdentifier } from './fieldSafety';
import { autoFillFromVault, isSensitiveField, parseMulti, serializeMulti } from './plan';
import { buildPlainQuestion } from './plainQuestion';
import { scanPage } from './scanClient';
import type { FocusScanPageResponse, ScannedField } from './scanMessages';
import {
  buildFieldFingerprint,
  getFormsAiPreferences,
  getSiteMemory,
  loadCustomFields,
  matchCustomField,
  saveSiteMemoryEntries,
  type CustomFieldEntry,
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

const FAMILY_GROUP_WORDS = [
  'father', 'mother', 'parent', 'guardian', 'spouse', 'husband', 'wife', 'nominee', 'emergency',
  'पिता', 'माता', 'अभिभावक', 'தந்தை', 'தாய்', 'பாதுகாவலர்',
];
const ADDRESS_GROUP_WORDS = [
  'address', 'street', 'locality', 'landmark', 'house', 'flat', 'apartment', 'city', 'town',
  'village', 'district', 'taluk', 'tehsil', 'state', 'province', 'country', 'pincode', 'pin code',
  'postal', 'zip', 'zipcode', 'zip code', 'correspondence', 'permanent', 'residing',
];
const IDENTITY_GROUP_WORDS = [
  'name', 'dob', 'birth', 'birthday', 'age', 'gender', 'sex', 'marital', 'nationality',
  'citizenship', 'religion', 'caste', 'category', 'blood', 'disability', 'pwd', 'title', 'salutation',
];
const CONTACT_GROUP_WORDS = [
  'email', 'mail', 'phone', 'mobile', 'telephone', 'whatsapp', 'contact', 'alt phone', 'alternate',
];
const ACADEMIC_GROUP_WORDS = [
  'college', 'university', 'institution', 'institute', 'school', 'student', 'usn', 'prn', 'srn',
  'roll', 'registration', 'enrollment', 'enrolment', 'course', 'degree', 'program', 'branch',
  'stream', 'department', 'semester', 'batch', 'gpa', 'cgpa', 'grade', 'marks', 'percentage',
  'board', 'graduation', 'passing year', 'qualification', 'education', 'academic', 'class',
];
const WORK_GROUP_WORDS = [
  'company', 'employer', 'designation', 'occupation', 'profession', 'experience', 'salary',
  'ctc', 'skills', 'linkedin', 'github', 'portfolio', 'resume', 'employment', 'job', 'work',
];
const PREFERENCES_GROUP_WORDS = [
  'center', 'centre', 'exam city', 'hostel', 'transport', 'quota', 'medium', 'language', 'slot',
  'shift', 'preference', 'preferred', 'referral', 'hear about', 'source', 'session', 'track',
];
const CONSENT_WORDS = /\b(agree|terms|consent|accept|privacy policy|i declare|i confirm|declaration|undertaking|newsletter|marketing|subscribe)\b/i;

const GENERIC_HEADING_PATTERN =
  /^(registration|application|sign\s*up|register|apply\s*now|form|student\s*form|online\s*form|create\s*account|welcome|home|submit|details)$/i;

function hasKeyword(descriptor: string, keyword: string): boolean {
  if (/[^\x00-\x7F]/.test(keyword)) {
    return descriptor.toLowerCase().includes(keyword.toLowerCase());
  }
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

function semanticGroup(descriptor: string, isConsent: boolean): { id: string; title: string } {
  if (isConsent) return { id: 'consent', title: 'Declarations & Consent' };
  if (FAMILY_GROUP_WORDS.some((word) => hasKeyword(descriptor, word))) {
    return { id: 'family', title: 'Parent & Guardian Details' };
  }
  if (ADDRESS_GROUP_WORDS.some((word) => hasKeyword(descriptor, word))) {
    return { id: 'address', title: 'Address Details' };
  }
  if (CONTACT_GROUP_WORDS.some((word) => hasKeyword(descriptor, word))) {
    return { id: 'contact', title: 'Contact Details' };
  }
  if (ACADEMIC_GROUP_WORDS.some((word) => hasKeyword(descriptor, word))) {
    return { id: 'academic', title: 'Education & Academic' };
  }
  if (WORK_GROUP_WORDS.some((word) => hasKeyword(descriptor, word))) {
    return { id: 'work', title: 'Work & Experience' };
  }
  if (IDENTITY_GROUP_WORDS.some((word) => hasKeyword(descriptor, word))) {
    return { id: 'identity', title: 'Basic Details' };
  }
  if (PREFERENCES_GROUP_WORDS.some((word) => hasKeyword(descriptor, word))) {
    return { id: 'preferences', title: 'Preferences & Choices' };
  }
  return { id: 'additional', title: 'Additional Details' };
}

function resolveSectionTitle(
  element: Pick<ScannedField, 'groupHint' | 'name' | 'placeholder'>,
  resolvedLabel: string,
  isConsent: boolean,
  aiGroupTitle?: string
): string {
  if (isConsent) return 'Declarations & Consent';

  // 1. Explicit webpage section heading (e.g. "Permanent Address" vs "Correspondence Address")
  const explicitHeading = element.groupHint.trim();
  if (explicitHeading && explicitHeading.length <= 48 && !GENERIC_HEADING_PATTERN.test(explicitHeading)) {
    return explicitHeading;
  }

  // 2. AI-assigned group title (when Gemini Flash classified the field)
  const cleanAiGroup = aiGroupTitle?.trim();
  if (cleanAiGroup && cleanAiGroup.length <= 48) {
    return cleanAiGroup;
  }

  // 3. Semantic category fallback
  const descriptor = `${resolvedLabel} ${element.name} ${element.placeholder}`;
  return semanticGroup(descriptor, isConsent).title;
}

function isCoupledToPrevious(
  field: Pick<FocusField, 'label' | 'inputType' | 'namePart'>,
  prevField: Pick<FocusField, 'label' | 'inputType' | 'namePart'> | undefined
): boolean {
  if (!prevField) return false;
  if (/\(confirm again\)/i.test(field.label)) return true;
  if (/\(if other \/ specify\)/i.test(field.label)) return true;
  if (
    (field.namePart === 'middle' || field.namePart === 'last') &&
    (prevField.namePart === 'first' || prevField.namePart === 'middle')
  ) {
    return true;
  }
  const curNorm = normalizeAscii(field.label);
  const prevNorm = normalizeAscii(prevField.label);
  if (
    /(state|district|city|town|pin|postal|zip)/.test(curNorm) &&
    /(country|state|district|city|address)/.test(prevNorm)
  ) {
    return true;
  }
  return false;
}

/**
 * Groups fields in natural top-to-bottom DOM order while keeping consecutive related fields
 * and tightly coupled pairs (Confirm, If Other, First/Last Name, State->District->City) together.
 */
function buildOrderedGroups(
  fields: FocusField[],
  sectionTitles: string[],
  visualSections: (number | undefined)[]
): FocusGroup[] {
  const groups: FocusGroup[] = [];
  let runCounter = 0;

  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i];
    const prevField = i > 0 ? fields[i - 1] : undefined;
    const title = sectionTitles[i] || 'Additional Details';
    const prevTitle = i > 0 ? sectionTitles[i - 1] : '';
    const visualSec = visualSections[i];
    const prevVisualSec = i > 0 ? visualSections[i - 1] : undefined;

    const coupled = isCoupledToPrevious(field, prevField);
    const sameTitle =
      groups.length > 0 &&
      normalizeAscii(title) === normalizeAscii(prevTitle) &&
      (title !== 'Additional Details' || visualSec === prevVisualSec);

    if (groups.length > 0 && (coupled || sameTitle)) {
      const currentGroup = groups[groups.length - 1];
      field.groupId = currentGroup.id;
      currentGroup.fieldIds.push(field.id);
    } else {
      const id = `grp-${normalizeAscii(title).replace(/\s+/g, '-') || 'form'}-${runCounter++}`;
      field.groupId = id;
      groups.push({ id, title, fieldIds: [field.id] });
    }
  }

  return groups;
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
  customFields?: Record<string, CustomFieldEntry>;
  aiClassifications?: Map<string, AiFieldClassification>;
  language?: LanguageCode;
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
  const sectionTitles: string[] = [];
  const visualSections: (number | undefined)[] = [];
  const excluded: { label: string; reason: string }[] = [];
  const siteMemory = options.siteMemory ?? {};
  const customFields = options.customFields ?? {};
  const aiClassifications = options.aiClassifications ?? new Map<string, AiFieldClassification>();
  const language: LanguageCode = options.language ?? 'EN';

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
    const safeRawName =
      element.name && !isHashedOrOpaqueIdentifier(element.name) ? element.name : '';
    let resolvedLabel = element.label || safeRawName || 'Form field';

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

    const fullDescriptor = `${resolvedLabel} ${element.name} ${element.placeholder} ${element.nearbyText ?? ''}`;

    // 1. Dropdown / radio followed by an accompanying text input:
    //    - If it's a duplicate/mirror text input for the same dropdown (does NOT ask "other/specify"), skip it!
    //    - If it explicitly asks "if other / specify", link it to the dropdown so it ONLY appears when "Other" is chosen!
    const prevWasChoice =
      prevElement !== null &&
      (prevElement.kind === 'select' ||
        prevElement.kind === 'multiselect' ||
        prevElement.kind === 'radio-group');
    const sameLabelAsPrev =
      prevResolvedLabel !== '' &&
      normalizeAscii(resolvedLabel) !== '' &&
      normalizeAscii(resolvedLabel) === normalizeAscii(prevResolvedLabel);
    const explicitOtherFollowUp = isOtherSpecifyText(
      `${element.label} ${element.placeholder} ${element.nearbyText ?? ''}`
    );
    const isDuplicateMirrorText =
      element.kind === 'text' &&
      prevWasChoice &&
      !explicitOtherFollowUp &&
      (sameLabelAsPrev ||
        (looksLikeJunkLabel(element.label) &&
          element.visualSectionIndex !== undefined &&
          element.visualSectionIndex === prevElement?.visualSectionIndex));

    if (isDuplicateMirrorText) {
      return;
    }

    const isFollowUpText = element.kind === 'text' && prevWasChoice && explicitOtherFollowUp;
    const dependsOnOtherFieldId = isFollowUpText && prevElement ? prevElement.id : undefined;

    if (isFollowUpText) {
      vaultKey = undefined;
      confidence = 0;
      if (!/other|specify/i.test(resolvedLabel)) {
        resolvedLabel = `${prevResolvedLabel || resolvedLabel} (if other / specify)`;
      }
    }

    // 2. Confirm / re-enter fields -> always clarify as "(confirm again)"
    const isConfirm = isConfirmField(`${resolvedLabel} ${element.name} ${element.placeholder}`);
    if (isConfirm) {
      if (looksLikeJunkLabel(resolvedLabel) && prevResolvedLabel) {
        resolvedLabel = `Confirm ${prevResolvedLabel}`;
      }
      if (!/confirm\s+again/i.test(resolvedLabel)) {
        resolvedLabel = `${resolvedLabel} (confirm again)`;
      }
    }

    // 3. Name disambiguation: never auto-fill non-user names (mother/father/guardian/etc.)
    if (vaultKey === 'fullName' && isNonUserNameField(fullDescriptor)) {
      vaultKey = undefined;
      confidence = 0;
    }
    const namePart =
      vaultKey === 'fullName'
        ? ruleMatch.namePart ?? detectNamePart({ ...element, label: resolvedLabel })
        : undefined;

    const descriptor = `${resolvedLabel} ${element.name} ${element.placeholder} ${element.groupHint}`;
    const consent =
      inputType === 'checkbox' || inputType === 'multiselect'
        ? CONSENT_WORDS.test(descriptor)
        : undefined;
    const sectionTitle = resolveSectionTitle(element, resolvedLabel, Boolean(consent), aiMatch?.groupTitle);
    const question =
      aiMatch?.question ||
      buildPlainQuestion(
        {
          label: resolvedLabel,
          inputType,
          vaultKey,
          namePart,
          isConfirm,
          isFollowUp: isFollowUpText,
          consent,
        },
        language
      );

    const customMatch =
      !vaultKey && remembered?.vaultKey !== 'none'
        ? matchCustomField(resolvedLabel, customFields)
        : null;
    const canApplyCustom =
      Boolean(customMatch) &&
      !consent &&
      !isFollowUpText &&
      inputType !== 'checkbox' &&
      inputType !== 'multiselect';

    const effectiveConfidence =
      element.customWidget && element.options.length === 0 ? Math.min(confidence, 0.7) : confidence;
    const isMediumConfidence =
      Boolean(vaultKey) &&
      effectiveConfidence >= 0.45 &&
      effectiveConfidence < AUTO_FILL_MIN_CONFIDENCE;

    const field: FocusField = {
      id: element.id || `live-field-${index}`,
      label: resolvedLabel,
      question,
      inputType,
      required: isFollowUpText ? false : element.required,
      groupId: 'pending',
      ...(vaultKey ? { vaultKey } : {}),
      ...(namePart ? { namePart } : {}),
      ...(dateFormatHint ? { dateFormatHint } : {}),
      ...(element.options.length ? { options: element.options.map((option) => ({ ...option })) } : {}),
      ...(consent !== undefined ? { consent } : {}),
      ...(element.customWidget ? { customWidget: true } : {}),
      ...(isMediumConfidence && vaultKey ? { suggestedVaultKey: vaultKey } : {}),
      ...(canApplyCustom && customMatch ? { learnedCustomKey: customMatch.key } : {}),
      value: canApplyCustom && customMatch ? customMatch.value : '',
      source: canApplyCustom && customMatch ? 'saved' : null,
      confidence: canApplyCustom ? 0.9 : effectiveConfidence,
      selector: element.selector,
      fingerprint,
      ...(element.customWidget || isMediumConfidence ? { needsUserAttention: true } : {}),
      ...(dependsOnOtherFieldId ? { dependsOnOtherFieldId } : {}),
    };

    prevElement = element;
    prevResolvedLabel = resolvedLabel.replace(/\s*\(confirm again\)\s*$/i, '').trim();

    if (isSensitiveField(field)) {
      excluded.push({ label: field.label, reason: 'sensitive field' });
      return;
    }
    fields.push(field);
    sectionTitles.push(sectionTitle);
    visualSections.push(element.visualSectionIndex);
  });

  const orderedGroups = buildOrderedGroups(fields, sectionTitles, visualSections);

  return {
    form: {
      id: 'live-page-form',
      title: 'Page form',
      fields,
      groups: orderedGroups,
    },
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
  rawElements: ScannedField[];
  leftovers: ScannedField[];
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

function selectLeftovers(
  elements: ScannedField[],
  siteMemory: Record<string, LearnedFieldMemory>,
  language: LanguageCode
): ScannedField[] {
  const leftovers: ScannedField[] = [];
  for (const element of elements) {
    const fingerprint = buildFieldFingerprint(element);
    if (siteMemory[fingerprint]) continue;
    const rule = matchFieldByRules(element);
    const hasHighConfidenceRule = Boolean(rule.key && rule.confidence >= AUTO_FILL_MIN_CONFIDENCE);
    const needsCleanLabel = looksLikeJunkLabel(element.label) || language !== 'EN';
    if (!hasHighConfidenceRule || needsCleanLabel) {
      leftovers.push(element);
    }
  }
  return leftovers;
}

/**
 * Instant (<50ms) scan + Site Memory + Deterministic Rules so Focus Mode opens immediately
 * with zero waiting, while `classifyLeftoversInBackground` upgrades unknown fields asynchronously.
 */
export async function scanActivePageFormFast(
  persona: PersonaProfile = EMPTY_PERSONA,
  options: ScanActiveFormOptions = {}
): Promise<LiveFormScanResult> {
  const scan = await scanPage();
  if (!scan.ok) {
    return {
      ok: false,
      form: null,
      rawElements: [],
      leftovers: [],
      excluded: scan.excluded,
      stats: scan.stats,
      pageTitle: scan.pageTitle,
      pageUrl: scan.pageUrl,
      reason: scan.reason ?? 'This page could not be scanned. Open a regular webpage and try again.',
    };
  }

  const language: LanguageCode = options.language ?? 'EN';
  const [siteMemory, customFields] = await Promise.all([
    getSiteMemory(scan.pageUrl),
    loadCustomFields(),
  ]);
  const leftovers = selectLeftovers(scan.elements, siteMemory, language);
  const adapted = buildAdapterResult(scan.elements, persona, {
    siteMemory,
    customFields,
    language,
  });
  const excluded = [...scan.excluded, ...adapted.excluded];

  if (adapted.form.fields.length === 0) {
    return {
      ok: false,
      form: null,
      rawElements: scan.elements,
      leftovers: [],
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
    rawElements: scan.elements,
    leftovers,
    excluded,
    stats: scan.stats,
    pageTitle: scan.pageTitle,
    pageUrl: scan.pageUrl,
    resolution: adapted.stats,
  };
}

/**
 * Background AI classification for leftover fields (never blocks Focus Mode startup).
 * Persists confident classifications into Site Memory for instant future visits.
 */
export async function classifyLeftoversInBackground(
  leftovers: ScannedField[],
  pageTitle: string,
  pageUrl: string | undefined,
  options: ScanActiveFormOptions = {}
): Promise<ClassifyBatchResult> {
  if (leftovers.length === 0) {
    return { classifications: new Map(), usedNanoCount: 0, usedCloudCount: 0 };
  }
  const savedPrefs = await getFormsAiPreferences();
  const language: LanguageCode = options.language ?? 'EN';
  const onDeviceOnly = options.onDeviceOnly ?? savedPrefs.onDeviceOnly;
  const nanoEnabled = options.nanoEnabled ?? savedPrefs.nanoEnabled;

  const aiBatch = await classifyLeftoverFields(leftovers, {
    pageTitle,
    language,
    onDeviceOnly,
    nanoEnabled,
  });

  if (pageUrl && aiBatch.classifications.size > 0) {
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
    await saveSiteMemoryEntries(pageUrl, learnedUpdates);
  }

  return aiBatch;
}

/**
 * Silently merges background AI results into an active FocusForm without overwriting
 * any answer the user already typed or edited.
 */
export function applyAiUpgradesToForm(
  currentForm: FocusForm,
  rawElements: ScannedField[],
  classifications: Map<string, AiFieldClassification>,
  persona: PersonaProfile,
  language: LanguageCode = 'EN'
): FocusForm {
  if (classifications.size === 0) return currentForm;
  const rawById = new Map(rawElements.map((el) => [el.id, el]));
  let changed = false;

  const nextFields = currentForm.fields.map((field) => {
    const aiMatch = classifications.get(field.id);
    if (!aiMatch) return field;
    const raw = rawById.get(field.id);
    const nextLabel = aiMatch.cleanLabel || field.label;
    const upgradedInputType =
      field.inputType === 'text' && isDateText(nextLabel) ? 'date' : field.inputType;
    const nextQuestion =
      aiMatch.question ||
      buildPlainQuestion(
        {
          label: nextLabel,
          inputType: upgradedInputType,
          vaultKey: aiMatch.vaultKey === 'none' ? field.vaultKey : aiMatch.vaultKey,
          namePart: field.namePart,
          consent: field.consent,
        },
        language
      );

    // Never overwrite a field the user already edited manually
    if (field.source === 'user' || field.value.trim() !== '') {
      if (
        nextLabel === field.label &&
        nextQuestion === field.question &&
        upgradedInputType === field.inputType
      ) {
        return field;
      }
      changed = true;
      return { ...field, label: nextLabel, inputType: upgradedInputType, question: nextQuestion };
    }

    const candidateVaultKey = aiMatch.vaultKey === 'none' ? undefined : aiMatch.vaultKey;
    const descriptor = `${nextLabel} ${raw?.name ?? ''} ${raw?.placeholder ?? ''} ${raw?.nearbyText ?? ''}`;
    const safeVaultKey =
      candidateVaultKey === 'fullName' && isNonUserNameField(descriptor)
        ? undefined
        : candidateVaultKey;
    const namePart =
      safeVaultKey === 'fullName' && raw
        ? detectNamePart({ ...raw, label: nextLabel })
        : field.namePart;

    const effectiveConfidence =
      field.customWidget && !(field.options && field.options.length > 0)
        ? Math.min(aiMatch.confidence, 0.7)
        : aiMatch.confidence;
    const isMediumConfidence =
      Boolean(safeVaultKey) &&
      effectiveConfidence >= 0.45 &&
      effectiveConfidence < AUTO_FILL_MIN_CONFIDENCE;

    changed = true;
    const candidateField: FocusField = {
      ...field,
      label: nextLabel,
      inputType: upgradedInputType,
      question: nextQuestion,
      ...(safeVaultKey
        ? {
          vaultKey: safeVaultKey,
          confidence: effectiveConfidence,
          suggestedVaultKey: isMediumConfidence ? safeVaultKey : undefined,
          needsUserAttention: Boolean(field.customWidget || isMediumConfidence),
        }
        : {}),
      ...(namePart ? { namePart } : {}),
    };
    if (isSensitiveField(candidateField)) {
      return {
        ...candidateField,
        vaultKey: undefined,
        suggestedVaultKey: undefined,
        needsUserAttention: false,
        value: '',
        source: null,
        confidence: 0,
      };
    }
    return candidateField;
  });

  if (!changed) return currentForm;

  // Re-group fields using the upgraded AI labels & groupTitles while staying in natural DOM order!
  const existingGroupTitles = new Map(currentForm.groups.map((g) => [g.id, g.title]));
  const rebuiltFields = nextFields.map((f) => ({ ...f }));
  const titles = rebuiltFields.map((field) => {
    const raw = rawById.get(field.id);
    const aiMatch = classifications.get(field.id);
    if (raw) {
      return resolveSectionTitle(raw, field.label, Boolean(field.consent), aiMatch?.groupTitle);
    }
    return aiMatch?.groupTitle || existingGroupTitles.get(field.groupId) || 'Additional Details';
  });
  const visuals = rebuiltFields.map((field) => rawById.get(field.id)?.visualSectionIndex);
  const rebuiltGroups = buildOrderedGroups(rebuiltFields, titles, visuals);

  return autoFillFromVault(
    { ...currentForm, fields: rebuiltFields, groups: rebuiltGroups },
    persona
  );
}

export interface DomDeltaMergeResult {
  form: FocusForm;
  addedElements: ScannedField[];
  newlyPopulatedFieldIds: string[];
  addedCount: number;
  removedCount: number;
  optionsUpdatedCount: number;
}

/**
 * Incrementally reconciles a dynamic DOM snapshot against the live FocusForm:
 * - Keeps all user-entered answers & AI labels on unchanged fields
 * - Refreshes dynamic dropdown/radio options (e.g. Country -> State -> City)
 * - Removes hidden/removed fields
 * - Adds newly revealed fields (and returns ONLY those new leftovers for delta-only AI)
 */
export async function mergeDomDeltaIntoForm(
  currentForm: FocusForm,
  snapshot: FocusScanPageResponse,
  persona: PersonaProfile,
  language: LanguageCode = 'EN'
): Promise<DomDeltaMergeResult> {
  const existingById = new Map(currentForm.fields.map((f) => [f.id, f]));
  const [siteMemory, customFields] = await Promise.all([
    getSiteMemory(snapshot.pageUrl),
    loadCustomFields(),
  ]);
  const adapted = buildAdapterResult(snapshot.elements, persona, {
    siteMemory,
    customFields,
    language,
  });
  const freshAutoFilled = autoFillFromVault(adapted.form, persona);

  const mergedFields: FocusField[] = [];
  const addedElements: ScannedField[] = [];
  const newlyPopulatedFieldIds: string[] = [];
  const rawById = new Map(snapshot.elements.map((el) => [el.id, el]));
  let optionsUpdatedCount = 0;

  for (const freshField of freshAutoFilled.fields) {
    const existing = existingById.get(freshField.id);
    if (existing) {
      const prevCount = existing.options?.length ?? 0;
      const nextCount = freshField.options?.length ?? 0;
      const oldOptKey = (existing.options ?? []).map((o) => `${o.value}:${o.label}`).join('|');
      const newOptKey = (freshField.options ?? []).map((o) => `${o.value}:${o.label}`).join('|');
      const optionsChanged = oldOptKey !== newOptKey;
      if (optionsChanged) optionsUpdatedCount += 1;
      if (prevCount === 0 && nextCount > 0) {
        newlyPopulatedFieldIds.push(freshField.id);
      }

      // Keep user edits & AI-upgraded label/question, while refreshing selector/options/required
      let stillValidValue = existing.value;
      if (optionsChanged && existing.value && freshField.options?.length) {
        const allowed = new Set(freshField.options.map((o) => o.value));
        if (existing.inputType === 'multiselect') {
          stillValidValue = serializeMulti(parseMulti(existing.value).filter((v) => allowed.has(v)));
        } else if (!allowed.has(existing.value)) {
          stillValidValue = '';
        }
      }
      // If dependent dropdown options just arrived and field was still empty, use freshly auto-filled value.
      const autoPopulatedValue =
        prevCount === 0 && nextCount > 0 && stillValidValue === '' && freshField.value !== ''
          ? freshField.value
          : stillValidValue;
      const nextSource =
        autoPopulatedValue !== stillValidValue
          ? freshField.source
          : stillValidValue === '' && optionsChanged
            ? null
            : existing.source;

      mergedFields.push({
        ...existing,
        selector: freshField.selector,
        required: freshField.required,
        ...(freshField.options ? { options: freshField.options } : { options: undefined }),
        value: autoPopulatedValue,
        source: nextSource,
      });
    } else {
      mergedFields.push(freshField);
      const raw = rawById.get(freshField.id);
      if (raw) {
        const fp = buildFieldFingerprint(raw);
        if (!siteMemory[fp]) {
          const rule = matchFieldByRules(raw);
          if (!(rule.key && rule.confidence >= AUTO_FILL_MIN_CONFIDENCE) || looksLikeJunkLabel(raw.label)) {
            addedElements.push(raw);
          }
        }
      }
    }
  }

  const survivingIds = new Set(mergedFields.map((f) => f.id));
  const removedCount = currentForm.fields.filter((f) => !survivingIds.has(f.id)).length;
  const addedCount = mergedFields.filter((f) => !existingById.has(f.id)).length;

  // Rebuild groups in natural DOM order preserving each field's best title
  const existingGroupTitle = new Map(currentForm.groups.map((g) => [g.id, g.title]));
  const freshGroupTitle = new Map(freshAutoFilled.groups.map((g) => [g.id, g.title]));
  const rebuiltFields = mergedFields.map((f) => ({ ...f }));
  const titles = rebuiltFields.map((f) =>
    existingById.has(f.id)
      ? existingGroupTitle.get(f.groupId) ?? freshGroupTitle.get(f.groupId) ?? 'Additional Details'
      : freshGroupTitle.get(f.groupId) ?? 'Additional Details'
  );
  const visuals = rebuiltFields.map((f) => rawById.get(f.id)?.visualSectionIndex);
  const rebuiltGroups = buildOrderedGroups(rebuiltFields, titles, visuals);

  return {
    form: {
      ...currentForm,
      fields: rebuiltFields,
      groups: rebuiltGroups,
    },
    addedElements,
    newlyPopulatedFieldIds,
    addedCount,
    removedCount,
    optionsUpdatedCount,
  };
}

export async function scanActivePageForm(
  persona: PersonaProfile = EMPTY_PERSONA,
  options: ScanActiveFormOptions = {}
): Promise<LiveFormScanResult> {
  const fast = await scanActivePageFormFast(persona, options);
  if (!fast.ok || !fast.form) return fast;

  const aiBatch = await classifyLeftoversInBackground(
    fast.leftovers,
    fast.pageTitle,
    fast.pageUrl,
    options
  );
  const upgraded = applyAiUpgradesToForm(
    fast.form,
    fast.rawElements,
    aiBatch.classifications,
    persona,
    options.language ?? 'EN'
  );

  return {
    ...fast,
    form: upgraded,
    resolution: {
      memoryHits: fast.resolution?.memoryHits ?? 0,
      ruleHits: fast.resolution?.ruleHits ?? 0,
      nanoHits: aiBatch.usedNanoCount,
      cloudHits: aiBatch.usedCloudCount,
      unresolvedCount: Math.max(
        0,
        (fast.resolution?.unresolvedCount ?? 0) - aiBatch.usedNanoCount - aiBatch.usedCloudCount
      ),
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
  const deviceVaultPatch: Partial<Pick<PersonaProfile, 'fullName' | 'email' | 'phone' | 'institution' | 'usn'>> = {};

  for (const field of form.fields) {
    if (isSensitiveField(field)) continue;
    const finalValue = (confirmedValues[field.id] ?? '').trim();
    if (!finalValue) continue;

    // Auto-populate any blank details on the user's real device profile (never overwriting existing ones)
    if (
      field.vaultKey &&
      (field.vaultKey !== 'fullName' || !field.namePart || field.namePart === 'full')
    ) {
      deviceVaultPatch[field.vaultKey] = finalValue;
    }

    if (!field.fingerprint) continue;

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
      updates[field.fingerprint] = {
        vaultKey: 'none',
        cleanLabel: field.label,
      };
    }
  }

  await Promise.all([
    saveSiteMemoryEntries(pageUrl, updates),
    mergeMissingPersonaDetails(persona.id, deviceVaultPatch),
  ]);
}
