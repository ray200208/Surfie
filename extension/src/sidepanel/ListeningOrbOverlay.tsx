import React, { useId } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Square } from 'lucide-react';
import type { LanguageCode } from '../shared/types';
import { LANGUAGE_META } from '../shared/voiceClient';

interface OceanWaveOrbProps {
  size?: number;
  mode?: 'listening' | 'processing' | 'recording';
}

export const OceanWaveOrb: React.FC<OceanWaveOrbProps> = ({
  size = 136,
  mode = 'listening',
}) => {
  const uid = useId().replace(/:/g, '');
  const isProcessing = mode === 'processing';
  const isRecording = mode === 'recording';

  return (
    <div
      className="relative flex items-center justify-center select-none shrink-0"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {/* Ambient cyan-cobalt glow halo */}
      <div
        className="absolute rounded-full pointer-events-none"
        style={{
          inset: -Math.round(size * 0.14),
          background: isRecording
            ? 'radial-gradient(circle, rgba(56,189,248,0.42) 0%, rgba(37,99,235,0.18) 52%, transparent 74%)'
            : 'radial-gradient(circle, rgba(34,211,238,0.48) 0%, rgba(14,165,233,0.22) 52%, transparent 74%)',
          filter: 'blur(10px)',
          animation: `surfieOrbPulse ${isProcessing ? '1.3s' : '2.4s'} ease-in-out infinite`,
        }}
      />

      {/* Luminous Liquid Wave Sphere */}
      <svg
        width={size}
        height={size}
        viewBox="0 0 160 160"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="relative z-10 rounded-full"
        style={{
          animation: `surfieOrbFloat ${isProcessing ? '1.6s' : '3s'} ease-in-out infinite`,
          boxShadow:
            '0 14px 36px rgba(2, 132, 199, 0.34), inset 0 0 18px rgba(125, 211, 252, 0.35)',
        }}
      >
        <defs>
          <clipPath id={`orbClip-${uid}`}>
            <circle cx="80" cy="80" r="76" />
          </clipPath>

          <radialGradient id={`orbBase-${uid}`} cx="38%" cy="28%" r="78%">
            <stop offset="0%" stopColor="#1D4ED8" />
            <stop offset="48%" stopColor="#1E3A8A" />
            <stop offset="88%" stopColor="#0F172A" />
            <stop offset="100%" stopColor="#0284C7" />
          </radialGradient>

          <linearGradient id={`waveCyan-${uid}`} x1="0" y1="60" x2="160" y2="100" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.9" />
            <stop offset="50%" stopColor="#22D3EE" stopOpacity="0.95" />
            <stop offset="100%" stopColor="#60A5FA" stopOpacity="0.85" />
          </linearGradient>

          <linearGradient id={`waveSky-${uid}`} x1="0" y1="75" x2="160" y2="85" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#0EA5E9" stopOpacity="0.7" />
            <stop offset="55%" stopColor="#67E8F9" stopOpacity="0.88" />
            <stop offset="100%" stopColor="#2563EB" stopOpacity="0.65" />
          </linearGradient>

          <linearGradient id={`waveGold-${uid}`} x1="20" y1="70" x2="150" y2="82" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.2" />
            <stop offset="58%" stopColor="#FBBF24" stopOpacity="0.82" />
            <stop offset="82%" stopColor="#FDE68A" stopOpacity="0.88" />
            <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.25" />
          </linearGradient>

          <radialGradient id={`orbRim-${uid}`} cx="50%" cy="18%" r="72%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.52" />
            <stop offset="38%" stopColor="#BAE6FD" stopOpacity="0.16" />
            <stop offset="82%" stopColor="#0EA5E9" stopOpacity="0" />
            <stop offset="100%" stopColor="#7DD3FC" stopOpacity="0.6" />
          </radialGradient>
        </defs>

        <g clipPath={`url(#orbClip-${uid})`}>
          {/* Deep sphere core */}
          <circle cx="80" cy="80" r="76" fill={`url(#orbBase-${uid})`} />

          {/* Lower ocean glow */}
          <ellipse cx="82" cy="126" rx="68" ry="38" fill="#0284C7" fillOpacity="0.45" />

          {/* Wave Layer 1: Deep translucent sky wave */}
          <g
            style={{
              transformOrigin: '80px 80px',
              animation: `surfieWaveDriftA ${isProcessing ? '1.7s' : '3.2s'} ease-in-out infinite`,
            }}
          >
            <path
              d="M-30 88 C 5 48, 45 112, 82 76 C 118 42, 152 104, 195 70 L 195 170 L -30 170 Z"
              fill={`url(#waveSky-${uid})`}
              fillOpacity="0.52"
            />
          </g>

          {/* Wave Layer 2: Luminous warm golden-amber shimmer crest */}
          <g
            style={{
              transformOrigin: '80px 80px',
              animation: `surfieWaveDriftB ${isProcessing ? '2.0s' : '3.8s'} ease-in-out infinite`,
            }}
          >
            <path
              d="M-25 82 C 15 110, 52 54, 92 78 C 122 96, 142 46, 190 74"
              stroke={`url(#waveGold-${uid})`}
              strokeWidth="9"
              strokeLinecap="round"
              fill="none"
            />
          </g>

          {/* Wave Layer 3: Bright glowing cyan ribbon */}
          <g
            style={{
              transformOrigin: '80px 80px',
              animation: `surfieWaveDriftC ${isProcessing ? '1.4s' : '2.7s'} ease-in-out infinite`,
            }}
          >
            <path
              d="M-25 78 C 12 42, 48 112, 86 78 C 122 46, 152 104, 190 72"
              stroke={`url(#waveCyan-${uid})`}
              strokeWidth="12"
              strokeLinecap="round"
              fill="none"
            />
            <path
              d="M-25 78 C 12 42, 48 112, 86 78 C 122 46, 152 104, 190 72"
              stroke="#E0F2FE"
              strokeWidth="3.2"
              strokeOpacity="0.85"
              strokeLinecap="round"
              fill="none"
            />
          </g>

          {/* Upper specular glass sheen */}
          <ellipse cx="64" cy="30" rx="42" ry="18" fill="#FFFFFF" fillOpacity="0.24" />
          <circle cx="80" cy="80" r="76" fill={`url(#orbRim-${uid})`} />
        </g>

        {/* Glass edge highlight */}
        <circle
          cx="80"
          cy="80"
          r="75"
          stroke="#BAE6FD"
          strokeOpacity="0.65"
          strokeWidth="2"
        />
      </svg>
    </div>
  );
};

