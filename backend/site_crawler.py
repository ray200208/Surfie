"""Safe, lightweight multi-page HTML crawler and same-site search helper for Smart Navigate."""

from __future__ import annotations

import concurrent.futures
import ipaddress
import re
from dataclasses import dataclass, field
from html.parser import HTMLParser
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx

import serper_service

_MAX_HTML_BYTES = 450_000
_SKIP_TAGS = {"script", "style", "noscript", "svg", "template", "iframe"}
_BLOCK_TAGS = {
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "p",
    "li",
    "tr",
    "td",
    "th",
    "dt",
    "dd",
    "blockquote",
    "summary",
    "button",
    "a",
    "label",
}
_BINARY_EXTENSIONS = (
    ".pdf",
    ".zip",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".svg",
    ".webp",
    ".ico",
    ".mp4",
    ".mp3",
    ".wav",
    ".exe",
    ".dmg",
    ".css",
    ".js",
    ".json",
    ".xml",
)

_BROWSER_USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 SurfieBot/1.0"
)


@dataclass
class CrawledPage:
    url: str
    final_url: str
    title: str
    sections: list[dict[str, str]] = field(default_factory=list)
    links: list[dict[str, str]] = field(default_factory=list)
    blocked_or_spa: bool = False
    status_code: int = 0


def normalize_url_key(url: str) -> str:
    try:
        parsed = urlparse((url or "").strip())
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            return (url or "").strip().lower()
        path = parsed.path.rstrip("/") or "/"
        query = f"?{parsed.query}" if parsed.query else ""
        return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}{path}{query}"
    except Exception:
        return (url or "").strip().lower()


def is_safe_crawl_url(url: str) -> bool:
    raw = (url or "").strip()
    if not raw or len(raw) > 2000:
        return False
    try:
        parsed = urlparse(raw)
    except Exception:
        return False

    if parsed.scheme.lower() not in {"http", "https"}:
        return False
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        return False
    if host == "localhost" or host.endswith((".local", ".internal")):
        return False

    try:
        ip = ipaddress.ip_address(host)
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            return False
    except ValueError:
        pass

    path_lower = (parsed.path or "").lower()
    if any(path_lower.endswith(ext) for ext in _BINARY_EXTENSIONS):
        return False

    return True


def score_text_for_query(text: str, query_tokens: list[str], phrase: str) -> float:
    cleaned = re.sub(r"\s+", " ", (text or "").strip()).lower()
    if not cleaned:
        return 0.0
    score = 0.0
    if phrase and len(phrase) >= 2 and phrase in cleaned:
        score += 8.0
    if query_tokens:
        hits = sum(1 for tok in query_tokens if tok in cleaned)
        if hits:
            score += (hits / len(query_tokens)) * 6.0
    return round(score, 2)


class _HtmlContentExtractor(HTMLParser):
    def __init__(self, base_url: str) -> None:
        super().__init__(convert_charrefs=True)
        self.base_url = base_url
        self.base_key = normalize_url_key(base_url)
        self.title = ""
        self._in_title = False
        self._title_parts: list[str] = []
        self._skip_depth = 0
        self._block_stack: list[tuple[str, list[str], str | None]] = []
        self.sections: list[dict[str, str]] = []
        self._seen_section_texts: set[str] = set()
        self.links: list[dict[str, str]] = []
        self._seen_link_keys: set[str] = set()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in _SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return
        if t == "title":
            self._in_title = True
            return
        if t in _BLOCK_TAGS:
            href: str | None = None
            if t == "a":
                attr_map = dict(attrs)
                raw_href = (attr_map.get("href") or "").strip()
                if raw_href and not raw_href.startswith("#") and not re.match(
                    r"^(javascript|mailto|tel|data):", raw_href, flags=re.IGNORECASE
                ):
                    resolved = urljoin(self.base_url, raw_href)
                    if is_safe_crawl_url(resolved) and normalize_url_key(resolved) != self.base_key:
                        href = resolved
            self._block_stack.append((t, [], href))

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in _SKIP_TAGS:
            if self._skip_depth > 0:
                self._skip_depth -= 1
            return
        if self._skip_depth > 0:
            return
        if t == "title":
            self._in_title = False
            self.title = re.sub(r"\s+", " ", "".join(self._title_parts)).strip()[:200]
            return
        if t in _BLOCK_TAGS and self._block_stack:
            for idx in range(len(self._block_stack) - 1, -1, -1):
                if self._block_stack[idx][0] == t:
                    _, parts, href = self._block_stack.pop(idx)
                    text = re.sub(r"\s+", " ", "".join(parts)).strip()
                    if len(text) >= 2:
                        if href:
                            lkey = normalize_url_key(href)
                            if lkey not in self._seen_link_keys and len(self.links) < 60:
                                self._seen_link_keys.add(lkey)
                                self.links.append({"href": href, "text": text[:140]})
                        min_len = 2 if t in {"h1", "h2", "h3", "h4", "h5", "h6", "button", "a", "label"} else 8
                        if len(text) >= min_len:
                            trimmed = text[:240]
                            skey = trimmed.lower()
                            if skey not in self._seen_section_texts and len(self.sections) < 160:
                                self._seen_section_texts.add(skey)
                                self.sections.append({"tag": t, "text": trimmed})
                    break

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0 or not data:
            return
        if self._in_title:
            self._title_parts.append(data)
        for _, parts, _ in self._block_stack:
            parts.append(data)


