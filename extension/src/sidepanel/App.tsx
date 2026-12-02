import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ExternalLink,
  Globe,
  ShieldCheck,
} from 'lucide-react';
import { sendToActiveTab, type PandaMessage } from '../shared/messages';
import { getPendingParkingCapture, setPendingParkingCapture } from '../shared/storage';
import type { PageSecurityReport } from '../shared/securityTypes';
import {
  HEALTH_THRESHOLDS,
  TELEMETRY_EVENTS_KEY,
  TELEMETRY_HEARTBEATS_KEY,
  computeObservabilitySnapshot,
  emitTelemetryHeartbeat,
  loadTelemetryState,
  track,
  type HealthStatus,
  type HeartbeatMap,
  type TelemetryEvent,
} from '../shared/telemetry';
import type { ExecutionLayer, LanguageCode, PandaMode } from '../shared/types';
import { LANGUAGE_META, LANGUAGE_ORDER } from '../shared/voiceClient';
import { DemoModeProvider, useDemoMode } from './DemoModeContext';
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
  replay: 'Automated Tasks',
  compare: 'Compare',
  forms: 'Form Filling',
  parking_lot: 'Idea Parking Lot',
};

const LAYER_LABELS: Record<ExecutionLayer, string> = {
  LAYER_A_STRUCTURED: 'Structured',
  LAYER_B_CACHED: 'Cached',
  LAYER_C_DOM: 'DOM',
  LAYER_D_VISION: 'Vision',
};

function openHealthBrowserWindow(): void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return;
  const targetUrl = chrome.runtime.getURL('health.html');

  const createPopupWindow = () => {
    if (chrome.windows?.create) {
      void chrome.windows.create({
        url: targetUrl,
        type: 'popup',
        width: 980,
        height: 780,
        focused: true,
      });
    } else if (chrome.tabs?.create) {
      void chrome.tabs.create({ url: targetUrl, active: true });
    }
  };

  if (chrome.tabs?.query) {
    chrome.tabs.query({ url: targetUrl }, (existing) => {
      const first = existing?.[0];
      if (first?.id !== undefined && first.windowId !== undefined) {
        void chrome.tabs.update(first.id, { active: true });
        void chrome.windows?.update(first.windowId, { focused: true });
      } else {
        createPopupWindow();
      }
    });
  } else {
    createPopupWindow();
  }
}

function hostnameFromUrl(url: string): string {
  try {
    return new URL(url).hostname || 'New Tab';
  } catch {
    return 'Active Tab';
  }
}

