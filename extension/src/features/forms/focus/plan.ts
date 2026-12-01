import type { PersonaProfile } from '../../../shared/types';
import { AUTO_FILL_MIN_CONFIDENCE, CARD_GROUP_MAX_FIELDS, CARD_GROUP_MIN_FIELDS, SHORT_FORM_MAX_FIELDS } from './constants';
import { getSensitiveFieldReason } from './fieldSafety';
import { matchOptionByValueOrLabel } from './optionMatch';
import type {
  FocusField,
  FocusForm,
  FocusFieldSource,
  FocusMode,
  FocusPlan,
  FocusStep,
  ReviewItem,
} from './types';

function isEmpty(value: string): boolean {
  return value.trim().length === 0;
}

export function parseMulti(value: string): string[] {
  return value === '' ? [] : value.split('\n').filter((item) => item !== '');
}

export function serializeMulti(values: string[]): string {
  return values.join('\n');
}

function isUnanswered(field: FocusField): boolean {
  if (field.inputType === 'checkbox') return field.value !== 'true';
  if (field.inputType === 'multiselect') return parseMulti(field.value).length === 0;
  return isEmpty(field.value);
}

function findOption(field: FocusField, value: string) {
  return matchOptionByValueOrLabel(field.options, value);
}

export function chooseMode(form: FocusForm): FocusMode {
  return form.fields.length <= SHORT_FORM_MAX_FIELDS ? 'spotlight-only' : 'cards';
}

function resolveNamePartValue(fullName: string, part?: FocusField['namePart']): string {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  if (!part || part === 'full') return words.join(' ');
  if (part === 'first') return words[0];
  if (part === 'last') return words.length >= 2 ? words[words.length - 1] : '';
  if (part === 'middle') return words.length >= 3 ? words.slice(1, -1).join(' ') : '';
  return words.join(' ');
}

export function autoFillFromVault(form: FocusForm, persona: PersonaProfile): FocusForm {
  let changed = false;
  const fields = form.fields.map((field) => {
    if (isSensitiveField(field)) return field;
    if (field.source === 'saved' && !isEmpty(field.value)) return field;
    if (!field.vaultKey || !(field.confidence >= AUTO_FILL_MIN_CONFIDENCE)) return field;
    if (field.consent) return field;

    const rawValue = persona[field.vaultKey];
    if (typeof rawValue !== 'string' || isEmpty(rawValue)) return field;
    const value =
      field.vaultKey === 'fullName' ? resolveNamePartValue(rawValue, field.namePart) : rawValue;
    if (isEmpty(value)) return field;

    let fillValue = value;
    if (field.inputType === 'select' && field.options?.length) {
      const matchingOptions = [findOption(field, value)];
      if (!matchingOptions[0]) return field;
      fillValue = matchingOptions[0]!.value;
    } else if (
      field.inputType === 'checkbox' ||
      field.inputType === 'radio' ||
      field.inputType === 'multiselect'
    ) {
      if (!field.options?.length) return field;
      const values = field.inputType === 'multiselect' ? parseMulti(value) : [value];
      const matchingOptions = values.map((item) => findOption(field, item));
      if (values.length === 0 || matchingOptions.some((option) => option === undefined)) return field;
      if (field.inputType === 'checkbox') {
        fillValue = 'true';
      } else if (field.inputType === 'multiselect') {
        fillValue = serializeMulti(matchingOptions.map((option) => option!.value));
      } else {
        fillValue = matchingOptions[0]!.value;
      }
    }

    changed = true;
    return { ...field, value: fillValue, source: 'vault' as const };
  });

  return changed ? { ...form, fields } : form;
}

interface GroupChunk {
  title: string;
  fieldIds: string[];
}

function isCoupledField(field: FocusField | undefined, prevField: FocusField | undefined): boolean {
  if (!field || !prevField) return false;
  if (/\(confirm again\)|\(if other \/ specify\)/i.test(field.label)) return true;
  if (
    (field.namePart === 'middle' || field.namePart === 'last') &&
    (prevField.namePart === 'first' || prevField.namePart === 'middle')
  ) {
    return true;
  }
  const cur = field.label.toLowerCase();
  const prev = prevField.label.toLowerCase();
  return (
    /(district|city|town|pin|postal|zip)/.test(cur) &&
    /(country|state|district|city)/.test(prev)
  );
}

