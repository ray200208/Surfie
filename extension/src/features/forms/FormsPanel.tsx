import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Lock, ScanSearch, ShieldCheck } from 'lucide-react';
import { getVaultState, setActivePersonaId } from '../../shared/storage';
import type { ExecutionLayer, LanguageCode, PersonaProfile } from '../../shared/types';
import { ReadAloudButton } from '../../sidepanel/ReadAloudButton';
import ApaarHelperCard from './focus/ApaarHelperCard';
import { isApaarExcludedField } from './focus/fieldSafety';
import { scanPage } from './focus/scanClient';
import type { FocusScanPageResponse, ScannedField } from './focus/scanMessages';
import FocusEntry from './focus/FocusEntry';

interface FormsPanelProps {
  onLayerChange: (layer: ExecutionLayer) => void;
  isActive?: boolean;
  language?: LanguageCode;
  onLanguageChange?: (language: LanguageCode) => void;
}

type PersonaId = 'college' | 'personal';

const COUNT_TYPES: { label: string; count: (field: ScannedField) => boolean }[] = [
  { label: 'Text', count: (field) => field.kind === 'text' || field.kind === 'textarea' },
  { label: 'Dropdown', count: (field) => field.kind === 'select' },
  { label: 'Choices', count: (field) => field.kind === 'radio-group' || field.kind === 'checkbox' || field.kind === 'checkbox-group' || field.kind === 'multiselect' },
];

function isFileExclusion(reason: string): boolean {
  return reason.toLowerCase().includes('file upload');
}

