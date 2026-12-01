import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyFieldValue,
  buildPlan,
  buildReviewItems,
  canSubmit,
  getConfirmableValues,
  parseMulti,
} from './plan';
import { matchOptionByValueOrLabel } from './optionMatch';
import { parseSpokenDate } from './plainQuestion';
import type { FocusField as FocusFieldModel, FocusForm, FocusMode, FocusStep } from './types';
import type { LanguageCode } from '../../../shared/types';
import { LANGUAGE_META, requestElevenLabsTts } from '../../../shared/voiceClient';
import FocusField from './FocusField';
import ReviewCard from './ReviewCard';
import VoiceButton from './VoiceButton';
import { ReadAloudButton } from '../../../sidepanel/ReadAloudButton';

export interface FocusPanelProps {
  form: FocusForm;
  isActive?: boolean;
  isSyncing?: boolean;
  initialLanguage?: LanguageCode;
  onLanguageChange?: (language: LanguageCode) => void;
  jumpToFieldId?: string | null;
  onJumpHandled?: () => void;
  onRefreshOptions?: () => void;
  onFormChange?: (form: FocusForm) => void;
  onFieldCommit?: (field: FocusFieldModel, value: string) => Promise<void> | void;
  onCommitStep?: (fields: FocusFieldModel[]) => Promise<void>;
  onActiveFieldsChange?: (fieldIds: string[]) => void;
  onExit?: () => void;
  onConfirm?: (values: Record<string, string>) => void;
}

function isBlank(value: string): boolean {
  return value.trim().length === 0;
}

function isFieldAnswered(field: FocusForm['fields'][number]): boolean {
  if (field.inputType === 'checkbox') return field.value === 'true';
  if (field.inputType === 'multiselect') return parseMulti(field.value).length > 0;
  return !isBlank(field.value);
}

