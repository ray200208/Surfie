import { isHashedOrOpaqueIdentifier } from './fieldSafety';
import type { ScannedField } from './scanMessages';
import { FOCUS_VAULT_KEYS, type FocusVaultKey, type NamePart } from './types';

export interface RuleMatchResult {
  key?: FocusVaultKey;
  namePart?: NamePart;
  confidence: number;
  strongHint?: FocusVaultKey;
  source: 'autocomplete' | 'input-type' | 'keyword' | 'none';
}

const VALID_VAULT_KEY_SET = new Set<string>(FOCUS_VAULT_KEYS);

const NON_LATIN_SCRIPT_PATTERN = /[\u0900-\u097F\u0B80-\u0BFF\u0980-\u09FF\u0A00-\u0A7F\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F]/;

/**
 * Names that belong to someone/something OTHER than the user filling the form.
 * These must NEVER be auto-filled with the user's own PersonaProfile.fullName.
 */
const NON_USER_NAME_PATTERN =
  /\b(father|mother|parent|guardian|spouse|husband|wife|nominee|emergency|reference|referee|mentor|guide|advisor|teacher|faculty|principal|hod|dean|company|employer|organization|organisation|bank|branch|course|degree|program|project|team|event|city|district|state|country|street|locality|area|village|file|document|user[\s_-]?name|login|account|college|university|school|institute|institution)\b|पिता|माता|अभिभावक|पति|पत्नी|தந்தை|தாய்|பாதுகாவலர்/i;

const FIRST_NAME_PATTERN = /\b(first[\s_-]*name|given[\s_-]*name|forename|f[\s_-]*name)\b|पहला नाम|முதல் பெயர்/i;
const MIDDLE_NAME_PATTERN = /\b(middle[\s_-]*name|m[\s_-]*name|second[\s_-]*name)\b|मध्य नाम|நடுப் பெயர்/i;
const LAST_NAME_PATTERN = /\b(last[\s_-]*name|sur[\s_-]*name|family[\s_-]*name|l[\s_-]*name)\b|अंतिम नाम|उपनाम|கடைசி பெயர்/i;

const CONFIRM_FIELD_PATTERN =
  /\b(confirm|re[\s_-]*enter|re[\s_-]*type|verify|repeat|again)\b|पुष्टि|दोबारा|पुनः|உறுதிப்படுத்து|மீண்டும்/i;

const DOB_PATTERN =
  /\b(dob|d\.o\.b\.?|date[\s_-]*of[\s_-]*birth|birth[\s_-]*date|birthday|born[\s_-]*on)\b|जन्म[\s_-]*तिथि|जन्म[\s_-]*दिनांक|பிறந்த[\s_-]*தேதி/i;

const ANY_DATE_FIELD_PATTERN =
  /\b(dob|d\.o\.b\.?|date[\s_-]*of[\s_-]*birth|birth[\s_-]*date|birthday|born[\s_-]*on|date|dated|start[\s_-]*date|end[\s_-]*date|from[\s_-]*date|to[\s_-]*date|joining[\s_-]*date|graduation[\s_-]*date|passing[\s_-]*date|issue[\s_-]*date|exam[\s_-]*date|travel[\s_-]*date|appointment[\s_-]*date|admission[\s_-]*date|check[\s_-]*in|check[\s_-]*out)\b|तिथि|दिनांक|तारीख|தேதி/i;

const DATE_FORMAT_PLACEHOLDER_PATTERN =
  /\b(dd[\s./-]mm[\s./-]yyyy|mm[\s./-]dd[\s./-]yyyy|yyyy[\s./-]mm[\s./-]dd|dd[\s./-]mm[\s./-]yy|dd[\s./-]mmm[\s./-]yyyy)\b/i;

const OTHER_SPECIFY_PATTERN =
  /\b(if[\s_-]*other|other[\s_-]*please|specify|please[\s_-]*specify|other[\s_-]*option|custom[\s_-]*value|not[\s_-]*listed)\b|अन्य|निर्दिष्ट|மற்றவை/i;

const AUTOCOMPLETE_TO_VAULT: Record<string, FocusVaultKey> = {
  email: 'email',
  tel: 'phone',
  'tel-national': 'phone',
  'tel-local': 'phone',
  name: 'fullName',
  'given-name': 'fullName',
  'additional-name': 'fullName',
  'family-name': 'fullName',
  organization: 'institution',
};

interface MultilingualKeywordRule {
  key: FocusVaultKey;
  english: string[];
  multilingual: string[];
}

