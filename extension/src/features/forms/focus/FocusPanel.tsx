import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyFieldValue,
  buildPlan,
  buildReviewItems,
  canSubmit,
  getConfirmableValues,
  isSensitiveField,
  parseMulti,
} from './plan';
import { isApaarExcludedField } from './fieldSafety';
import { matchOptionByValueOrLabel } from './optionMatch';
import { parseSpokenDate } from './plainQuestion';
import type { ExcludedScannedField } from './scanMessages';
import type {
  FocusField as FocusFieldModel,
  FocusFieldSource,
  FocusForm,
  FocusMode,
  FocusStep,
} from './types';
import type { LanguageCode, PersonaProfile } from '../../../shared/types';
import {
  LANGUAGE_META,
  requestElevenLabsTts,
  requestFormVoicePolish,
  type FormVoiceSuggestion,
} from '../../../shared/voiceClient';
import ApaarHelperCard from './ApaarHelperCard';
import FocusField from './FocusField';
import ReviewCard from './ReviewCard';
import VoiceButton from './VoiceButton';
import { ReadAloudButton } from '../../../sidepanel/ReadAloudButton';

export interface FocusPanelProps {
  form: FocusForm;
  persona?: PersonaProfile;
  excludedFields?: ExcludedScannedField[];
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
  onAcceptAll?: (values: Record<string, string>) => Promise<{ ok: boolean; filledCount: number; reason?: string }>;
  onResolveSuggestion?: (field: FocusFieldModel, accept: boolean) => void;
  onSaveCustomField?: (field: FocusFieldModel) => Promise<{ saved: boolean; key?: string; reason?: string }>;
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
  persona,
  excludedFields = [],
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
  onAcceptAll,
  onResolveSuggestion,
  onSaveCustomField,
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
  const [acceptAllPending, setAcceptAllPending] = useState(false);
  const [acceptAllNotice, setAcceptAllNotice] = useState<string | null>(null);
  const [voiceSuggestions, setVoiceSuggestions] = useState<Record<string, FormVoiceSuggestion>>({});
  const [translatingFieldId, setTranslatingFieldId] = useState<string | null>(null);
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
  const autoFilledFields = localForm.fields.filter(
    (f) => (f.source === 'vault' || f.source === 'saved') && !isSensitiveField(f) && f.value.trim() !== ''
  );
  const autoFilledCount = autoFilledFields.length;
  const mediumConfidenceFields = localForm.fields.filter(
    (f) =>
      Boolean(f.suggestedVaultKey) &&
      f.source === null &&
      f.value.trim() === '' &&
      !isSensitiveField(f) &&
      Boolean(persona?.[f.suggestedVaultKey!])
  );
  const hasApaarExcluded = excludedFields.some(isApaarExcludedField);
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

  const stepNavKey = `${stepIndex}:${currentStep.kind}:${temporaryEditFieldId ?? ''}`;

  useEffect(() => {
    if (showingOriginal) return;
    headingRef.current?.focus();
    setFocusedFieldId(null);
  }, [showingOriginal, stepNavKey]);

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

