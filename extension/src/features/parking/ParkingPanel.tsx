import React, { useCallback, useEffect, useState } from 'react';
import {
  BookmarkPlus,
  Calendar,
  Clock,
  Download,
  ExternalLink,
  Lightbulb,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { sendToActiveTab, type PandaMessage } from '../../shared/messages';
import {
  PENDING_PARKING_KEY,
  buildParkedDeepLinkUrl,
  deleteParkedItem,
  getParkedItems,
  getPendingParkingCapture,
  saveParkedItem,
  scheduleParkingReminderAlarm,
  setPendingParkingCapture,
} from '../../shared/storage';
import type {
  LanguageCode,
  ParkedItem,
  ParkingCategory,
  PendingParkingCapture,
} from '../../shared/types';
import { LANGUAGE_META } from '../../shared/voiceClient';
import { ReadAloudButton } from '../../sidepanel/ReadAloudButton';
import { VoiceInputButton } from '../../sidepanel/VoiceInputButton';
import {
  PARKING_CATEGORIES,
  buildGoogleCalendarUrl,
  downloadIcsFile,
  requestParkingCategorize,
} from './parkingClient';

interface ParkingPanelProps {
  language: LanguageCode;
  incomingIdea?: string | null;
  onConsumeIncomingIdea?: () => void;
}

function formatSeconds(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

export const ParkingPanel: React.FC<ParkingPanelProps> = ({
  language,
  incomingIdea,
  onConsumeIncomingIdea,
}) => {
  const [items, setItems] = useState<ParkedItem[]>([]);
  const [pendingCapture, setPendingCaptureState] = useState<PendingParkingCapture | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'All' | ParkingCategory>('All');
  const [saving, setSaving] = useState(false);
  const [capturingTab, setCapturingTab] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  useEffect(() => {
    void getParkedItems().then(setItems);
    void getPendingParkingCapture().then(setPendingCaptureState);

    if (typeof chrome === 'undefined') return;

    const handleRuntime = (msg: PandaMessage) => {
      if (msg?.type === 'PARKING_CAPTURE_READY') {
        setPendingCaptureState(msg.payload);
      }
    };
    const handleStorage = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !changes[PENDING_PARKING_KEY]) return;
      const nextVal = changes[PENDING_PARKING_KEY].newValue as PendingParkingCapture | undefined;
      setPendingCaptureState(nextVal ?? null);
    };

    chrome.runtime?.onMessage?.addListener(handleRuntime);
    chrome.storage?.onChanged?.addListener(handleStorage);
    return () => {
      chrome.runtime?.onMessage?.removeListener(handleRuntime);
      chrome.storage?.onChanged?.removeListener(handleStorage);
    };
  }, []);

  useEffect(() => {
    if (!incomingIdea?.trim()) return;
    setNoteDraft(incomingIdea.trim());
    onConsumeIncomingIdea?.();
  }, [incomingIdea, onConsumeIncomingIdea]);

  const handleCaptureCurrentTab = useCallback(async () => {
    setCapturingTab(true);
    setStatusNote(null);
    try {
      let capture: PendingParkingCapture;
      try {
        const ctx = await sendToActiveTab({ type: 'CAPTURE_PARKING_CONTEXT' });
        capture = {
          url: ctx.url,
          pageTitle: ctx.title,
          mediaType: ctx.mediaTypeHint ?? (ctx.selectionText ? 'selection' : 'page'),
          ...(ctx.selectionText ? { selectionText: ctx.selectionText } : {}),
          ...(ctx.timestampSec != null ? { timestampSec: ctx.timestampSec } : {}),
          ...(ctx.selector ? { selector: ctx.selector } : {}),
          capturedAt: Date.now(),
        };
      } catch {
        const [tab] =
          typeof chrome !== 'undefined' && chrome.tabs?.query
            ? await chrome.tabs.query({ active: true, currentWindow: true })
            : [];
        capture = {
          url: tab?.url ?? '',
          pageTitle: tab?.title ?? 'Current Tab',
          mediaType: 'page',
          capturedAt: Date.now(),
        };
      }
      setPendingCaptureState(capture);
      await setPendingParkingCapture(capture);
    } finally {
      setCapturingTab(false);
    }
  }, []);

  const handleDismissPending = async () => {
    setPendingCaptureState(null);
    await setPendingParkingCapture(null);
  };

  const handleParkSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const note = noteDraft.trim();
    const capture = pendingCapture;
    if (!note && !capture) return;

    setSaving(true);
    setStatusNote(null);
    try {
      const capturedContent =
        capture?.selectionText || capture?.linkUrl || capture?.srcUrl || capture?.pageTitle || '';

      const categorized = await requestParkingCategorize({
        pageTitle: capture?.pageTitle ?? (note.slice(0, 60) || 'Quick Note'),
        url: capture?.url ?? '',
        mediaType: capture?.mediaType ?? 'selection',
        capturedContent,
        contextTranscript: note,
      });

      const newItem: ParkedItem = {
        id: `park-${Date.now()}`,
        url: capture?.url ?? '',
        pageTitle: capture?.pageTitle ?? '',
        mediaType: capture?.mediaType ?? 'selection',
        capturedContent,
        contextTranscript: note,
        ...(capture?.selectionText ? { selectionText: capture.selectionText } : {}),
        ...(capture?.linkUrl ? { linkUrl: capture.linkUrl } : {}),
        ...(capture?.srcUrl ? { srcUrl: capture.srcUrl } : {}),
        ...(capture?.timestampSec != null ? { timestampSec: capture.timestampSec } : {}),
        ...(capture?.selector ? { selector: capture.selector } : {}),
        category: categorized.category,
        cleanTitle: categorized.cleanTitle,
        tags: categorized.tags,
        reminder: categorized.reminder,
        createdAt: Date.now(),
      };

      const nextList = await saveParkedItem(newItem);
      setItems(nextList);
      if (newItem.reminder.detected && newItem.reminder.dueIso) {
        await scheduleParkingReminderAlarm(newItem);
        setStatusNote(`Parked in ${newItem.category} with reminder for ${newItem.reminder.dueIso}.`);
      } else {
        setStatusNote(`Parked in ${newItem.category}.`);
      }

      setNoteDraft('');
      setPendingCaptureState(null);
      await setPendingParkingCapture(null);
    } finally {
      setSaving(false);
    }
  };

  const handleOpenParkedItem = async (item: ParkedItem) => {
    const targetUrl = buildParkedDeepLinkUrl(item);
    if (!targetUrl || !targetUrl.startsWith('http')) return;
    if (typeof chrome === 'undefined' || !chrome.tabs) {
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    const baseNoHash = targetUrl.split('#')[0];
    const baseNoQuery = baseNoHash.split('?')[0];
    const openTabs = await chrome.tabs.query({});
    const existing = openTabs.find(
      (t) =>
        t.id !== undefined &&
        t.url &&
        (t.url === targetUrl || t.url.startsWith(baseNoHash) || t.url.startsWith(baseNoQuery))
    );

    let tabId: number | undefined;
    if (existing?.id !== undefined) {
      await chrome.tabs.update(existing.id, {
        active: true,
        ...(item.timestampSec ? { url: targetUrl } : {}),
      });
      if (existing.windowId !== undefined) {
        await chrome.windows.update(existing.windowId, { focused: true });
      }
      tabId = existing.id;
    } else {
      const created = await chrome.tabs.create({ url: targetUrl, active: true });
      tabId = created.id;
    }

    const fallbackText = item.selectionText || item.capturedContent || item.cleanTitle;
    if (tabId !== undefined && (item.selector || fallbackText)) {
      window.setTimeout(() => {
        chrome.tabs
          .sendMessage(tabId!, {
            type: 'HIGHLIGHT_ELEMENT',
            payload: {
              selector: item.selector || 'h1',
              message: `Parked: ${item.cleanTitle}`,
              variant: 'spotlight',
              textFallback: fallbackText,
            },
          } satisfies PandaMessage)
          .catch(() => {});
      }, existing ? 250 : 1200);
    }
  };

  const handleDelete = async (id: string) => {
    const next = await deleteParkedItem(id);
    setItems(next);
  };

  const filteredItems =
    selectedCategory === 'All'
      ? items
      : items.filter((item) => item.category === selectedCategory);

  const langMeta = LANGUAGE_META[language] ?? LANGUAGE_META.EN;

  return (
    <div className="space-y-3.5">
      <section className="rounded-2xl border border-[#E2E8F0] bg-white p-4 surfie-card space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <Lightbulb className="h-4 w-4 text-[#0284C7]" />
              <h2 className="font-display text-[16px] font-extrabold text-[#0F172A]">Idea Parking Lot</h2>
            </div>
            <p className="text-[12.5px] text-[#475569] mt-1 leading-relaxed">
              Right-click anything with &ldquo;Park to Surfie&rdquo; or capture this tab with a voice note &amp; reminder.
            </p>
          </div>
          <div className="flex items-center gap-1">
            <ReadAloudButton
              text="Idea Parking Lot saves links, text, media timestamps, and voice notes with smart reminders and calendar export."
              language={language}
              compact
            />
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleCaptureCurrentTab()}
          disabled={capturingTab}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2.5 text-[13px] font-bold text-[#0284C7] hover:bg-[#DBEAFE] cursor-pointer disabled:opacity-60"
        >
          <BookmarkPlus className="h-3.5 w-3.5" />
          {capturingTab ? 'Capturing Tab…' : 'Park Current Tab'}
        </button>

        {pendingCapture && (
          <div className="rounded-xl border border-[#BFDBFE] bg-[#F0F9FF] p-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="rounded-full bg-[#2563EB] px-2 py-0.5 text-[9px] font-bold uppercase text-white shrink-0">
                  {pendingCapture.mediaType}
                </span>
                <span className="truncate text-[11px] font-bold text-[#0F172A]">
                  {pendingCapture.pageTitle || pendingCapture.url || 'Captured page'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleDismissPending()}
                aria-label="Clear pending capture"
                className="text-[#94A3B8] hover:text-[#0F172A] cursor-pointer shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {(pendingCapture.selectionText || pendingCapture.linkUrl) && (
              <p className="text-[11px] text-[#475569] line-clamp-2 break-words">
                {pendingCapture.selectionText || pendingCapture.linkUrl}
              </p>
            )}
            {pendingCapture.timestampSec != null && pendingCapture.timestampSec > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-white border border-[#E2E8F0] px-2 py-0.5 text-[10px] font-semibold text-[#0284C7]">
                <Clock className="h-3 w-3" /> Captured at {formatSeconds(pendingCapture.timestampSec)}
              </span>
            )}
          </div>
        )}

        <form onSubmit={(e) => void handleParkSave(e)} className="space-y-2">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder={
                pendingCapture
                  ? 'Add note or deadline (e.g. before Jan 15)…'
                  : langMeta.placeholder
              }
              className="flex-1 rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] px-3 py-2 text-[13px] text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:bg-white focus:outline-none"
            />
            <VoiceInputButton
              language={language}
              compact
              onTranscript={(text) => setNoteDraft((prev) => (prev ? `${prev} ${text}` : text))}
              onStatusChange={setVoiceStatus}
            />
            <button
              type="submit"
              disabled={saving || (!noteDraft.trim() && !pendingCapture)}
              className="pp-cta-gradient inline-flex h-9 items-center gap-1 rounded-xl px-3.5 text-[13px] font-bold text-white disabled:opacity-45 cursor-pointer shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              {saving ? 'Saving…' : pendingCapture ? 'Park & Organize' : 'Park'}
            </button>
          </div>
          {voiceStatus && (
            <p className="text-[10px] font-medium text-[#0284C7] px-1 truncate">{voiceStatus}</p>
          )}
          {statusNote && (
            <p className="text-[10px] font-semibold text-[#059669] px-1">{statusNote}</p>
          )}
        </form>
      </section>

      {items.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter by category">
          {(['All', ...PARKING_CATEGORIES] as const).map((cat) => {
            const count =
              cat === 'All' ? items.length : items.filter((i) => i.category === cat).length;
            if (cat !== 'All' && count === 0) return null;
            const active = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedCategory(cat)}
                className={`rounded-full border px-2.5 py-1 text-[10px] font-bold transition cursor-pointer ${
                  active
                    ? 'pp-cta-gradient border-transparent text-white'
                    : 'border-[#E2E8F0] bg-white text-[#475569] hover:border-[#0EA5E9]/60'
                }`}
              >
                {cat} ({count})
              </button>
            );
          })}
        </div>
      )}

      {filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#CBD5E1] bg-white/80 p-6 text-center space-y-1.5">
          <Lightbulb className="h-5 w-5 text-[#94A3B8] mx-auto" />
          <div className="text-xs font-bold text-[#475569]">No parked ideas yet</div>
          <p className="text-[11px] text-[#64748B]">
            Right-click anything on a page (&ldquo;Park to Surfie&rdquo;), click Park Current Tab, or speak an idea above.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredItems.map((item, idx) => (
            <article
              key={item.id}
              style={{ animationDelay: `${Math.min(idx, 6) * 35}ms` }}
              className="surfie-interactive-card surfie-animate-in rounded-2xl border border-[#E2E8F0] bg-white p-3.5 hover:border-[#7DD3FC] space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 text-[9px] font-bold text-[#0284C7]">
                      {item.category}
                    </span>
                    {item.timestampSec != null && item.timestampSec > 0 && (
                      <span className="rounded-full border border-[#E2E8F0] bg-[#F4F7FB] px-2 py-0.5 text-[9px] font-bold text-[#475569]">
                        ▶ {formatSeconds(item.timestampSec)}
                      </span>
                    )}
                  </div>

                  {item.url ? (
                    <button
                      type="button"
                      onClick={() => void handleOpenParkedItem(item)}
                      className="group flex items-center gap-1 text-left cursor-pointer"
                    >
                      <span className="text-xs font-bold text-[#0F172A] group-hover:text-[#2563EB] group-hover:underline break-words">
                        {item.cleanTitle}
                      </span>
                      <ExternalLink className="h-3 w-3 shrink-0 text-[#94A3B8] group-hover:text-[#2563EB]" />
                    </button>
                  ) : (
                    <p className="text-xs font-bold text-[#0F172A] break-words">{item.cleanTitle}</p>
                  )}

                  {item.contextTranscript && item.contextTranscript !== item.cleanTitle && (
                    <p className="text-[11px] text-[#475569] break-words">{item.contextTranscript}</p>
                  )}

                  {item.selectionText && (
                    <p className="rounded-lg bg-[#F4F7FB] border border-[#E2E8F0] px-2 py-1 text-[10px] text-[#475569] line-clamp-2 break-words">
                      &ldquo;{item.selectionText}&rdquo;
                    </p>
                  )}

                  {item.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {item.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-md bg-[#F1F5F9] px-1.5 py-0.5 text-[9px] font-semibold text-[#64748B]"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <ReadAloudButton
                    text={`${item.cleanTitle}. ${item.contextTranscript || ''}`}
                    language={language}
                    compact
                  />
                  <button
                    type="button"
                    onClick={() => void handleDelete(item.id)}
                    title="Delete parked item"
                    aria-label="Delete parked item"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E2E8F0] bg-white text-[#94A3B8] hover:border-[#FECACA] hover:bg-[#FEE2E2] hover:text-[#DC2626] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {item.reminder.detected && item.reminder.dueIso && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F1F5F9] pt-2">
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#D97706]">
                    <Clock className="h-3 w-3 shrink-0" />
                    Due {item.reminder.dueIso}
                    {item.reminder.label ? ` • ${item.reminder.label}` : ''}
                  </span>
                  <div className="flex items-center gap-1">
                    <a
                      href={buildGoogleCalendarUrl(item)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-1 text-[10px] font-bold text-[#0284C7] hover:bg-[#DBEAFE]"
                    >
                      <Calendar className="h-3 w-3" />
                      Add to Google Calendar
                    </a>
                    <button
                      type="button"
                      onClick={() => downloadIcsFile(item)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F4F7FB] px-2 py-1 text-[10px] font-semibold text-[#475569] hover:bg-[#F1F5F9] cursor-pointer"
                    >
                      <Download className="h-3 w-3" />
                      Download .ics
                    </button>
                  </div>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  );
};
