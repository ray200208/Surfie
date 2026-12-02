import { useEffect, useRef } from 'react';
import { AlertTriangle, CheckCircle2, ShieldCheck } from 'lucide-react';
import { canSubmit } from './plan';
import type { ReviewItem } from './types';
import SourceBadge from './SourceBadge';

export interface ReviewCardProps {
  items: ReviewItem[];
  onEdit: (fieldId: string) => void;
  onBack: () => void;
  onConfirm: () => void;
}

export default function ReviewCard({ items, onEdit, onBack, onConfirm }: ReviewCardProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const submitAllowed = canSubmit(items);
  const missingCount = items.filter((item) => item.missing && !item.sensitive).length;

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <section className="space-y-3.5 rounded-2xl border border-[#E2E8F0] bg-white p-4 text-[#0F172A] surfie-card">
      <div
        role="status"
        className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold ${
          submitAllowed
            ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669]'
            : 'border-[#FDE68A] bg-[#FEF3C7] text-[#D97706]'
        }`}
      >
        {submitAllowed ? (
          <CheckCircle2 className="h-4 w-4 shrink-0" />
        ) : (
          <AlertTriangle className="h-4 w-4 shrink-0" />
        )}
        <span>
          {submitAllowed
            ? 'Everything required is filled and ready.'
            : `${missingCount} required ${missingCount === 1 ? 'field still needs' : 'fields still need'} an answer.`}
        </span>
      </div>

      <h3 ref={headingRef} tabIndex={-1} className="font-display text-[15px] font-extrabold text-[#0F172A] focus:outline-none">
        Review your answers
      </h3>

      <ul className="space-y-2">
        {items.map((item) => (
          <li
            key={item.fieldId}
            className={`rounded-xl border p-3 transition-colors ${
              item.missing && !item.sensitive
                ? 'border-[#FDE68A] bg-[#FEF3C7]/70'
                : 'border-[#E2E8F0] bg-[#F4F7FB]'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className={`text-xs font-bold ${item.missing && !item.sensitive ? 'text-[#D97706]' : 'text-[#0F172A]'}`}>
                  {item.label}
                </p>
                <p className="mt-1 break-words text-xs text-[#475569]">
                  {item.displayValue || <span className="italic text-[#94A3B8]">Skipped</span>}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                {item.source && <SourceBadge source={item.source} />}
                {item.missing && !item.sensitive && (
                  <span className="rounded-full border border-[#FDE68A] bg-white px-2 py-0.5 text-[10px] font-bold text-[#D97706]">
                    Required
                  </span>
                )}
                {!item.sensitive && (
                  <button
                    type="button"
                    onClick={() => onEdit(item.fieldId)}
                    className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[10px] font-bold text-[#2563EB] transition hover:border-[#0EA5E9]/50 hover:bg-[#EFF6FF] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40"
                  >
                    {item.missing ? 'Add' : 'Edit'}
                  </button>
                )}
              </div>
            </div>

            {(item.source === 'inferred' || item.source === 'voice') && (
              <p className="mt-1.5 text-[10px] font-medium text-[#64748B]">
                Please double-check this entry.
              </p>
            )}
          </li>
        ))}
      </ul>

      <p className="flex items-center gap-1.5 text-[11px] font-medium text-[#475569]">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#059669]" />
        Surfie fills the form for you and never clicks Submit.
      </p>

      <div className="flex items-center justify-between gap-2 border-t border-[#E2E8F0] pt-3">
        <button
          type="button"
          onClick={onBack}
          className="rounded-xl border border-[#E2E8F0] bg-white px-3.5 py-2 text-xs font-semibold text-[#475569] transition hover:bg-[#F4F7FB] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40"
        >
          Back
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={!submitAllowed}
          className="pp-cta-gradient rounded-xl px-4 py-2 text-xs font-bold text-white transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/50 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Fill form on page
        </button>
      </div>
    </section>
  );
}