interface ListeningOrbOverlayProps {
  open: boolean;
  state: 'recording' | 'transcribing';
  language: LanguageCode;
  liveText?: string;
  onStop: () => void;
}

export const ListeningOrbOverlay: React.FC<ListeningOrbOverlayProps> = ({
  open,
  state,
  language,
  liveText,
  onStop,
}) => {
  if (!open || typeof document === 'undefined') return null;

  const isTranscribing = state === 'transcribing';
  const cleanedLive = (liveText ?? '').trim();
  const displayCopy = cleanedLive
    ? cleanedLive
    : isTranscribing
      ? 'Understanding your voice…'
      : 'Listening to your voice…';

  return createPortal(
    <>
      {/* Soft Ocean Veil */}
      <div
        className="fixed inset-0 z-40 bg-[#E0F2FE]/30 backdrop-blur-[2px]"
        aria-hidden="true"
      />

      {/* Luminous Orb Recording Modal Card */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isTranscribing ? 'Processing voice input' : 'Listening for voice input'}
        className="surfie-pop-in fixed inset-x-3 top-14 z-50 rounded-[24px] border border-[#BAE6FD]/90 bg-gradient-to-b from-[#F0F9FF]/95 via-[#E0F2FE]/92 to-white/95 backdrop-blur-xl shadow-[0_20px_50px_rgba(14,165,233,0.22)] p-5 flex flex-col items-center gap-4"
      >
        <OceanWaveOrb size={136} mode={isTranscribing ? 'processing' : 'listening'} />

        <p
          aria-live="polite"
          className="font-display text-center text-[18px] font-bold leading-snug text-[#0F172A] max-w-full break-words line-clamp-3 px-1"
        >
          {displayCopy}
        </p>

        <div className="w-full flex items-center justify-between gap-3 pt-1">
          <div className="inline-flex items-center gap-2 rounded-full border border-[#BAE6FD]/80 bg-white/90 px-3 py-1.5 text-xs font-bold text-[#0F172A] shadow-xs">
            {isTranscribing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0284C7]" />
            ) : (
              <span
                className="h-2.5 w-2.5 rounded-full bg-[#E11D48] inline-block"
                style={{ animation: 'surfieDotPulse 1.3s ease-in-out infinite' }}
              />
            )}
            <span>
              {isTranscribing ? 'Processing' : 'Listening'} • {LANGUAGE_META[language]?.code ?? language}
            </span>
          </div>

          <button
            type="button"
            disabled={isTranscribing}
            onClick={(e) => {
              e.stopPropagation();
              onStop();
            }}
            title="Stop recording"
            aria-label="Stop recording"
            className="inline-flex h-10 w-10 items-center justify-center rounded-full border-2 border-[#E11D48]/60 bg-white/95 text-[#E11D48] shadow-xs transition hover:bg-[#FFF1F2] hover:border-[#E11D48] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
          </button>
        </div>
      </div>
    </>,
    document.body
  );
};