def _rank_crawled_content(
    sections: list[dict[str, str]],
    links: list[dict[str, str]],
    query: str,
) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    tokens = [t for t in re.findall(r"[a-z0-9]{2,}", (query or "").lower())]
    phrase = " ".join(tokens)

    ranked_sections = sorted(
        enumerate(sections),
        key=lambda pair: (
            -score_text_for_query(pair[1]["text"], tokens, phrase),
            0 if pair[1]["tag"] in {"h1", "h2", "h3", "h4"} else 1,
            pair[0],
        ),
    )
    top_sections = [item for _, item in ranked_sections[:18]]

    ranked_links = sorted(
        enumerate(links),
        key=lambda pair: (
            -score_text_for_query(f"{pair[1]['text']} {pair[1]['href']}", tokens, phrase),
            pair[0],
        ),
    )
    top_links = [item for _, item in ranked_links[:12]]
    return top_sections, top_links


def _crawl_single_url(url: str, query: str, timeout_s: float) -> CrawledPage:
    if not is_safe_crawl_url(url):
        return CrawledPage(url=url, final_url=url, title="", blocked_or_spa=True, status_code=0)

    try:
        with httpx.Client(
            follow_redirects=True,
            timeout=timeout_s,
            headers={
                "User-Agent": _BROWSER_USER_AGENT,
                "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
            },
        ) as client:
            resp = client.get(url)
            final_url = str(resp.url)
            status = resp.status_code

            if status in {401, 403, 429} or status >= 400:
                return CrawledPage(
                    url=url,
                    final_url=final_url,
                    title="",
                    blocked_or_spa=True,
                    status_code=status,
                )

            ctype = (resp.headers.get("content-type") or "").lower()
            if ctype and "html" not in ctype and "xhtml" not in ctype:
                return CrawledPage(
                    url=url,
                    final_url=final_url,
                    title="",
                    blocked_or_spa=True,
                    status_code=status,
                )

            raw_bytes = resp.content[:_MAX_HTML_BYTES]
            html_text = raw_bytes.decode(resp.encoding or "utf-8", errors="replace")

            extractor = _HtmlContentExtractor(final_url)
            extractor.feed(html_text)
            extractor.close()

            top_sections, top_links = _rank_crawled_content(
                extractor.sections, extractor.links, query
            )
            meaningful_count = sum(1 for s in extractor.sections if len(s["text"]) >= 16)
            blocked_or_spa = meaningful_count < 2

            return CrawledPage(
                url=url,
                final_url=final_url,
                title=extractor.title or urlparse(final_url).netloc,
                sections=top_sections,
                links=top_links,
                blocked_or_spa=blocked_or_spa,
                status_code=status,
            )
    except Exception:
        return CrawledPage(url=url, final_url=url, title="", blocked_or_spa=True, status_code=0)


def crawl_urls(
    urls: list[str],
    query: str,
    max_pages: int = 3,
    timeout_s: float = 4.5,
) -> list[CrawledPage]:
    """Fetch up to `max_pages` safe HTTP(S) URLs concurrently and extract ranked text & links."""
    unique_urls: list[str] = []
    seen_keys: set[str] = set()
    for raw in urls:
        cleaned = (raw or "").strip()
        if not is_safe_crawl_url(cleaned):
            continue
        key = normalize_url_key(cleaned)
        if key in seen_keys:
            continue
        seen_keys.add(key)
        unique_urls.append(cleaned)
        if len(unique_urls) >= max_pages:
            break

    if not unique_urls:
        return []

    if len(unique_urls) == 1:
        return [_crawl_single_url(unique_urls[0], query, timeout_s)]

    with concurrent.futures.ThreadPoolExecutor(max_workers=min(3, len(unique_urls))) as pool:
        return list(pool.map(lambda u: _crawl_single_url(u, query, timeout_s), unique_urls))


def search_same_site_via_serper(
    domain: str, query: str, limit: int = 3
) -> list[dict[str, str]]:
    """Use Serper `site:<domain>` search as a fallback when no on-page links solved the query."""
    clean_domain = (domain or "").strip().lower().removeprefix("www.")
    if (
        not serper_service.is_serper_configured()
        or not clean_domain
        or clean_domain in {"localhost", "127.0.0.1"}
        or not (query or "").strip()
    ):
        return []

    key = serper_service._get_api_key()
    try:
        resp = httpx.post(
            serper_service.SERPER_SEARCH_URL,
            headers={"X-API-KEY": key, "Content-Type": "application/json"},
            json={"q": f"site:{clean_domain} {query.strip()}", "num": limit},
            timeout=5.0,
        )
        resp.raise_for_status()
        data: dict[str, Any] = resp.json()
        results: list[dict[str, str]] = []
        for item in data.get("organic", []):
            link = str(item.get("link") or "").strip()
            if not is_safe_crawl_url(link):
                continue
            results.append(
                {
                    "url": link,
                    "title": str(item.get("title") or "").strip()[:160],
                    "snippet": str(item.get("snippet") or "").strip()[:220],
                }
            )
            if len(results) >= limit:
                break
        return results
    except Exception:
        return []
