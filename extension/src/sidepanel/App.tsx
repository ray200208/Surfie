import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, AlertOctagon, AlertTriangle, ArrowLeft, ExternalLink, Globe, ShieldCheck } from 'lucide-react';
import { sendToActiveTab, type PandaMessage } from '../shared/messages';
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
  const [securityReport, setSecurityReport] = useState<PageSecurityReport | null>(null);
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const [healthStatus, setHealthStatus] = useState<HealthStatus>('healthy');
  const [hasTelemetryActivity, setHasTelemetryActivity] = useState(false);

  const isReplayingRef = useRef(false);
  const activeModeRef = useRef<PandaMode>(activeMode);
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

  // Sync active tab metadata + resume Replay only if a recording is actively running
  useEffect(() => {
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

      {/* Slim Footer with Safety & Health Capsules */}
      <footer className="bg-white border-t border-[#E2E8F0] px-3 py-2 flex items-center justify-between gap-2 shrink-0">
        <div
          title={activeTitle || activeUrl}
          className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-[#64748B] min-w-0"
        >
          <Globe className="h-3 w-3 text-[#331E6D] shrink-0" />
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
                ? 'border-[#E2E8F0] bg-[#F8F9FC] text-[#475569] hover:border-[#331E6D]/40 hover:text-[#331E6D]'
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
        </div>
      </footer>
    </div>
  );
}

export default App;