export default function FocusPanel({
  form,
  isActive = true,
  isSyncing = false,
  initialLanguage = 'EN',
  onLanguageChange,
  jumpToFieldId,
  onJumpHandled,
  onRefreshOptions,
  onFormChange,
  onFieldCommit,
  onCommitStep,
  onActiveFieldsChange,
  onExit,
  onConfirm,
}: FocusPanelProps) {
  const [localForm, setLocalForm] = useState(form);
  const [plan, setPlan] = useState(() => buildPlan(form));
  const [mode, setMode] = useState<FocusMode>(() => buildPlan(form).mode);
  const [language, setLanguage] = useState<LanguageCode>(initialLanguage);
  const [autoRead, setAutoRead] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [focusedFieldId, setFocusedFieldId] = useState<string | null>(null);
  const [temporaryEditFieldId, setTemporaryEditFieldId] = useState<string | null>(null);
  const [showingOriginal, setShowingOriginal] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const propFormRef = useRef(form);
  const lastEmittedFormRef = useRef<FocusForm | null>(null);
  const autoAudioRef = useRef<HTMLAudioElement | null>(null);
  const autoUrlRef = useRef<string | null>(null);
  const autoAbortRef = useRef<AbortController | null>(null);

  const stopAutoRead = useCallback(() => {
    autoAbortRef.current?.abort();
    autoAbortRef.current = null;
    if (autoAudioRef.current) {
      autoAudioRef.current.pause();
      autoAudioRef.current.currentTime = 0;
      autoAudioRef.current = null;
    }
    if (autoUrlRef.current) {
      URL.revokeObjectURL(autoUrlRef.current);
      autoUrlRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  useEffect(() => () => stopAutoRead(), [stopAutoRead]);

  useEffect(() => {
    setLanguage(initialLanguage);
  }, [initialLanguage]);

  useEffect(() => {
    if (form === lastEmittedFormRef.current) {
      propFormRef.current = form;
      lastEmittedFormRef.current = null;
      return;
    }
    if (form === propFormRef.current) return;

    const isSameFormSession = form.id === propFormRef.current.id;
    propFormRef.current = form;
    const nextPlan = buildPlan(form, mode);
    setLocalForm(form);
    setPlan(nextPlan);
    if (!isSameFormSession) {
      setStepIndex(0);
    } else {
      setStepIndex((prev) => Math.max(0, Math.min(prev, Math.max(0, nextPlan.steps.length - 1))));
    }
  }, [form, mode]);

  const currentStep: FocusStep = plan.steps[
    Math.min(stepIndex, Math.max(0, plan.steps.length - 1))
  ] ?? { kind: 'review', title: 'Review', fieldIds: localForm.fields.map((field) => field.id) };
  const fieldsById = new Map(localForm.fields.map((field) => [field.id, field]));
  const stepFields = currentStep.fieldIds
    .map((fieldId) => fieldsById.get(fieldId))
    .filter((field): field is NonNullable<typeof field> => field !== undefined);
  const stepKey = `${stepIndex}:${currentStep.kind}:${currentStep.title}:${currentStep.fieldIds.join(',')}`;
  const temporaryEditField = temporaryEditFieldId
    ? fieldsById.get(temporaryEditFieldId)
    : undefined;
  const isTemporaryEditing = temporaryEditField !== undefined;
  const focusedInStep =
    focusedFieldId && currentStep.fieldIds.includes(focusedFieldId) ? focusedFieldId : null;
  const activeFieldIds = isTemporaryEditing
    ? [temporaryEditField.id]
    : focusedInStep
      ? [focusedInStep]
      : currentStep.fieldIds.length > 0
        ? [currentStep.fieldIds[0]]
        : [];
  const visibleStepKey = `${stepKey}:${temporaryEditFieldId ?? ''}`;
  const spotlightKey = `${visibleStepKey}:${activeFieldIds.join(',')}`;
  const autoFilledCount = plan.autoFilledFieldIds.length;
  const isLastStep = stepIndex >= plan.steps.length - 1;
  const requiredFieldsComplete =
    currentStep.kind === 'review'
      ? canSubmit(buildReviewItems(localForm))
      : stepFields.filter((field) => field.required).every(isFieldAnswered);
  const canSkip =
    currentStep.kind !== 'review' &&
    stepFields.length > 0 &&
    stepFields.every((field) => !field.required);
  const progress = plan.steps.length === 0 ? 100 : ((stepIndex + 1) / plan.steps.length) * 100;

  const stepReadAloudText = isTemporaryEditing
    ? temporaryEditField.question || `Edit ${temporaryEditField.label}.`
    : currentStep.kind === 'review'
      ? `Review your answers for ${localForm.title} before confirming.`
      : stepFields.length === 1 && stepFields[0].question
        ? `Step ${stepIndex + 1} of ${plan.steps.length}. ${stepFields[0].question}`
        : `Step ${stepIndex + 1} of ${plan.steps.length}: ${currentStep.title}. ${stepFields
            .map((f) => f.question || f.label)
            .join(' ')}`;

  const speakAutomatically = useCallback(
    async (text: string) => {
      stopAutoRead();
      const cleaned = text.trim();
      if (!cleaned) return;

      const fallbackSpeak = () => {
        if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(cleaned);
        utterance.lang = LANGUAGE_META[language]?.browserLocale ?? 'en-IN';
        utterance.rate = 0.96;
        window.speechSynthesis.speak(utterance);
      };

      const controller = new AbortController();
      autoAbortRef.current = controller;
      try {
        const { blob } = await requestElevenLabsTts(cleaned, language, controller.signal);
        if (controller.signal.aborted) return;
        if (!blob) {
          fallbackSpeak();
          return;
        }
        const url = URL.createObjectURL(blob);
        autoUrlRef.current = url;
        const audio = new Audio(url);
        autoAudioRef.current = audio;
        audio.onended = () => stopAutoRead();
        audio.onerror = () => {
          stopAutoRead();
          fallbackSpeak();
        };
        await audio.play();
      } catch {
        if (!controller.signal.aborted) fallbackSpeak();
      }
    },
    [language, stopAutoRead]
  );

  useEffect(() => {
    if (!autoRead || showingOriginal || !isActive) {
      stopAutoRead();
      return;
    }
    void speakAutomatically(stepReadAloudText);
  }, [autoRead, isActive, showingOriginal, visibleStepKey, speakAutomatically, stepReadAloudText, stopAutoRead]);

  const handleStepChange = useCallback(
    (nextIndex: number) => {
      setStepIndex(Math.max(0, Math.min(nextIndex, plan.steps.length - 1)));
    },
    [plan.steps.length]
  );

  const advance = useCallback(async () => {
    if (!requiredFieldsComplete || isSyncing) return;
    const answered =
      currentStep.kind === 'review' ? [] : stepFields.filter(isFieldAnswered);
    if (onCommitStep) {
      await onCommitStep(answered);
    } else if (onFieldCommit) {
      for (const field of answered) {
        await onFieldCommit(field, field.value);
      }
    }
    if (isLastStep) {
      onConfirm?.(getConfirmableValues(localForm));
      return;
    }
    handleStepChange(stepIndex + 1);
  }, [currentStep.kind, handleStepChange, isLastStep, isSyncing, localForm, onCommitStep, onConfirm, onFieldCommit, requiredFieldsComplete, stepFields, stepIndex]);

  const confirm = () => {
    if (!canSubmit(buildReviewItems(localForm))) return;
    stopAutoRead();
    onConfirm?.(getConfirmableValues(localForm));
  };

  const editField = (fieldId: string) => {
    const containingStep = plan.steps.findIndex(
      (step) => step.kind !== 'review' && step.fieldIds.includes(fieldId)
    );
    if (containingStep >= 0) {
      setTemporaryEditFieldId(null);
      handleStepChange(containingStep);
      return;
    }
    setTemporaryEditFieldId(fieldId);
  };

  const collapseToOriginal = useCallback(() => {
    stopAutoRead();
    setShowingOriginal(true);
    onActiveFieldsChange?.([]);
  }, [onActiveFieldsChange, stopAutoRead]);

  useEffect(() => {
    if (!jumpToFieldId) return;
    const targetStepIdx = plan.steps.findIndex(
      (step) => step.kind !== 'review' && step.fieldIds.includes(jumpToFieldId)
    );
    if (targetStepIdx >= 0) {
      setTemporaryEditFieldId(null);
      setStepIndex(targetStepIdx);
      setFocusedFieldId(jumpToFieldId);
    }
    onJumpHandled?.();
  }, [jumpToFieldId, onJumpHandled, plan.steps]);

  useEffect(() => {
    if (showingOriginal) return;
    headingRef.current?.focus();
    setFocusedFieldId(null);
  }, [showingOriginal, visibleStepKey]);

  useEffect(() => {
    if (showingOriginal) return;
    onActiveFieldsChange?.(activeFieldIds);
  }, [showingOriginal, spotlightKey, onActiveFieldsChange]);

  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !showingOriginal) {
        event.preventDefault();
        collapseToOriginal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [collapseToOriginal, isActive, showingOriginal]);

  const updateField = (fieldId: string, value: string) => {
    setFocusedFieldId(fieldId);
    const nextForm = applyFieldValue(localForm, fieldId, value, 'user');
    if (nextForm === localForm) return;
    setLocalForm(nextForm);
    // Recompute plan reactively if another field conditionally depends on this choice ("If other")
    if (nextForm.fields.some((f) => f.dependsOnOtherFieldId === fieldId)) {
      setPlan(buildPlan(nextForm, mode));
    }
    if (onFormChange) {
      lastEmittedFormRef.current = nextForm;
      onFormChange(nextForm);
    }
    // Live-sync choice fields immediately so dynamic pages reveal conditional fields or dependent dropdowns!
    const updatedField = nextForm.fields.find((f) => f.id === fieldId);
    if (
      updatedField &&
      onFieldCommit &&
      (updatedField.inputType === 'select' ||
        updatedField.inputType === 'radio' ||
        updatedField.inputType === 'checkbox' ||
        updatedField.inputType === 'multiselect')
    ) {
      void onFieldCommit(updatedField, value);
    }
  };

  const changeMode = (nextMode: FocusMode) => {
    if (nextMode === mode) return;
    const nextPlan = buildPlan(localForm, nextMode);
    setMode(nextMode);
    setPlan(nextPlan);
    setStepIndex(0);
  };

  const handleVoiceTranscript = (transcript: string) => {
    const targetField =
      temporaryEditField ??
      stepFields.find((f) => !isFieldAnswered(f)) ??
      stepFields[0];
    if (!targetField) return;

    if (targetField.inputType === 'date') {
      const parsedDate = parseSpokenDate(transcript);
      if (parsedDate) {
        updateField(targetField.id, parsedDate);
        return;
      }
    }

    if (
      (targetField.inputType === 'select' || targetField.inputType === 'radio') &&
      targetField.options?.length
    ) {
      const matched = matchOptionByValueOrLabel(targetField.options, transcript);
      if (matched) {
        updateField(targetField.id, matched.value);
        return;
      }
    }

    const existing = targetField.value.trim();
    const nextValue =
      targetField.inputType === 'textarea' && existing ? `${existing} ${transcript}` : transcript;
    updateField(targetField.id, nextValue);
  };

  if (showingOriginal) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-white px-4 py-3 shadow-sm">
        <span className="text-xs font-semibold text-[#475569]">Viewing the webpage</span>
        <button
          type="button"
          onClick={() => setShowingOriginal(false)}
          className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-bold text-[#331E6D] transition hover:bg-[#F3F0FF] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40"
        >
          Back to guided filling
        </button>
      </div>
    );
  }

  const unitLabel = mode === 'spotlight-only' ? 'Question' : 'Card';

  return (
    <section className="space-y-3 rounded-xl bg-[#F8F9FC] text-[#1E1B4B]">
      <header className="space-y-3 rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-sm">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-[#331E6D]">Guided Filling</p>
            <h2 className="mt-0.5 truncate text-sm font-bold text-[#1E1B4B]">{localForm.title}</h2>
          </div>
          {onExit && (
            <button
              type="button"
              onClick={() => {
                stopAutoRead();
                onExit();
              }}
              className="shrink-0 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#475569] transition hover:bg-[#F8F9FC] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40"
            >
              Exit
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-[#F1F5F9] py-2">
          <div className="inline-flex rounded-lg bg-[#F1F5F9] p-0.5" aria-label="Filling layout">
            {([
              ['cards', 'Cards'],
              ['spotlight-only', 'One by one'],
            ] as const).map(([modeId, label]) => (
              <button
                key={modeId}
                type="button"
                aria-pressed={mode === modeId}
                onClick={() => changeMode(modeId)}
                className={`rounded-md px-2.5 py-1 text-[10px] font-semibold transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40 ${
                  mode === modeId
                    ? 'bg-white text-[#331E6D] shadow-xs'
                    : 'text-[#475569] hover:text-[#1E1B4B]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-pressed={autoRead}
              onClick={() => setAutoRead((prev) => !prev)}
              title="Automatically read each question aloud"
              className={`h-8 rounded-lg border px-2 text-[10px] font-semibold transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40 ${
                autoRead
                  ? 'border-[#331E6D] bg-[#F3F0FF] text-[#331E6D]'
                  : 'border-[#E2E8F0] bg-white text-[#475569] hover:border-[#331E6D]/40 hover:text-[#331E6D]'
              }`}
            >
              {autoRead ? 'Auto-read: On' : 'Auto-read'}
            </button>
            <ReadAloudButton text={stepReadAloudText} language={language} compact />
            <VoiceButton
              language={language}
              onLanguageChange={(next) => {
                setLanguage(next);
                onLanguageChange?.(next);
              }}
              onTranscript={handleVoiceTranscript}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span aria-live="polite" className="font-bold text-[#1E1B4B]">
              {currentStep.kind === 'review' ? 'Final review' : `${unitLabel} ${stepIndex + 1} of ${plan.steps.length}`}
            </span>
            <button
              type="button"
              onClick={collapseToOriginal}
              className="text-[10px] font-bold text-[#331E6D] underline-offset-2 hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40"
            >
              Peek at page
            </button>
          </div>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-[#E2E8F0]"
            role="progressbar"
            aria-label="Form filling progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress)}
          >
            <div
              className="h-full rounded-full bg-[#331E6D] transition-[width] duration-200"
              style={{ width: `${progress}%` }}
            />
          </div>
          {autoFilledCount > 0 && (
            <p className="text-[10px] font-semibold text-[#059669]">
              {autoFilledCount} {autoFilledCount === 1 ? 'field' : 'fields'} filled automatically from your profile
            </p>
          )}
        </div>
      </header>

      {currentStep.kind === 'review' && !isTemporaryEditing ? (
        <ReviewCard
          items={buildReviewItems(localForm)}
          onEdit={editField}
          onBack={() => handleStepChange(stepIndex - 1)}
          onConfirm={confirm}
        />
      ) : (
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-xs">
          <h3 ref={headingRef} tabIndex={-1} className="text-sm font-bold text-[#1E1B4B] focus:outline-none">
            {isTemporaryEditing ? `Edit ${temporaryEditField.label}` : currentStep.title}
          </h3>
          {isTemporaryEditing ? (
            <div className="mt-3 space-y-3">
              <FocusField
                field={temporaryEditField}
                onFocus={() => setFocusedFieldId(temporaryEditField.id)}
                onRefreshOptions={onRefreshOptions}
                onChange={(value) => updateField(temporaryEditField.id, value)}
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setTemporaryEditFieldId(null)}
                  className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#475569] transition hover:bg-[#F8F9FC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
          <div className="mt-3 space-y-3">
            {stepFields.map((field, index) => (
              <FocusField
                key={field.id}
                field={field}
                onFocus={() => setFocusedFieldId(field.id)}
                onRefreshOptions={onRefreshOptions}
                onChange={(value) => updateField(field.id, value)}
                onEnter={
                  index === stepFields.length - 1 && requiredFieldsComplete && !isSyncing
                    ? () => void advance()
                    : undefined
                }
              />
            ))}
          </div>
          )}
        </div>
      )}

      {currentStep.kind !== 'review' && !isTemporaryEditing && <nav className="flex items-center justify-between gap-2" aria-label="Focus Mode navigation">
        <button
          type="button"
          onClick={() => handleStepChange(stepIndex - 1)}
          disabled={stepIndex === 0 || isSyncing}
          className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#475569] transition hover:bg-[#F8F9FC] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40 disabled:cursor-not-allowed disabled:opacity-45"
        >
          Back
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleStepChange(stepIndex + 1)}
            disabled={!canSkip || isLastStep || isSyncing}
            className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#475569] transition hover:bg-[#F8F9FC] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40 disabled:cursor-not-allowed disabled:opacity-45"
          >
            Skip
          </button>
          <button
            type="button"
            onClick={() => void advance()}
            disabled={!requiredFieldsComplete || isSyncing}
            className="pp-cta-gradient rounded-xl px-4 py-2 text-xs font-bold text-white shadow-sm transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/50 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSyncing ? 'Loading changes…' : 'Next'}
          </button>
        </div>
      </nav>}
    </section>
  );
}
