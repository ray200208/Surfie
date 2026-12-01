import { useEffect, useState } from 'react';
import type { LanguageCode, PersonaProfile } from '../../../shared/types';
import { getVaultState } from '../../../shared/storage';
import {
  getNanoAvailability,
  triggerNanoDownload,
  type NanoAvailability,
} from './aiClassifier';
import { FOCUS_LANGUAGES } from './constants';
import { autoFillFromVault } from './plan';
import { fillConfirmedFields } from './fillConfirmed';
import {
  learnFromConfirmedForm,
  scanActivePageForm,
  type ResolutionStats,
} from './liveForm';
import {
  getFormsAiPreferences,
  saveFormsAiPreferences,
} from './siteMemory';
import { clearSpotlight } from './spotlightClient';
import { useSpotlight } from './useSpotlight';
import FocusPanel from './FocusPanel';
import type { FocusForm } from './types';

interface FocusEntryProps {
  activePersona?: PersonaProfile;
  isActive?: boolean;
}

type CompletionState = {
  kind: 'success' | 'warning';
  message: string;
  failedFields: string[];
};

const EMPTY_FORM: FocusForm = { id: 'empty', title: '', fields: [], groups: [] };

export default function FocusEntry({ activePersona, isActive = true }: FocusEntryProps) {
  const [fillingPersona, setFillingPersona] = useState(activePersona);
  const [view, setView] = useState<'entry' | 'focus' | 'done'>('entry');
  const [activeForm, setActiveForm] = useState<FocusForm | null>(null);
  const [activePageUrl, setActivePageUrl] = useState<string | undefined>(undefined);
  const [resolution, setResolution] = useState<ResolutionStats | null>(null);
  const [activeFieldIds, setActiveFieldIds] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanReason, setScanReason] = useState<string | null>(null);
  const [completion, setCompletion] = useState<CompletionState | null>(null);

  const [language, setLanguage] = useState<LanguageCode>('EN');
  const [onDeviceOnly, setOnDeviceOnly] = useState(false);
  const [nanoEnabled, setNanoEnabled] = useState(true);
  const [nanoStatus, setNanoStatus] = useState<NanoAvailability>('unavailable');
  const [nanoProgress, setNanoProgress] = useState<number | null>(null);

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
        setScanReason('No active persona is available. Choose a persona in the Local Persona Vault.');
        return;
      }
      setFillingPersona(persona);
      const result = await scanActivePageForm(persona, {
        language,
        onDeviceOnly,
        nanoEnabled,
      });
      if (!result.ok || !result.form) {
        setScanReason(result.reason ?? 'No usable form fields were found. Try a page with a form.');
        return;
      }
      setActivePageUrl(result.pageUrl);
      setResolution(result.resolution ?? null);
      setActiveForm(autoFillFromVault(result.form, persona));
      setActiveFieldIds([]);
      setCompletion(null);
      setView('focus');
    } catch (error) {
      setScanReason(error instanceof Error ? error.message : 'Could not start Focus Mode. Please try again.');
    } finally {
      setScanning(false);
    }
  };

  const leaveFocus = () => {
    void clearSpotlight();
    setActiveFieldIds([]);
    setActiveForm(null);
    setActivePageUrl(undefined);
    setResolution(null);
    setView('entry');
  };

  const confirmValues = async (values: Record<string, string>) => {
    if (!activeForm) return;
    const result = await fillConfirmedFields(values, activeForm);
    void learnFromConfirmedForm(activePageUrl, activeForm, values, fillingPersona);
    void clearSpotlight();
    setActiveFieldIds([]);
    if (result.ok) {
      setCompletion({
        kind: 'success',
        message: 'Fields filled and verified. Review the page and press Submit yourself.',
        failedFields: [],
      });
    } else {
      const failedFields = Array.from(
        new Set([
          ...result.failedFields,
          ...result.skippedFields.map((field) => `${field.label} — ${field.reason}`),
        ])
      );
      setCompletion({
        kind: 'warning',
        message: result.reason ?? 'Some fields need your attention on the page:',
        failedFields,
      });
    }
    setView('done');
  };

  if (view === 'focus' && activeForm) {
    const summaryParts = resolution
      ? [
          resolution.memoryHits > 0 ? `${resolution.memoryHits} memory` : null,
          resolution.ruleHits > 0 ? `${resolution.ruleHits} rules` : null,
          resolution.nanoHits > 0 ? `${resolution.nanoHits} on-device AI` : null,
          resolution.cloudHits > 0 ? `${resolution.cloudHits} Gemini Flash` : null,
        ].filter(Boolean)
      : [];

    return (
      <div className="space-y-2">
        <div aria-live="polite" className="space-y-1 rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-[11px] font-semibold text-[#475569]">
          <p>
            Filling with: <span className="text-[#331E6D]">{fillingPersona?.label ?? fillingPersona?.fullName ?? 'No persona selected'}</span>
          </p>
          {summaryParts.length > 0 && (
            <p className="text-[10px] font-medium text-[#64748B]">
              Matched via: {summaryParts.join(' • ')}
            </p>
          )}
          {resolution?.cloudFallbackNote && (
            <p className="text-[10px] font-medium text-[#D97706]">
              {resolution.cloudFallbackNote}
            </p>
          )}
        </div>
        <FocusPanel
          form={activeForm}
          isActive={isActive}
          onFormChange={setActiveForm}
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
      <section className="rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-xs">
        <p className="mb-3 text-[11px] font-semibold text-[#475569]">
          Filling with: <span className="text-[#331E6D]">{fillingPersona?.label ?? fillingPersona?.fullName ?? 'No persona selected'}</span>
        </p>
        <div
          role="status"
          aria-live="polite"
          className={`rounded-xl border px-3 py-2.5 text-xs font-semibold ${
            isSuccess
              ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669]'
              : 'border-[#FDE68A] bg-[#FFFBEB] text-[#D97706]'
          }`}
        >
          {completion.message}
          {completion.failedFields.length > 0 && (
            <ul className="mt-1 list-inside list-disc font-medium">
              {completion.failedFields.map((field) => <li key={field}>{field}</li>)}
            </ul>
          )}
        </div>
        <button
          type="button"
          onClick={leaveFocus}
          className="mt-3 rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#475569] transition hover:bg-[#F8F9FC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40"
        >
          Back to Forms
        </button>
      </section>
    );
  }

  return (
    <section className="space-y-3 rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-xs">
      <div>
        <h2 className="text-sm font-bold text-[#1E1B4B]">Focus Mode</h2>
        <p className="mt-1 text-[11px] leading-relaxed text-[#475569]">
          Fill forms step by step. Vault values never leave your browser and nothing is submitted without your OK.
        </p>
        <p aria-live="polite" className="mt-2 text-[11px] font-semibold text-[#475569]">
          Filling with: <span className="text-[#331E6D]">{fillingPersona?.label ?? fillingPersona?.fullName ?? 'No persona selected'}</span>
        </p>
      </div>

      <div className="space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] p-2.5 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-[#475569]">Label language</span>
          <div className="inline-flex rounded-lg bg-[#E2E8F0]/70 p-0.5 text-[10px] font-bold" aria-label="Label language">
            {FOCUS_LANGUAGES.map((lang) => (
              <button
                key={lang.code}
                type="button"
                aria-pressed={language === lang.code}
                onClick={() => setLanguage(lang.code)}
                className={`rounded-md px-2 py-0.5 transition ${
                  language === lang.code
                    ? 'bg-white text-[#331E6D] shadow-xs'
                    : 'text-[#64748B] hover:text-[#1E1B4B]'
                }`}
              >
                {lang.code}
              </button>
            ))}
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-2">
          <span className="font-semibold text-[#475569]">On-device only (no cloud AI)</span>
          <input
            type="checkbox"
            checked={onDeviceOnly}
            onChange={() => void handleToggleOnDeviceOnly()}
            className="h-3.5 w-3.5 accent-[#331E6D]"
          />
        </label>

        {nanoStatus === 'downloadable' && (
          <button
            type="button"
            onClick={() => void handleEnableNano()}
            className="w-full rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-[10px] font-bold text-[#331E6D] transition hover:bg-[#F1F5F9]"
          >
            Enable on-device mode (download Gemini Nano)
          </button>
        )}
        {nanoStatus === 'downloading' && (
          <p className="text-[10px] font-medium text-[#331E6D]">
            Downloading on-device AI{nanoProgress !== null ? ` (${nanoProgress}%)` : '…'}
          </p>
        )}
        {nanoStatus === 'available' && (
          <p className="text-[10px] font-medium text-[#059669]">
            On-device AI (Gemini Nano) ready for English fields.
          </p>
        )}
      </div>

      {scanReason && (
        <p role="status" aria-live="polite" className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] font-semibold text-[#D97706]">
          {scanReason}
        </p>
      )}

      <button
        type="button"
        onClick={() => void startLiveForm()}
        disabled={scanning}
        className="pp-cta-gradient w-full rounded-xl px-3 py-2 text-xs font-bold text-white shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/50 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {scanning ? 'Analyzing form fields…' : 'Start Focus Mode'}
      </button>
    </section>
  );
}
