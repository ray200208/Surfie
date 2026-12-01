import { getBackendUrl } from '../compare/apiClient';
import type {
  ParkedItem,
  ParkedReminder,
  ParkingCategory,
  ParkingMediaType,
} from '../../shared/types';

export const PARKING_CATEGORIES: ParkingCategory[] = [
  'Shopping & Gifts',
  'Watch & Listen',
  'Read & Research',
  'Code & Tools',
  'Ideas & Inspiration',
  'Tasks & Deadlines',
  'Misc',
];

export interface CategorizeParkingInput {
  pageTitle: string;
  url: string;
  mediaType: ParkingMediaType;
  capturedContent: string;
  contextTranscript: string;
  currentIsoDate?: string;
}

export interface CategorizeParkingOutput {
  category: ParkingCategory;
  cleanTitle: string;
  tags: string[];
  reminder: ParkedReminder;
  poweredBy: string;
}

const MONTH_MAP: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

const WEEKDAY_MAP: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};

function toLocalIsoDate(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function extractLocalReminder(text: string, refDate = new Date()): ParkedReminder {
  const cleaned = text.trim();
  if (!cleaned) return { detected: false, dueIso: null, label: null };
  const lower = cleaned.toLowerCase();
  const refDay = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());

  let due: Date | null = null;

  const isoMatch = cleaned.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (isoMatch) {
    due = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
  }

  if (!due) {
    const monDay = lower.match(
      /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?\b/
    );
    if (monDay) {
      const month = MONTH_MAP[monDay[1].slice(0, 3)];
      const day = Number(monDay[2]);
      const year = monDay[3] ? Number(monDay[3]) : refDay.getFullYear();
      if (month !== undefined) {
        const candidate = new Date(year, month, day);
        if (!monDay[3] && candidate < refDay) {
          candidate.setFullYear(refDay.getFullYear() + 1);
        }
        due = candidate;
      }
    }
  }

  if (!due) {
    const dayMon = lower.match(
      /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:,?\s*(\d{4}))?\b/
    );
    if (dayMon) {
      const day = Number(dayMon[1]);
      const month = MONTH_MAP[dayMon[2].slice(0, 3)];
      const year = dayMon[3] ? Number(dayMon[3]) : refDay.getFullYear();
      if (month !== undefined) {
        const candidate = new Date(year, month, day);
        if (!dayMon[3] && candidate < refDay) {
          candidate.setFullYear(refDay.getFullYear() + 1);
        }
        due = candidate;
      }
    }
  }

  if (!due) {
    const inDays = lower.match(/\bin\s+(\d{1,3})\s+days?\b/);
    if (inDays) {
      due = new Date(refDay);
      due.setDate(refDay.getDate() + Number(inDays[1]));
    } else if (/\btomorrow\b/.test(lower)) {
      due = new Date(refDay);
      due.setDate(refDay.getDate() + 1);
    } else if (/\b(today|tonight)\b/.test(lower)) {
      due = new Date(refDay);
    } else if (/\bnext\s+week\b/.test(lower)) {
      due = new Date(refDay);
      due.setDate(refDay.getDate() + 7);
    } else {
      const nextWd = lower.match(
        /\bnext\s+(sunday|sun|monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat)\b/
      );
      if (nextWd) {
        const targetWd = WEEKDAY_MAP[nextWd[1]];
        const delta = (targetWd - refDay.getDay() + 7) % 7 || 7;
        due = new Date(refDay);
        due.setDate(refDay.getDate() + delta);
      }
    }
  }

  if (!due || Number.isNaN(due.getTime())) {
    return { detected: false, dueIso: null, label: null };
  }

  const label = cleaned
    .replace(
      /\b(?:before|by|on|due)\s+(?:\d{4}-\d{1,2}-\d{1,2}|[a-z]+\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:st|nd|rd|th)?\s+[a-z]+)\b/gi,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim() || cleaned.slice(0, 80);

  return {
    detected: true,
    dueIso: toLocalIsoDate(due),
    label: label.slice(0, 90),
  };
}

