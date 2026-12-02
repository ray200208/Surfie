import { useState, type KeyboardEvent } from 'react';
import { BookmarkPlus, Check, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import type { LanguageCode } from '../../../shared/types';
import {
  requestFormVoicePolish,
  type FormVoiceSuggestion,
} from '../../../shared/voiceClient';
import { VoiceInputButton } from '../../../sidepanel/VoiceInputButton';
import { isSensitiveField, parseMulti, serializeMulti } from './plan';
import type { FocusField as FocusFieldModel } from './types';
import SourceBadge from './SourceBadge';

interface FocusFieldProps {
  field: FocusFieldModel;
  language?: LanguageCode;
  voiceSuggestion?: FormVoiceSuggestion | null;
  isTranslatingVoice?: boolean;
  onSelectVoiceSuggestion?: (
    fieldId: string,
    variant: 'professional' | 'concise',
    text: string
  ) => void;
  onDismissVoiceSuggestion?: (fieldId: string) => void;
  onChange: (value: string) => void;
  onFocus?: () => void;
  onRefreshOptions?: () => void;
  onSaveCustomField?: (field: FocusFieldModel) => Promise<{ saved: boolean; key?: string; reason?: string }>;
  onEnter?: () => void;
}

const CONTROL_CLASS =
  'w-full rounded-xl border border-[#CBD5E1] bg-white px-3 py-2.5 text-sm text-[#0F172A] shadow-xs outline-none transition-all duration-200 focus:border-[#2563EB] focus:ring-2 focus:ring-[#0EA5E9]/20';
const CHOICE_CLASS =
  'h-4 w-4 rounded border-[#CBD5E1] accent-[#2563EB] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/30';

function handleEnter(event: KeyboardEvent<HTMLElement>, onEnter?: () => void): void {
  if (
    event.key === 'Enter' &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    onEnter
  ) {
    event.preventDefault();
    onEnter();
  }
}

function normalized(value: string): string {
  return value.trim().toLowerCase();
}

function RequiredMarker({ required }: { required: boolean }) {
  return required ? (
    <>
      <span aria-hidden="true" className="ml-1 text-[#DC2626]">*</span>
      <span className="sr-only"> required</span>
    </>
  ) : null;
}

export default function FocusField({
  field,
  language = 'EN',
  voiceSuggestion: externalSuggestion = null,
  isTranslatingVoice = false,
  onSelectVoiceSuggestion,
  onDismissVoiceSuggestion,
  onChange,
  onFocus,
  onRefreshOptions,
  onSaveCustomField,
  onEnter,
}: FocusFieldProps) {
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [localTranslating, setLocalTranslating] = useState(false);
  const [localSuggestion, setLocalSuggestion] = useState<FormVoiceSuggestion | null>(null);
  const inputId = `focus-field-${field.id}`;
  const options = field.options ?? [];
  const selectedValues = new Set(parseMulti(field.value));
  const selectOptions = field.inputType === 'select' ? options : [];
  const matchingOption = selectOptions.find(
    (option) =>
      normalized(option.value) === normalized(field.value) ||
      normalized(option.label) === normalized(field.value)
  );
  const hasUnmatchedValue = field.value !== '' && !matchingOption;
  const selectedValue = hasUnmatchedValue ? field.value : matchingOption?.value ?? field.value;

  // Show helper question only when it adds clarity beyond a simple "Enter your X." echo
  const showQuestion =
    Boolean(field.question) &&
    normalized(field.question!) !== `enter your ${normalized(field.label)}.` &&
    normalized(field.question!) !== normalized(field.label);

  let control;
  if (field.inputType === 'checkbox') {
    const isChecked = field.value === 'true';
    control = (
      <label
        htmlFor={inputId}
        className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-all duration-200 ${
          isChecked
            ? 'border-[#2563EB] bg-[#EFF6FF] text-[#0F172A]'
            : 'border-[#E2E8F0] bg-[#F4F7FB] text-[#475569] hover:border-[#CBD5E1]'
        }`}
      >
        <input
          id={inputId}
          name={field.id}
          type="checkbox"
          checked={isChecked}
          required={field.required}
          aria-invalid={field.required && !isChecked}
          onFocus={onFocus}
          onChange={(event) => {
            onFocus?.();
            onChange(event.target.checked ? 'true' : '');
          }}
          onKeyDown={(event) => handleEnter(event, onEnter)}
          className={`${CHOICE_CLASS} mt-0.5 shrink-0`}
        />
        <span className="text-xs font-medium leading-relaxed">
          {field.label}<RequiredMarker required={field.required} />
        </span>
      </label>
    );
  } else if (field.inputType === 'radio' && options.length > 0) {
    control = (
      <fieldset className="space-y-1.5" aria-required={field.required}>
        <legend className="mb-1 text-xs font-bold text-[#0F172A]">
          {field.label}<RequiredMarker required={field.required} />
        </legend>
        {showQuestion && (
          <p className="mb-2 text-[11px] leading-snug text-[#64748B]">{field.question}</p>
        )}
        <div className="space-y-1.5">
          {options.map((option, index) => {
            const optionId = `${inputId}-${index}`;
            const isSelected = field.value === option.value;
            return (
              <label
                key={`${option.value}-${index}`}
                htmlFor={optionId}
                className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-xs font-medium transition-all duration-150 ${
                  isSelected
                    ? 'border-[#2563EB] bg-[#EFF6FF] text-[#0F172A] shadow-xs'
                    : 'border-[#E2E8F0] bg-white text-[#475569] hover:border-[#CBD5E1] hover:bg-[#F4F7FB]'
                }`}
              >
                <input
                  id={optionId}
                  name={field.id}
                  type="radio"
                  value={option.value}
                  checked={isSelected}
                  required={field.required}
                  onFocus={onFocus}
                  onChange={(event) => {
                    onFocus?.();
                    if (event.target.checked) onChange(option.value);
                  }}
                  onKeyDown={(event) => handleEnter(event, index === options.length - 1 ? onEnter : undefined)}
                  className={`${CHOICE_CLASS} shrink-0`}
                />
                <span>{option.label}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
    );
  } else if (field.inputType === 'multiselect' && options.length > 0) {
    control = (
      <fieldset className="space-y-1.5" aria-required={field.required}>
        <legend className="mb-1 text-xs font-bold text-[#0F172A]">
          {field.label}<RequiredMarker required={field.required} />
        </legend>
        {showQuestion && (
          <p className="mb-2 text-[11px] leading-snug text-[#64748B]">{field.question}</p>
        )}
        <div className="space-y-1.5">
          {options.map((option, index) => {
            const optionId = `${inputId}-${index}`;
            const isChecked = selectedValues.has(option.value);
            return (
              <label
                key={`${option.value}-${index}`}
                htmlFor={optionId}
                className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-xs font-medium transition-all duration-150 ${
                  isChecked
                    ? 'border-[#2563EB] bg-[#EFF6FF] text-[#0F172A] shadow-xs'
                    : 'border-[#E2E8F0] bg-white text-[#475569] hover:border-[#CBD5E1] hover:bg-[#F4F7FB]'
                }`}
              >
                <input
                  id={optionId}
                  name={field.id}
                  type="checkbox"
                  value={option.value}
                  checked={isChecked}
                  onFocus={onFocus}
                  onChange={(event) => {
                    onFocus?.();
                    const nextValues = new Set(selectedValues);
                    if (event.target.checked) nextValues.add(option.value);
                    else nextValues.delete(option.value);
                    onChange(serializeMulti(Array.from(nextValues)));
                  }}
                  onKeyDown={(event) => handleEnter(event, index === options.length - 1 ? onEnter : undefined)}
                  className={`${CHOICE_CLASS} shrink-0`}
                />
                <span>{option.label}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
    );
  } else if (field.inputType === 'textarea') {
    control = (
      <textarea
        id={inputId}
        name={field.id}
        rows={3}
        value={field.value}
        required={field.required}
        aria-invalid={field.required && field.value.trim() === ''}
        onFocus={onFocus}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => handleEnter(event, onEnter)}
        className={`${CONTROL_CLASS} min-h-20 resize-y`}
      />
    );
  } else if (field.inputType === 'select' && selectOptions.length > 0) {
    control = (
      <select
        id={inputId}
        name={field.id}
        value={selectedValue}
        required={field.required}
        aria-invalid={field.required && field.value.trim() === ''}
        onFocus={onFocus}
        onChange={(event) => {
          onFocus?.();
          onChange(event.target.value);
        }}
        onKeyDown={(event) => handleEnter(event, onEnter)}
        className={CONTROL_CLASS}
      >
        <option value="" disabled>Choose an option…</option>
        {hasUnmatchedValue && <option value={field.value}>{field.value}</option>}
        {selectOptions.map((option) => (
          <option key={`${option.value}-${option.label}`} value={option.value}>{option.label}</option>
        ))}
      </select>
    );
  } else if (field.inputType === 'select' && selectOptions.length === 0) {
    control = (
      <div
        onClick={onFocus}
        className="space-y-2 rounded-xl border border-dashed border-[#CBD5E1] bg-[#F4F7FB] p-2.5 text-[11px] text-[#475569]"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">
            {field.customWidget
              ? 'Custom dropdown — pick or type an option:'
              : 'Loading options from your previous choice…'}
          </span>
          {onRefreshOptions && (
            <button
              type="button"
              onClick={() => {
                onFocus?.();
                onRefreshOptions();
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2 py-1 text-[10px] font-bold text-[#2563EB] transition hover:bg-[#EFF6FF] cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" /> Refresh
            </button>
          )}
        </div>
        {field.customWidget && (
          <input
            id={inputId}
            name={field.id}
            type="text"
            value={field.value}
            placeholder="Type exact choice to select…"
            onFocus={onFocus}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => handleEnter(event, onEnter)}
            className={CONTROL_CLASS}
          />
        )}
      </div>
    );
  } else {
    const inputType = field.inputType === 'radio' || field.inputType === 'multiselect' ? 'text' : field.inputType;
    control = (
      <input
        id={inputId}
        name={field.id}
        type={inputType}
        value={field.value}
        required={field.required}
        aria-invalid={field.required && field.value.trim() === ''}
        onFocus={onFocus}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => handleEnter(event, onEnter)}
        className={CONTROL_CLASS}
      />
    );
  }

  const groupInput = (field.inputType === 'radio' || field.inputType === 'multiselect') && options.length > 0;
  const supportsInlineVoice =
    !isSensitiveField(field) &&
    ['text', 'textarea', 'email', 'tel', 'number'].includes(field.inputType);
  const canOfferCustomSave =
    Boolean(onSaveCustomField) &&
    !isSensitiveField(field) &&
    !field.vaultKey &&
    !field.learnedCustomKey &&
    !field.consent &&
    field.source === 'user' &&
    field.value.trim().length > 0 &&
    ['text', 'textarea', 'email', 'tel', 'number'].includes(field.inputType);

  const activeSuggestion = externalSuggestion ?? localSuggestion;
  const showTranslating = isTranslatingVoice || localTranslating;

  const handleInlineVoiceTranscript = async (transcript: string) => {
    onFocus?.();
    setLocalTranslating(true);
    setVoiceNotice('Translating to English…');
    try {
      const polished = await requestFormVoicePolish({
        transcript,
        sourceLanguage: language,
        fieldLabel: field.label,
        fieldType: field.inputType,
      });
      const defaultChoice: 'professional' | 'concise' =
        field.inputType === 'textarea' ? 'professional' : 'concise';
      const chosenText = polished[defaultChoice];
      onChange(chosenText);
      setLocalSuggestion({
        original: polished.originalTranscript,
        englishLiteral: polished.englishLiteral,
        professional: polished.professional,
        concise: polished.concise,
        activeChoice: defaultChoice,
      });
      setVoiceNotice('Filled in English — pick Professional or Concise below.');
    } finally {
      setLocalTranslating(false);
    }
  };

  const handleApplySuggestionVariant = (variant: 'professional' | 'concise', text: string) => {
    onFocus?.();
    if (localSuggestion) {
      setLocalSuggestion({ ...localSuggestion, activeChoice: variant });
    }
    if (onSelectVoiceSuggestion) {
      onSelectVoiceSuggestion(field.id, variant, text);
    } else {
      onChange(text);
    }
  };

  const handleDismissSuggestion = () => {
    setLocalSuggestion(null);
    onDismissVoiceSuggestion?.(field.id);
  };

  return (
    <div className="space-y-1.5">
      {!groupInput && (
        <div className="flex min-h-5 items-center justify-between gap-2">
          {field.inputType === 'checkbox' ? (
            <span className="sr-only">{field.label}</span>
          ) : (
            <label htmlFor={inputId} className="text-[13px] font-bold text-[#0F172A]">
              {field.label}<RequiredMarker required={field.required} />
            </label>
          )}
          <div className="flex items-center gap-1.5">
            {field.source && <SourceBadge source={field.source} />}
            {supportsInlineVoice && (
              <VoiceInputButton
                language={language}
                compact
                title={`Speak answer for ${field.label}`}
                onStatusChange={setVoiceNotice}
                onTranscript={(transcript) => {
                  void handleInlineVoiceTranscript(transcript);
                }}
              />
            )}
          </div>
        </div>
      )}
      {!groupInput && showQuestion && (
        <p className="text-xs leading-snug text-[#64748B]">{field.question}</p>
      )}
      {control}
      {showTranslating && (
        <p
          role="status"
          aria-live="polite"
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] px-2.5 py-1 text-[11px] font-semibold text-[#0284C7]"
        >
          <Loader2 className="h-3 w-3 animate-spin shrink-0" />
          Translating to English…
        </p>
      )}
      {!showTranslating && voiceNotice && (
        <p role="status" aria-live="polite" className="text-[11px] font-medium text-[#475569]">
          {voiceNotice}
        </p>
      )}
      {activeSuggestion && !showTranslating && (
        <div className="surfie-animate-in rounded-xl border border-[#BFDBFE] bg-[#F0F9FF]/80 p-2.5 space-y-2 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0284C7]">
              <Sparkles className="h-3 w-3 shrink-0" />
              English Translation — Click to insert
            </span>
            <button
              type="button"
              onClick={handleDismissSuggestion}
              aria-label="Dismiss English translation options"
              className="rounded-md p-0.5 text-[#64748B] hover:bg-white hover:text-[#0F172A] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-1.5">
            {(
              [
                ['professional', 'Professional', activeSuggestion.professional],
                ['concise', 'Concise', activeSuggestion.concise],
              ] as const
            ).map(([variantKey, label, suggestionText]) => {
              const isSelected = activeSuggestion.activeChoice === variantKey;
              return (
                <button
                  key={variantKey}
                  type="button"
                  onClick={() => handleApplySuggestionVariant(variantKey, suggestionText)}
                  className={`w-full rounded-lg border px-2.5 py-2 text-left transition-all duration-150 hover:-translate-y-0.5 hover:shadow-xs cursor-pointer space-y-1 ${
                    isSelected
                      ? 'border-[#2563EB] bg-white shadow-xs ring-1 ring-[#0EA5E9]/30'
                      : 'border-[#E2E8F0] bg-white/85 hover:border-[#0EA5E9]/60 hover:bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-[#0F172A]">{label}</span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        isSelected
                          ? 'bg-[#ECFDF5] text-[#059669] border border-[#A7F3D0]'
                          : 'bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE]'
                      }`}
                    >
                      {isSelected ? (
                        <>
                          <Check className="h-2.5 w-2.5" /> Inserted
                        </>
                      ) : (
                        'Insert'
                      )}
                    </span>
                  </div>
                  <p className="text-[12px] text-[#334155] leading-snug break-words">
                    {suggestionText}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {field.inputType === 'date' && (
        <p className="text-[10px] font-medium text-[#64748B]">
          Pick a date from the calendar — formatted automatically for this website.
        </p>
      )}
      {field.consent && (
        <p className="text-[10px] font-semibold text-[#D97706]">Please review and tick this yourself.</p>
      )}
      {canOfferCustomSave && (
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <button
            type="button"
            onClick={() => {
              void onSaveCustomField?.(field).then((res) => {
                setSaveNotice(res.saved ? 'Saved locally for future forms' : res.reason ?? 'Not saved');
              });
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-1 text-[10px] font-semibold text-[#0284C7] transition hover:bg-[#DBEAFE] cursor-pointer"
          >
            <BookmarkPlus className="h-3 w-3" /> Save for future forms
          </button>
          {saveNotice && (
            <span className="text-[10px] font-semibold text-[#D97706]">{saveNotice}</span>
          )}
        </div>
      )}
      {field.learnedCustomKey && (
        <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#059669]">
          <Check className="h-3 w-3" /> Saved locally for future forms
        </p>
      )}
    </div>
  );
}
