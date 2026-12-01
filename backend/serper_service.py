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
    match = re.search(r"(\d+(?:\.\d{1,2})?)", text)
    if not match:
        return None
    try:
        val = float(match.group(1))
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


def discover_shopping_candidates(
    query: str,
    max_budget: float | None = None,
    gl: str = "in",
) -> list[dict[str, Any]]:
    raw = search_shopping(query, gl=gl, num=15)
    if not raw:
        return []

    deduped: list[dict[str, Any]] = []
    seen_prefixes: set[str] = set()
    for item in raw:
        prefix = re.sub(r"\s+", " ", item["title"].lower())[:36]
        if prefix in seen_prefixes:
            continue
        seen_prefixes.add(prefix)
        deduped.append(item)

    if max_budget and max_budget > 0:
        cap = max_budget * 1.1
        in_budget = [c for c in deduped if c["price"] is not None and c["price"] <= cap]
        unpriced = [c for c in deduped if c["price"] is None]
        over_budget = sorted(
            [c for c in deduped if c["price"] is not None and c["price"] > cap],
            key=lambda c: c["price"],
        )
        ordered = in_budget + unpriced
        if len(ordered) < 5:
            ordered.extend(over_budget)
        return ordered[:12]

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


def resolve_product_urls(
    product_name: str,
    max_budget: float | None = None,
    gl: str = "in",
    category: str = "product",
) -> dict[str, Any]:
    del max_budget  # reserved for future price-filtered queries
    cleaned_name = product_name.strip()
    suffix = "buy online" if category in ("product", "general") else "official pricing plans"
    organic = search_web(f"{cleaned_name} {suffix}", gl=gl, num=6)

    scored: list[tuple[int, dict[str, Any]]] = []
    for item in organic:
        link = item["link"]
        if _is_blocked_result_url(link):
            continue
        domain = item["domain"]
        if not domain:
            continue
        scored.append((_score_store_url(link, domain, category), item))

    scored.sort(key=lambda pair: pair[0], reverse=True)

    primary_url = ""
    primary_domain = ""
    snippet = ""
    fallback_urls: list[str] = []
    seen_domains: set[str] = set()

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
