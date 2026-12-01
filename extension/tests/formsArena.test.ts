import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getSensitiveFieldReason,
  isApaarExcludedField,
  isApaarFieldMetadata,
  isHashedOrOpaqueIdentifier,
  isOtpInputMetadata,
  looksLikeSensitiveValue,
} from '../src/features/forms/focus/fieldSafety';
import { looksLikeJunkLabel, matchFieldByRules } from '../src/features/forms/focus/fieldRules';
import { matchOptionByValueOrLabel } from '../src/features/forms/focus/optionMatch';
import { autoFillFromVault, buildPlan, isSensitiveField } from '../src/features/forms/focus/plan';
import { buildPlainQuestion } from '../src/features/forms/focus/plainQuestion';
import { buildZeroPiiClassifyPayload, scrubPotentialPiiText } from '../src/features/forms/focus/aiClassifier';
import {
  matchCustomField,
  normalizeCustomFieldKey,
  saveCustomField,
} from '../src/features/forms/focus/siteMemory';
import type { ScannedField } from '../src/features/forms/focus/scanMessages';
import type { FocusForm } from '../src/features/forms/focus/types';
import { LANGUAGE_META } from '../src/shared/voiceClient';
import type { PersonaProfile } from '../src/shared/types';

function makeLocalStorageMock(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

const DEMO_PERSONA: PersonaProfile = {
  id: 'college',
  label: 'College Persona',
  fullName: 'Mithin Krishna PS',
  email: 'mithinkrishna25@ssn.edu.in',
  phone: '+91 98401 22450',
  institution: 'SSN College of Engineering, Chennai',
  usn: '3122255002067',
};

test('Hashed & opaque identifier detection ignores generated IDs but keeps real field names', () => {
  assert.equal(isHashedOrOpaqueIdentifier('x8a92b'), true);
  assert.equal(isHashedOrOpaqueIdentifier(':r0:'), true);
  assert.equal(isHashedOrOpaqueIdentifier('«r0»'), true);
  assert.equal(isHashedOrOpaqueIdentifier('_r_0_'), true);
  assert.equal(isHashedOrOpaqueIdentifier('entry.12345678'), true);
  assert.equal(isHashedOrOpaqueIdentifier('entry.123456_sentinel'), true);
  assert.equal(isHashedOrOpaqueIdentifier('f3k91z'), true);
  assert.equal(isHashedOrOpaqueIdentifier('9f8e7d6c5b4a'), true);

  assert.equal(isHashedOrOpaqueIdentifier('address1'), false);
  assert.equal(isHashedOrOpaqueIdentifier('fullName'), false);
  assert.equal(isHashedOrOpaqueIdentifier('email'), false);
  assert.equal(looksLikeJunkLabel('x8a92b'), true);
  assert.equal(looksLikeJunkLabel('Email Address'), false);
});

test('Sensitive lock covers all 7 private categories while allowing postal PIN code & SSN College', () => {
  const blockedSamples = [
    { label: 'Account Password', type: 'password', name: 'pwd' },
    { label: 'Enter 6-digit OTP', type: 'text', name: 'otp_input' },
    { label: 'ATM Security PIN', type: 'text', name: 'atm_pin' },
    { label: 'UPI PIN Number', type: 'text', name: 'upi_pin' },
    { label: 'Security PIN Code', type: 'text', name: 'sec_pin' },
    { label: 'Credit Card Number', type: 'text', name: 'cc' },
    { label: 'CVV2', type: 'text', name: 'cvv2' },
    { label: 'Aadhaar Number', type: 'text', name: 'aadhaar_no' },
    { label: 'PAN Card Number', type: 'text', name: 'pancard_no' },
    { label: 'APAAR ID', type: 'text', name: 'apaar_id' },
    { label: 'ABC ID (Academic Bank of Credits)', type: 'text', name: 'abc_id' },
    { label: 'DigiLocker ID', type: 'text', name: 'digilocker' },
  ];

  for (const sample of blockedSamples) {
    const reason = getSensitiveFieldReason({
      type: sample.type,
      autocomplete: '',
      name: sample.name,
      id: sample.name,
      label: sample.label,
      placeholder: '',
      ariaLabel: '',
    });
    assert.ok(reason !== null, `Expected sensitive lock for "${sample.label}"`);
  }

  assert.equal(isOtpInputMetadata(1, 'tel', 'numeric', '[0-9]*'), true);
  assert.equal(
    isApaarFieldMetadata({ label: 'Student APAAR ID', id: 'apaar_box' }),
    true
  );
  assert.equal(
    isApaarExcludedField({
      label: 'Academic Bank of Credits ID',
      reason: 'APAAR / ABC ID (private — enter yourself)',
    }),
    true
  );

  // Postal PIN Code with id="pin" name="pin" must NOT be blocked
  const postalPinReason = getSensitiveFieldReason({
    type: 'text',
    autocomplete: 'postal-code',
    name: 'pin',
    id: 'pin',
    label: 'PIN Code',
    placeholder: '603110',
    ariaLabel: 'PIN Code',
  });
  assert.equal(postalPinReason, null);

  // Ensure normal words containing "pan" or SSN college domain are NOT blocked
  for (const safeLabel of ['PIN Code', 'Postal Pincode', 'Company Name', 'Panel Topic', 'SSN College Email']) {
    const reason = getSensitiveFieldReason({
      type: 'text',
      autocomplete: '',
      name: 'safe_field',
      id: 'safe_field',
      label: safeLabel,
      placeholder: 'name@ssn.edu.in',
      ariaLabel: '',
    });
    assert.equal(reason, null, `Did not expect false positive block on "${safeLabel}"`);
  }
});

test('Name parts split accurately into first, middle, and last and never auto-fill sensitive fields', () => {
  const form: FocusForm = {
    id: 'test-form',
    title: 'Registration',
    groups: [{ id: 'g1', title: 'Basic Details', fieldIds: ['f1', 'f2', 'f3', 'f_pan', 'f_apaar'] }],
    fields: [
      {
        id: 'f1',
        label: 'First Name',
        inputType: 'text',
        required: true,
        groupId: 'g1',
        vaultKey: 'fullName',
        namePart: 'first',
        value: '',
        source: null,
        confidence: 0.95,
      },
      {
        id: 'f2',
        label: 'Middle Name',
        inputType: 'text',
        required: false,
        groupId: 'g1',
        vaultKey: 'fullName',
        namePart: 'middle',
        value: '',
        source: null,
        confidence: 0.95,
      },
      {
        id: 'f3',
        label: 'Last Name',
        inputType: 'text',
        required: true,
        groupId: 'g1',
        vaultKey: 'fullName',
        namePart: 'last',
        value: '',
        source: null,
        confidence: 0.95,
      },
      {
        id: 'f_pan',
        label: 'PAN Number',
        inputType: 'text',
        required: false,
        groupId: 'g1',
        vaultKey: 'usn', // Adversarially pre-tagged to confirm defense-in-depth blocks it
        value: '',
        source: null,
        confidence: 0.99,
      },
      {
        id: 'f_apaar',
        label: 'APAAR ID',
        inputType: 'text',
        required: false,
        groupId: 'g1',
        vaultKey: 'usn',
        value: '',
        source: null,
        confidence: 0.99,
      },
    ],
  };

  const filled = autoFillFromVault(form, DEMO_PERSONA);
  assert.equal(filled.fields[0].value, 'Mithin');
  assert.equal(filled.fields[1].value, 'Krishna');
  assert.equal(filled.fields[2].value, 'PS');
  assert.equal(isSensitiveField(filled.fields[3]), true);
  assert.equal(filled.fields[3].value, '');
  assert.equal(isSensitiveField(filled.fields[4]), true);
  assert.equal(filled.fields[4].value, '');

  const plan = buildPlan(filled);
  assert.deepEqual(plan.autoFilledFieldIds, ['f1', 'f2', 'f3']);
});

test('Semantic rules & option matching work cleanly across select/radio/checkbox and Kannada', () => {
  const emailScan: ScannedField = {
    id: 'x8a92b',
    selector: '#x8a92b',
    kind: 'text',
    inputType: 'email',
    label: 'Email Address',
    placeholder: '',
    name: 'x8a92b',
    required: true,
    disabled: false,
    readOnly: false,
    hasValue: false,
    groupHint: 'Contact',
    autocomplete: 'email',
    options: [],
  };
  const rule = matchFieldByRules(emailScan);
  assert.equal(rule.key, 'email');
  assert.ok(rule.confidence >= 0.9);

  const genderOpts = [
    { value: 'm', label: 'ಪುರುಷ' },
    { value: 'f', label: 'ಮಹಿಳೆ' },
  ];
  assert.equal(matchOptionByValueOrLabel(genderOpts, 'Female')?.value, 'f');
  assert.equal(matchOptionByValueOrLabel(genderOpts, 'Male')?.value, 'm');
});

test('Custom field learning saves non-sensitive fields locally and blocks private IDs/values', async () => {
  (globalThis as { localStorage?: Storage }).localStorage = makeLocalStorageMock();

  const okSave = await saveCustomField('GitHub URL', 'https://github.com/pandapilot');
  assert.equal(okSave.saved, true);

  const entries = JSON.parse(
    (globalThis as { localStorage: Storage }).localStorage.getItem('surfie_forms_custom_fields_v1') || '{}'
  );
  const matched = matchCustomField('GitHub URL', entries);
  assert.equal(matched?.value, 'https://github.com/pandapilot');
  assert.equal(normalizeCustomFieldKey('T-Shirt Size'), 't shirt size');

  const blockedApaar = await saveCustomField('APAAR ID', '999988887777');
  assert.equal(blockedApaar.saved, false);

  const blockedPanValue = await saveCustomField('Tax Identifier', 'ABCDE1234F');
  assert.equal(blockedPanValue.saved, false);
  assert.equal(looksLikeSensitiveValue('1234 5678 9012'), true);
});

test('Zero-PII outbound payload firewall drops sensitive fields and scrubs PII strings', () => {
  const elements: ScannedField[] = [
    {
      id: 'f-safe',
      selector: '#github',
      kind: 'text',
      inputType: 'text',
      label: 'GitHub Profile',
      placeholder: 'Example: mithinkrishna25@ssn.edu.in',
      name: 'github',
      required: false,
      disabled: false,
      readOnly: false,
      hasValue: false,
      groupHint: 'Links',
      autocomplete: '',
      options: [],
      nearbyText: 'Call +91 98401 22450 if stuck',
    },
    {
      id: 'f-apaar',
      selector: '#apaar',
      kind: 'text',
      inputType: 'text',
      label: 'APAAR ID',
      placeholder: '12-digit ID',
      name: 'apaar_id',
      required: true,
      disabled: false,
      readOnly: false,
      hasValue: false,
      groupHint: 'Identity',
      autocomplete: '',
      options: [],
    },
    {
      id: 'f-pass',
      selector: '#pwd',
      kind: 'text',
      inputType: 'password',
      label: 'Password',
      placeholder: '',
      name: 'password',
      required: true,
      disabled: false,
      readOnly: false,
      hasValue: false,
      groupHint: 'Account',
      autocomplete: 'current-password',
      options: [],
    },
  ];

  const payload = buildZeroPiiClassifyPayload(elements, 'Student Registration', 'KN');
  assert.equal(payload.language, 'KN');
  assert.equal(payload.fields.length, 1);
  assert.equal(payload.fields[0].id, 'f-safe');

  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes('mithinkrishna25@ssn.edu.in'), false);
  assert.equal(serialized.includes('98401'), false);
  assert.equal(serialized.includes('APAAR'), false);
  assert.equal(serialized.includes('Password'), false);
  assert.equal(scrubPotentialPiiText('ABCDE1234F'), '[redacted-id]');
});

test('Kannada voice & Focus Mode plain-language questions are configured', () => {
  assert.equal(LANGUAGE_META.KN.browserLocale, 'kn-IN');
  assert.equal(LANGUAGE_META.KN.apiCode, 'kn');
  const q = buildPlainQuestion({ label: 'Email', inputType: 'email', vaultKey: 'email' }, 'KN');
  assert.ok(q.length > 0 && /[\u0C80-\u0CFF]/.test(q));
});
