"""Serper.dev Google Shopping & Search client for product-first discovery and direct store URL resolution."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus, urlparse

import httpx
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent / ".env")

SERPER_SHOPPING_URL = "https://google.serper.dev/shopping"
SERPER_SEARCH_URL = "https://google.serper.dev/search"

_NON_STORE_HOSTS = (
    "youtube.com",
    "youtu.be",
    "reddit.com",
    "quora.com",
    "pinterest.",
    "instagram.com",
    "facebook.com",
    "wikipedia.org",
    "x.com",
    "twitter.com",
)

_PREFERRED_STORE_WEIGHTS: dict[str, int] = {
    "amazon.in": 26,
    "amazon.com": 24,
    "wakefit.co": 24,
    "greensoul.online": 24,
    "croma.com": 22,
    "reliancedigital.in": 22,
    "vijaysales.com": 22,
    "pepperfry.com": 20,
    "urbanladder.com": 20,
    "nykaa.com": 20,
    "myntra.com": 20,
    "flipkart.com": 16,  # slight tie-breaker below stores without forced login popups
}


def _get_api_key() -> str:
    return os.getenv("SERPER_API_KEY", "").strip()


def is_serper_configured() -> bool:
    return bool(_get_api_key())


def _parse_price(raw: str | float | int | None) -> float | None:
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        val = float(raw)
        return val if val > 0 else None
    text = str(raw).replace(",", "")
    match = re.search(r"(\d+(?:\.\d{1,2})?)\s*(k|lakh|lac|lakhs|lacs)?", text, flags=re.IGNORECASE)
    if not match:
        return None
    try:
        val = float(match.group(1))
        unit = (match.group(2) or "").lower()
        if unit == "k":
            val *= 1000.0
        elif unit.startswith("lac") or unit.startswith("lakh"):
            val *= 100000.0
        return val if val > 0 else None
    except ValueError:
        return None


def _extract_domain(url: str) -> str:
    try:
        return urlparse(url).hostname.lower().removeprefix("www.")  # type: ignore[union-attr]
    except Exception:
        return ""


def _is_blocked_result_url(url: str) -> bool:
    low = (url or "").strip().lower()
    if not low.startswith(("http://", "https://")):
        return True
    if any(bad in low for bad in ("google.com/url", "google.com/aclk", "google.com/shopping", "/sspa/click")):
        return True
    host = _extract_domain(low)
    return any(non in host for non in _NON_STORE_HOSTS)


def search_shopping(query: str, gl: str = "in", num: int = 12) -> list[dict[str, Any]]:
    key = _get_api_key()
    if not key or not query.strip():
        return []
    try:
        resp = httpx.post(
            SERPER_SHOPPING_URL,
            headers={"X-API-KEY": key, "Content-Type": "application/json"},
            json={"q": query.strip(), "gl": gl, "hl": "en", "num": num},
            timeout=10.0,
        )
        resp.raise_for_status()
        items = resp.json().get("shopping") or []
    except Exception:
        return []

    results: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        if not title:
            continue
        if item.get("sponsored") is True:
            continue
        price_text = str(item.get("price") or "").strip()
        price = _parse_price(price_text)
        results.append(
            {
                "title": title,
                "price": price,
                "price_text": price_text,
                "merchant": str(item.get("source") or item.get("merchant") or "").strip(),
                "link": str(item.get("link") or "").strip(),
                "rating": item.get("rating"),
                "rating_count": item.get("ratingCount"),
            }
        )
    return results


def search_web(query: str, gl: str = "in", num: int = 6) -> list[dict[str, Any]]:
    key = _get_api_key()
    if not key or not query.strip():
        return []
    try:
        resp = httpx.post(
            SERPER_SEARCH_URL,
            headers={"X-API-KEY": key, "Content-Type": "application/json"},
            json={"q": query.strip(), "gl": gl, "hl": "en", "num": num},
            timeout=10.0,
        )
        resp.raise_for_status()
        organic = resp.json().get("organic") or []
    except Exception:
        return []

    results: list[dict[str, Any]] = []
    for item in organic:
        if not isinstance(item, dict):
            continue
        link = str(item.get("link") or "").strip()
        if not link:
            continue
        results.append(
            {
                "title": str(item.get("title") or "").strip(),
                "link": link,
                "snippet": str(item.get("snippet") or "").strip(),
                "domain": _extract_domain(link),
            }
        )
    return results


def _clean_shopping_core(query: str) -> str:
    cleaned = re.sub(
        r"\b(?:in\s+)?(?:₹|rs\.?|inr|\$)?\s*\d+(?:\.\d+)?\s*(?:k|lakh|lac|lakhs|lacs)?\s*(?:-|–|—|to)\s*(?:₹|rs\.?|inr|\$)?\s*\d+(?:\.\d+)?\s*(?:k|lakh|lac|lakhs|lacs)?(?:\s*range)?\b",
        " ",
        query,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(
        r"\b(?:under|below|max|upto|up to|within|above|over|min|minimum)\s+(?:₹|rs\.?|inr|\$)?\s*\d[\d,]*(?:\.\d+)?\s*(?:k|lakh|lac|lakhs|lacs)?\b",
        " ",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(r"\b(?:compare|range|budget|price)\b", " ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned or query.strip()


def discover_shopping_candidates(
    query: str,
    max_budget: float | None = None,
    gl: str = "in",
    min_budget: float | None = None,
) -> list[dict[str, Any]]:
    clean_core = _clean_shopping_core(query)
    first_q = f"{clean_core} under {int(max_budget)}" if max_budget and max_budget > 0 else clean_core
    raw = search_shopping(first_q, gl=gl, num=20)

    def _dedup(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in items:
            prefix = re.sub(r"\s+", " ", item["title"].lower())[:36]
            if prefix in seen:
                continue
            seen.add(prefix)
            out.append(item)
        return out

    def _filter_range(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if not min_budget and not max_budget:
            return items
        low = min_budget * 0.9 if min_budget and min_budget > 0 else None
        high = max_budget * 1.1 if max_budget and max_budget > 0 else None
        return [
            c
            for c in items
            if c["price"] is not None
            and (low is None or c["price"] >= low)
            and (high is None or c["price"] <= high)
        ]

    deduped = _dedup(raw)
    in_range = _filter_range(deduped)

    if len(in_range) < 4 and min_budget and max_budget:
        mid = int((min_budget + max_budget) / 2)
        second_q = f"{clean_core} {mid}"
        more = search_shopping(second_q, gl=gl, num=20)
        if len(more) < 4 and len(clean_core.split()) >= 3:
            shorter_core = " ".join(clean_core.split()[1:])
            more.extend(search_shopping(f"{shorter_core} under {int(max_budget)}", gl=gl, num=20))
        deduped = _dedup([*raw, *more])
        in_range = _filter_range(deduped)

    if in_range:
        return in_range[:12]

    if min_budget or max_budget:
        target = (
            (min_budget + max_budget) / 2
            if min_budget and max_budget
            else (max_budget or min_budget or 0)
        )
        priced = [c for c in deduped if c["price"] is not None]
        if priced:
            priced.sort(key=lambda c: abs(c["price"] - target))
            return priced[:12]

    return deduped[:12]


def _score_store_url(url: str, domain: str, category: str) -> int:
    score = 0
    low = url.lower()
    if any(p in low for p in ("/dp/", "/p/", "/product/", "/products/", "/item/")):
        score += 30
    if any(s in low for s in ("/s?", "/search", "/collection", "/category")):
        score -= 10
    for host, pts in _PREFERRED_STORE_WEIGHTS.items():
        if host in domain:
            score += pts
            break
    if category in ("service", "travel") and ("/plans" in low or "/pricing" in low or "/fiber" in low):
        score += 20
    return score


def _extract_snippet_price(text: str) -> float | None:
    match = re.search(
        r"(?:₹|rs\.?|inr|\$)\s*([\d,]+(?:\.\d{1,2})?\s*(?:k|lakh|lac|lakhs|lacs)?)",
        text or "",
        flags=re.IGNORECASE,
    )
    return _parse_price(match.group(1)) if match else None


def resolve_product_urls(
    product_name: str,
    max_budget: float | None = None,
    gl: str = "in",
    category: str = "product",
    min_budget: float | None = None,
    preferred_url: str | None = None,
    estimated_price: float | None = None,
) -> dict[str, Any]:
    cleaned_name = product_name.strip()
    suffix = "buy online" if category in ("product", "general") else "official pricing plans"
    price_hint = f" {int(estimated_price)}" if estimated_price and estimated_price > 0 else ""
    organic = search_web(f"{cleaned_name}{price_hint} {suffix}", gl=gl, num=6)

    scored: list[tuple[int, dict[str, Any]]] = []
    for item in organic:
        link = item["link"]
        if _is_blocked_result_url(link):
            continue
        domain = item["domain"]
        if not domain:
            continue
        score = _score_store_url(link, domain, category)
        snippet_price = _extract_snippet_price(f"{item['title']} {item['snippet']}")
        if snippet_price is not None:
            if max_budget and max_budget > 0 and snippet_price > max_budget * 1.15:
                score -= 40
            elif min_budget and min_budget > 0 and snippet_price < min_budget * 0.85:
                score -= 40
        scored.append((score, item))

    scored.sort(key=lambda pair: pair[0], reverse=True)

    primary_url = ""
    primary_domain = ""
    snippet = ""
    fallback_urls: list[str] = []
    seen_domains: set[str] = set()

    if preferred_url and not _is_blocked_result_url(preferred_url):
        pref_domain = _extract_domain(preferred_url)
        if pref_domain:
            primary_url = preferred_url
            primary_domain = pref_domain
            seen_domains.add(pref_domain)

    for _, item in scored:
        dom = item["domain"]
        if dom in seen_domains:
            continue
        seen_domains.add(dom)
        if not primary_url:
            primary_url = item["link"]
            primary_domain = dom
            snippet = item["snippet"]
        elif len(fallback_urls) < 2:
            fallback_urls.append(item["link"])

    if not primary_url:
        encoded = quote_plus(cleaned_name)
        if category in ("product", "general"):
            host = "amazon.com" if gl == "us" else "amazon.in"
            primary_url = f"https://www.{host}/s?k={encoded}"
            primary_domain = host
        else:
            primary_url = f"https://www.google.com/search?q={encoded}"
            primary_domain = "google.com"

    return {
        "primary_url": primary_url,
        "fallback_urls": fallback_urls,
        "domain": primary_domain,
        "snippet": snippet,
    }
