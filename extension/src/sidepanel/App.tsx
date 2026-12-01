import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Globe, ShieldCheck } from 'lucide-react';
import type { PandaMessage } from '../shared/messages';
import type { ExecutionLayer, LanguageCode, PandaMode } from '../shared/types';
import { LANGUAGE_META, LANGUAGE_ORDER } from '../shared/voiceClient';
import { PandaEmblem } from './PandaEmblem';
import { HomePanel } from './HomePanel';
import { DiscoveryPanel } from '../features/discovery/DiscoveryPanel';
import { ComparePanel } from '../features/compare/ComparePanel';
import { FormsPanel } from '../features/forms/FormsPanel';
import { ReplayPanel } from '../features/replay/ReplayPanel';
import { ParkingLotPanel } from '../features/parking-lot/ParkingLotPanel';
import { getRecBuffer } from '../features/replay/replayEngine';

const MODE_TITLES: Record<PandaMode, string> = {
  home: 'Surfie',
  discovery: 'Smart Navigate',
  replay: 'Automated Tasks',
  compare: 'Compare',
  forms: 'Form Filling',
  parking_lot: 'Idea Parking Lot',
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
  const [, setExecutionLayer] = useState<ExecutionLayer>('LAYER_A_STRUCTURED');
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

  // Sync active tab metadata + resume Replay only if a recording is actively running
  useEffect(() => {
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

      {/* Main Content (Panels stay mounted so background Compare/Replay tasks continue safely) */}
      <main className="flex-1 overflow-y-auto p-4">
        <div className={activeMode === 'home' ? 'block' : 'hidden'}>
          <HomePanel
            language={language}
            isCompareBusy={isCompareBusy}
            onSelectMode={handleSelectMode}
          />
        </div>

        <div className={activeMode === 'discovery' ? 'block' : 'hidden'}>
          <DiscoveryPanel
            language={language}
            incomingQuery={incomingNavQuery}
            onConsumeIncomingQuery={clearIncomingNavQuery}
            onLayerChange={(layer) => {
              if (activeModeRef.current === 'discovery') setExecutionLayer(layer);
            }}
          />
        </div>

        <div className={activeMode === 'replay' ? 'block' : 'hidden'}>
          <ReplayPanel
            language={language}
            onLayerChange={(layer) => {
              if (activeModeRef.current === 'replay') setExecutionLayer(layer);
            }}
            onReplayingChange={(v) => {
              isReplayingRef.current = v;
            }}
          />
        </div>

        <div className={activeMode === 'compare' ? 'block' : 'hidden'}>
          <ComparePanel
            language={language}
            incomingPrompt={incomingComparePrompt}
            onConsumeIncomingPrompt={clearIncomingComparePrompt}
            onLayerChange={(layer) => {
              if (activeModeRef.current === 'compare') setExecutionLayer(layer);
            }}
            onBusyChange={setIsCompareBusy}
          />
        </div>

        <div className={activeMode === 'forms' ? 'block' : 'hidden'}>
          <FormsPanel
            isActive={activeMode === 'forms'}
            language={language}
            onLanguageChange={setLanguage}
            onLayerChange={(layer) => {
              if (activeModeRef.current === 'forms') setExecutionLayer(layer);
            }}
          />
        </div>

        <div className={activeMode === 'parking_lot' ? 'block' : 'hidden'}>
          <ParkingLotPanel
            language={language}
            incomingIdea={incomingIdea}
            onConsumeIncomingIdea={clearIncomingIdea}
          />
        </div>
      </main>

      {/* Slim Footer */}
      <footer className="bg-white border-t border-[#E2E8F0] px-4 py-2 flex items-center justify-between gap-2 shrink-0">
        <div
          title={activeTitle || activeUrl}
          className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-[#64748B] min-w-0"
        >
          <Globe className="h-3 w-3 text-[#331E6D] shrink-0" />
          <span className="truncate">{hostnameFromUrl(activeUrl)}</span>
        </div>

        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#059669] shrink-0">
          <ShieldCheck className="h-3 w-3" />
          Zero PII • Local Vault
        </span>
      </footer>
    </div>
  );
}

export default App;