export const FormsPanel: React.FC<FormsPanelProps> = ({
  onLayerChange,
  isActive = true,
  language = 'EN',
  onLanguageChange,
}) => {
  const [personas, setPersonas] = useState<PersonaProfile[]>([]);
  const [activePersonaId, setLocalPersonaId] = useState<PersonaId>('college');
  const [scanResult, setScanResult] = useState<FocusScanPageResponse | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    getVaultState().then((vault) => {
      setPersonas(vault.personas);
      setLocalPersonaId(vault.activePersonaId);
    });
  }, []);

  const activePersona = personas.find((persona) => persona.id === activePersonaId) ?? personas[0];

  const handleSwitchPersona = async (id: PersonaId) => {
    setLocalPersonaId(id);
    const updated = await setActivePersonaId(id);
    setPersonas(updated.personas);
  };

  const handleScanPage = async () => {
    setScanning(true);
    setScanError(null);
    setScanResult(null);
    onLayerChange('LAYER_C_DOM');
    try {
      const result = await scanPage();
      if (!result.ok) {
        setScanError(result.reason ?? 'Open a webpage with a form and try again.');
        return;
      }
      setScanResult(result);
      if (result.elements.length === 0) setScanError('No form fields were found on this page.');
    } catch (error) {
      setScanError(error instanceof Error ? error.message : 'Unable to check this page.');
    } finally {
      setScanning(false);
    }
  };

  const sensitiveExclusions = scanResult?.excluded.filter((item) => !isFileExclusion(item.reason)) ?? [];
  const fileExclusions = scanResult?.excluded.filter((item) => isFileExclusion(item.reason)) ?? [];
  const hasApaarExclusion = sensitiveExclusions.some(isApaarExcludedField);

  return (
    <div className="space-y-3.5">
      <section aria-label="Your Profile" className="space-y-3 rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-sm">
        <div className="flex items-start justify-between gap-2">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#331E6D]">
              Form Filling
            </span>
            <h2 className="mt-0.5 text-sm font-bold text-[#1E1B4B]">Your Profile</h2>
          </div>

          <div className="inline-flex rounded-lg bg-[#F1F5F9] p-0.5 text-[10px] font-bold" aria-label="Choose profile">
            {(['college', 'personal'] as const).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={activePersonaId === id}
                onClick={() => void handleSwitchPersona(id)}
                className={`rounded-md px-2.5 py-1 transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40 ${
                  activePersonaId === id
                    ? 'bg-white text-[#331E6D] shadow-xs'
                    : 'text-[#64748B] hover:text-[#1E1B4B]'
                }`}
              >
                {id === 'college' ? 'College' : 'Personal'}
              </button>
            ))}
          </div>
        </div>

        {activePersona && (
          <div className="space-y-1 rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] p-3 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-bold text-[#1E1B4B]">{activePersona.fullName}</span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#A7F3D0] bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-semibold text-[#059669]">
                <ShieldCheck className="h-3 w-3" /> Private &amp; local
              </span>
            </div>
            <div className="truncate text-[#475569]">{activePersona.email}</div>
            {(activePersona.institution || activePersona.usn) && (
              <div className="truncate text-[#64748B]">
                {activePersona.institution}
                {activePersona.institution && activePersona.usn ? ' • ' : ''}
                {activePersona.usn ? `ID: ${activePersona.usn}` : ''}
              </div>
            )}
          </div>
        )}
      </section>

      <section aria-label="Focus Mode">
        <FocusEntry
          activePersona={activePersona}
          isActive={isActive}
          language={language}
          onLanguageChange={onLanguageChange}
        />
      </section>

      <section aria-label="Page summary" className="space-y-2.5 rounded-xl border border-[#E2E8F0] bg-white p-3.5 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-bold text-[#1E1B4B]">Quick page check</h2>
            <p className="mt-0.5 text-[10px] text-[#64748B]">
              Preview fields &amp; protected private inputs before starting.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleScanPage()}
            disabled={scanning}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8F9FC] px-2.5 py-1.5 text-[11px] font-bold text-[#331E6D] transition-all duration-200 cursor-pointer hover:border-[#331E6D]/40 hover:bg-[#F3F0FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#331E6D]/40 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <ScanSearch className="h-3.5 w-3.5" />
            {scanning ? 'Checking…' : 'Check page'}
          </button>
        </div>

        {scanError && (
          <div role="status" aria-live="polite" className="flex items-center gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] font-semibold text-[#D97706]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{scanError}</span>
          </div>
        )}

        {scanResult && scanResult.elements.length === 0 && hasApaarExclusion && (
          <div className="space-y-2 pt-1">
            <ApaarHelperCard language={language} />
          </div>
        )}

        {scanResult && scanResult.elements.length > 0 && (
          <div className="space-y-2 pt-1" role="status" aria-live="polite">
            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#059669]">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>{scanResult.elements.length} fields ready to fill</span>
              </span>
              <ReadAloudButton
                text={`Found ${scanResult.elements.length} fields ready to fill on ${scanResult.pageTitle || 'this page'}. ${sensitiveExclusions.length} private fields are protected.`}
                language={language}
                compact
              />
            </div>
            <dl className="grid grid-cols-3 gap-1.5 rounded-xl bg-[#F8F9FC] p-2.5 text-center text-[11px]">
              {COUNT_TYPES.map(({ label, count }) => (
                <div key={label} className="rounded-lg bg-white px-2 py-1.5 border border-[#E2E8F0]/70">
                  <dd className="text-xs font-bold text-[#1E1B4B]">{scanResult.elements.filter(count).length}</dd>
                  <dt className="text-[10px] text-[#64748B]">{label}</dt>
                </div>
              ))}
            </dl>

            {sensitiveExclusions.length > 0 && (
              <details className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[10px] text-[#92400E]">
                <summary className="flex cursor-pointer items-center gap-1.5 font-semibold text-[#D97706] focus-visible:outline-none">
                  <Lock className="h-3 w-3 shrink-0" />
                  {sensitiveExclusions.length} private {sensitiveExclusions.length === 1 ? 'field' : 'fields'} protected (you type these)
                </summary>
                <ul className="mt-1.5 list-inside list-disc space-y-0.5 text-[#78350F]">
                  {sensitiveExclusions.map((item, index) => (
                    <li key={`${item.label}-${index}`}>{item.label}</li>
                  ))}
                </ul>
              </details>
            )}

            {hasApaarExclusion && <ApaarHelperCard language={language} />}

            {fileExclusions.length > 0 && (
              <p className="text-[10px] text-[#64748B]">
                {fileExclusions.length} file {fileExclusions.length === 1 ? 'upload' : 'uploads'} left for you to attach directly.
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