const KEYWORD_RULES: MultilingualKeywordRule[] = [
  {
    key: 'email',
    english: ['email', 'e mail', 'email address', 'mail id', 'college mail', 'official email', 'personal email'],
    multilingual: ['ईमेल', 'ई-मेल', 'ई मेल', 'மின்னஞ்சல்', 'இமெயில்'],
  },
  {
    key: 'phone',
    english: ['phone', 'mobile', 'telephone', 'whatsapp', 'whatsapp no', 'contact number', 'contact no', 'mob no', 'cell', 'phone number', 'mobile number'],
    multilingual: ['मोबाइल', 'फ़ोन', 'फोन', 'दूरभाष', 'संपर्क नंबर', 'व्हाट्सएप', 'கைபேசி', 'தொலைபேசி', 'மொபைல்', 'தொடர்பு எண்'],
  },
  {
    key: 'usn',
    english: [
      'usn', 'prn', 'srn', 'roll', 'roll no', 'roll number', 'student id', 'registration number',
      'registration no', 'reg no', 'reg number', 'enrollment number', 'enrolment number',
      'hall ticket', 'admission number', 'matriculation', 'university seat number',
    ],
    multilingual: ['रोल नंबर', 'रोल नं', 'पंजीकरण संख्या', 'नामांकन संख्या', 'छात्र आईडी', 'பதிவு எண்', 'மாணவர் எண்', 'சேர்க்கை எண்'],
  },
  {
    key: 'institution',
    english: ['college', 'university', 'institution', 'institute', 'school', 'campus', 'organization', 'organisation', 'college name'],
    multilingual: ['कॉलेज', 'महाविद्यालय', 'विश्वविद्यालय', 'संस्थान', 'स्कूल', 'विद्यालय', 'கல்லூரி', 'பல்கலைக்கழகம்', 'நிறுவனம்', 'பள்ளி'],
  },
  {
    key: 'fullName',
    english: [
      'full name', 'your name', 'student name', 'candidate name', 'applicant name',
      'first name', 'middle name', 'last name', 'surname', 'given name', 'family name', 'name',
    ],
    multilingual: ['पूरा नाम', 'पहला नाम', 'मध्य नाम', 'अंतिम नाम', 'नाम', 'छात्र का नाम', 'आवेदक का नाम', 'முழு பெயர்', 'முதல் பெயர்', 'கடைசி பெயர்', 'பெயர்', 'மாணவர் பெயர்'],
  },
];

export function isValidVaultKey(value: unknown): value is FocusVaultKey {
  return typeof value === 'string' && VALID_VAULT_KEY_SET.has(value);
}

export function looksLikeJunkLabel(label: string): boolean {
  const trimmed = label.trim();
  if (!trimmed) return true;
  if (/^(form[\s_-]*field|form[\s_-]*input|input[\s_-]*\d*|field[\s_-]*\d*)$/i.test(trimmed)) {
    return true;
  }
  return isHashedOrOpaqueIdentifier(trimmed);
}

export function isNonEnglishText(text: string): boolean {
  return NON_LATIN_SCRIPT_PATTERN.test(text);
}

export function isNonUserNameField(descriptor: string): boolean {
  return NON_USER_NAME_PATTERN.test(descriptor);
}

export function isConfirmField(descriptor: string): boolean {
  return CONFIRM_FIELD_PATTERN.test(descriptor);
}

export function isOtherSpecifyText(descriptor: string): boolean {
  return OTHER_SPECIFY_PATTERN.test(descriptor);
}

export function detectNamePart(element: Pick<ScannedField, 'label' | 'name' | 'placeholder' | 'autocomplete' | 'nearbyText'>): NamePart {
  const acTokens = element.autocomplete.trim().toLowerCase().split(/\s+/);
  if (acTokens.includes('given-name')) return 'first';
  if (acTokens.includes('additional-name')) return 'middle';
  if (acTokens.includes('family-name')) return 'last';

  const descriptor = `${element.label} ${element.name} ${element.placeholder}`;
  if (FIRST_NAME_PATTERN.test(descriptor)) return 'first';
  if (MIDDLE_NAME_PATTERN.test(descriptor)) return 'middle';
  if (LAST_NAME_PATTERN.test(descriptor)) return 'last';
  return 'full';
}

export function isDobText(text: string): boolean {
  return DOB_PATTERN.test(text);
}

export function isDateText(text: string): boolean {
  return ANY_DATE_FIELD_PATTERN.test(text) || DATE_FORMAT_PLACEHOLDER_PATTERN.test(text);
}

export function isDateOrDobField(element: Pick<ScannedField, 'kind' | 'inputType' | 'label' | 'name' | 'placeholder' | 'autocomplete' | 'nearbyText'>): boolean {
  if (element.inputType === 'date') return true;
  if (element.kind !== 'text') return false;
  const ac = element.autocomplete.trim().toLowerCase();
  if (ac.includes('bday')) return true;
  const primary = `${element.label} ${element.name} ${element.placeholder}`;
  return ANY_DATE_FIELD_PATTERN.test(primary) || DATE_FORMAT_PLACEHOLDER_PATTERN.test(`${primary} ${element.nearbyText ?? ''}`);
}

