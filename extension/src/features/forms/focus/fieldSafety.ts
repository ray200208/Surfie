export interface SensitiveFieldDetails {
  type: string;
  autocomplete: string;
  name: string;
  id: string;
  label: string;
  placeholder: string;
  ariaLabel: string;
  webkitTextSecurity?: string;
}

const APAAR_PATTERN =
  /apaar[\s_-]*(?:id|number|no)?|academic[\s_-]*bank[\s_-]*of[\s_-]*credits|(?<![a-z0-9])abc[\s_-]*id(?![a-z0-9])|digilocker[\s_-]*(?:id|number|no)?/i;
const PASSWORD_PATTERN = /password|passcode|passphrase/i;
const OTP_PATTERN = /otp|one[\s_-]*time|verification[\s_-]*code|auth[\s_-]*code|mfa[\s_-]*code/i;
const CARD_CVV_PATTERN =
  /card[\s_-]*(?:number|no|num)|credit[\s_-]*(?:card|no|number)|debit[\s_-]*(?:card|no|number)|(?<![a-z0-9])(?:cvv2?|cvc2?)(?![a-z0-9])|expir(?:y|ation)/i;
const AADHAAR_PATTERN = /aadhaar|aadhar|uidai/i;
const PAN_PATTERN =
  /(?<![a-z0-9])pan(?![a-z0-9])|(?<![a-z0-9])pan(?:card|number|num|no|id)(?![a-z0-9])|permanent[\s_-]*account[\s_-]*number/i;
const BANK_FINANCE_PATTERN =
  /social[\s_-]*security|(?<![a-z0-9])ssn(?![\s_.-]*(?:edu|college|university|institute|school))(?![a-z0-9])|account[\s_-]*number|ifsc/i;
const EXPLICIT_SECURITY_PIN_PATTERN =
  /\b(?:security|atm|upi|mpin|tpin|card|bank|debit|credit|unlock|login|transaction)[\s_-]*pin(?:\b|[\s_-]*(?:code|number|no)\b)|\bpin[\s_-]*(?:security|unlock)\b/i;
const POSTAL_PIN_TEXT_PATTERN =
  /\b(?:postal[\s_-]*pin(?:[\s_-]*code)?|pincode|pin[\s_-]*(?:code|number|no))\b/i;
const AUTOCOMPLETE_SENSITIVE = /^(current-password|new-password|one-time-code|cc-)/i;

function isSecurityPinDescriptor(details: SensitiveFieldDetails): boolean {
  const descriptor = `${details.name} ${details.id} ${details.label} ${details.placeholder} ${details.ariaLabel}`;
  if (EXPLICIT_SECURITY_PIN_PATTERN.test(descriptor)) return true;
  const semanticText = `${details.label} ${details.placeholder} ${details.ariaLabel}`.trim();
  // If user-facing text explicitly specifies a postal PIN Code / Pincode, do not treat id="pin" / name="pin" as a security PIN.
  if (POSTAL_PIN_TEXT_PATTERN.test(semanticText) && !EXPLICIT_SECURITY_PIN_PATTERN.test(semanticText)) {
    return false;
  }
  const withoutPostalPin = descriptor
    .replace(/\bpostal[\s_-]*pin(?:[\s_-]*code)?\b/gi, '')
    .replace(/\bpincode\b/gi, '')
    .replace(/\bpin[\s_-]*(?:code|number|no)\b/gi, '');
  return /\bpin\b/i.test(withoutPostalPin);
}

export function isApaarFieldMetadata(details: Partial<SensitiveFieldDetails>): boolean {
  const descriptor = [
    details.name ?? '',
    details.id ?? '',
    details.label ?? '',
    details.placeholder ?? '',
    details.ariaLabel ?? '',
  ].join(' ');
  return APAAR_PATTERN.test(descriptor);
}

export function isApaarExcludedField(item: { label: string; reason: string }): boolean {
  return APAAR_PATTERN.test(`${item.label} ${item.reason}`);
}

export function getSensitiveFieldReason(details: SensitiveFieldDetails): string | null {
  const type = details.type.toLowerCase();
  const autocomplete = details.autocomplete.trim().split(/\s+/);
  const descriptor = `${details.name} ${details.id} ${details.label} ${details.placeholder} ${details.ariaLabel}`;

  if (type === 'password' || type === 'hidden') return 'password or hidden credential field';
  if (autocomplete.some((token) => AUTOCOMPLETE_SENSITIVE.test(token))) {
    return 'credential autocomplete field';
  }
  if (APAAR_PATTERN.test(descriptor)) return 'APAAR / ABC ID (private — enter yourself)';
  if (PASSWORD_PATTERN.test(descriptor)) return 'password field';
  if (OTP_PATTERN.test(descriptor)) return 'OTP or verification code';
  if (isSecurityPinDescriptor(details)) return 'security PIN';
  if (CARD_CVV_PATTERN.test(descriptor)) return 'payment card or CVV';
  if (AADHAAR_PATTERN.test(descriptor)) return 'Aadhaar ID (private — enter yourself)';
  if (PAN_PATTERN.test(descriptor)) return 'PAN card / tax ID (private — enter yourself)';
  if (BANK_FINANCE_PATTERN.test(descriptor)) return 'sensitive financial identifier';
  if (details.webkitTextSecurity && details.webkitTextSecurity !== 'none') return 'obscured text field';
  return null;
}

export function isOtpInputMetadata(
  maxLength: number,
  type: string,
  inputMode: string,
  pattern: string
): boolean {
  const normalizedType = type.toLowerCase();
  const numericHint =
    normalizedType === 'number' ||
    normalizedType === 'tel' ||
    inputMode.toLowerCase() === 'numeric' ||
    pattern.includes('0-9');
  return maxLength === 1 && numericHint;
}

/**
 * Returns true if a control ID/name is a generated or hashed identifier (e.g. "x8a92b", ":r0:", "entry.12345")
 * that should NEVER be shown to the user as a field label.
 */
export function isHashedOrOpaqueIdentifier(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (/^[:_«][a-z]*r[0-9a-z_]+[:_»]?$/i.test(trimmed) || /^:[a-z0-9]+:$/i.test(trimmed)) return true;
  if (/^entry\.\d+/i.test(trimmed)) return true;
  if (/^(form_?input|input_?\d*|field_?\d*|[a-f0-9]{8,}|[a-z0-9_-]{16,})$/i.test(trimmed)) {
    return true;
  }
  // Short mixed-hash IDs like "x8a92b", "f3k91z", "fld_9x2a" where digits sit inside letters
  if (/^[a-z0-9_-]{4,15}$/i.test(trimmed) && /[a-z]\d+[a-z]/i.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Prevents storing sensitive IDs or payment numbers into local learned custom fields.
 */
export function looksLikeSensitiveValue(value: string): boolean {
  const compact = value.replace(/[\s-]+/g, '').toUpperCase();
  if (!compact) return false;
  // Standard Indian PAN format (ABCDE1234F)
  if (/^[A-Z]{5}\d{4}[A-Z]$/.test(compact)) return true;
  // 12-digit Aadhaar or APAAR ID
  if (/^\d{12}$/.test(compact)) return true;
  // 13-19 digit payment card number
  if (/^\d{13,19}$/.test(compact)) return true;
  return false;
}
