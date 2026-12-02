import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Settings2, Sparkles } from 'lucide-react';
import type { LanguageCode, PersonaProfile } from '../../../shared/types';
import { getVaultState } from '../../../shared/storage';
import { safeHostFromUrl, track } from '../../../shared/telemetry';
import {
  getNanoAvailability,
  triggerNanoDownload,
  type NanoAvailability,
} from './aiClassifier';
import { FOCUS_LANGUAGES } from './constants';
import { autoFillFromVault, isSensitiveField } from './plan';
import { fillConfirmedFields, fillFieldLive } from './fillConfirmed';
import {
  applyAiUpgradesToForm,
  classifyLeftoversInBackground,
  learnFromConfirmedForm,
  mergeDomDeltaIntoForm,
  scanActivePageFormFast,
} from './liveForm';
import {
  nudgeFormObserver,
  startObservingForm,
  stopObservingForm,
  subscribeToFormDeltas,
  waitForFormSettle,
} from './observerClient';
import { scanPage } from './scanClient';
import type { ExcludedScannedField, FocusScanPageResponse, ScannedField } from './scanMessages';
import {
  getFormsAiPreferences,
  saveConfirmedFieldMapping,
  saveCustomField,
  saveFormsAiPreferences,
} from './siteMemory';
import { clearSpotlight } from './spotlightClient';
import { useSpotlight } from './useSpotlight';
import ApaarHelperCard from './ApaarHelperCard';
import { isApaarExcludedField } from './fieldSafety';
import FocusPanel from './FocusPanel';
import type { FocusField, FocusForm } from './types';

interface FocusEntryProps {
  activePersona?: PersonaProfile;
  isActive?: boolean;
  language?: LanguageCode;
  onLanguageChange?: (language: LanguageCode) => void;
}

type CompletionState = {
  kind: 'success' | 'warning';
  message: string;
  failedFields: string[];
};

const EMPTY_FORM: FocusForm = { id: 'empty', title: '', fields: [], groups: [] };