function AppShell() {
  const { demoMode, toggleDemoMode } = useDemoMode();
  const [activeMode, setActiveMode] = useState<PandaMode>('home');
  const [executionLayer, setExecutionLayer] = useState<ExecutionLayer>('LAYER_A_STRUCTURED');
  const [language, setLanguage] = useState<LanguageCode>('EN');
  const [activeUrl, setActiveUrl] = useState<string>('');
  const [activeTitle, setActiveTitle] = useState<string>('');
  const [isCompareBusy, setIsCompareBusy] = useState(false);
  const [incomingComparePrompt, setIncomingComparePrompt] = useState<string | null>(null);
  const [incomingIdea, setIncomingIdea] = useState<string | null>(null);
  const [incomingNavQuery, setIncomingNavQuery] = useState<string | null>(null);
  const [demoMenuOpen, setDemoMenuOpen] = useState(false);
  const [securityReport, setSecurityReport] = useState<PageSecurityReport | null>(null);
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const [healthStatus, setHealthStatus] = useState<HealthStatus>('healthy');
  const [hasTelemetryActivity, setHasTelemetryActivity] = useState(false);

  const isReplayingRef = useRef(false);
  const activeModeRef = useRef<PandaMode>(activeMode);
  const demoMenuRef = useRef<HTMLDivElement | null>(null);
  activeModeRef.current = activeMode;

  const refreshPageSecurity = useCallback(async (userInitiated = false) => {
    if (typeof chrome === 'undefined' || !chrome.tabs?.query) return null;
    try {
      const scanOp = () => sendToActiveTab({ type: 'SCAN_PAGE_SECURITY' });
      const report = userInitiated
        ? await track('Hidden-Fee Detector', scanOp, {
            meta: { engine: 'Local DOM' },
            onSuccessMeta: (r) => ({
              domain: r.hostname.replace(/^www\./, '') || undefined,
              detail:
                r.threats.length > 0
                  ? `${r.threats.length} alert${r.threats.length === 1 ? '' : 's'} (${r.riskLevel})`
                  : 'No traps or threats found',
            }),
          })
        : await scanOp();
      setSecurityReport(report);
      return report;
    } catch {
      setSecurityReport(null);
      return null;
    }
  }, []);

  const openSafetyPopup = useCallback(async () => {
    const fresh = (await refreshPageSecurity(true)) ?? securityReport;
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage(
        {
          type: 'OPEN_SAFETY_WINDOW',
          payload: { tabId: activeTabId, report: fresh },
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    }
  }, [activeTabId, refreshPageSecurity, securityReport]);

  // Sidepanel presence heartbeat every 15s + live header status dot sync
  useEffect(() => {
    let mounted = true;
    let latestEvents: TelemetryEvent[] = [];
    let latestHeartbeats: HeartbeatMap = {};

    const syncDot = () => {
      if (!mounted) return;
      const snap = computeObservabilitySnapshot(latestEvents, latestHeartbeats);
      setHealthStatus(snap.healthStatus);
      setHasTelemetryActivity(snap.hasActivity);
    };

    void loadTelemetryState().then((state) => {
      latestEvents = state.events;
      latestHeartbeats = state.heartbeats;
      syncDot();
    });

    const onStorage = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area !== 'local') return;
      if (changes[TELEMETRY_EVENTS_KEY]) {
        const next = changes[TELEMETRY_EVENTS_KEY].newValue;
        latestEvents = Array.isArray(next) ? (next as TelemetryEvent[]) : [];
        syncDot();
      }
      if (changes[TELEMETRY_HEARTBEATS_KEY]) {
        const next = changes[TELEMETRY_HEARTBEATS_KEY].newValue;
        latestHeartbeats = next && typeof next === 'object' ? (next as HeartbeatMap) : {};
        syncDot();
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(onStorage);
    }

    void emitTelemetryHeartbeat('sidepanel');
    const timer = window.setInterval(() => {
      void emitTelemetryHeartbeat('sidepanel');
    }, HEALTH_THRESHOLDS.heartbeatIntervalMs);

    return () => {
      mounted = false;
      window.clearInterval(timer);
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(onStorage);
      }
    };
  }, []);
  useEffect(() => {
    if (!demoMenuOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (demoMenuRef.current && !demoMenuRef.current.contains(event.target as Node)) {
        setDemoMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [demoMenuOpen]);

  // Sync active tab metadata, open Parking Lot on right-click capture, or resume Replay
  useEffect(() => {
    void getPendingParkingCapture().then((pending) => {
      if (!pending) return;
      const isFreshCapture =
        typeof pending.capturedAt === 'number' && Date.now() - pending.capturedAt < 10_000;
      if (isFreshCapture) {
        setActiveMode('parking_lot');
      } else {
        void setPendingParkingCapture(null);
      }
    });

    if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;

    chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
      const tab = tabs[0];
      const rec = await getRecBuffer().catch(() => null);
      if (tab?.id !== undefined) {
        setActiveTabId(tab.id);
      }
      if (tab?.url) {
        setActiveUrl(tab.url);
        setActiveTitle(tab.title ?? '');
        void refreshPageSecurity();
      }
      if (rec?.active) {
        setActiveMode('replay');
      }
    });

    const handleRuntimeMessage = (message: PandaMessage) => {
      if (message?.type === 'ACTIVE_TAB_UPDATED') {
        setActiveTabId(message.payload.tabId);
        setActiveUrl(message.payload.url);
        setActiveTitle(message.payload.title);
        void refreshPageSecurity();
      } else if (message?.type === 'PARKING_CAPTURE_READY') {
        setActiveMode('parking_lot');
      } else if (message?.type === 'SECURITY_REPORT_UPDATED') {
        setSecurityReport(message.payload);
      }
    };

    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
    return () => chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
  }, [refreshPageSecurity]);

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
    <div className="flex h-screen w-full flex-col bg-[#F4F7FB] text-[#0F172A] overflow-hidden">
      {/* Clean Consumer Ocean Header */}
      <header className="bg-white border-b border-[#E2E8F0] px-4 py-3 flex items-center justify-between gap-2 shrink-0 shadow-[0_1px_10px_rgba(15,23,42,0.04)] z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          {activeMode === 'home' ? (
            <>
              <PandaEmblem size={30} />
              <span className="font-display text-[17px] font-extrabold tracking-tight text-[#0F172A]">Surfie</span>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setActiveMode('home')}
                className="inline-flex items-center gap-1 rounded-full border border-[#E2E8F0] bg-[#F4F7FB] px-2.5 py-1 text-xs font-bold text-[#2563EB] hover:border-[#BFDBFE] hover:bg-[#EFF6FF] active:scale-95 transition-all cursor-pointer shrink-0"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Home
              </button>
              <span className="font-display text-[15px] font-extrabold text-[#0F172A] truncate">
                {MODE_TITLES[activeMode]}
              </span>
            </>
          )}
        </div>

        {/* Compact Pill Language Selector */}
        <div
          className="inline-flex items-center rounded-full bg-[#F1F5F9] p-0.5 text-[11px] font-bold shrink-0"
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
                className={`rounded-full px-2.5 py-1 transition-all cursor-pointer ${
                  active
                    ? 'bg-white text-[#2563EB] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                {meta.shortLabel}
              </button>
            );
          })}
        </div>
      </header>

      {/* Live Surfie Guard Alert Bar when Phishing / Prompt Injection / High-Risk Threats are detected */}
      {securityReport && securityReport.threats.length > 0 && (
        <button
          type="button"
          onClick={() => void openSafetyPopup()}
          className={`w-full border-b px-4 py-2 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer shrink-0 ${
            securityReport.riskLevel === 'danger'
              ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B] hover:bg-[#FEE2E2]'
              : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E] hover:bg-[#FEF3C7]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {securityReport.riskLevel === 'danger' ? (
              <AlertOctagon className="h-3.5 w-3.5 text-[#DC2626] shrink-0" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 text-[#D97706] shrink-0" />
            )}
            <span className="text-[11px] font-bold truncate">
              {securityReport.threats[0]?.title}
              {securityReport.threats.length > 1 ? ` (+${securityReport.threats.length - 1})` : ''}
            </span>
          </div>
          <span className="text-[10px] font-extrabold underline shrink-0">Inspect</span>
        </button>
      )}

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
          <FeatureErrorBoundary featureName="Automated Tasks" onGoHome={() => setActiveMode('home')}>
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
          <FeatureErrorBoundary featureName="Compare" onGoHome={() => setActiveMode('home')}>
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
          <FeatureErrorBoundary featureName="Form Filling" onGoHome={() => setActiveMode('home')}>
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

      {/* Slim Footer with Safety, Health & Demo Controls */}
      <footer className="bg-white border-t border-[#E2E8F0] px-3 py-2 flex items-center justify-between gap-2 shrink-0">
        <div
          title={activeTitle || activeUrl}
          className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#64748B] min-w-0"
        >
          <Globe className="h-3.5 w-3.5 text-[#0284C7] shrink-0" />
          <span className="truncate">{hostnameFromUrl(activeUrl)}</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Health Monitor Capsule -> opens dedicated browser window */}
          <button
            type="button"
            onClick={openHealthBrowserWindow}
            title="Open Live Health dashboard in a new window"
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold transition-colors cursor-pointer ${
              !hasTelemetryActivity
                ? 'border-[#E2E8F0] bg-[#F4F7FB] text-[#475569] hover:border-[#BFDBFE] hover:bg-[#EFF6FF] hover:text-[#2563EB]'
                : healthStatus === 'down'
                  ? 'border-[#FECACA] bg-[#FEF2F2] text-[#DC2626] hover:bg-[#FEE2E2]'
                  : healthStatus === 'degraded'
                    ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309] hover:bg-[#FEF3C7]'
                    : 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669] hover:bg-[#D1FAE5]'
            }`}
          >
            <Activity className="h-3 w-3" />
            <span>
              {!hasTelemetryActivity
                ? 'Health'
                : healthStatus === 'down'
                  ? 'Errors'
                  : healthStatus === 'degraded'
                    ? 'Degraded'
                    : 'Healthy'}
            </span>
            <ExternalLink className="h-2.5 w-2.5 opacity-60" />
          </button>

          {/* Safety Capsule -> opens Surfie Guard popup window */}
          <button
            type="button"
            onClick={() => void openSafetyPopup()}
            title="Open Surfie Guard safety window"
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold transition-colors cursor-pointer ${
              securityReport?.riskLevel === 'danger'
                ? 'border-[#FECACA] bg-[#FEF2F2] text-[#DC2626] hover:bg-[#FEE2E2]'
                : securityReport?.riskLevel === 'caution'
                  ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309] hover:bg-[#FEF3C7]'
                  : 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669] hover:bg-[#D1FAE5]'
            }`}
          >
            {securityReport?.riskLevel === 'danger' ? (
              <AlertOctagon className="h-3 w-3" />
            ) : securityReport?.riskLevel === 'caution' ? (
              <AlertTriangle className="h-3 w-3" />
            ) : (
              <ShieldCheck className="h-3 w-3" />
            )}
            {securityReport?.riskLevel === 'danger'
              ? `${securityReport.threats.length} Threat${securityReport.threats.length === 1 ? '' : 's'}`
              : securityReport?.riskLevel === 'caution'
                ? `${securityReport.threats.length} Notice${securityReport.threats.length === 1 ? '' : 's'}`
                : 'Safe'}
            <ExternalLink className="h-2.5 w-2.5 opacity-60" />
          </button>

          <div ref={demoMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setDemoMenuOpen((prev) => !prev)}
              aria-expanded={demoMenuOpen}
              aria-haspopup="menu"
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer ${
                demoMode
                  ? 'border-[#7DD3FC] bg-[#EFF6FF] text-[#0284C7]'
                  : 'border-[#E2E8F0] bg-[#F4F7FB] text-[#64748B] hover:border-[#CBD5E1] hover:text-[#0F172A]'
              }`}
            >
              <span>Demo Controls</span>
              <ChevronDown className={`h-3 w-3 transition-transform ${demoMenuOpen ? 'rotate-180' : ''}`} />
            </button>

            {demoMenuOpen && (
              <div
                role="menu"
                className="surfie-pop-in absolute bottom-full right-0 mb-2 w-60 rounded-2xl border border-[#E2E8F0] bg-white p-3 shadow-lg z-50 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-[#0F172A]">Demo Mode</div>
                    <p className="text-[10px] text-[#64748B]">
                      Show judge presets &amp; test helpers
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={demoMode}
                    onClick={toggleDemoMode}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      demoMode ? 'pp-cta-gradient' : 'bg-[#CBD5E1]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                        demoMode ? 'translate-x-4.5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {demoMode && (
                  <div className="border-t border-[#F1F5F9] pt-2 flex items-center justify-between text-[10px]">
                    <span className="font-semibold text-[#64748B]">Execution Layer</span>
                    <span className="rounded-full border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 font-bold text-[#0284C7]">
                      {LAYER_LABELS[executionLayer]}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}

export function App() {
  return (
    <DemoModeProvider>
      <AppShell />
    </DemoModeProvider>
  );
}

export default App;
