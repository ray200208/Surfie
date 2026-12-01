import { getBackendUrl } from '../compare/apiClient';
import type { PageSectionItem } from '../../shared/types';

export interface SmartNavigateMatch {
  selector: string;
  label: string;
  reason: string;
  confidence: number;
}

export interface SmartNavigateResult {
  matches: SmartNavigateMatch[];
  poweredBy: string;
  usedFallback?: boolean;
}

export function localRankPageSections(
  query: string,
  sections: PageSectionItem[]
): SmartNavigateResult {
  const cleaned = query.trim().toLowerCase();
  const tokens = cleaned.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);

  const ranked = sections
    .map((sec, idx) => {
      const labelLower = sec.label.toLowerCase();
      const snippetLower = sec.snippet.toLowerCase();
      const hay = `${labelLower} ${snippetLower} ${sec.tag} ${sec.role ?? ''}`;

      let score = 0;
      let reason = `Relevant ${sec.tag} section`;
      if (cleaned && labelLower.includes(cleaned)) {
        score += 0.65;
        reason = 'Exact heading/control match';
      } else if (cleaned && snippetLower.includes(cleaned)) {
        score += 0.45;
        reason = 'Matches visible section text';
      }

      if (tokens.length > 0) {
        const hits = tokens.filter((t) => hay.includes(t)).length;
        if (hits > 0) {
          score += 0.42 * (hits / tokens.length);
          if (score < 0.6) reason = 'Matches query keywords';
        }
      }

      if (['h1', 'h2', 'h3', 'button', 'nav'].includes(sec.tag)) score += 0.06;
      if (sec.isInViewport) score += 0.04;

      const confidence =
        tokens.length === 0
          ? Math.max(0.35, 0.7 - idx * 0.05)
          : Math.min(0.95, Math.max(0.1, score));

      return {
        score,
        match: {
          selector: sec.selector,
          label: sec.label,
          reason,
          confidence: Number(confidence.toFixed(2)),
        },
      };
    })
    .filter((entry) => tokens.length === 0 || entry.score > 0.14)
    .sort((a, b) => b.match.confidence - a.match.confidence)
    .slice(0, 5)
    .map((entry) => entry.match);

  if (ranked.length === 0 && sections.length > 0) {
    return {
      matches: [
        {
          selector: sections[0].selector,
          label: sections[0].label,
          reason: 'Primary section on this page',
          confidence: 0.35,
        },
      ],
      poweredBy: 'Local Smart Navigate',
      usedFallback: true,
    };
  }

  return {
    matches: ranked,
    poweredBy: 'Local Smart Navigate',
    usedFallback: true,
  };
}

export async function requestSmartNavigate(
  query: string,
  url: string,
  pageTitle: string,
  sections: PageSectionItem[]
): Promise<SmartNavigateResult> {
  if (sections.length === 0) {
    return { matches: [], poweredBy: 'Local Smart Navigate', usedFallback: true };
  }

  const baseUrl = await getBackendUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(`${baseUrl}/api/explore/navigate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: query.trim() || 'main actions',
        url,
        pageTitle,
        sections: sections.slice(0, 60),
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return localRankPageSections(query, sections);
    }
    const data = (await res.json()) as {
      matches?: SmartNavigateMatch[];
      powered_by?: string;
    };
    const matches = Array.isArray(data.matches) ? data.matches.filter((m) => m.selector) : [];
    if (matches.length === 0) {
      return localRankPageSections(query, sections);
    }
    return {
      matches,
      poweredBy: data.powered_by || 'FastAPI + Gemini Flash-Lite',
      usedFallback: false,
    };
  } catch {
    return localRankPageSections(query, sections);
  } finally {
    window.clearTimeout(timer);
  }
}
