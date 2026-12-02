import React, { useEffect, useState } from 'react';
import { CheckCircle2, Pencil, ShieldCheck } from 'lucide-react';
import {
  getVaultState,
  isPersonaEmpty,
  savePersonaProfile,
  setActivePersonaId,
} from '../../shared/storage';
import type { ExecutionLayer, LanguageCode, PersonaProfile } from '../../shared/types';
import FocusEntry from './focus/FocusEntry';

interface FormsPanelProps {
  onLayerChange: (layer: ExecutionLayer) => void;
  isActive?: boolean;
  language?: LanguageCode;
  onLanguageChange?: (language: LanguageCode) => void;
}

type PersonaId = 'college' | 'personal';

const INPUT_CLASS =
  'w-full rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs text-[#0F172A] outline-none transition focus:border-[#2563EB] focus:ring-2 focus:ring-[#0EA5E9]/20';

export const FormsPanel: React.FC<FormsPanelProps> = ({
  onLayerChange: _onLayerChange,
  isActive = true,
  language = 'EN',
  onLanguageChange,
}) => {
  const [personas, setPersonas] = useState<PersonaProfile[]>([]);
  const [activePersonaId, setLocalPersonaId] = useState<PersonaId>('college');
  const [editingVault, setEditingVault] = useState(false);
  const [draft, setDraft] = useState<PersonaProfile | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const reloadVault = () => {
    void getVaultState().then((vault) => {
      setPersonas(vault.personas);
      setLocalPersonaId(vault.activePersonaId);
    });
  };

  useEffect(() => {
    reloadVault();
    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      const listener = (_changes: Record<string, chrome.storage.StorageChange>, area: string) => {
        if (area === 'local') reloadVault();
      };
      chrome.storage.onChanged.addListener(listener);
      return () => chrome.storage.onChanged.removeListener(listener);
    }
    return undefined;
  }, []);

  const activePersona = personas.find((persona) => persona.id === activePersonaId) ?? personas[0];
  const profileEmpty = isPersonaEmpty(activePersona);

  const handleSwitchPersona = async (id: PersonaId) => {
    setLocalPersonaId(id);
    setEditingVault(false);
    setDraft(null);
    const updated = await setActivePersonaId(id);
    setPersonas(updated.personas);
  };

  const openVaultEditor = () => {
    if (!activePersona) return;
    setDraft({ ...activePersona });
    setEditingVault(true);
    setSavedNotice(false);
  };

  const handleSaveVault = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    const updated = await savePersonaProfile(draft);
    setPersonas(updated.personas);
    setEditingVault(false);
    setDraft(null);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 3000);
  };

  return (
    <div className="space-y-3.5">
      <section aria-label="Your Browser Vault" className="space-y-3 rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card">
        <div className="flex items-start justify-between gap-2">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#0284C7]">
              Form Assistant
            </span>
            <h2 className="font-display mt-0.5 text-[16px] font-extrabold text-[#0F172A]">Your Device Profile</h2>
          </div>

          <div className="inline-flex rounded-full bg-[#F1F5F9] p-0.5 text-[10px] font-bold" aria-label="Choose profile">
            {(['college', 'personal'] as const).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={activePersonaId === id}
                onClick={() => void handleSwitchPersona(id)}
                className={`rounded-full px-2.5 py-1 transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40 ${
                  activePersonaId === id
                    ? 'bg-white text-[#2563EB] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                {id === 'college' ? 'College' : 'Personal'}
              </button>
            ))}
          </div>
        </div>

        {editingVault && draft ? (
          <form onSubmit={(e) => void handleSaveVault(e)} autoComplete="on" className="space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] p-3">
            <p className="text-[10px] leading-relaxed text-[#475569]">
              Tap any box below to pick from Chrome&apos;s saved autofill on this device, or type your own details.
            </p>
            <div className="space-y-1.5">
              <input
                type="text"
                name="name"
                autoComplete="name"
                placeholder="Full name"
                value={draft.fullName}
                onChange={(e) => setDraft({ ...draft, fullName: e.target.value })}
                className={INPUT_CLASS}
              />
              <input
                type="email"
                name="email"
                autoComplete="email"
                placeholder="Email address"
                value={draft.email}
                onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                className={INPUT_CLASS}
              />
              <input
                type="tel"
                name="tel"
                autoComplete="tel"
                placeholder="Phone / Mobile number"
                value={draft.phone}
                onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                className={INPUT_CLASS}
              />
              <input
                type="text"
                name="organization"
                autoComplete="organization"
                placeholder="College, school, or organization"
                value={draft.institution ?? ''}
                onChange={(e) => setDraft({ ...draft, institution: e.target.value })}
                className={INPUT_CLASS}
              />
              <input
                type="text"
                name="usn"
                autoComplete="off"
                placeholder="Student ID / Roll No. (optional)"
                value={draft.usn ?? ''}
                onChange={(e) => setDraft({ ...draft, usn: e.target.value })}
                className={INPUT_CLASS}
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setEditingVault(false);
                  setDraft(null);
                }}
                className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#475569] hover:bg-[#F4F7FB] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="pp-cta-gradient rounded-lg px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                Save to device
              </button>
            </div>
          </form>
        ) : activePersona && !profileEmpty ? (
          <div className="space-y-1 rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] p-3 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-bold text-[#0F172A]">
                {activePersona.fullName || 'Saved profile'}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full border border-[#A7F3D0] bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-semibold text-[#059669]">
                  <ShieldCheck className="h-3 w-3" /> Private &amp; local
                </span>
                <button
                  type="button"
                  onClick={openVaultEditor}
                  aria-label="Edit profile"
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2 py-0.5 text-[10px] font-bold text-[#2563EB] transition hover:bg-[#EFF6FF] cursor-pointer"
                >
                  <Pencil className="h-2.5 w-2.5" /> Edit
                </button>
              </div>
            </div>
            {activePersona.email && <div className="truncate text-[#475569]">{activePersona.email}</div>}
            {activePersona.phone && <div className="truncate text-[#64748B]">{activePersona.phone}</div>}
            {(activePersona.institution || activePersona.usn) && (
              <div className="truncate text-[#64748B]">
                {activePersona.institution}
                {activePersona.institution && activePersona.usn ? ' • ' : ''}
                {activePersona.usn ? `ID: ${activePersona.usn}` : ''}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2 rounded-xl border border-dashed border-[#CBD5E1] bg-[#F4F7FB] p-3 text-[11px]">
            <p className="font-semibold text-[#0F172A]">No saved details yet on this browser</p>
            <p className="leading-relaxed text-[#475569]">
              Import from Chrome autofill once, or just start filling a form—Surfie will learn and save your details privately on this device.
            </p>
            <button
              type="button"
              onClick={openVaultEditor}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#BFDBFE] bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#2563EB] transition hover:bg-[#EFF6FF] cursor-pointer"
            >
              <Pencil className="h-3 w-3" /> Add / Import from Chrome
            </button>
          </div>
        )}

        {savedNotice && (
          <p role="status" className="flex items-center gap-1.5 text-[11px] font-semibold text-[#059669]">
            <CheckCircle2 className="h-3.5 w-3.5" /> Saved privately on this device.
          </p>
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
    </div>
  );
};
