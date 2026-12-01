import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Globe, ShieldCheck } from 'lucide-react';
import type { PandaMessage } from '../shared/messages';
import { getPendingParkingCapture } from '../shared/storage';
import type { ExecutionLayer, LanguageCode, PandaMode } from '../shared/types';
import { LANGUAGE_META, LANGUAGE_ORDER } from '../shared/voiceClient';
import { PandaEmblem } from './PandaEmblem';
import { FeatureErrorBoundary } from './FeatureErrorBoundary';
import { HomePanel } from './HomePanel';
import { DiscoveryPanel } from '../features/discovery/DiscoveryPanel';
import { ComparePanel } from '../features/compare/ComparePanel';
import { FormsPanel } from '../features/forms/FormsPanel';
import { ReplayPanel } from '../features/replay/ReplayPanel';
import { ParkingPanel } from '../features/parking/ParkingPanel';
import { getRecBuffer } from '../features/replay/replayEngine';

const MODE_TITLES: Record<PandaMode, string> = {
  home: 'Surfie',
  discovery: 'Smart Navigate',
  replay: 'Automate / Replay',
  compare: 'Compare Tabs',
  forms: 'Fill a Form',
  parking_lot: 'Idea Parking Lot',
};

const LAYER_LABELS: Record<ExecutionLayer, string> = {
  LAYER_A_STRUCTURED: 'Structured',
  LAYER_B_CACHED: 'Cached',
  LAYER_C_DOM: 'DOM',
  LAYER_D_VISION: 'Vision',
};

function hostnameFromUrl(url: string): string {
  try {
    return new URL(url).hostname || 'New Tab';
  } catch {
    return 'Active Tab';
  }
}

