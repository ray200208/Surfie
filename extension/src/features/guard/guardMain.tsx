import React, { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AlertOctagon,
  AlertTriangle,
  Crosshair,
  EyeOff,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import '../../sidepanel/index.css';
import { sendToTab } from '../../shared/messages';
import type { PageSecurityReport, SecurityThreat } from '../../shared/securityTypes';
import { track } from '../../shared/telemetry';
import { PandaEmblem } from '../../sidepanel/PandaEmblem';

export const SECURITY_REPORT_STORAGE_KEY = 'surfie_latest_security_report_v1';

interface StoredSecurityState {
  tabId: number | null;
  report: PageSecurityReport;
}

const CATEGORY_META: Record<
  SecurityThreat['category'],
  { label: string; icon: React.ReactNode; emptyText: string }
> = {
  phishing: {
    label: 'Phishing & Scam Shield',
    icon: <ShieldAlert className="h-3.5 w-3.5 text-[#DC2626]" />,
    emptyText: 'No phishing, brand spoofing, honeypot, or ClickFix threats detected.',
  },
  prompt_injection: {
    label: 'Prompt-Injection Firewall',
    icon: <EyeOff className="h-3.5 w-3.5 text-[#331E6D]" />,
    emptyText: 'No hidden DOM, Unicode smuggling, or metadata prompt injections detected.',
  },
  dark_pattern: {
    label: 'Dark-Pattern Detector',
    icon: <AlertTriangle className="h-3.5 w-3.5 text-[#D97706]" />,
    emptyText: 'No pre-ticked add-ons, urgency traps, confirmshaming, or EMI distortions detected.',
  },
};

function severityBadgeClass(severity: SecurityThreat['severity']): string {
  if (severity === 'crimson') return 'bg-[#FEE2E2] text-[#991B1B] border-[#FECACA]';
  if (severity === 'amber') return 'bg-[#FEF3C7] text-[#92400E] border-[#FDE68A]';
  return 'bg-[#F1F5F9] text-[#475569] border-[#E2E8F0]';
}

function SafetyPopupPage() {
  const [state, setState] = useState<StoredSecurityState | null>(null);
  const [scanning, setScanning] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.get([SECURITY_REPORT_STORAGE_KEY], (res) => {
        if (!mounted) return;
        const stored = res[SECURITY_REPORT_STORAGE_KEY] as StoredSecurityState | undefined;
        if (stored?.report) setState(stored);
      });

      const onChanged = (
        changes: Record<string, chrome.storage.StorageChange>,
        area: string
      ) => {
        if (area === 'local' && changes[SECURITY_REPORT_STORAGE_KEY]) {
          const next = changes[SECURITY_REPORT_STORAGE_KEY].newValue as
            | StoredSecurityState
            | undefined;
          if (next?.report) setState(next);
        }
      };
      chrome.storage.onChanged.addListener(onChanged);
      return () => {
        mounted = false;
        chrome.storage.onChanged.removeListener(onChanged);
      };
    }
    return () => {
      mounted = false;
    };
  }, []);

  const handleRescan = useCallback(async () => {
    if (typeof chrome === 'undefined' || !chrome.tabs) return;
    setScanning(true);
    setStatusNote(null);
    try {
      let targetTabId = state?.tabId ?? null;
      if (targetTabId === null) {
        const tabs = await chrome.tabs.query({ active: true, windowType: 'normal' });
        targetTabId = tabs[0]?.id ?? null;
      }
      if (targetTabId === null) {
        setStatusNote('Open a regular webpage tab to scan.');
        return;
      }
      const tabIdToScan = targetTabId;
      const freshReport = await track(
        'Hidden-Fee Detector',
        () => sendToTab(tabIdToScan, { type: 'SCAN_PAGE_SECURITY' }),
        {
          meta: { engine: 'Local DOM' },
          onSuccessMeta: (r) => ({
            domain: r.hostname.replace(/^www\./, '') || undefined,
            detail:
              r.threats.length > 0
                ? `${r.threats.length} alert${r.threats.length === 1 ? '' : 's'} (${r.riskLevel})`
                : 'No traps or threats found',
          }),
        }
      );
      const next: StoredSecurityState = { tabId: tabIdToScan, report: freshReport };
      setState(next);
      await chrome.storage.local.set({ [SECURITY_REPORT_STORAGE_KEY]: next });
    } catch {
      setStatusNote('Could not scan that tab (try refreshing the webpage).');
    } finally {
      setScanning(false);
    }
  }, [state?.tabId]);

  const handleSpotlight = async (threat: SecurityThreat) => {
    if (!threat.selector || state?.tabId == null) return;
    try {
      const tab = await chrome.tabs.get(state.tabId);
      if (tab.windowId !== undefined) {
        await chrome.windows?.update(tab.windowId, { focused: true });
      }
      await chrome.tabs.update(state.tabId, { active: true });
      await sendToTab(state.tabId, {
        type: 'HIGHLIGHT_ELEMENT',
        payload: {
          selector: threat.selector,
          message: threat.title,
          variant: 'warning',
        },
      });
    } catch {
      setStatusNote('Original tab is no longer open.');
    }
  };

  const report = state?.report ?? null;
  const risk = report?.riskLevel ?? 'safe';
  const threats = report?.threats ?? [];

  return (
    <div className="min-h-screen bg-[#F8F9FC] text-[#1E1B4B] flex flex-col">
      {/* Header */}
      <header
        className={`border-b px-4 py-3 flex items-center justify-between gap-2 shrink-0 ${
          risk === 'danger'
            ? 'bg-[#FEF2F2] border-[#FECACA]'
            : risk === 'caution'
              ? 'bg-[#FFFBEB] border-[#FDE68A]'
              : 'bg-white border-[#E2E8F0]'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`flex h-8 w-8 items-center justify-center rounded-xl border shrink-0 ${
              risk === 'danger'
                ? 'bg-white border-[#FECACA] text-[#DC2626]'
                : risk === 'caution'
                  ? 'bg-white border-[#FDE68A] text-[#D97706]'
                  : 'bg-[#ECFDF5] border-[#A7F3D0] text-[#059669]'
            }`}
          >
            {risk === 'danger' ? (
              <AlertOctagon className="h-4 w-4" />
            ) : risk === 'caution' ? (
              <AlertTriangle className="h-4 w-4" />
            ) : (
              <ShieldCheck className="h-4 w-4" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <PandaEmblem size={14} />
              <h1 className="text-xs font-extrabold text-[#1E1B4B] truncate">
                {risk === 'danger'
                  ? 'Surfie Guard — Threat Flagged'
                  : risk === 'caution'
                    ? 'Surfie Guard — Caution Notice'
                    : 'Surfie Guard — Page Safe'}
              </h1>
            </div>
            <p className="text-[10.5px] text-[#64748B] truncate">
              {report?.hostname || 'No active webpage scanned yet'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleRescan()}
          disabled={scanning}
          title="Re-scan webpage"
          className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[10px] font-bold text-[#331E6D] hover:bg-[#F3F0FF] cursor-pointer disabled:opacity-50 shrink-0"
        >
          <RefreshCw className={`h-3 w-3 ${scanning ? 'animate-spin' : ''}`} />
          Re-scan
        </button>
      </header>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto p-4 space-y-3.5">
        {statusNote && (
          <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] font-medium text-[#92400E]">
            {statusNote}
          </div>
        )}

        {/* 3 Summary Counters */}
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-2.5 text-center">
            <div className="text-base font-extrabold text-[#DC2626]">
              {report?.counts.phishing ?? 0}
            </div>
            <div className="text-[10px] font-semibold text-[#991B1B]">Phishing</div>
          </div>
          <div className="rounded-xl border border-[#DDD6FE] bg-[#F5F3FF] p-2.5 text-center">
            <div className="text-base font-extrabold text-[#331E6D]">
              {report?.counts.promptInjection ?? 0}
            </div>
            <div className="text-[10px] font-semibold text-[#331E6D]">Injections</div>
          </div>
          <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-2.5 text-center">
            <div className="text-base font-extrabold text-[#D97706]">
              {report?.counts.darkPattern ?? 0}
            </div>
            <div className="text-[10px] font-semibold text-[#92400E]">Dark Patterns</div>
          </div>
        </div>

        {/* Autofill Lock Banner */}
        {report?.autofillBlocked ? (
          <div className="rounded-xl border border-[#DC2626] bg-[#FEF2F2] p-3 flex items-start gap-2">
            <Lock className="h-4 w-4 text-[#DC2626] shrink-0 mt-0.5" />
            <div className="text-[11px] leading-relaxed text-[#7F1D1D]">
              <div className="font-extrabold text-[#991B1B]">
                Autofill Hard-Locked on This Page
              </div>
              <p className="mt-0.5">
                {report.autofillBlockReason || 'High-risk phishing indicators detected.'} Surfie
                blocked Vault autofill to protect your details.
              </p>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] p-3 flex items-start gap-2">
            <Sparkles className="h-4 w-4 text-[#059669] shrink-0 mt-0.5" />
            <div className="text-[11px] leading-relaxed text-[#065F46]">
              <div className="font-bold">Zero-Token Local Protection Active</div>
              <p className="mt-0.5">
                Phishing, ClickFix clipboard hijacking, hidden honeypots, prompt injections, and
                dark patterns are checked locally with 0 bytes of PII sent to the cloud.
              </p>
            </div>
          </div>
        )}

        {/* Flagged Findings (prioritize categories that actually have findings first) */}
        {(['phishing', 'prompt_injection', 'dark_pattern'] as SecurityThreat['category'][])
          .sort((a, b) => {
            const ca = threats.filter((t) => t.category === a).length;
            const cb = threats.filter((t) => t.category === b).length;
            return cb - ca;
          })
          .map((cat) => {
            const meta = CATEGORY_META[cat];
            const items = threats.filter((t) => t.category === cat);
            return (
              <section
                key={cat}
                className="rounded-2xl border border-[#E2E8F0] bg-white p-3.5 shadow-xs space-y-2"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#1E1B4B]">
                    {meta.icon}
                    <span>{meta.label}</span>
                  </div>
                  <span className="text-[10px] font-bold text-[#64748B]">
                    {items.length} {items.length === 1 ? 'finding' : 'findings'}
                  </span>
                </div>

                {items.length === 0 ? (
                  <p className="text-[11px] text-[#64748B]">{meta.emptyText}</p>
                ) : (
                  <div className="space-y-2">
                    {items.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] p-2.5 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-[11.5px] font-bold text-[#1E1B4B] leading-snug">
                            {item.title}
                          </div>
                          <span
                            className={`rounded-full border px-1.5 py-0.5 text-[9px] font-bold uppercase shrink-0 ${severityBadgeClass(
                              item.severity
                            )}`}
                          >
                            {item.severity === 'crimson'
                              ? 'High'
                              : item.severity === 'amber'
                                ? 'Medium'
                                : 'Notice'}
                          </span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-[#475569]">{item.detail}</p>
                        {item.snippet && (
                          <div className="rounded-lg bg-white border border-[#E2E8F0] px-2 py-1 font-mono text-[10px] text-[#64748B] break-words">
                            &ldquo;{item.snippet}&rdquo;
                          </div>
                        )}
                        {item.recommendation && (
                          <p className="text-[10.5px] font-semibold text-[#331E6D]">
                            Tip: {item.recommendation}
                          </p>
                        )}
                        {item.selector && state?.tabId != null && (
                          <button
                            type="button"
                            onClick={() => void handleSpotlight(item)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1 text-[10px] font-bold text-[#331E6D] hover:bg-[#F3F0FF] cursor-pointer"
                          >
                            <Crosshair className="h-3 w-3" />
                            Spotlight on page
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
      </main>

      {/* Footer */}
      <footer className="bg-white border-t border-[#E2E8F0] px-4 py-2.5 flex items-center justify-between gap-2 shrink-0">
        <span className="text-[10px] font-medium text-[#64748B]">
          Zero-Token Local Shield
        </span>
        <button
          type="button"
          onClick={() => window.close()}
          className="rounded-lg border border-[#E2E8F0] bg-[#F8F9FC] px-3 py-1 text-[11px] font-bold text-[#1E1B4B] hover:bg-[#E2E8F0]/60 cursor-pointer"
        >
          Dismiss
        </button>
      </footer>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SafetyPopupPage />
  </StrictMode>
);
