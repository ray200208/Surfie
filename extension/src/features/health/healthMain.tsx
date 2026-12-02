import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Trash2 } from 'lucide-react';
import '../../sidepanel/index.css';
import { clearTelemetryEvents } from '../../shared/telemetry';
import { PandaEmblem } from '../../sidepanel/PandaEmblem';
import { HealthDashboardPanel } from './HealthDashboardPanel';

function FullHealthPage() {
  const [refreshSignal, setRefreshSignal] = useState(0);

  const handleClear = async () => {
    await clearTelemetryEvents();
    setRefreshSignal((n) => n + 1);
  };

  return (
    <div className="min-h-screen bg-[#F8F9FC] text-[#1E1B4B] flex flex-col">
      <header className="bg-white border-b border-[#E2E8F0] px-6 py-3.5">
        <div className="mx-auto max-w-4xl flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <PandaEmblem size={26} />
            <div>
              <h1 className="text-sm font-extrabold tracking-tight text-[#1E1B4B] leading-tight">
                Surfie — Live Health
              </h1>
              <p className="text-[11px] text-[#64748B]">
                Real-time telemetry, backend status &amp; per-feature performance
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleClear()}
              title="Reset recorded events"
              className="inline-flex items-center gap-1 rounded-full border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#64748B] hover:border-[#FECACA] hover:bg-[#FEF2F2] hover:text-[#DC2626] transition-colors cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              Reset log
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#A7F3D0] bg-[#ECFDF5] px-2.5 py-1 text-[11px] font-semibold text-[#059669]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#059669] animate-pulse" />
              Live sync
            </span>
          </div>
        </div>
      </header>

      <main className="flex-1 px-6 py-6">
        <div className="mx-auto max-w-4xl">
          <HealthDashboardPanel refreshSignal={refreshSignal} />
        </div>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <FullHealthPage />
  </StrictMode>
);
