import React, { useEffect, useState } from 'react';
import { Sparkles, Eraser, CheckCircle2, AlertTriangle, Globe } from 'lucide-react';
import { sendToActiveTab } from '../../shared/messages';
import { safeHostFromUrl, track } from '../../shared/telemetry';
import type { ExecutionLayer, LanguageCode, PageContext } from '../../shared/types';
import { LANGUAGE_META } from '../../shared/voiceClient';
import { ReadAloudButton } from '../../sidepanel/ReadAloudButton';
import { VoiceInputButton } from '../../sidepanel/VoiceInputButton';

interface DiscoveryPanelProps {
  language: LanguageCode;
  incomingQuery?: string | null;
  onConsumeIncomingQuery?: () => void;
  onLayerChange: (layer: ExecutionLayer) => void;
}

export const DiscoveryPanel: React.FC<DiscoveryPanelProps> = ({
  language,
  incomingQuery,
  onConsumeIncomingQuery,
  onLayerChange,
}) => {
  const [pageContext, setPageContext] = useState<PageContext | null>(null);
  const [targetNote, setTargetNote] = useState('');
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!incomingQuery?.trim()) return;
    setTargetNote(incomingQuery.trim());
    onConsumeIncomingQuery?.();
  }, [incomingQuery, onConsumeIncomingQuery]);

  const handlePingAndSpotlight = async () => {
    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);
    onLayerChange('LAYER_A_STRUCTURED');

    try {
      await track(
        'Lens Toggle',
        async () => {
          const ctx = await sendToActiveTab({ type: 'PING_PAGE' });
          setPageContext(ctx);

          const defaultLabel =
            language === 'TA'
              ? 'Surfie வழிகாட்டி: இங்கே கவனிக்கவும்!'
              : language === 'HI'
                ? 'Surfie गाइड: यहाँ क्लिक करें!'
                : language === 'TE'
                  ? 'Surfie గైడ్: ఇక్కడ గమనించండి!'
                  : 'Surfie Spotlight: Key action on this page';

          const spotlightLabel = targetNote.trim()
            ? `${defaultLabel} — ${targetNote.trim().slice(0, 48)}`
            : defaultLabel;

          const hl = await sendToActiveTab({
            type: 'HIGHLIGHT_ELEMENT',
            payload: {
              selector: 'h1, button, a[href]',
              message: spotlightLabel,
              variant: 'spotlight',
            },
          });

          if (!hl.ok) {
            throw new Error(hl.error ?? 'Could not find a visible heading or button to spotlight.');
          }
          setStatusMessage(`Highlighted "${hl.matchedSelector}" on ${ctx.title || 'this page'}.`);
          return { ctx, matchedSelector: hl.matchedSelector };
        },
        {
          meta: { engine: 'Local DOM' },
          onSuccessMeta: ({ ctx, matchedSelector }) => ({
            domain: safeHostFromUrl(ctx.url),
            detail: matchedSelector ? `Spotlighted ${matchedSelector}` : 'Spotlight active',
          }),
        }
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to reach active tab.');
    } finally {
      setLoading(false);
    }
  };

  const handleClearOverlay = async () => {
    setErrorMessage(null);
    try {
      await sendToActiveTab({ type: 'CLEAR_HIGHLIGHTS' });
      setStatusMessage('Cleared page spotlight.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to clear overlay.');
    }
  };

  const langMeta = LANGUAGE_META[language] ?? LANGUAGE_META.EN;

  return (
    <div className="space-y-3.5">
      <div className="rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-sm font-bold text-[#1E1B4B]">Smart Navigate</h2>
              <span className="rounded-full bg-[#FFFBEB] border border-[#FDE68A] px-2 py-0.5 text-[9px] font-bold text-[#B45309]">
                In Progress
              </span>
            </div>
            <p className="text-[11px] text-[#64748B] mt-1 leading-relaxed">
              Full smart navigation is being built. Highlight key actions and inspect the active page below.
            </p>
          </div>
          <ReadAloudButton
            text={
              statusMessage
                ? `${statusMessage} ${pageContext ? `Page: ${pageContext.title}.` : ''}`
                : 'Smart Navigate highlights the main action on this webpage and reads page details aloud.'
            }
            language={language}
            compact
          />
        </div>

        {/* Multilingual Voice / Text Target Note */}
        <div className="space-y-1">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={targetNote}
              onChange={(e) => setTargetNote(e.target.value)}
              placeholder={langMeta.placeholder}
              className="flex-1 rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] px-3 py-1.5 text-xs text-[#1E1B4B] placeholder:text-[#94A3B8] focus:border-[#331E6D] focus:bg-white focus:outline-none"
            />
            <VoiceInputButton
              language={language}
              compact
              onTranscript={(text) => setTargetNote(text)}
              onStatusChange={setVoiceStatus}
            />
          </div>
          {voiceStatus && (
            <p className="text-[10px] font-medium text-[#331E6D] px-1 truncate">{voiceStatus}</p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handlePingAndSpotlight()}
            disabled={loading}
            className="pp-cta-gradient flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold text-white shadow-sm cursor-pointer disabled:opacity-65"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {loading ? 'Scanning Tab…' : 'Spotlight Active Page'}
          </button>

          <button
            type="button"
            onClick={() => void handleClearOverlay()}
            className="inline-flex items-center gap-1 rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] px-3 py-2 text-xs font-semibold text-[#475569] hover:bg-[#F1F5F9] cursor-pointer"
          >
            <Eraser className="h-3.5 w-3.5" />
            Clear
          </button>
        </div>

        {statusMessage && (
          <div className="flex items-center gap-2 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2 text-[11px] font-semibold text-[#059669]">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{statusMessage}</span>
          </div>
        )}

        {errorMessage && (
          <div className="flex items-center gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] font-semibold text-[#D97706]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}
      </div>

      {pageContext && (
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#1E1B4B]">
              <Globe className="h-3.5 w-3.5 text-[#331E6D]" />
              Active Page
            </span>
            <span className="rounded-full bg-[#F3F0FF] px-2 py-0.5 text-[10px] font-bold text-[#331E6D] uppercase">
              {pageContext.detectedDomainType}
            </span>
          </div>
          <div className="text-xs font-semibold text-[#1E1B4B] truncate">{pageContext.title}</div>
          <div className="font-mono text-[10px] text-[#64748B] truncate">{pageContext.url}</div>
          <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
            <div className="rounded-lg bg-[#F8F9FC] border border-[#E2E8F0] px-2.5 py-1.5">
              Inputs: <strong className="text-[#1E1B4B]">{pageContext.inputCount}</strong>
            </div>
            <div className="rounded-lg bg-[#F8F9FC] border border-[#E2E8F0] px-2.5 py-1.5">
              Form:{' '}
              <strong className="text-[#059669]">{pageContext.hasForm ? 'Yes' : 'No'}</strong>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