export function extractDateFormatHint(element: Pick<ScannedField, 'placeholder' | 'label' | 'nearbyText'>): string | undefined {
  const combined = `${element.placeholder} ${element.label} ${element.nearbyText ?? ''}`;
  const match = combined.match(DATE_FORMAT_PLACEHOLDER_PATTERN);
  return match ? match[1].toUpperCase() : undefined;
}

export function normalizeAscii(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function hasEnglishPhrase(descriptor: string, phrase: string): boolean {
  const padded = ` ${normalizeAscii(descriptor)} `;
  const normPhrase = normalizeAscii(phrase);
  if (!normPhrase) return false;
  return padded.includes(` ${normPhrase} `);
}

function hasMultilingualPhrase(rawDescriptor: string, phrase: string): boolean {
  return rawDescriptor.toLowerCase().includes(phrase.toLowerCase());
}

function autocompleteVaultKey(autocomplete: string): FocusVaultKey | undefined {
  const tokens = autocomplete.trim().toLowerCase().split(/\s+/);
  for (let idx = tokens.length - 1; idx >= 0; idx -= 1) {
    const mapped = AUTOCOMPLETE_TO_VAULT[tokens[idx]];
    if (mapped) return mapped;
  }
  return undefined;
}

export function strongRuleHint(element: ScannedField): FocusVaultKey | undefined {
  const byAutocomplete = autocompleteVaultKey(element.autocomplete);
  if (byAutocomplete) {
    if (byAutocomplete === 'fullName' && isNonUserNameField(`${element.label} ${element.name} ${element.placeholder}`)) {
      return undefined;
    }
    return byAutocomplete;
  }
  if (element.inputType === 'email') return 'email';
  if (element.inputType === 'tel') return 'phone';
  return undefined;
}

export function matchFieldByRules(element: ScannedField): RuleMatchResult {
  const strongHint = strongRuleHint(element);
  if (strongHint) {
    const source = autocompleteVaultKey(element.autocomplete) ? 'autocomplete' : 'input-type';
    const namePart = strongHint === 'fullName' ? detectNamePart(element) : undefined;
    return { key: strongHint, namePart, confidence: 0.95, strongHint, source };
  }

  const primaryDescriptor = `${element.label} ${element.name} ${element.placeholder}`;
  const rawDescriptor = [
    element.label,
    element.name,
    element.placeholder,
    element.groupHint,
    element.nearbyText ?? '',
  ].join(' ');
  const nonUserName = isNonUserNameField(primaryDescriptor) || isNonUserNameField(element.nearbyText ?? '');

  // 1. Exact phrase match on primary descriptor (label/name/placeholder)
  for (const rule of KEYWORD_RULES) {
    if (rule.key === 'fullName' && nonUserName) continue;
    if (
      rule.english.some((phrase) => hasEnglishPhrase(primaryDescriptor, phrase)) ||
      rule.multilingual.some((phrase) => hasMultilingualPhrase(primaryDescriptor, phrase))
    ) {
      return {
        key: rule.key,
        namePart: rule.key === 'fullName' ? detectNamePart(element) : undefined,
        confidence: 0.9,
        source: 'keyword',
      };
    }
  }

  // 2. Exact phrase match including nearby container text & group hint
  for (const rule of KEYWORD_RULES) {
    if (rule.key === 'fullName' && nonUserName) continue;
    if (
      rule.english.some((phrase) => hasEnglishPhrase(rawDescriptor, phrase)) ||
      rule.multilingual.some((phrase) => hasMultilingualPhrase(rawDescriptor, phrase))
    ) {
      return {
        key: rule.key,
        namePart: rule.key === 'fullName' ? detectNamePart(element) : undefined,
        confidence: 0.85,
        source: 'keyword',
      };
    }
  }

  // 3. Partial token match (low confidence — will trigger AI if available)
  const normPrimary = normalizeAscii(primaryDescriptor);
  for (const rule of KEYWORD_RULES) {
    if (rule.key === 'fullName' && nonUserName) continue;
    const matched = rule.english.some((phrase) => {
      const normPhrase = normalizeAscii(phrase);
      if (normPhrase.includes(' ') || normPhrase.length < 3) return false;
      return normPrimary
        .split(' ')
        .some((word) => word.length >= 3 && word !== normPhrase && word.includes(normPhrase));
    });
    if (matched) {
      return {
        key: rule.key,
        namePart: rule.key === 'fullName' ? detectNamePart(element) : undefined,
        confidence: 0.5,
        source: 'keyword',
      };
    }
  }

  return { confidence: 0, source: 'none' };
}

export function contradictsStrongRule(
  element: ScannedField,
  proposedKey: FocusVaultKey | 'none'
): boolean {
  const hint = strongRuleHint(element);
  if (!hint) return false;
  if (proposedKey === 'none') return true;
  return proposedKey !== hint;
}
