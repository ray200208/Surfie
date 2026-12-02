import React from 'react';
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
  X,
} from 'lucide-react';
import { sendToActiveTab } from '../shared/messages';
import type { PageSecurityReport, SecurityThreat } from '../shared/securityTypes';

interface SurfGuardDrawerProps {
  open: boolean;
  report: PageSecurityReport | null;
  scanning: boolean;
  onClose: () => void;
  onRescan: () => void;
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
    icon: <EyeOff className="h-3.5 w-3.5 text-[#7C3AED]" />,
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

export const SurfGuardDrawer: React.FC<SurfGuardDrawerProps> = ({
  open,
  report,
  scanning,
  onClose,
  onRescan,
}) => {
  if (!open) return null;

  const handleSpotlight = (threat: SecurityThreat) => {
    if (!threat.selector) return;
    void sendToActiveTab({
      type: 'HIGHLIGHT_ELEMENT',
      payload: {
        selector: threat.selector,
        message: threat.title,
        variant: 'warning',
      },
    }).catch(() => {
      /* ignore restricted pages */
    });
  };

  const risk = report?.riskLevel ?? 'safe';
  const threats = report?.threats ?? [];

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#1E1B4B]/40 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-[380px] flex-col bg-white shadow-2xl border-l border-[#E2E8F0]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8F9FC] px-4 py-3">
          <div className="flex items-center gap-2">
            <div
              className={`flex h-8 w-8 items-center justify-center rounded-xl border ${
                risk === 'danger'
                  ? 'bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]'
                  : risk === 'caution'
                    ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#D97706]'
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
              <h2 className="text-xs font-extrabold text-[#1E1B4B]">Surfie Guard • Zero-Token Shield</h2>
              <p className="text-[10px] text-[#64748B] truncate">
                {report?.hostname || 'Active browser tab'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onRescan}
              disabled={scanning}
              title="Re-scan current page"
              className="rounded-lg p-1.5 text-[#475569] hover:bg-[#E2E8F0]/60 hover:text-[#1E1B4B] cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Surfie Guard"
              className="rounded-lg p-1.5 text-[#475569] hover:bg-[#E2E8F0]/60 hover:text-[#1E1B4B] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
          {/* Summary Metrics */}
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-2.5 text-center">
              <div className="text-sm font-extrabold text-[#DC2626]">
                {report?.counts.phishing ?? 0}
              </div>
              <div className="text-[10px] font-semibold text-[#991B1B]">Phishing</div>
            </div>
            <div className="rounded-xl border border-[#DDD6FE] bg-[#F5F3FF] p-2.5 text-center">
              <div className="text-sm font-extrabold text-[#6D28D9]">
                {report?.counts.promptInjection ?? 0}
              </div>
              <div className="text-[10px] font-semibold text-[#5B21B6]">Injections</div>
            </div>
            <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-2.5 text-center">
              <div className="text-sm font-extrabold text-[#D97706]">
                {report?.counts.darkPattern ?? 0}
              </div>
              <div className="text-[10px] font-semibold text-[#92400E]">Dark Patterns</div>
            </div>
          </div>

          {/* Autofill Lock Status */}
          {report?.autofillBlocked ? (
            <div className="rounded-xl border border-[#DC2626] bg-[#FEF2F2] p-3 flex items-start gap-2">
              <Lock className="h-4 w-4 text-[#DC2626] shrink-0 mt-0.5" />
              <div className="text-[11px] leading-relaxed text-[#7F1D1D]">
                <div className="font-extrabold text-[#991B1B]">Autofill Hard-Locked on This Page</div>
                <p className="mt-0.5">
                  {report.autofillBlockReason || 'High-risk phishing indicators detected.'} Surfie will
                  not inject your Vault details here.
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] p-3 flex items-start gap-2">
              <Sparkles className="h-4 w-4 text-[#059669] shrink-0 mt-0.5" />
              <div className="text-[11px] leading-relaxed text-[#065F46]">
                <div className="font-bold">Zero-Token Real-Time Protection Active</div>
                <p className="mt-0.5">
                  URL spoofing, ClickFix clipboard hijacking, hidden honeypots, Unicode smuggling, and
                  dark patterns are scanned locally with 0 bytes of PII sent to the cloud.
                </p>
              </div>
            </div>
          )}

          {/* Category Sections */}
          {(['phishing', 'prompt_injection', 'dark_pattern'] as const).map((cat) => {
            const meta = CATEGORY_META[cat];
            const items = threats.filter((t) => t.category === cat);
            return (
              <section
                key={cat}
                className="rounded-xl border border-[#E2E8F0] bg-white p-3 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-[11px] font-extrabold text-[#1E1B4B]">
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
                        className="rounded-lg border border-[#E2E8F0] bg-[#F8F9FC] p-2.5 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-[11px] font-bold text-[#1E1B4B] leading-snug">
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
                        <p className="text-[10.5px] leading-relaxed text-[#475569]">{item.detail}</p>
                        {item.snippet && (
                          <div className="rounded bg-white border border-[#E2E8F0] px-2 py-1 font-mono text-[10px] text-[#64748B] break-words">
                            &ldquo;{item.snippet}&rdquo;
                          </div>
                        )}
                        {item.recommendation && (
                          <p className="text-[10px] font-semibold text-[#331E6D]">
                            Tip: {item.recommendation}
                          </p>
                        )}
                        {item.selector && (
                          <button
                            type="button"
                            onClick={() => handleSpotlight(item)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2 py-1 text-[10px] font-bold text-[#331E6D] hover:bg-[#F3F0FF] cursor-pointer"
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
        </div>
      </div>
    </div>
  );
};