function chunkGroup(
  title: string,
  fieldIds: string[],
  fieldsById: Map<string, FocusField>
): GroupChunk[] {
  if (fieldIds.length <= CARD_GROUP_MAX_FIELDS) return [{ title, fieldIds }];

  const rawChunks: string[][] = [];
  let offset = 0;
  while (offset < fieldIds.length) {
    let end = Math.min(offset + CARD_GROUP_MAX_FIELDS, fieldIds.length);
    // Avoid splitting right before a coupled field (Confirm, If Other, State -> District/City)
    if (
      end < fieldIds.length &&
      end - offset >= 2 &&
      isCoupledField(fieldsById.get(fieldIds[end]), fieldsById.get(fieldIds[end - 1]))
    ) {
      end -= 1;
    }
    rawChunks.push(fieldIds.slice(offset, end));
    offset = end;
  }

  return rawChunks.map((ids, idx) => ({
    title: rawChunks.length === 1 ? title : `${title} (${idx + 1} of ${rawChunks.length})`,
    fieldIds: ids,
  }));
}

function isGenericGroupTitle(title: string): boolean {
  return /^(additional details|other|form|details)$/i.test(title.trim());
}

function isConsentGroupTitle(title: string): boolean {
  return /consent|declaration|terms/i.test(title);
}

function combineSmallGroups(steps: GroupChunk[]): GroupChunk[] {
  const combined: GroupChunk[] = [];
  let index = 0;

  while (index < steps.length) {
    const current = steps[index];
    const next = steps[index + 1];

    // Only merge a 1-field generic/orphan card into an adjacent non-consent card;
    // keep distinct named sections clean instead of mashing unrelated titles together!
    if (
      current.fieldIds.length < CARD_GROUP_MIN_FIELDS &&
      isGenericGroupTitle(current.title) &&
      next &&
      !isConsentGroupTitle(next.title) &&
      current.fieldIds.length + next.fieldIds.length <= CARD_GROUP_MAX_FIELDS
    ) {
      combined.push({
        title: next.title,
        fieldIds: [...current.fieldIds, ...next.fieldIds],
      });
      index += 2;
      continue;
    }

    if (
      current.fieldIds.length < CARD_GROUP_MIN_FIELDS &&
      isGenericGroupTitle(current.title) &&
      combined.length > 0
    ) {
      const previous = combined[combined.length - 1];
      if (
        !isConsentGroupTitle(previous.title) &&
        previous.fieldIds.length + current.fieldIds.length <= CARD_GROUP_MAX_FIELDS
      ) {
        combined[combined.length - 1] = {
          title: previous.title,
          fieldIds: [...previous.fieldIds, ...current.fieldIds],
        };
        index += 1;
        continue;
      }
    }

    combined.push(current);
    index += 1;
  }

  return combined;
}

function buildCardSteps(form: FocusForm, gapFieldIds: Set<string>): FocusStep[] {
  const fieldsById = new Map(form.fields.map((field) => [field.id, field]));
  const groupSteps = form.groups.flatMap((group) => {
    const gapIds = group.fieldIds.filter((id) => gapFieldIds.has(id) && fieldsById.has(id));
    if (gapIds.length === 0) return [];
    return chunkGroup(group.title, gapIds, fieldsById);
  });

  return combineSmallGroups(groupSteps).map((group) => ({
    kind: 'group',
    title: group.title,
    fieldIds: group.fieldIds,
  }));
}

function isOtherValueSelected(parentField: FocusField | undefined): boolean {
  if (!parentField || isEmpty(parentField.value)) return false;
  const matched = findOption(parentField, parentField.value);
  const combined = `${parentField.value} ${matched?.label ?? ''}`;
  return /\b(other|others|specify|custom|not\s+listed)\b|अन्य|மற்றவை/i.test(combined);
}

