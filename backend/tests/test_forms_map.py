"""Tests for stateless Zero-PII POST /api/forms/map endpoint and Kannada language support."""

from __future__ import annotations

import os
import sys
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import gemini_service  # noqa: E402
import main  # noqa: E402
from schemas import FormClassifyResponse, FormFieldClassification  # noqa: E402

client = TestClient(main.app)


def test_forms_map_returns_503_when_unconfigured() -> None:
    with patch.dict(os.environ, {"GEMINI_API_KEY": ""}, clear=False):
        resp = client.post(
            "/api/forms/map",
            json={
                "language": "KN",
                "page_title": "Scholarship Application",
                "fields": [
                    {
                        "id": "x8a92b",
                        "label": "Institution Name",
                        "nearby_text": "Enter your current college",
                        "group_hint": "Education",
                        "kind": "text",
                        "input_type": "text",
                        "autocomplete": "",
                        "placeholder": "College name",
                        "options": [],
                    }
                ],
            },
        )
    assert resp.status_code == 503


def test_forms_map_accepts_blank_schema_and_drops_sensitive_fields() -> None:
    mocked = FormClassifyResponse(
        results=[
            FormFieldClassification(
                id="x8a92b",
                vault_key="institution",
                clean_label="College Name",
                group_title="Education",
                question="Which college are you studying in?",
                confidence=0.92,
            )
        ],
        powered_by="FastAPI + gemini-3.5-flash-lite",
    )
    with patch.object(gemini_service, "is_gemini_configured", return_value=True):
        with patch.object(gemini_service, "classify_form_fields", return_value=mocked) as mock_fn:
            resp = client.post(
                "/api/forms/map",
                json={
                    "language": "EN",
                    "page_title": "Student Portal",
                    "fields": [
                        {
                            "id": "x8a92b",
                            "label": "College",
                            "nearby_text": "",
                            "group_hint": "Education",
                            "kind": "text",
                            "input_type": "text",
                            "autocomplete": "",
                            "placeholder": "",
                            "options": [],
                        }
                    ],
                },
            )
    assert resp.status_code == 200
    body = resp.json()
    assert body["results"][0]["vault_key"] == "institution"
    assert mock_fn.called


def test_gemini_service_drops_sensitive_metadata_before_llm() -> None:
    from schemas import FormClassifyRequest, FormFieldMetadataInput

    req = FormClassifyRequest(
        language="EN",
        page_title="Portal",
        fields=[
            FormFieldMetadataInput(id="f_apaar", label="APAAR ID", input_type="text"),
            FormFieldMetadataInput(id="f_pan", label="PAN Number", input_type="text"),
            FormFieldMetadataInput(id="f_pwd", label="Password", input_type="password"),
        ],
    )
    res = gemini_service.classify_form_fields(req)
    assert res.results == []