export function App() {
  const [activeMode, setActiveMode] = useState<PandaMode>('home');
  const [executionLayer, setExecutionLayer] = useState<ExecutionLayer>('LAYER_A_STRUCTURED');
  const [language, setLanguage] = useState<LanguageCode>('EN');
  const [activeUrl, setActiveUrl] = useState<string>('');
  const [activeTitle, setActiveTitle] = useState<string>('');
  const [isCompareBusy, setIsCompareBusy] = useState(false);
  const [incomingComparePrompt, setIncomingComparePrompt] = useState<string | null>(null);
  const [incomingIdea, setIncomingIdea] = useState<string | null>(null);
  const [incomingNavQuery, setIncomingNavQuery] = useState<string | null>(null);

  const isReplayingRef = useRef(false);
  const activeModeRef = useRef<PandaMode>(activeMode);
  activeModeRef.current = activeMode;

  // Sync active tab metadata, open Parking Lot on right-click capture, or resume Replay
  useEffect(() => {
    void getPendingParkingCapture().then((pending) => {
      if (pending) setActiveMode('parking_lot');
    });

    if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;

    chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
      const tab = tabs[0];
      const rec = await getRecBuffer().catch(() => null);
      if (tab?.url) {
        setActiveUrl(tab.url);
        setActiveTitle(tab.title ?? '');
      }
      if (rec?.active) {
        setActiveMode('replay');
      }
    });

    const handleRuntimeMessage = (message: PandaMessage) => {
      if (message?.type === 'ACTIVE_TAB_UPDATED') {
        setActiveUrl(message.payload.url);
        setActiveTitle(message.payload.title);
      } else if (message?.type === 'PARKING_CAPTURE_READY') {
        setActiveMode('parking_lot');
      }
    };

    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
    return () => chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
  }, []);

  useEffect(() => {
    if (activeMode === 'discovery' || activeMode === 'compare' || activeMode === 'home') {
      setExecutionLayer('LAYER_A_STRUCTURED');
    } else if (activeMode === 'forms') {
      setExecutionLayer('LAYER_C_DOM');
    } else {
      setExecutionLayer('LAYER_B_CACHED');
    }
  }, [activeMode]);

  const handleSelectMode = useCallback((mode: PandaMode, initialText?: string) => {
    if (initialText) {
      if (mode === 'compare') setIncomingComparePrompt(initialText);
      else if (mode === 'parking_lot') setIncomingIdea(initialText);
      else if (mode === 'discovery') setIncomingNavQuery(initialText);
    }
    setActiveMode(mode);
  }, []);

  const clearIncomingComparePrompt = useCallback(() => setIncomingComparePrompt(null), []);
  const clearIncomingIdea = useCallback(() => setIncomingIdea(null), []);
  const clearIncomingNavQuery = useCallback(() => setIncomingNavQuery(null), []);

  return (
    <div className="flex h-screen w-full flex-col bg-[#F8F9FC] text-[#1E1B4B] overflow-hidden">
      {/* Clean Minimal Header */}
      <header className="bg-white border-b border-[#E2E8F0] px-4 py-2.5 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {activeMode === 'home' ? (
            <>
              <PandaEmblem size={24} />
              <span className="text-sm font-extrabold tracking-tight text-[#1E1B4B]">Surfie</span>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setActiveMode('home')}
                className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8F9FC] px-2 py-1 text-[11px] font-bold text-[#331E6D] hover:bg-[#F3F0FF] cursor-pointer shrink-0"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Home
              </button>
              <span className="text-xs font-extrabold text-[#1E1B4B] truncate">
                {MODE_TITLES[activeMode]}
              </span>
            </>
          )}
        </div>

        {/* 4-Language Toggle: EN / HI / TA / TE */}
        <div
          className="inline-flex items-center rounded-lg bg-[#F1F5F9] p-0.5 text-[10px] font-bold shrink-0"
          role="group"
          aria-label="Voice and UI language"
        >
          {LANGUAGE_ORDER.map((code) => {
            const meta = LANGUAGE_META[code];
            const active = language === code;
            return (
              <button
                key={code}
                type="button"
                title={meta.name}
                onClick={() => setLanguage(code)}
                className={`rounded-md px-2 py-1 transition-all cursor-pointer ${
                  active
                    ? 'bg-white text-[#331E6D] shadow-xs'
                    : 'text-[#64748B] hover:text-[#1E1B4B]'
                }`}
              >
                {meta.shortLabel}
              </button>
            );
          })}
        </div>
      </header>

      {/* Main Content (Panels stay mounted inside FeatureErrorBoundary so background Compare/Replay tasks continue safely) */}
      <main className="flex-1 overflow-y-auto p-4">
        <div className={activeMode === 'home' ? 'block' : 'hidden'}>
          <FeatureErrorBoundary featureName="Home Launcher">
            <HomePanel
              language={language}
              isCompareBusy={isCompareBusy}
              onSelectMode={handleSelectMode}
            />
          </FeatureErrorBoundary>
        </div>

        <div className={activeMode === 'discovery' ? 'block' : 'hidden'}>
          <FeatureErrorBoundary featureName="Smart Navigate" onGoHome={() => setActiveMode('home')}>
            <DiscoveryPanel
              language={language}
              incomingQuery={incomingNavQuery}
              onConsumeIncomingQuery={clearIncomingNavQuery}
              onLayerChange={(layer) => {
                if (activeModeRef.current === 'discovery') setExecutionLayer(layer);
              }}
            />
          </FeatureErrorBoundary>
        </div>

        <div className={activeMode === 'replay' ? 'block' : 'hidden'}>
          <FeatureErrorBoundary featureName="Automate / Replay" onGoHome={() => setActiveMode('home')}>
            <ReplayPanel
              language={language}
              onLayerChange={(layer) => {
                if (activeModeRef.current === 'replay') setExecutionLayer(layer);
              }}
              onReplayingChange={(v) => {
                isReplayingRef.current = v;
              }}
            />
          </FeatureErrorBoundary>
        </div>

        <div className={activeMode === 'compare' ? 'block' : 'hidden'}>
          <FeatureErrorBoundary featureName="Compare Tabs" onGoHome={() => setActiveMode('home')}>
            <ComparePanel
              language={language}
              incomingPrompt={incomingComparePrompt}
              onConsumeIncomingPrompt={clearIncomingComparePrompt}
              onLayerChange={(layer) => {
                if (activeModeRef.current === 'compare') setExecutionLayer(layer);
              }}
              onBusyChange={setIsCompareBusy}
            />
          </FeatureErrorBoundary>
        </div>

        <div className={activeMode === 'forms' ? 'block' : 'hidden'}>
          <FeatureErrorBoundary featureName="Fill a Form" onGoHome={() => setActiveMode('home')}>
            <FormsPanel
              isActive={activeMode === 'forms'}
              language={language}
              onLanguageChange={setLanguage}
              onLayerChange={(layer) => {
                if (activeModeRef.current === 'forms') setExecutionLayer(layer);
              }}
            />
          </FeatureErrorBoundary>
        </div>

        <div className={activeMode === 'parking_lot' ? 'block' : 'hidden'}>
          <FeatureErrorBoundary featureName="Idea Parking Lot" onGoHome={() => setActiveMode('home')}>
            <ParkingPanel
              language={language}
              incomingIdea={incomingIdea}
              onConsumeIncomingIdea={clearIncomingIdea}
            />
          </FeatureErrorBoundary>
        </div>
      </main>

      {/* Slim Telemetry Footer */}
      <footer className="bg-white border-t border-[#E2E8F0] px-4 py-2 flex items-center justify-between gap-2 shrink-0">
        <div
          title={activeTitle || activeUrl}
          className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-[#64748B] min-w-0"
        >
          <Globe className="h-3 w-3 text-[#331E6D] shrink-0" />
          <span className="truncate">{hostnameFromUrl(activeUrl)}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="rounded-md bg-[#F1F5F9] px-1.5 py-0.5 text-[9px] font-bold text-[#475569]">
            {LAYER_LABELS[executionLayer]}
          </span>
          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#059669]">
            <ShieldCheck className="h-3 w-3" />
            Zero PII
          </span>
        </div>
      </footer>
    </div>
  );
}

export default App;