function isFieldRelevant(field: FocusField, fieldsById: Map<string, FocusField>): boolean {
  if (!field.dependsOnOtherFieldId) return true;
  return isOtherValueSelected(fieldsById.get(field.dependsOnOtherFieldId));
}

export function buildPlan(form: FocusForm, modeOverride?: FocusMode): FocusPlan {
  const mode = modeOverride ?? chooseMode(form);
  const fieldsById = new Map(form.fields.map((field) => [field.id, field]));
  const activeFields = form.fields.filter((field) => isFieldRelevant(field, fieldsById));
  const autoFilledFieldIds = activeFields
    .filter((field) => field.source === 'vault' || field.source === 'saved')
    .map((field) => field.id);
  const gapFields = activeFields.filter(
    (field) =>
      ((field.source !== 'vault' && field.source !== 'saved') || isUnanswered(field)) &&
      isUnanswered(field)
  );
  const gapFieldIds = gapFields.map((field) => field.id);
  const gapFieldIdSet = new Set(gapFieldIds);
  const reviewStep: FocusStep = {
    kind: 'review',
    title: 'Review',
    fieldIds: activeFields.map((field) => field.id),
  };

  const steps =
    mode === 'spotlight-only'
      ? gapFields.map((field): FocusStep => ({
          kind: 'field',
          title: field.label,
          fieldIds: [field.id],
        }))
      : buildCardSteps(form, gapFieldIdSet);

  return {
    mode,
    autoFilledFieldIds,
    gapFieldIds,
    steps: [...steps, reviewStep],
  };
}

export function isSensitiveField(field: FocusField): boolean {
  return (
    getSensitiveFieldReason({
      type: field.inputType,
      autocomplete: '',
      name: field.id,
      id: field.id,
      label: field.label,
      placeholder: '',
      ariaLabel: '',
    }) !== null
  );
}

export function buildReviewItems(form: FocusForm): ReviewItem[] {
  const fieldsById = new Map(form.fields.map((field) => [field.id, field]));
  return form.fields
    .filter((field) => isFieldRelevant(field, fieldsById))
    .map((field: FocusField) => {
    const sensitive = isSensitiveField(field);
    const matchingOption = field.inputType === 'select' ? findOption(field, field.value) : undefined;

    const selectedValues =
      field.inputType === 'multiselect'
        ? parseMulti(field.value)
        : field.inputType === 'radio'
          ? [field.value]
          : [];
    const selectedLabels = selectedValues.map((value) => findOption(field, value)?.label ?? value);
    const displayValue =
      field.inputType === 'checkbox'
        ? field.value === 'true' ? 'Yes' : 'No'
        : field.inputType === 'radio' || field.inputType === 'multiselect'
          ? selectedLabels.join(', ')
          : matchingOption?.label ?? field.value;
    const missing = field.required && isUnanswered(field);

    return {
      fieldId: field.id,
      label: field.label,
      inputType: field.inputType,
      ...(field.options ? { options: field.options.map((option) => ({ ...option })) } : {}),
      value: sensitive ? '' : field.value,
      displayValue: sensitive ? 'Hidden (you type this yourself)' : displayValue,
      source: field.source,
      required: field.required,
      missing: !sensitive && missing,
      sensitive,
    };
  });
}

export function canSubmit(items: ReviewItem[]): boolean {
  return items.every((item) => item.sensitive || !item.missing);
}

export function getConfirmableValues(form: FocusForm): Record<string, string> {
  return Object.fromEntries(
    form.fields
      .filter((field) => !isSensitiveField(field) && !isEmpty(field.value))
      .map((field) => [field.id, field.value])
  );
}

export function applyFieldValue(
  form: FocusForm,
  fieldId: string,
  value: string,
  source: FocusFieldSource
): FocusForm {
  const fieldIndex = form.fields.findIndex((field) => field.id === fieldId);
  if (fieldIndex === -1) return form;

  const fields = form.fields.map((field, index) =>
    index === fieldIndex ? { ...field, value, source } : field
  );
  return { ...form, fields };
}