export default function FocusEntry({
  activePersona,
  isActive = true,
  language: externalLanguage = 'EN',
  onLanguageChange,
}: FocusEntryProps) {
  const [fillingPersona, setFillingPersona] = useState(activePersona);
  const [view, setView] = useState<'entry' | 'focus' | 'done'>('entry');
  const [activeForm, setActiveForm] = useState<FocusForm | null>(null);
  const [excludedFields, setExcludedFields] = useState<ExcludedScannedField[]>([]);
  const [activePageUrl, setActivePageUrl] = useState<string | undefined>(undefined);
  const [deltaNotice, setDeltaNotice] = useState<string | null>(null);
  const [jumpToFieldId, setJumpToFieldId] = useState<string | null>(null);
  const [isSyncingPage, setIsSyncingPage] = useState(false);
  const [activeFieldIds, setActiveFieldIds] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanReason, setScanReason] = useState<string | null>(null);
  const [completion, setCompletion] = useState<CompletionState | null>(null);

  const [language, setLanguage] = useState<LanguageCode>(externalLanguage);
  const handleLanguageSelect = useCallback(
    (next: LanguageCode) => {
      setLanguage(next);
      onLanguageChange?.(next);
    },
    [onLanguageChange]
  );

  useEffect(() => {
    setLanguage(externalLanguage);
  }, [externalLanguage]);
  const [onDeviceOnly, setOnDeviceOnly] = useState(false);
  const [nanoEnabled, setNanoEnabled] = useState(true);
  const [nanoStatus, setNanoStatus] = useState<NanoAvailability>('unavailable');
  const [nanoProgress, setNanoProgress] = useState<number | null>(null);

  const sessionTokenRef = useRef(0);
  const activeFormRef = useRef<FocusForm | null>(null);
  const personaRef = useRef<PersonaProfile | undefined>(fillingPersona);
  const deltaTimerRef = useRef<number | null>(null);
  const activeSyncCountRef = useRef(0);
  const lastSyncPromiseRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    activeFormRef.current = activeForm;
  }, [activeForm]);

  useEffect(() => {
    personaRef.current = fillingPersona;
  }, [fillingPersona]);

  useEffect(() => {
    let mounted = true;
    void Promise.all([getFormsAiPreferences(), getNanoAvailability()]).then(([prefs, status]) => {
      if (!mounted) return;
      setOnDeviceOnly(prefs.onDeviceOnly);
      setNanoEnabled(prefs.nanoEnabled);
      setNanoStatus(status);
    });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!activePersona) return;
    let stillMounted = true;
    void getVaultState()
      .then((vault) => {
        if (!stillMounted) return;
        setFillingPersona(
          vault.personas.find((persona) => persona.id === activePersona.id) ?? activePersona
        );
      })
      .catch(() => {
        if (stillMounted) setFillingPersona(activePersona);
      });
    return () => { stillMounted = false; };
  }, [activePersona]);

  useSpotlight(activeFieldIds, activeForm ?? EMPTY_FORM);

  const showTempDeltaNotice = useCallback((msg: string) => {
    setDeltaNotice(msg);
    if (deltaTimerRef.current !== null) window.clearTimeout(deltaTimerRef.current);
    deltaTimerRef.current = window.setTimeout(() => {
      setDeltaNotice(null);
      deltaTimerRef.current = null;
    }, 4500);
  }, []);

  const runBackgroundAiUpgrade = useCallback(
    (
      token: number,
      leftovers: ScannedField[],
      rawElements: ScannedField[],
      pageTitle: string,
      pageUrl: string | undefined,
      persona: PersonaProfile
    ) => {
      if (leftovers.length === 0) return;
      void classifyLeftoversInBackground(leftovers, pageTitle, pageUrl, {
        language,
        onDeviceOnly,
        nanoEnabled,
      }).then((aiBatch) => {
        if (sessionTokenRef.current !== token) return;
        setActiveForm((prev) =>
          prev
            ? applyAiUpgradesToForm(prev, rawElements, aiBatch.classifications, persona, language)
            : prev
        );
      });
    },
    [language, nanoEnabled, onDeviceOnly]
  );

  const applyDomSnapshot = useCallback(
    async (token: number, snapshot: FocusScanPageResponse): Promise<void> => {
      const currentForm = activeFormRef.current;
      const persona = personaRef.current;
      if (!currentForm || !persona || sessionTokenRef.current !== token) return;

      const merged = await mergeDomDeltaIntoForm(currentForm, snapshot, persona, language);
      if (sessionTokenRef.current !== token) return;
      const {
        addedCount,
        removedCount,
        optionsUpdatedCount,
        newlyPopulatedFieldIds,
        addedElements,
        form,
      } = merged;
      setExcludedFields(snapshot.excluded);
      if (addedCount === 0 && removedCount === 0 && optionsUpdatedCount === 0) return;

      // Reconcile any user edits made while mergeDomDeltaIntoForm awaited local storage.
      const latestBeforeSet = activeFormRef.current;
      const reconciledFields = latestBeforeSet
        ? form.fields.map((mergedField) => {
          const prevSnap = currentForm.fields.find((f) => f.id === mergedField.id);
          const latest = latestBeforeSet.fields.find((f) => f.id === mergedField.id);
          if (latest && (!prevSnap || latest.value !== prevSnap.value) && latest.source === 'user') {
            return { ...mergedField, value: latest.value, source: latest.source };
          }
          return mergedField;
        })
        : form.fields;
      const reconciledForm = { ...form, fields: reconciledFields };

      activeFormRef.current = reconciledForm;
      setActiveForm(reconciledForm);
      const notes: string[] = [];
      if (addedCount > 0) notes.push(`+${addedCount} new ${addedCount === 1 ? 'field' : 'fields'}`);
      if (newlyPopulatedFieldIds.length > 0) {
        const loadedLabel =
          reconciledForm.fields.find((f) => f.id === newlyPopulatedFieldIds[0])?.label ?? 'dropdown';
        notes.push(`choices ready for ${loadedLabel}`);
        setJumpToFieldId(newlyPopulatedFieldIds[0]);
      } else if (optionsUpdatedCount > 0) {
        notes.push('choices updated');
      }
      if (notes.length > 0) showTempDeltaNotice(`Form updated: ${notes.join(', ')}`);

      if (addedElements.length > 0) {
        runBackgroundAiUpgrade(
          token,
          addedElements,
          snapshot.elements,
          snapshot.pageTitle,
          snapshot.pageUrl,
          persona
        );
      }
    },
    [language, runBackgroundAiUpgrade, showTempDeltaNotice]
  );

  // Watch live webpage DOM mutations while in Focus Mode so dynamic conditional fields sync automatically.
  useEffect(() => {
    if (view !== 'focus') {
      void stopObservingForm();
      return;
    }

    const token = sessionTokenRef.current;
    void startObservingForm();
    const unsubscribe = subscribeToFormDeltas((snapshot) => {
      void applyDomSnapshot(token, snapshot);
    });

    return () => {
      unsubscribe();
      void stopObservingForm();
      if (deltaTimerRef.current !== null) {
        window.clearTimeout(deltaTimerRef.current);
        deltaTimerRef.current = null;
      }
    };
  }, [view, applyDomSnapshot]);

  const handleToggleOnDeviceOnly = async () => {
    const next = !onDeviceOnly;
    setOnDeviceOnly(next);
    await saveFormsAiPreferences({ onDeviceOnly: next });
  };

  const handleEnableNano = async () => {
    setNanoStatus('downloading');
    setNanoProgress(0);
    await saveFormsAiPreferences({ nanoEnabled: true });
    setNanoEnabled(true);
    const finalStatus = await triggerNanoDownload((percent) => setNanoProgress(percent));
    setNanoStatus(finalStatus);
    setNanoProgress(null);
  };

  const startLiveForm = async () => {
    if (scanning) return;
    setScanning(true);
    setScanReason(null);
    try {
      const vault = await getVaultState();
      const persona = vault.personas.find((item) => item.id === vault.activePersonaId) ??
        vault.personas[0] ?? activePersona;
      if (!persona) {
        setScanReason('Choose a profile above to begin.');
        return;
      }
      setFillingPersona(persona);

      const fastResult = await track(
        'Focus Mode',
        async () => {
          const res = await scanActivePageFormFast(persona, {
            language,
            onDeviceOnly,
            nanoEnabled,
          });
          setExcludedFields(res.excluded);
          if (!res.ok || !res.form) {
            throw new Error(res.reason ?? 'No form fields found on this page.');
          }
          return res;
        },
        {
          meta: { engine: onDeviceOnly ? 'Gemini Nano' : 'Local DOM' },
          onSuccessMeta: (res) => ({
            domain: safeHostFromUrl(res.pageUrl),
            detail: `${res.form?.fields.length ?? 0} fields · ${res.excluded.length} private locked`,
          }),
        }
      );
      if (!fastResult.form) return;

      const token = ++sessionTokenRef.current;
      const initialForm = autoFillFromVault(fastResult.form, persona);
      setExcludedFields(fastResult.excluded);
      setActivePageUrl(fastResult.pageUrl);
      setActiveForm(initialForm);
      setActiveFieldIds([]);
      setCompletion(null);
      setDeltaNotice(null);
      setView('focus');

      runBackgroundAiUpgrade(
        token,
        fastResult.leftovers,
        fastResult.rawElements,
        fastResult.pageTitle,
        fastResult.pageUrl,
        persona
      );
    } catch (error) {
      setScanReason(error instanceof Error ? error.message : 'Unable to start guided filling.');
    } finally {
      setScanning(false);
    }
  };

  const leaveFocus = () => {
    sessionTokenRef.current += 1;
    void stopObservingForm();
    void clearSpotlight();
    setDeltaNotice(null);
    setActiveFieldIds([]);
    setActiveForm(null);
    setExcludedFields([]);
    setActivePageUrl(undefined);
    setView('entry');
  };

  const runSettledSync = useCallback(
    (work: () => Promise<void>): Promise<void> => {
      const token = sessionTokenRef.current;
      activeSyncCountRef.current += 1;
      setIsSyncingPage(true);

      const task = (async () => {
        try {
          await work();
          const settledSnapshot = await waitForFormSettle(350, 500, 3000);
          if (settledSnapshot && sessionTokenRef.current === token) {
            await applyDomSnapshot(token, settledSnapshot);
          }
          void nudgeFormObserver();
        } finally {
          activeSyncCountRef.current = Math.max(0, activeSyncCountRef.current - 1);
          if (activeSyncCountRef.current === 0) {
            setIsSyncingPage(false);
          }
        }
      })();

      lastSyncPromiseRef.current = task;
      return task;
    },
    [applyDomSnapshot]
  );

  const handleFieldCommit = useCallback(
    (field: FocusField, value: string): Promise<void> =>
      runSettledSync(() => fillFieldLive(field, value)),
    [runSettledSync]
  );

  const handleCommitStep = useCallback(
    async (fields: FocusField[]): Promise<void> => {
      // Wait for any in-flight choice sync first
      await lastSyncPromiseRef.current;
      const nonChoiceFields = fields.filter(
        (f) =>
          f.inputType !== 'select' &&
          f.inputType !== 'radio' &&
          f.inputType !== 'checkbox' &&
          f.inputType !== 'multiselect'
      );
      if (nonChoiceFields.length === 0) return;
      await runSettledSync(async () => {
        for (const f of nonChoiceFields) {
          await fillFieldLive(f, f.value);
        }
      });
    },
    [runSettledSync]
  );

  const handleAcceptAll = useCallback(
    async (values: Record<string, string>) => {
      if (!activeForm) return { ok: false, filledCount: 0, reason: 'No active form.' };
      const result = await fillConfirmedFields(values, activeForm);
      if (result.filledCount > 0) {
        void nudgeFormObserver();
      }
      return {
        ok: result.ok,
        filledCount: result.filledCount,
        reason: result.reason,
      };
    },
    [activeForm]
  );

  const handleResolveSuggestion = useCallback(
    (field: FocusField, accept: boolean) => {
      const suggestedKey = field.suggestedVaultKey;
      const persona = personaRef.current;
      if (field.fingerprint) {
        void saveConfirmedFieldMapping(
          activePageUrl,
          field.fingerprint,
          accept && suggestedKey ? suggestedKey : 'none',
          field.label
        );
      }

      setActiveForm((prev) => {
        if (!prev) return prev;
        if (accept && suggestedKey && persona && !isSensitiveField(field)) {
          const filledSingle = autoFillFromVault(
            {
              ...prev,
              fields: [
                {
                  ...field,
                  vaultKey: suggestedKey,
                  suggestedVaultKey: undefined,
                  needsUserAttention: false,
                  confidence: 0.95,
                },
              ],
            },
            persona
          ).fields[0];
          if (filledSingle && filledSingle.value.trim() !== '') {
            void fillFieldLive(filledSingle, filledSingle.value).then(() => nudgeFormObserver());
            return {
              ...prev,
              fields: prev.fields.map((item) => (item.id === field.id ? filledSingle : item)),
            };
          }
        }
        return {
          ...prev,
          fields: prev.fields.map((item) =>
            item.id === field.id
              ? {
                ...item,
                suggestedVaultKey: undefined,
                needsUserAttention: false,
              }
              : item
          ),
        };
      });
    },
    [activePageUrl]
  );

  const handleSaveCustomField = useCallback(async (field: FocusField) => {
    if (isSensitiveField(field)) {
      return { saved: false, reason: 'Private fields are never saved.' };
    }
    const result = await saveCustomField(field.label, field.value);
    if (result.saved && result.key) {
      setActiveForm((prev) =>
        prev
          ? {
            ...prev,
            fields: prev.fields.map((item) =>
              item.id === field.id
                ? { ...item, learnedCustomKey: result.key, source: 'saved' }
                : item
            ),
          }
          : prev
      );
    }
    return result;
  }, []);

  const handleRefreshOptions = useCallback(() => {
    const token = sessionTokenRef.current;
    void scanPage().then((snapshot) => {
      if (snapshot.ok) void applyDomSnapshot(token, snapshot);
    });
  }, [applyDomSnapshot]);

  const confirmValues = async (values: Record<string, string>) => {
    if (!activeForm) return;
    sessionTokenRef.current += 1;
    void stopObservingForm();
    const result = await fillConfirmedFields(values, activeForm);
    void learnFromConfirmedForm(activePageUrl, activeForm, values, fillingPersona);
    void clearSpotlight();
    setActiveFieldIds([]);
    if (result.ok) {
      setCompletion({
        kind: 'success',
        message: 'All done! Check the webpage and click Submit when you are ready.',
        failedFields: [],
      });
    } else {
      const failedFields = Array.from(
        new Set([
          ...result.failedFields,
          ...result.skippedFields.map((field) => field.label),
        ])
      );
      setCompletion({
        kind: 'warning',
        message: 'Most fields are filled. Please check these directly on the page:',
        failedFields,
      });
    }
    setView('done');
  };

  if (view === 'focus' && activeForm) {
    return (
      <div className="space-y-2">
        {deltaNotice && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-1.5 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2 text-[11px] font-semibold text-[#059669]"
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{deltaNotice}</span>
          </div>
        )}
        <FocusPanel
          form={activeForm}
          persona={fillingPersona}
          excludedFields={excludedFields}
          isActive={isActive}
          isSyncing={isSyncingPage}
          initialLanguage={language}
          onLanguageChange={handleLanguageSelect}
          jumpToFieldId={jumpToFieldId}
          onJumpHandled={() => setJumpToFieldId(null)}
          onRefreshOptions={handleRefreshOptions}
          onFormChange={setActiveForm}
          onFieldCommit={handleFieldCommit}
          onCommitStep={handleCommitStep}
          onAcceptAll={handleAcceptAll}
          onResolveSuggestion={handleResolveSuggestion}
          onSaveCustomField={handleSaveCustomField}
          onActiveFieldsChange={setActiveFieldIds}
          onExit={leaveFocus}
          onConfirm={confirmValues}
        />
      </div>
    );
  }

  if (view === 'done' && completion) {
    const isSuccess = completion.kind === 'success';
    return (
      <section className="space-y-3 rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card">
        <div
          role="status"
          aria-live="polite"
          className={`rounded-xl border px-3 py-3 text-xs font-semibold ${isSuccess
            ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669]'
            : 'border-[#FDE68A] bg-[#FEF3C7] text-[#D97706]'
            }`}
        >
          <p>{completion.message}</p>
          {completion.failedFields.length > 0 && (
            <ul className="mt-2 list-inside list-disc space-y-0.5 font-medium">
              {completion.failedFields.map((field) => <li key={field}>{field}</li>)}
            </ul>
          )}
        </div>
        <button
          type="button"
          onClick={leaveFocus}
          className="w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-bold text-[#2563EB] transition hover:bg-[#EFF6FF] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40"
        >
          Done
        </button>
      </section>
    );
  }

  return (
    <section className="space-y-3 rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card">
      <div>
        <h2 className="font-display text-[16px] font-extrabold text-[#0F172A]">Guided Form Filling</h2>
        <p className="mt-1 text-[12.5px] leading-relaxed text-[#475569]">
          Answer simple step-by-step cards with voice support. Private fields like passwords and OTPs are never touched, and nothing is submitted without you.
        </p>
      </div>

      {scanReason && (
        <p role="status" aria-live="polite" className="rounded-xl border border-[#FDE68A] bg-[#FEF3C7] px-3 py-2 text-xs font-semibold text-[#D97706]">
          {scanReason}
        </p>
      )}

      {excludedFields.some(isApaarExcludedField) && <ApaarHelperCard language={language} />}

      <button
        type="button"
        onClick={() => void startLiveForm()}
        disabled={scanning}
        className="pp-cta-gradient inline-flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-[13px] font-bold text-white transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/50 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Sparkles className="h-3.5 w-3.5" />
        {scanning ? 'Opening guided form…' : 'Start Guided Filling'}
      </button>

      <details className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] px-3 py-2 text-[11px]">
        <summary className="flex cursor-pointer items-center gap-1.5 font-semibold text-[#475569] focus-visible:outline-none">
          <Settings2 className="h-3.5 w-3.5 text-[#0284C7]" />
          Language &amp; privacy options
        </summary>
        <div className="mt-2.5 space-y-2.5 border-t border-[#E2E8F0] pt-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#475569]">Language</span>
            <div className="inline-flex rounded-lg bg-[#E2E8F0]/70 p-0.5 text-[10px] font-bold" aria-label="Language">
              {FOCUS_LANGUAGES.map((lang) => (
                <button
                  key={lang.code}
                  type="button"
                  aria-pressed={language === lang.code}
                  onClick={() => handleLanguageSelect(lang.code)}
                  className={`rounded-md px-2 py-0.5 transition cursor-pointer ${language === lang.code
                    ? 'bg-white text-[#2563EB] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                    }`}
                >
                  {lang.label}
                </button>
              ))}
            </div>
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-2">
            <span className="font-semibold text-[#475569]">Keep all assistance on this device</span>
            <input
              type="checkbox"
              checked={onDeviceOnly}
              onChange={() => void handleToggleOnDeviceOnly()}
              className="h-3.5 w-3.5 accent-[#2563EB]"
            />
          </label>

          {nanoStatus === 'downloadable' && (
            <button
              type="button"
              onClick={() => void handleEnableNano()}
              className="w-full rounded-lg border border-[#BFDBFE] bg-white px-2.5 py-1.5 text-[10px] font-bold text-[#0284C7] transition hover:bg-[#EFF6FF] cursor-pointer"
            >
              Enable offline AI assistant
            </button>
          )}
          {nanoStatus === 'downloading' && (
            <p className="text-[10px] font-medium text-[#2563EB]">
              Setting up offline assistant{nanoProgress !== null ? ` (${nanoProgress}%)` : '…'}
            </p>
          )}
          {nanoStatus === 'available' && (
            <p className="text-[10px] font-semibold text-[#059669]">
              Offline assistant ready on this device.
            </p>
          )}
        </div>
      </details>
    </section>
  );
}
