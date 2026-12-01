"""Deterministic true-cost normalization and multi-criteria ranking (zero LLM math)."""

from __future__ import annotations

import re
from typing import Any

PRIORITY_WEIGHTS: dict[str, tuple[float, float, float, float]] = {
    "balanced": (0.30, 0.30, 0.25, 0.15),
    "best_specs": (0.15, 0.45, 0.30, 0.10),
    "lowest_cost": (0.55, 0.15, 0.15, 0.15),
    "best_rated": (0.20, 0.20, 0.15, 0.45),
}


def _clamp(value: float, low: int = 5, high: int = 100) -> int:
    return max(low, min(high, int(round(value))))


def _parse_numeric_rating(rating: str | None) -> float | None:
    if not rating:
        return None
    match = re.search(r"(\d+(?:\.\d+)?)", str(rating))
    if not match:
        return None
    try:
        val = float(match.group(1))
    except ValueError:
        return None
    if val <= 0:
        return None
    if val <= 5.0:
        return (val / 5.0) * 100.0
    if val <= 10.0:
        return val * 10.0
    if val <= 100.0:
        return val
    return None


def _extract_negative_terms(answers: dict[str, str] | None) -> list[str]:
    if not answers:
        return []
    raw_sources = [answers.get("dealbreakers", ""), " ".join(answers.values())]
    terms: list[str] = []
    seen: set[str] = set()
    pattern = re.compile(
        r"\b(?:no|avoid|without|not|don'?t\s+want|exclude)\s+([a-z0-9][a-z0-9\s-]{1,28})",
        flags=re.IGNORECASE,
    )
    stop_words = {"and", "or", "for", "with", "the", "a", "an", "that", "which", "because", "my", "is", "are", "it"}
    for src in raw_sources:
        if not src:
            continue
        for match in pattern.finditer(src):
            phrase = match.group(1).strip().lower()
            phrase = re.split(r"[,.;/()]|\b(?:because|since|as|if|for)\b", phrase)[0].strip()
            words = [w for w in phrase.split() if w not in stop_words]
            if not words:
                continue
            cleaned = " ".join(words[:3])
            if len(cleaned) >= 3 and cleaned not in seen:
                seen.add(cleaned)
                terms.append(cleaned)
    return terms


def _detect_dealbreakers(opt: dict[str, Any], answers: dict[str, str] | None) -> list[str]:
    flags = [str(f).strip() for f in (opt.get("dealbreaker_flags") or []) if str(f).strip()]
    terms = _extract_negative_terms(answers)
    if not terms:
        return flags

    specs_text = " ".join(
        f"{k} {v}" for k, v in (opt.get("specs") or {}).items() if v is not None
    )
    haystack = " ".join(
        [
            str(opt.get("name") or ""),
            specs_text,
            " ".join(str(p) for p in (opt.get("pros") or [])),
            str(opt.get("verdict_note") or ""),
        ]
    ).lower()

    for term in terms:
        if re.search(rf"\b{re.escape(term)}\b", haystack):
            label = f"Conflicts with preference: avoid '{term}'"
            if not any(term in existing.lower() for existing in flags):
                flags.append(label)
    return flags


def normalize_option_cost(
    category: str,
    base_price: float | None,
    billing_cycle: str = "one_time",
    setup_fee: float = 0.0,
    addon_cost: float = 0.0,
    addon_recurring: bool = False,
    late_or_shipping_fee: float = 0.0,
    tax_percent: float = 0.0,
    include_addons: bool = True,
) -> dict[str, Any]:
    """Compute normalized all-in or 1st-year total cost deterministically."""
    if base_price is None:
        return {
            "effective_monthly": None,
            "total_cost": None,
            "total_without_addons": None,
            "savings_if_addons_removed": 0,
            "cost_label": "Price not stated",
        }

    tax_multiplier = 1.0 + (max(0.0, tax_percent) / 100.0)
    setup = max(0.0, setup_fee)
    extra_fee = max(0.0, late_or_shipping_fee)
    addon = max(0.0, addon_cost)

    if category == "service":
        if billing_cycle == "monthly":
            annual_base = base_price * 12.0
        elif billing_cycle == "quarterly":
            annual_base = base_price * 4.0
        else:
            annual_base = base_price

        annual_addon = addon * 12.0 if addon_recurring else addon
        subtotal_with = annual_base + setup + extra_fee + (annual_addon if include_addons else 0.0)
        subtotal_without = annual_base + setup + extra_fee

        total_cost = int(round(subtotal_with * tax_multiplier))
        total_without_addons = int(round(subtotal_without * tax_multiplier))
        effective_monthly = int(round(total_cost / 12.0))
        savings = max(0, int(round((annual_base + setup + extra_fee + annual_addon) * tax_multiplier)) - total_without_addons)

        return {
            "effective_monthly": effective_monthly,
            "total_cost": total_cost,
            "total_without_addons": total_without_addons,
            "savings_if_addons_removed": savings,
            "cost_label": "1st-Year Total",
        }

    # Products, travel, and general one-time comparisons
    subtotal_with = base_price + setup + extra_fee + (addon if include_addons else 0.0)
    subtotal_without = base_price + setup + extra_fee

    total_cost = int(round(subtotal_with * tax_multiplier))
    total_without_addons = int(round(subtotal_without * tax_multiplier))
    savings = max(0, int(round((base_price + setup + extra_fee + addon) * tax_multiplier)) - total_without_addons)

    return {
        "effective_monthly": None,
        "total_cost": total_cost,
        "total_without_addons": total_without_addons,
        "savings_if_addons_removed": savings,
        "cost_label": "All-In Trip Cost" if category == "travel" else "All-In Price",
    }