  const updateField = (fieldId: string, value: string, source: FocusFieldSource = 'user') => {
    setFocusedFieldId(fieldId);
    const nextForm = applyFieldValue(localForm, fieldId, value, source);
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
      ((updatedField.inputType === 'select' && Boolean(updatedField.options?.length)) ||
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

  const handleVoiceTranscript = async (transcript: string) => {
    const targetField =
      temporaryEditField ??
      stepFields.find((f) => !isFieldAnswered(f)) ??
      stepFields[0];
    if (!targetField) return;

    setTranslatingFieldId(targetField.id);
    try {
      const polished = await requestFormVoicePolish({
        transcript,
        sourceLanguage: language,
        fieldLabel: targetField.label,
        fieldType: targetField.inputType,
      });

      if (targetField.inputType === 'date') {
        const parsedDate =
          parseSpokenDate(polished.concise) ??
          parseSpokenDate(polished.englishLiteral) ??
          parseSpokenDate(transcript);
        if (parsedDate) {
          updateField(targetField.id, parsedDate, 'voice');
          return;
        }
      }

      if (
        (targetField.inputType === 'select' || targetField.inputType === 'radio') &&
        targetField.options?.length
      ) {
        const matched =
          matchOptionByValueOrLabel(targetField.options, polished.concise) ??
          matchOptionByValueOrLabel(targetField.options, polished.englishLiteral) ??
          matchOptionByValueOrLabel(targetField.options, transcript);
        if (matched) {
          updateField(targetField.id, matched.value, 'voice');
          return;
        }
      }

      const defaultChoice: 'professional' | 'concise' =
        targetField.inputType === 'textarea' ? 'professional' : 'concise';
      const chosenText = polished[defaultChoice];
      updateField(targetField.id, chosenText, 'voice');

      if (['text', 'textarea', 'email', 'tel', 'number'].includes(targetField.inputType)) {
        setVoiceSuggestions((prev) => ({
          ...prev,
          [targetField.id]: {
            original: polished.originalTranscript,
            englishLiteral: polished.englishLiteral,
            professional: polished.professional,
            concise: polished.concise,
            activeChoice: defaultChoice,
          },
        }));
      }
    } finally {
      setTranslatingFieldId((curr) => (curr === targetField.id ? null : curr));
    }
  };

  const handleSelectVoiceSuggestion = (
    fieldId: string,
    variant: 'professional' | 'concise',
    text: string
  ) => {
    setVoiceSuggestions((prev) => {
      const existing = prev[fieldId];
      if (!existing) return prev;
      return { ...prev, [fieldId]: { ...existing, activeChoice: variant } };
    });
    updateField(fieldId, text, 'voice');
  };

  const handleDismissVoiceSuggestion = (fieldId: string) => {
    setVoiceSuggestions((prev) => {
      if (!(fieldId in prev)) return prev;
      const next = { ...prev };
      delete next[fieldId];
      return next;
    });
  };

  if (showingOriginal) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#E2E8F0] bg-white px-4 py-3 surfie-card">
        <span className="text-xs font-semibold text-[#475569]">Viewing the webpage</span>
        <button
          type="button"
          onClick={() => setShowingOriginal(false)}
          className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-bold text-[#2563EB] transition hover:bg-[#EFF6FF] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40"
        >
          Back to guided filling
        </button>
      </div>
    );
  }

  const handleAcceptAllClick = async () => {
    if (acceptAllPending || autoFilledFields.length === 0) return;
    const autoValues = Object.fromEntries(autoFilledFields.map((f) => [f.id, f.value]));
    const noGapStepsRemain = plan.steps.every((step) => step.kind === 'review');
    if (noGapStepsRemain && canSubmit(buildReviewItems(localForm)) && onConfirm) {
      stopAutoRead();
      onConfirm(getConfirmableValues(localForm));
      return;
    }
    if (!onAcceptAll) return;
    setAcceptAllPending(true);
    try {
      const res = await onAcceptAll(autoValues);
      if (res.filledCount > 0) {
        setAcceptAllNotice(
          `Filled ${res.filledCount} ${res.filledCount === 1 ? 'field' : 'fields'} on the webpage`
        );
      } else {
        setAcceptAllNotice(res.reason || 'Checked auto-filled fields');
      }
    } finally {
      setAcceptAllPending(false);
    }
  };

  const unitLabel = mode === 'spotlight-only' ? 'Question' : 'Card';

  return (
    <section className="space-y-3 rounded-2xl bg-[#F4F7FB] text-[#0F172A]">
      <header className="space-y-3 rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#0284C7]">Guided Filling</p>
            <h2 className="font-display mt-0.5 truncate text-[15px] font-extrabold text-[#0F172A]">{localForm.title}</h2>
          </div>
          {onExit && (
            <button
              type="button"
              onClick={() => {
                stopAutoRead();
                onExit();
              }}
              className="shrink-0 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#475569] transition hover:bg-[#F4F7FB] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40"
            >
              Exit
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-[#F1F5F9] py-2">
          <div className="inline-flex rounded-full bg-[#F1F5F9] p-0.5" aria-label="Filling layout">
            {([
              ['cards', 'Cards'],
              ['spotlight-only', 'One by one'],
            ] as const).map(([modeId, label]) => (
              <button
                key={modeId}
                type="button"
                aria-pressed={mode === modeId}
                onClick={() => changeMode(modeId)}
                className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40 ${mode === modeId
                  ? 'bg-white text-[#2563EB] shadow-xs'
                  : 'text-[#475569] hover:text-[#0F172A]'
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
              className={`h-8 rounded-lg border px-2 text-[10px] font-semibold transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40 ${autoRead
                ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]'
                : 'border-[#E2E8F0] bg-white text-[#475569] hover:border-[#0EA5E9]/50 hover:text-[#2563EB]'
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
              onTranscript={(transcript) => {
                void handleVoiceTranscript(transcript);
              }}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span aria-live="polite" className="font-bold text-[#0F172A]">
              {currentStep.kind === 'review' ? 'Final review' : `${unitLabel} ${stepIndex + 1} of ${plan.steps.length}`}
            </span>
            <button
              type="button"
              onClick={collapseToOriginal}
              className="text-[10px] font-bold text-[#2563EB] underline-offset-2 hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40"
            >
              Peek at page
            </button>
          </div>
          <div
            className="h-2 overflow-hidden rounded-full bg-[#E2E8F0]"
            role="progressbar"
            aria-label="Form filling progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress)}
          >
            <div
              className="h-full rounded-full pp-cta-gradient transition-[width] duration-200"
              style={{ width: `${progress}%` }}
            />
          </div>
          {autoFilledCount > 0 && currentStep.kind !== 'review' && (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-2.5 py-2">
              <div className="min-w-0">
                <p className="text-[10px] font-bold text-[#059669]">
                  {acceptAllNotice ||
                    `${autoFilledCount} ${autoFilledCount === 1 ? 'field' : 'fields'} ready from your profile`}
                </p>
                <p className="truncate text-[10px] text-[#059669]/90">
                  {autoFilledFields
                    .slice(0, 3)
                    .map((f) => f.label)
                    .join(' • ')}
                  {autoFilledFields.length > 3 ? ` +${autoFilledFields.length - 3}` : ''}
                </p>
              </div>
              {(onAcceptAll || canSubmit(buildReviewItems(localForm))) && !acceptAllNotice && (
                <button
                  type="button"
                  disabled={acceptAllPending}
                  onClick={() => void handleAcceptAllClick()}
                  className="pp-cta-gradient shrink-0 rounded-lg px-2.5 py-1 text-[10px] font-bold text-white transition cursor-pointer disabled:opacity-50"
                >
                  {acceptAllPending ? 'Filling…' : 'Accept All'}
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {mediumConfidenceFields.length > 0 && currentStep.kind !== 'review' && onResolveSuggestion && (
        <div className="space-y-2 rounded-2xl border border-[#FDE68A] bg-[#FEF3C7]/70 p-3 text-xs text-[#0F172A]">
          <p className="text-[10px] font-bold uppercase tracking-wider text-[#D97706]">
            Confirm suggested match
          </p>
          {mediumConfidenceFields.slice(0, 2).map((field) => {
            const suggestedKey = field.suggestedVaultKey!;
            const suggestedVal = persona?.[suggestedKey];
            if (typeof suggestedVal !== 'string' || !suggestedVal.trim()) return null;
            return (
              <div
                key={field.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-[#FDE68A] bg-white px-2.5 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-[11px] font-bold text-[#0F172A]">{field.label}</p>
                  <p className="truncate text-[10px] text-[#475569]">Use &ldquo;{suggestedVal}&rdquo;?</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onResolveSuggestion(field, true)}
                    className="rounded-md bg-[#2563EB] px-2 py-1 text-[10px] font-bold text-white transition hover:bg-[#1D4ED8] cursor-pointer"
                  >
                    Yes
                  </button>
                  <button
                    type="button"
                    onClick={() => onResolveSuggestion(field, false)}
                    className="rounded-md border border-[#E2E8F0] bg-white px-2 py-1 text-[10px] font-semibold text-[#64748B] transition hover:bg-[#F4F7FB] cursor-pointer"
                  >
                    No
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {currentStep.kind === 'review' && !isTemporaryEditing ? (
        <ReviewCard
          items={buildReviewItems(localForm)}
          onEdit={editField}
          onBack={() => handleStepChange(stepIndex - 1)}
          onConfirm={confirm}
        />
      ) : (
        <div className="surfie-animate-in rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card">
          <h3 ref={headingRef} tabIndex={-1} className="font-display text-[15px] font-extrabold text-[#0F172A] focus:outline-none">
            {isTemporaryEditing ? `Edit ${temporaryEditField.label}` : currentStep.title}
          </h3>
          {isTemporaryEditing ? (
            <div className="mt-3 space-y-3">
              <FocusField
                field={temporaryEditField}
                language={language}
                voiceSuggestion={voiceSuggestions[temporaryEditField.id] ?? null}
                isTranslatingVoice={translatingFieldId === temporaryEditField.id}
                onSelectVoiceSuggestion={handleSelectVoiceSuggestion}
                onDismissVoiceSuggestion={handleDismissVoiceSuggestion}
                onFocus={() => setFocusedFieldId(temporaryEditField.id)}
                onRefreshOptions={onRefreshOptions}
                onSaveCustomField={onSaveCustomField}
                onChange={(value) => updateField(temporaryEditField.id, value)}
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setTemporaryEditFieldId(null)}
                  className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#475569] transition hover:bg-[#F4F7FB] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40"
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
                  language={language}
                  voiceSuggestion={voiceSuggestions[field.id] ?? null}
                  isTranslatingVoice={translatingFieldId === field.id}
                  onSelectVoiceSuggestion={handleSelectVoiceSuggestion}
                  onDismissVoiceSuggestion={handleDismissVoiceSuggestion}
                  onFocus={() => setFocusedFieldId(field.id)}
                  onRefreshOptions={onRefreshOptions}
                  onSaveCustomField={onSaveCustomField}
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

      {hasApaarExcluded && <ApaarHelperCard language={language} />}

      {currentStep.kind !== 'review' && !isTemporaryEditing && <nav className="flex items-center justify-between gap-2" aria-label="Focus Mode navigation">
        <button
          type="button"
          onClick={() => handleStepChange(stepIndex - 1)}
          disabled={stepIndex === 0 || isSyncing}
          className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#475569] transition hover:bg-[#F4F7FB] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40 disabled:cursor-not-allowed disabled:opacity-45"
        >
          Back
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleStepChange(stepIndex + 1)}
            disabled={!canSkip || isLastStep || isSyncing}
            className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#475569] transition hover:bg-[#F4F7FB] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40 disabled:cursor-not-allowed disabled:opacity-45"
          >
            Skip
          </button>
          <button
            type="button"
            onClick={() => void advance()}
            disabled={!requiredFieldsComplete || isSyncing}
            className="pp-cta-gradient rounded-xl px-4 py-2 text-[13px] font-bold text-white transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/50 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSyncing ? 'Loading changes…' : 'Next'}
          </button>
        </div>
      </nav>}
    </section>
  );
}