export function localCategorizeParkingItem(input: CategorizeParkingInput): CategorizeParkingOutput {
  const combined = `${input.contextTranscript} ${input.capturedContent}`.trim();
  const hay = `${input.url} ${input.pageTitle} ${combined}`.toLowerCase();
  const ref = input.currentIsoDate ? new Date(`${input.currentIsoDate}T09:00:00`) : new Date();
  const reminder = extractLocalReminder(combined, Number.isNaN(ref.getTime()) ? new Date() : ref);

  let category: ParkingCategory = 'Misc';
  if (/(buy|gift|guitar|price|shop|amazon\.|flipkart\.|myntra\.|cart|wishlist|order)/.test(hay)) {
    category = 'Shopping & Gifts';
  } else if (
    input.mediaType === 'video' ||
    input.mediaType === 'audio' ||
    /(youtube\.com|youtu\.be|spotify\.com|vimeo\.com|podcast|watch|listen)/.test(hay)
  ) {
    category = 'Watch & Listen';
  } else if (/(github\.com|gitlab\.|stackoverflow|npmjs|pypi|api|repo|sdk|code|docker)/.test(hay)) {
    category = 'Code & Tools';
  } else if (reminder.detected || /(todo|task|deadline|submit|renew|pay |appointment|remind)/.test(hay)) {
    category = 'Tasks & Deadlines';
  } else if (input.mediaType === 'selection' || /(arxiv|wikipedia|medium\.com|research|paper|article|study)/.test(hay)) {
    category = 'Read & Research';
  } else if (input.mediaType === 'image' || /(idea|design|inspiration|figma|dribbble|pinterest|concept)/.test(hay)) {
    category = 'Ideas & Inspiration';
  }

  const cleanTitle = (input.contextTranscript || input.capturedContent || input.pageTitle || 'Parked item')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);

  const tags: string[] = [];
  if (input.mediaType !== 'page') tags.push(input.mediaType);
  try {
    const host = new URL(input.url).hostname.replace(/^www\./, '').split('.')[0];
    if (host && !tags.includes(host)) tags.push(host.slice(0, 20));
  } catch {
    // ignore invalid url
  }
  if (reminder.detected && tags.length < 3) tags.push('reminder');

  return {
    category,
    cleanTitle,
    tags: tags.slice(0, 3),
    reminder,
    poweredBy: 'Local Parking Organizer',
  };
}

export async function requestParkingCategorize(
  input: CategorizeParkingInput
): Promise<CategorizeParkingOutput> {
  const currentIsoDate = input.currentIsoDate || toLocalIsoDate(new Date());
  const baseUrl = await getBackendUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(`${baseUrl}/api/parking/categorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, currentIsoDate }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return localCategorizeParkingItem({ ...input, currentIsoDate });
    }
    const raw = (await res.json()) as {
      category?: ParkingCategory;
      cleanTitle?: string;
      tags?: string[];
      reminder?: ParkedReminder;
      powered_by?: string;
    };
    const category = PARKING_CATEGORIES.includes(raw.category as ParkingCategory)
      ? (raw.category as ParkingCategory)
      : 'Misc';
    return {
      category,
      cleanTitle: (raw.cleanTitle || input.contextTranscript || input.pageTitle || 'Parked item').slice(0, 100),
      tags: Array.isArray(raw.tags) ? raw.tags.slice(0, 3) : [],
      reminder: {
        detected: Boolean(raw.reminder?.detected),
        dueIso: raw.reminder?.dueIso ?? null,
        label: raw.reminder?.label ?? null,
      },
      poweredBy: raw.powered_by || 'FastAPI + Gemini Flash-Lite',
    };
  } catch {
    return localCategorizeParkingItem({ ...input, currentIsoDate });
  } finally {
    window.clearTimeout(timer);
  }
}

function toCompactDateRange(dueIso: string): { start: string; end: string } {
  const clean = dueIso.trim().slice(0, 10).replace(/-/g, '');
  if (!/^\d{8}$/.test(clean)) {
    const today = toLocalIsoDate(new Date()).replace(/-/g, '');
    return { start: today, end: today };
  }
  const y = Number(clean.slice(0, 4));
  const m = Number(clean.slice(4, 6)) - 1;
  const d = Number(clean.slice(6, 8));
  const nextDay = new Date(y, m, d + 1);
  return {
    start: clean,
    end: toLocalIsoDate(nextDay).replace(/-/g, ''),
  };
}

export function buildGoogleCalendarUrl(item: ParkedItem): string {
  const title = item.reminder.label || item.cleanTitle;
  const { start, end } = toCompactDateRange(item.reminder.dueIso || '');
  const detailsParts = [
    item.contextTranscript && `Note: ${item.contextTranscript}`,
    item.capturedContent && item.capturedContent !== item.contextTranscript && `Captured: ${item.capturedContent}`,
    item.url && `Source: ${item.url}`,
  ].filter(Boolean);

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: `${start}/${end}`,
    details: detailsParts.join('\n\n'),
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function downloadIcsFile(item: ParkedItem): void {
  const title = (item.reminder.label || item.cleanTitle).replace(/[\r\n]+/g, ' ');
  const { start, end } = toCompactDateRange(item.reminder.dueIso || '');
  const description = [item.contextTranscript, item.capturedContent, item.url]
    .filter(Boolean)
    .join(' | ')
    .replace(/[\r\n]+/g, ' ');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Surfie//Idea Parking Lot//EN',
    'BEGIN:VEVENT',
    `UID:${item.id}@surfie.local`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${start}`,
    `DTEND;VALUE=DATE:${end}`,
    `SUMMARY:${title}`,
    `DESCRIPTION:${description}`,
    ...(item.url ? [`URL:${item.url}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${item.cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'surfie-reminder'}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