def rank_options(
    options: list[dict[str, Any]],
    priority: str = "balanced",
    max_budget: float | None = None,
    answers: dict[str, str] | None = None,
    dynamic_weights: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Score normalized options deterministically across value, specs, fit, and trust."""
    if not options:
        return {
            "winner_id": "",
            "runner_up_id": None,
            "winner_name": "No Options",
            "headline": "No comparable options extracted yet",
            "rationale": ["Open or select tabs with pricing details to compare."],
            "savings_summary": "0",
        }

    if priority == "fewest_traps":
        priority = "best_rated"
    weights = PRIORITY_WEIGHTS.get(priority, PRIORITY_WEIGHTS["balanced"])
    dynamic_reason = ""
    if priority == "balanced" and dynamic_weights:
        dv = max(0.05, float(dynamic_weights.get("value", 0.30)))
        ds = max(0.05, float(dynamic_weights.get("specs", 0.30)))
        df = max(0.05, float(dynamic_weights.get("fit", 0.25)))
        dt = max(0.05, float(dynamic_weights.get("trust", 0.15)))
        total_w = dv + ds + df + dt
        weights = (dv / total_w, ds / total_w, df / total_w, dt / total_w)
        dynamic_reason = str(dynamic_weights.get("reason") or "").strip()
    priced = [o for o in options if o.get("total_cost") is not None]
    min_cost = min((o["total_cost"] for o in priced), default=0)
    max_cost = max((o["total_cost"] for o in priced), default=min_cost)

    for opt in options:
        total = opt.get("total_cost")
        if total is None:
            value_raw = 50.0
        elif len(priced) == 1 or max_cost == min_cost:
            value_raw = 85.0
        else:
            ratio = (total - min_cost) / max(1.0, float(max_cost - min_cost))
            value_raw = 95.0 - ratio * 50.0

        if max_budget is not None and total is not None:
            if total <= max_budget:
                value_raw += 5.0
            else:
                overshoot_ratio = (total - max_budget) / max(1.0, float(max_budget))
                value_raw -= min(35.0, overshoot_ratio * 60.0)
        value_score = _clamp(value_raw)

        base_spec_score = float(opt.get("spec_score") if opt.get("spec_score") is not None else 65)
        rating_score = _parse_numeric_rating(opt.get("rating"))
        non_null_specs = sum(1 for v in (opt.get("specs") or {}).values() if v)
        if rating_score is not None:
            specs_raw = 0.60 * base_spec_score + 0.40 * rating_score
        else:
            specs_raw = base_spec_score
        if non_null_specs >= 3:
            specs_raw += 5.0
        specs_score = _clamp(specs_raw)

        dealbreakers = _detect_dealbreakers(opt, answers)
        opt["dealbreaker_flags"] = dealbreakers
        base_fit_score = float(opt.get("fit_score") if opt.get("fit_score") is not None else 65)
        fit_score = _clamp(base_fit_score - 25.0 * len(dealbreakers))

        base_policy_score = float(opt.get("policy_score") if opt.get("policy_score") is not None else 85)
        traps = opt.get("dark_patterns") or []
        amber_count = sum(1 for dp in traps if (dp.get("severity") or "amber") != "crimson")
        crimson_count = sum(1 for dp in traps if dp.get("severity") == "crimson")
        trap_penalty = amber_count * 8.0 + crimson_count * 14.0
        review_match = re.search(r"\(([\d,]+)\s*reviews?\)", str(opt.get("rating") or ""), flags=re.IGNORECASE)
        review_count = int(review_match.group(1).replace(",", "")) if review_match else 0
        review_bonus = min(10.0, (review_count ** 0.25) * 2.0) if review_count > 0 else 0.0
        if rating_score is not None:
            trust_raw = rating_score * 0.85 + review_bonus + 8.0 - trap_penalty
        else:
            trust_raw = base_policy_score * 0.55 + 10.0 - trap_penalty
        trust_score = _clamp(trust_raw)

        w_val, w_spec, w_fit, w_trust = weights
        overall = _clamp(
            value_score * w_val
            + specs_score * w_spec
            + fit_score * w_fit
            + trust_score * w_trust
        )

        opt["scores"] = {
            "overall": overall,
            "value": value_score,
            "specs": specs_score,
            "fit": fit_score,
            "trust": trust_score,
        }

    def sort_key(opt: dict[str, Any]) -> tuple[int, int, int, float]:
        s = opt["scores"]
        total = opt.get("total_cost")
        return (
            -s["overall"],
            -s["fit"],
            -s["specs"],
            float(total) if total is not None else 1_000_000_000.0,
        )

    sorted_opts = sorted(options, key=sort_key)
    winner = sorted_opts[0]
    runner_up = sorted_opts[1] if len(sorted_opts) > 1 else None

    winner_cost = winner.get("total_cost")
    runner_cost = runner_up.get("total_cost") if runner_up else None
    winner_scores = winner["scores"]

    rationale: list[str] = [
        dynamic_reason
        if dynamic_reason
        else f"Top overall match for {priority.replace('_', ' ')} criteria."
    ]

    verdict_note = (winner.get("verdict_note") or "").strip()
    if verdict_note:
        rationale.append(verdict_note)
    else:
        spec_bits = [f"{k}: {v}" for k, v in (winner.get("specs") or {}).items() if v][:2]
        rating_str = f"Rated {winner['rating']}" if winner.get("rating") else None
        highlight = " • ".join(bit for bit in [rating_str, *spec_bits] if bit)
        if highlight:
            rationale.append(f"Standout profile: {highlight}.")

    has_dealbreaker_input = bool((answers or {}).get("dealbreakers", "").strip())
    if winner.get("dealbreaker_flags"):
        rationale.append(f"Note: {winner['dealbreaker_flags'][0]}.")
    elif has_dealbreaker_input:
        rationale.append("Matches your personal preferences & dealbreakers with zero conflicts.")

    if winner_cost is not None:
        if winner_cost == min_cost:
            rationale.append(f"Lowest normalized true cost at {winner.get('currency', 'INR')} {winner_cost:,}.")
        else:
            rationale.append(f"Normalized true cost: {winner.get('currency', 'INR')} {winner_cost:,} (beats cheaper low-fit/trap options on overall score).")
    else:
        rationale.append("Selected on specs, fit & trust (exact price not stated on page).")

    if max_budget is not None and winner_cost is not None:
        if winner_cost <= max_budget:
            rationale.append(f"Fits within your {winner.get('currency', 'INR')} {int(max_budget):,} budget cap.")
        else:
            rationale.append(f"Closest high-fit option to your {winner.get('currency', 'INR')} {int(max_budget):,} budget cap.")

    winner_traps = len(winner.get("dark_patterns") or [])
    if winner_traps == 0:
        rationale.append("Zero dark-pattern add-ons or hidden checkout fees detected.")
    else:
        rationale.append(f"Flagged {winner_traps} fee/policy item(s) — strip optional add-ons before checkout.")

    savings_summary = "Best overall match"
    if winner_cost is not None and runner_cost is not None and runner_cost > winner_cost:
        diff = runner_cost - winner_cost
        savings_summary = f"Saves {winner.get('currency', 'INR')} {diff:,} vs. {runner_up['name']}"
    elif winner.get("savings_if_addons_removed", 0) > 0:
        savings_summary = f"Save {winner.get('currency', 'INR')} {winner['savings_if_addons_removed']:,} by unchecking pre-ticked add-ons"

    return {
        "winner_id": winner["id"],
        "runner_up_id": runner_up["id"] if runner_up else None,
        "winner_name": winner["name"],
        "headline": f"Recommended: {winner['name']}",
        "rationale": rationale[:5],
        "savings_summary": savings_summary,
    }
